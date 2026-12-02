import { NextResponse } from "next/server"
import { cookies } from "next/headers"
import { readStore, writeStore, tenantFile } from "@/lib/serverless-store"
import { DEFAULT_RESTAURANT_SETTINGS, RestaurantSettings } from "@/lib/restaurant-settings"
import type { TenantAccount, PlatformSettings, AuditLogEntry, PlanTier } from "@/app/api/super-admin/route"
import { attachSessionCookie, getVerifiedSession } from "@/lib/server-auth"
import { createClient } from "@/utils/supabase/server"

export const dynamic = "force-dynamic"

const DEMO_EMAILS = new Set([
  "admin@nodedrbistro.in",
  "hello@nodedrbistro.in",
  "orders@nodedrbistro.in",
  "kitchen@nodedrbistro.in",
  "reception@nodedrbistro.in",
  "superadmin@restropos.in",
  "superadmin@platform.com",
])

function deriveRestaurantName(email: string, providedName?: string): string {
  const clean = String(providedName || "").trim()
  if (clean) return clean
  const localPart = email.split("@")[0] || "My Restaurant"
  const formatted = localPart
    .replace(/[._-]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim()
  return formatted ? `${formatted}'s Restaurant` : "My Restaurant"
}

export async function POST(request: Request) {
  try {
    const body = await request.json()
    const email = String(body.email || "").trim().toLowerCase()
    const role = String(body.role || "restaurant-admin")
    const mode = body.mode === "signup" ? "signup" : "signin"
    const providedName = body.restaurantName ? String(body.restaurantName).trim() : ""
    const metadataRestaurantId = body.restaurantId ? String(body.restaurantId).trim() : ""
    const requestedPlan: PlanTier = ["Starter", "Pro", "Enterprise"].includes(body.plan)
      ? body.plan
      : "Starter"

    if (!email) {
      return NextResponse.json({ error: "Email is required" }, { status: 400 })
    }

    // Super-admin and built-in demo accounts stay on demo-restaurant-1
    if (DEMO_EMAILS.has(email)) {
      const existingSession = await getVerifiedSession()
      if (!existingSession && mode === "signin") {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
      }
      const res = NextResponse.json({
        success: true,
        restaurantId: "demo-restaurant-1",
        outletId: "demo-outlet-1",
      })
      if (existingSession) {
        await attachSessionCookie(res, {
          email,
          role: existingSession.role,
          posRole: existingSession.posRole,
          restaurantId: "demo-restaurant-1",
          outletId: "demo-outlet-1",
        })
      }
      return res
    }

    // For signin mode, verify the caller has a real Supabase session matching this email
    let verifiedSupabaseEmail: string | null = null
    try {
      const supabase = createClient(cookies())
      const { data: userData } = await supabase.auth.getUser()
      verifiedSupabaseEmail = userData?.user?.email?.toLowerCase() || null
    } catch {}

    if (mode === "signin" && verifiedSupabaseEmail !== email) {
      return NextResponse.json(
        { error: "Unauthorized. Valid authentication session required." },
        { status: 401 }
      )
    }

    const tenants = readStore<TenantAccount[]>("tenants.json", [])
    const existing = tenants.find(
      (t) =>
        (t.email && t.email.toLowerCase() === email) ||
        (metadataRestaurantId &&
          metadataRestaurantId !== "demo-restaurant-1" &&
          t.id === metadataRestaurantId)
    )

    if (existing) {
      if (existing.status === "Suspended") {
        return NextResponse.json(
          {
            error: "Your account has been suspended. Please contact the platform admin to restore access.",
            suspended: true,
          },
          { status: 403 }
        )
      }
      const res = NextResponse.json({
        success: true,
        restaurantId: existing.id,
        outletId: `out_${existing.id}`,
        tenant: existing,
      })
      if (verifiedSupabaseEmail === email) {
        const posRole = role.startsWith("pos-") ? role.replace("pos-", "") : null
        await attachSessionCookie(res, {
          email,
          role,
          posRole,
          restaurantId: existing.id,
          outletId: `out_${existing.id}`,
        })
      }
      return res
    }

    if (mode === "signin") {
      return NextResponse.json(
        {
          error: "Account not found. Please sign up first to register your restaurant.",
          notFound: true,
        },
        { status: 404 }
      )
    }

    // Create a brand-new isolated tenant for this user (on signup, or first signin of an existing Supabase user)
    const platformSettings = readStore<PlatformSettings>("platform-settings.json", {
      platformName: "Restro POS",
      supportEmail: "demo@restropos.in",
      supportPhone: "+91 98200 11223",
      defaultTrialDays: 14,
      maintenanceMode: false,
      allowDemoBookings: true,
      planPrices: { Starter: 3999, Pro: 7999, Enterprise: 14999 },
      updatedAt: new Date().toISOString(),
    })

    const newTenantId =
      metadataRestaurantId && metadataRestaurantId !== "demo-restaurant-1"
        ? metadataRestaurantId
        : `ten_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
    const restaurantName = deriveRestaurantName(email, providedName)
    const ownerName = (email.split("@")[0] || "Owner")
      .replace(/[._-]+/g, " ")
      .replace(/\b\w/g, (c) => c.toUpperCase())

    const now = new Date()
    const initialStatus = mode === "signup" ? "Pending Review" : "Trial"
    const newTenant: TenantAccount = {
      id: newTenantId,
      name: restaurantName,
      ownerName,
      email,
      phone: "",
      city: "India",
      outlets: 1,
      plan: requestedPlan,
      monthlyPrice: platformSettings.planPrices?.[requestedPlan] ?? 3999,
      status: initialStatus,
      createdAt: now.toISOString(),
      trialEndsAt: new Date(
        now.getTime() + (platformSettings.defaultTrialDays || 14) * 86400000
      ).toISOString(),
    }

    const updatedTenants = [newTenant, ...tenants]
    writeStore("tenants.json", updatedTenants)

    // Initialize isolated restaurant settings for the new tenant
    const initialSettings: RestaurantSettings = {
      ...DEFAULT_RESTAURANT_SETTINGS,
      restaurantName,
      legalName: restaurantName,
      outletName: "Main Outlet",
      email,
      receiptFooterNote: `Thank you for dining at ${restaurantName}!`,
      updatedAt: now.toISOString(),
    }
    writeStore(tenantFile("settings.json", newTenantId), initialSettings)

    // Record in Super Admin audit log
    const logs = readStore<AuditLogEntry[]>("audit-logs.json", [])
    const entry: AuditLogEntry = {
      id: `aud_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      actor: mode === "signup" ? "Self-Serve Signup" : "Account Login",
      action: mode === "signup" ? "New Signup (Pending Review)" : "Provisioned Trial Tenant",
      target: `${restaurantName} (${email})`,
      category: "tenant",
      timestamp: now.toISOString(),
    }
    writeStore("audit-logs.json", [entry, ...logs].slice(0, 200))

    return NextResponse.json({
      success: true,
      restaurantId: newTenantId,
      outletId: `out_${newTenantId}`,
      tenant: newTenant,
    })
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to resolve tenant" },
      { status: 500 }
    )
  }
}
