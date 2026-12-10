import { NextResponse } from "next/server"
import { requireRole } from "@/lib/server-auth"
import { getQrTables, signTableQrToken } from "@/lib/table-qr-token"

export const dynamic = "force-dynamic"

export async function POST(request: Request) {
  const auth = await requireRole(["restaurant-admin", "super-admin"])
  if (auth.error) return auth.error
  const body = await request.json().catch(() => null)
  const ids: unknown = body?.tableIds
  if (!Array.isArray(ids) || !ids.length || ids.length > 500 ||
      !ids.every(id => typeof id === "string" && /^\d+$/.test(id))) {
    return NextResponse.json({ error: "Select valid tables to print." }, { status: 400 })
  }
  const { restaurantId, outletId } = auth.session
  const tables = new Set(getQrTables(restaurantId, outletId).map(t => String(t.id)))
  if (!ids.every(id => tables.has(id))) {
    return NextResponse.json({ error: "A selected table is unavailable. Refresh the floor plan." }, { status: 404 })
  }
  const tokens = Object.fromEntries(ids.map(tableId => [
    tableId, signTableQrToken({ restaurantId, outletId, tableId }),
  ]))
  return NextResponse.json({ tokens }, { headers: { "Cache-Control": "private, no-store" } })
}
