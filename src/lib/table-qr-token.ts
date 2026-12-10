import { createHmac, timingSafeEqual } from "node:crypto"
import { readStore, tenantFile } from "@/lib/serverless-store"

export interface TableQrScope {
  restaurantId: string
  outletId: string
  tableId: string
}

interface StoredTable {
  id: number
  name: string
  status: string
  outlet_id?: string
  outletId?: string
  sentBill?: {
    sentAt: string
    subtotal: number
    tax: number
    discount: number
    grandTotal: number
    hasUnpaid: boolean
  }
}

// Existing restaurant files contain the primary outlet's rows without an outlet ID.
export function primaryOutletId(restaurantId: string) {
  return restaurantId === "demo-restaurant-1" ? "demo-outlet-1" : `out_${restaurantId}`
}

export function getQrTables(restaurantId: string, outletId: string) {
  const tables = readStore<StoredTable[]>(tenantFile("tables.json", restaurantId), [])
  return tables.filter(table =>
    (table.outletId ?? table.outlet_id ?? primaryOutletId(restaurantId)) === outletId
  )
}

function signature(encoded: string) {
  const secret = process.env.TABLE_QR_SECRET || process.env.SESSION_SECRET ||
    process.env.AUTH_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!secret) throw new Error("Configure a private signing secret for table QR codes")
  return createHmac("sha256", secret).update(`restro-table-qr-v1:${encoded}`).digest("base64url")
}

export function signTableQrToken({ restaurantId, outletId, tableId }: TableQrScope) {
  const encoded = Buffer.from(JSON.stringify([restaurantId, outletId, tableId])).toString("base64url")
  return `tq1.${encoded}.${signature(encoded)}`
}

export async function verifyTableQrToken(token: unknown): Promise<TableQrScope | null> {
  if (typeof token !== "string" || token.length > 2048) return null
  const match = /^tq1\.([\w-]+)\.([\w-]{43})$/.exec(token)
  if (!match) return null
  const [, encoded, mac] = match
  try {
    if (!timingSafeEqual(Buffer.from(signature(encoded)), Buffer.from(mac))) return null
    const fields: unknown = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"))
    if (!Array.isArray(fields) || fields.length !== 3 ||
        !fields.every(field => typeof field === "string" && /^[\w-]{1,160}$/.test(field))) return null
    const [restaurantId, outletId, tableId] = fields
    if (!getQrTables(restaurantId, outletId).some(table => String(table.id) === tableId)) return null
    return { restaurantId, outletId, tableId }
  } catch {
    return null
  }
}
