import { NextResponse } from "next/server"
import { readStore, writeStore, tenantFile, getRequestRestaurantId } from "@/lib/serverless-store"
import { requireRole } from "@/lib/server-auth"
import {
  buildTablesFromFloors,
  DEFAULT_RESTAURANT_SETTINGS,
  normalizeFloors,
  RestaurantSettings,
} from "@/lib/restaurant-settings"

export const dynamic = "force-dynamic"

function getSettings(): RestaurantSettings {
  const raw = readStore<RestaurantSettings>(tenantFile("settings.json"), DEFAULT_RESTAURANT_SETTINGS)
  const floors = normalizeFloors(raw.floors)
  return {
    ...DEFAULT_RESTAURANT_SETTINGS,
    ...raw,
    floors,
    totalFloors: floors.length,
    totalTables: floors.reduce((sum, f) => sum + f.tableCount, 0),
  }
}

function saveSettings(settings: RestaurantSettings) {
  const rid = getRequestRestaurantId()
  writeStore(tenantFile("settings.json", rid), settings)
  try {
    const tenants = readStore<any[]>("tenants.json", [])
    if (Array.isArray(tenants) && tenants.length > 0) {
      const targetId = rid === "demo-restaurant-1" ? "ten_nodedr_1" : rid
      let modified = false
      const updatedTenants = tenants.map((t) => {
        if (t?.id === targetId) {
          modified = true
          return {
            ...t,
            name: settings.restaurantName || t.name,
            ownerEmail: t.ownerEmail ?? t.email,
            email: settings.email || t.email,
            phone: settings.phone || t.phone,
            city: settings.cityState || t.city,
          }
        }
        return t
      })
      if (modified) {
        writeStore("tenants.json", updatedTenants)
      }
    }
  } catch {}
}

export async function GET() {
  const settings = getSettings()
  return NextResponse.json({ success: true, settings })
}

export async function PUT(request: Request) {
  const auth = await requireRole(["restaurant-admin", "super-admin"])
  if (auth.error) return auth.error

  try {
    const body = await request.json()
    if (body?.action === "reset") {
      const floors = normalizeFloors(DEFAULT_RESTAURANT_SETTINGS.floors)
      const resetValue: RestaurantSettings = {
        ...DEFAULT_RESTAURANT_SETTINGS,
        floors,
        totalFloors: floors.length,
        totalTables: floors.reduce((sum, f) => sum + f.tableCount, 0),
        updatedAt: new Date().toISOString(),
      }
      saveSettings(resetValue)
      const syncedTables = buildTablesFromFloors(floors, readStore<any[]>(tenantFile("tables.json"), []))
      writeStore(tenantFile("tables.json"), syncedTables)
      return NextResponse.json({ success: true, settings: resetValue, tables: syncedTables })
    }

    const current = getSettings()
    const incoming = body.settings || body
    const floors = normalizeFloors(incoming.floors ?? current.floors)
    const merged: RestaurantSettings = {
      ...current,
      ...incoming,
      floors,
      totalFloors: floors.length,
      totalTables: floors.reduce((sum, f) => sum + f.tableCount, 0),
      updatedAt: new Date().toISOString(),
    }
    saveSettings(merged)

    const existingTables = readStore<any[]>(tenantFile("tables.json"), [])
    const syncedTables = buildTablesFromFloors(floors, existingTables)
    writeStore(tenantFile("tables.json"), syncedTables)

    return NextResponse.json({ success: true, settings: merged, tables: syncedTables })
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || "Failed to save settings" }, { status: 500 })
  }
}

export async function PATCH(request: Request) {
  const auth = await requireRole(["restaurant-admin", "super-admin"])
  if (auth.error) return auth.error

  return PUT(request)
}
