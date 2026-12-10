import { NextResponse } from "next/server"
import { readStore, writeStore, tenantFile } from "@/lib/serverless-store"
import { requireRole } from "@/lib/server-auth"
import {
  buildTablesFromFloors,
  DEFAULT_RESTAURANT_SETTINGS,
  normalizeFloors,
  RestaurantSettings,
} from "@/lib/restaurant-settings"

export const dynamic = "force-dynamic"

const DEFAULT_TABLES = buildTablesFromFloors(DEFAULT_RESTAURANT_SETTINGS.floors, [])

function getConfiguredFloors(restaurantId: string) {
  const settings = readStore<RestaurantSettings>(tenantFile("settings.json", restaurantId), DEFAULT_RESTAURANT_SETTINGS)
  return normalizeFloors(settings?.floors)
}

function getTables(restaurantId: string, floors = getConfiguredFloors(restaurantId)): any[] {
  const expectedCount = floors.reduce((sum, f) => sum + f.tableCount, 0)
  const stored = readStore<any[]>(tenantFile("tables.json", restaurantId), DEFAULT_TABLES)
  const needsSync =
    !Array.isArray(stored) ||
    stored.length !== expectedCount ||
    stored.some((t) => !t?.floorName)

  if (needsSync) {
    const synced = buildTablesFromFloors(floors, Array.isArray(stored) ? stored : [])
    try {
      writeStore(tenantFile("tables.json", restaurantId), synced)
    } catch (err) {
      // A read can still be served from the freshly derived floor plan.
      console.warn("Could not persist synced tables:", err)
    }
    return synced
  }
  return stored
}

function matchesTable(table: { id: number; name: string }, value: unknown) {
  const label = String(value ?? "").trim().toLowerCase()
  const number = /^(?:table[\s-]*)?(\d+)$/.exec(label)
  return label === table.name.trim().toLowerCase() || (number !== null && Number(number[1]) === table.id)
}

const staffRoles = ["restaurant-admin", "pos-*", "super-admin"]

export async function GET() {
  const auth = await requireRole(staffRoles)
  if (auth.error) return auth.error
  const { restaurantId } = auth.session
  const floors = getConfiguredFloors(restaurantId)
  return NextResponse.json({ success: true, tables: getTables(restaurantId, floors), floors }, {
    headers: { "Cache-Control": "private, no-store" },
  })
}

export async function POST(request: Request) {
  const auth = await requireRole(staffRoles)
  if (auth.error) return auth.error
  const { restaurantId } = auth.session

  try {
    const { table_id, status, isOpen, action, sentBill } = await request.json()
    const tables = getTables(restaurantId)
    const table = tables.find((t) => matchesTable(t, table_id))
    if (!table) return NextResponse.json({ error: "Table not found." }, { status: 404 })

    const sendingBill = action === "send_bill"
    const clearing = !sendingBill && status === "available"
    if (!sendingBill && !["available", "occupied", "cleaning", "reserved", "out_of_service"].includes(status)) {
      return NextResponse.json({ error: "Invalid table status." }, { status: 400 })
    }
    if (clearing) {
      const orders = readStore<any[]>(tenantFile("orders.json", restaurantId), [])
      if (orders.some((o) => matchesTable(table, o.table_id) && o.status !== "CANCELLED" && o.payment_status !== "PAID")) {
        return NextResponse.json({ error: "Settle the outstanding orders before clearing this table." }, { status: 409 })
      }
    }

    const now = new Date().toISOString()
    const updated = sendingBill
      ? { ...table, sentBill: sentBill || null }
      : {
          ...table,
          status,
          isOpen: clearing ? false : typeof isOpen === "boolean" ? isOpen : table.isOpen,
          ...(clearing ? { clearedAt: now, sentBill: null } : {}),
        }
    const updatedTables = tables.map((t) => t.id === table.id ? updated : t)
    writeStore(tenantFile("tables.json", restaurantId), updatedTables)

    if (clearing || (sendingBill && sentBill)) {
      const file = tenantFile("service-requests.json", restaurantId)
      const requests = readStore<any[]>(file, [])
      const shouldResolve = (r: any) => Number(r.tableNumber) === table.id && r.status !== "resolved" && (clearing || r.type === "bill")
      if (requests.some(shouldResolve)) {
        writeStore(file, requests.map((r) => shouldResolve(r)
          ? { ...r, status: "resolved", clearedAt: now, clearedBy: clearing ? "Table Cleared" : "Bill Sent" }
          : r))
      }
    }
    return NextResponse.json({ success: true, tables: updatedTables })
  } catch {
    return NextResponse.json({ error: "Could not update the table." }, { status: 500 })
  }
}
