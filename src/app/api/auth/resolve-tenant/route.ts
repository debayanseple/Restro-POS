import { NextResponse } from "next/server"
import { cookies } from "next/headers"
import { readStore, writeStore, tenantFile } from "@/lib/serverless-store"
import { DEFAULT_RESTAURANT_SETTINGS, RestaurantSettings } from "@/lib/restaurant-settings"
import type { TenantAccount, PlatformSettings, AuditLogEntry, PlanTier } from "@/app/api/super-admin/route"
import { attachSessionCookie } from "@/lib/server-auth"
import { seedTenantData } from "@/lib/seed-tenant"
import { createClient } from "@/utils/supabase/server"

import { demoAccountRoles } from "@/lib/demo-accounts"
import { MASTER_TEAM_MEMBERS, type TeamMember } from "@/lib/team-catalog"
import { isPosRole, ROLES, toPosRole } from "@/lib/roles"

export const dynamic = "force-dynamic"

function issueSession(email: string, role: string, restaurantId: string, outletId: string, tenant?: TenantAccount) {
  const session = { email, role, posRole: toPosRole(role), restaurantId, outletId }
  return attachSessionCookie(NextResponse.json({ success: true, ...session, tenant }), session)
}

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
    const mode = body.mode === "signup" ? "signup" : "signin"
    const providedName = body.restaurantName ? String(body.restaurantName).trim() : ""

    if (!email) {
      return NextResponse.json({ error: "Email is required" }, { status: 400 })
    }

    const { data, error } = await createClient(cookies()).auth.getUser()
    const user = data.user
    if (error || !user?.email_confirmed_at || user.email?.toLowerCase() !== email) {
      return NextResponse.json({ error: "A verified sign-in is required." }, { status: 401 })
    }

    const assignedRole = user.app_metadata?.role
    const assignedTenant = user.app_metadata?.restaurant_id
    if (assignedRole === "super-admin") {
      return issueSession(email, assignedRole, "demo-restaurant-1", "demo-outlet-1")
    }
    if (assignedRole && !ROLES.includes(assignedRole)) {
      return NextResponse.json({ error: "Unrecognized account role." }, { status: 403 })
    }
    const tenants = readStore<TenantAccount[]>("tenants.json", [])
    const existing = assignedTenant
      ? tenants.find((tenant) => tenant.id === assignedTenant)
      : tenants.find((tenant) => (tenant.ownerEmail ?? tenant.email)?.trim().toLowerCase() === email)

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
      const owner = (existing.ownerEmail ?? existing.email)?.trim().toLowerCase() === email
      if (!owner && !assignedRole) {
        return NextResponse.json({ error: "No role assigned for this restaurant." }, { status: 403 })
      }
      return issueSession(email, assignedRole || "restaurant-admin", existing.id, `out_${existing.id}`, existing)
    }

    if (!assignedTenant && !assignedRole && mode === "signin" && !demoAccountRoles.has(email)) {
      const matches = tenants.flatMap((tenant) => {
        const team = readStore<TeamMember[]>(tenantFile("team.json", tenant.id), [])
        return team.filter((member) =>
          member.email?.trim().toLowerCase() === email && isPosRole(member.role) &&
          !MASTER_TEAM_MEMBERS.some((sample) => sample.email.toLowerCase() === email)
        ).map((member) => ({ tenant, role: member.role }))
      })
      if (matches.length > 1) {
        return NextResponse.json({ error: "Multiple staff assignments. Ask your administrator to assign a restaurant." }, { status: 403 })
      }
      if (matches.length === 1) {
        const { tenant, role } = matches[0]
        if (tenant.status === "Suspended") {
          return NextResponse.json({ error: "Your restaurant is suspended.", suspended: true }, { status: 403 })
        }
        return issueSession(email, role, tenant.id, `out_${tenant.id}`)
      }
    }

    const demoRole = demoAccountRoles.get(email)
    if ((!assignedTenant && demoRole) || (assignedTenant === "demo-restaurant-1" && assignedRole)) {
      return issueSession(email, assignedRole || demoRole!, "demo-restaurant-1", "demo-outlet-1")
    }
    if (assignedTenant || assignedRole || (mode === "signin" && !user.user_metadata?.restaurant_name)) {
      return NextResponse.json(
        {
          error: "No restaurant assignment found. Ask your administrator to add your verified email to the team, or register your restaurant.",
          notFound: true,
        },
        { status: 404 }
      )
    }

    // Create a brand-new isolated tenant for this user (on signup, or first signin of an existing Supabase user)
    const plan = body.plan || user.user_metadata?.requested_plan
    const requestedPlan: PlanTier = ["Starter", "Pro", "Enterprise"].includes(plan) ? plan : "Starter"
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

    const newTenantId = `ten_${crypto.randomUUID()}`
    const restaurantName = deriveRestaurantName(email, providedName || user.user_metadata?.restaurant_name)
    const ownerName = (email.split("@")[0] || "Owner")
      .replace(/[._-]+/g, " ")
      .replace(/\b\w/g, (c) => c.toUpperCase())

    const now = new Date()
    const initialStatus = "Pending Review"
    const newTenant: TenantAccount = {
      id: newTenantId,
      name: restaurantName,
      ownerName,
      ownerEmail: email,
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
    seedTenantData(newTenantId, { restaurantName, email })

    // Record in Super Admin audit log
    const logs = readStore<AuditLogEntry[]>("audit-logs.json", [])
    const entry: AuditLogEntry = {
      id: `aud_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      actor: "Self-Serve Signup",
      action: "New Signup (Pending Review)",
      target: `${restaurantName} (${email})`,
      category: "tenant",
      timestamp: now.toISOString(),
    }
    writeStore("audit-logs.json", [entry, ...logs].slice(0, 200))

    return issueSession(email, "restaurant-admin", newTenantId, `out_${newTenantId}`, newTenant)
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to resolve tenant" },
      { status: 500 }
    )
  }
}
