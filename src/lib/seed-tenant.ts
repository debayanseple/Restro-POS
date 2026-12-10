import { readStore, writeStore, tenantFile } from "@/lib/serverless-store"
import { MASTER_MENU_CATALOG, MENU_IMAGE_MAP } from "@/lib/menu-catalog"
import { MASTER_INVENTORY_CATALOG, MASTER_STOCK_MOVEMENTS } from "@/lib/inventory-catalog"
import { MASTER_TEAM_MEMBERS } from "@/lib/team-catalog"
import {
  buildTablesFromFloors,
  DEFAULT_RESTAURANT_SETTINGS,
  normalizeFloors,
  RestaurantSettings,
} from "@/lib/restaurant-settings"

function isMissingOrEmpty(value: unknown): boolean {
  if (value === null || value === undefined) return true
  if (Array.isArray(value)) return value.length === 0
  return false
}

function seedIfEmpty<T>(restaurantId: string, filename: string, data: T): boolean {
  const target = tenantFile(filename, restaurantId)
  const existing = readStore<unknown>(target, null)
  if (isMissingOrEmpty(existing)) {
    writeStore(target, data)
    return true
  }
  return false
}

/**
 * Seeds starter catalog, inventory, team and tables for a tenant
 * whenever those store files are missing or empty. Safe to call repeatedly.
 */
export function seedTenantData(
  restaurantId: string,
  options?: { restaurantName?: string; email?: string }
): void {
  const rid = (restaurantId || "").trim()
  if (!rid || rid === "demo-restaurant-1") return

  const nowIso = new Date().toISOString()
  const settingsTarget = tenantFile("settings.json", rid)
  let settings = readStore<RestaurantSettings | null>(settingsTarget, null)

  if (!settings) {
    const name = options?.restaurantName?.trim() || DEFAULT_RESTAURANT_SETTINGS.restaurantName
    settings = {
      ...DEFAULT_RESTAURANT_SETTINGS,
      restaurantName: name,
      legalName: name,
      outletName: "Main Outlet",
      email: options?.email?.trim() || DEFAULT_RESTAURANT_SETTINGS.email,
      receiptFooterNote: `Thank you for dining at ${name}!`,
      updatedAt: nowIso,
    }
    writeStore(settingsTarget, settings)
  }

  const floors = normalizeFloors(settings.floors)
  seedIfEmpty(rid, "tables.json", buildTablesFromFloors(floors, []))

  const starterMenu = MASTER_MENU_CATALOG.map((item) => ({
    ...item,
    image:
      item.image ||
      MENU_IMAGE_MAP[item.id] ||
      MENU_IMAGE_MAP[item.name.toLowerCase()] ||
      undefined,
    isAvailable: item.isAvailable !== undefined ? item.isAvailable : true,
    station: item.station || (item.category === "drinks" ? "bar" : "kitchen"),
  }))
  seedIfEmpty(rid, "menu.json", starterMenu)

  seedIfEmpty(rid, "inventory.json", MASTER_INVENTORY_CATALOG)
  seedIfEmpty(rid, "inventory-movements.json", MASTER_STOCK_MOVEMENTS)
  seedIfEmpty(rid, "team.json", MASTER_TEAM_MEMBERS)

  seedIfEmpty(rid, "orders.json", [])
}
