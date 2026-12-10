import { createHmac, timingSafeEqual } from "node:crypto"
import type { Scope } from "@/lib/order-checkout"

type Receipt = Scope & { orderId: string }

function signature(payload: string) {
  const secret = process.env.SESSION_SECRET || process.env.AUTH_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!secret) throw new Error("A private signing secret is required.")
  return createHmac("sha256", secret).update("restro-order-receipt-v1:").update(payload).digest()
}

export function issueOrderReceipt({ restaurantId, outletId, orderId }: Receipt) {
  const payload = Buffer.from(JSON.stringify({ restaurantId, outletId, orderId })).toString("base64url")
  return `${payload}.${signature(payload).toString("base64url")}`
}

export function readOrderReceipt(authorization: string): Receipt | null {
  const match = /^Bearer ([A-Za-z0-9_-]{1,2048})\.([A-Za-z0-9_-]{43})$/i.exec(authorization)
  if (!match) return null
  const [, payload, mac] = match
  const expected = signature(payload).toString("base64url")
  if (!timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) return null
  const receipt: Receipt = JSON.parse(Buffer.from(payload, "base64url").toString())
  return receipt.restaurantId && receipt.outletId && receipt.orderId ? receipt : null
}
