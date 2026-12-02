import { NextResponse } from "next/server"
import { readStore, writeStore, getRequestRestaurantId } from "@/lib/serverless-store"
import { requireAuth } from "@/lib/server-auth"
import type { TenantAccount, AuditLogEntry, PlanTier, PlatformSettings } from "@/app/api/super-admin/route"
import type { DemoBookingRequest } from "@/app/api/contact/route"

export const dynamic = "force-dynamic"

export async function GET() {
  const auth = await requireAuth()
  if (auth.error) return auth.error

  const rid = auth.session.restaurantId || getRequestRestaurantId()
  const tenants = readStore<TenantAccount[]>("tenants.json", [])
  const targetId = rid === "demo-restaurant-1" ? "ten_nodedr_1" : rid
  const tenant = tenants.find((t) => t.id === targetId)
  const platformSettings = readStore<PlatformSettings>("platform-settings.json", {
    platformName: "Restro POS",
    supportEmail: "demo@restropos.in",
    supportPhone: "+91 98200 11223",
    defaultTrialDays: 14,
    maintenanceMode: false,
    allowDemoBookings: true,
    planPrices: { Starter: 3999, Pro: 7999, Enterprise: 14999 },
    updatedAt: "",
  })

  const requests = readStore<any[]>("demo-requests.json", [])
  let pendingUpgradePlan: PlanTier | null = null
  const rankMap: Record<PlanTier, number> = { Starter: 1, Pro: 2, Enterprise: 3 }
  for (const r of requests) {
    if (!r || r.status === "completed") continue
    const isUpgrade =
      String(r.id || "").startsWith("upg_") ||
      Boolean(r.requestedPlan) ||
      String(r.restaurantType || "").startsWith("Plan Upgrade")
    if (!isUpgrade) continue
    const matches =
      r.tenantId === targetId ||
      (tenant?.email && r.email?.toLowerCase() === tenant.email.toLowerCase()) ||
      (tenant?.name && r.restaurantName?.toLowerCase() === tenant.name.toLowerCase())
    if (!matches) continue
    const reqPlan: PlanTier =
      r.requestedPlan ||
      (String(r.restaurantType || "").includes("Enterprise") ? "Enterprise" : "Pro")
    if (!pendingUpgradePlan || rankMap[reqPlan] > rankMap[pendingUpgradePlan]) {
      pendingUpgradePlan = reqPlan
    }
  }

  return NextResponse.json({
    success: true,
    restaurantId: rid,
    plan: (tenant?.plan || (rid === "demo-restaurant-1" ? "Enterprise" : "Starter")) as PlanTier,
    status: tenant?.status || "Active",
    tenantName: tenant?.name || "Restaurant",
    trialEndsAt: tenant?.trialEndsAt || null,
    planPrices: platformSettings.planPrices,
    pendingUpgradePlan,
  })
}

export async function POST(request: Request) {
  const auth = await requireAuth()
  if (auth.error) return auth.error

  try {
    const body = await request.json()
    const requestedPlan: PlanTier = ["Pro", "Enterprise"].includes(body.requestedPlan)
      ? body.requestedPlan
      : "Pro"

    const rid = getRequestRestaurantId()
    const tenants = readStore<TenantAccount[]>("tenants.json", [])
    const targetId = rid === "demo-restaurant-1" ? "ten_nodedr_1" : rid
    const tenant = tenants.find((t) => t.id === targetId)

    const now = new Date().toISOString()

    // Log upgrade request for Super Admin visibility
    const logs = readStore<AuditLogEntry[]>("audit-logs.json", [])
    const entry: AuditLogEntry = {
      id: `aud_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      actor: tenant?.ownerName || tenant?.email || "Tenant Admin",
      action: `Requested Upgrade to ${requestedPlan}`,
      target: `${tenant?.name || rid} (Current: ${tenant?.plan || "Starter"})`,
      category: "subscription",
      timestamp: now,
    }
    writeStore("audit-logs.json", [entry, ...logs].slice(0, 200))

    // Also add to demo/upgrade requests queue so Super Admin sees it in Leads
    const requests = readStore<DemoBookingRequest[]>("demo-requests.json", [])
    const upgradeLead: DemoBookingRequest & { tenantId?: string; requestedPlan?: PlanTier } = {
      id: `upg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: tenant?.ownerName || "Restaurant Owner",
      restaurantName: tenant?.name || "Restaurant",
      phone: tenant?.phone || "Not provided",
      email: tenant?.email || "",
      restaurantType: `Plan Upgrade -> ${requestedPlan}`,
      preferredSlot: "Immediate Upgrade",
      notes: `Requested upgrade from ${tenant?.plan || "Starter"} to ${requestedPlan}`,
      createdAt: now,
      status: "new",
      tenantId: tenant?.id || targetId,
      requestedPlan,
    }
    writeStore("demo-requests.json", [upgradeLead, ...requests])

    return NextResponse.json({
      success: true,
      message: `Upgrade request to ${requestedPlan} sent to platform team!`,
    })
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to submit upgrade request" },
      { status: 500 }
    )
  }
}
