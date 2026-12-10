import { NextResponse } from "next/server"
import { MASTER_MENU_CATALOG, MENU_IMAGE_MAP, type MenuItem } from "@/lib/menu-catalog"
import { readStore, tenantFile } from "@/lib/serverless-store"
import { getQrSettings } from "@/lib/table-qr-menu"
import { getQrTables, verifyTableQrToken } from "@/lib/table-qr-token"

export const dynamic = "force-dynamic"

export async function GET(request: Request) {
  const token = /^Bearer ([^ ]+)$/i.exec(request.headers.get("authorization") || "")?.[1]
  const scope = await verifyTableQrToken(token)
  if (!scope) return NextResponse.json({ error: "Ask staff to reprint this table QR code." }, { status: 403 })
  const { restaurantId, outletId, tableId } = scope
  const table = getQrTables(restaurantId, outletId).find(t => String(t.id) === tableId)
  if (!table) return NextResponse.json({ error: "Table unavailable." }, { status: 404 })

  const catalog = readStore<MenuItem[]>(tenantFile("menu.json", restaurantId),
    restaurantId === "demo-restaurant-1" ? MASTER_MENU_CATALOG : [])
  const items = catalog.map(({ id, name, price, halfPrice, fullPrice, hasPortionOptions, image,
    prepTime, calories, ingredients, category, icon, tag, description, isVeg, isAvailable, station }) => ({
    id, name, price, halfPrice, fullPrice, hasPortionOptions,
    image: image || MENU_IMAGE_MAP[id] || MENU_IMAGE_MAP[name.toLowerCase()],
    prepTime, calories, ingredients, category, icon, tag, description, isVeg, isAvailable, station,
  }))
  // Table stands are shared between guests. Never serialize the stored bill's orders.
  const bill = table.status !== "available" && table.sentBill
  const sentBill = bill ? {
    tableName: table.name, sentAt: bill.sentAt, subtotal: Number(bill.subtotal), tax: Number(bill.tax),
    discount: Number(bill.discount), grandTotal: Number(bill.grandTotal), hasUnpaid: bill.hasUnpaid === true,
  } : null
  return NextResponse.json({
    items, settings: getQrSettings(restaurantId), table: { id: tableId, name: table.name, status: table.status, sentBill },
  }, { headers: { "Cache-Control": "private, no-store" } })
}
