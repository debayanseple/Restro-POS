export type SubscriptionPlanTier = "Starter" | "Pro" | "Enterprise"

export const STARTER_ALLOWED_TABS = new Set<string>([
  "dashboard",
  "pos",
  "orders",
  "tables",
  "menu",
  "kds",
  "settings",
])

export const PRO_ALLOWED_TABS = new Set<string>([
  ...Array.from(STARTER_ALLOWED_TABS),
  "reservations",
  "customers",
  "inventory",
  "my-deliveries",
  "team",
  "accounting",
  "reports",
  "marketing",
  "operations",
  "attendance",
])

export const TAB_REQUIRED_PLAN: Record<string, SubscriptionPlanTier> = {
  dashboard: "Starter",
  pos: "Starter",
  orders: "Starter",
  tables: "Starter",
  menu: "Starter",
  kds: "Starter",
  settings: "Starter",
  reservations: "Pro",
  customers: "Pro",
  inventory: "Pro",
  "my-deliveries": "Pro",
  team: "Pro",
  accounting: "Pro",
  reports: "Pro",
  marketing: "Pro",
  operations: "Pro",
  attendance: "Pro",
}

export const TAB_DISPLAY_NAMES: Record<string, string> = {
  reservations: "Reservations & Waitlist",
  customers: "Customer CRM & Loyalty",
  inventory: "Live Inventory & Stock Alerts",
  "my-deliveries": "Delivery & Dispatch",
  team: "Team & Staff Roles",
  accounting: "Accounting & Expenses",
  reports: "Detailed GST & Sales Reports",
  marketing: "Marketing & Campaigns",
  operations: "Kitchen & Floor Operations",
  attendance: "Staff Attendance & Shifts",
}

export function canAccessTab(
  plan: SubscriptionPlanTier | string | undefined,
  tabId: string
): boolean {
  const normalized = (plan || "Starter") as SubscriptionPlanTier
  if (normalized === "Enterprise") return true
  if (normalized === "Pro") return PRO_ALLOWED_TABS.has(tabId)
  return STARTER_ALLOWED_TABS.has(tabId)
}

export function getRequiredPlanForTab(tabId: string): SubscriptionPlanTier {
  return TAB_REQUIRED_PLAN[tabId] || "Pro"
}
