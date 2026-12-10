import { randomUUID } from "node:crypto"
import type { MenuItem } from "@/lib/menu-catalog"
import { KDS_STAGES, ORDER_TYPES, PAYMENT_METHODS, PAYMENT_STATUSES, round2 } from "@/lib/order-utils"
import type { RestaurantSettings } from "@/lib/restaurant-settings"

export class OrderError extends Error {
  constructor(message: string, readonly status = 400) { super(message) }
}

export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new OrderError("Expected a JSON object.")
  return value as Record<string, unknown>
}

export function optionalText(value: unknown, limit: number) {
  if (value == null || value === "") return null
  if (typeof value !== "string" || value.length > limit) throw new OrderError("Invalid text field.")
  return value.trim() || null
}

export function choice<T extends string>(value: unknown, allowed: readonly T[], field: string): T {
  if (!allowed.includes(value as T)) throw new OrderError(`Invalid ${field}.`)
  return value as T
}

export type Scope = { restaurantId: string; outletId: string }
type CatalogScope = { restaurant_id?: string; outlet_id?: string }
export type CatalogItem = MenuItem & CatalogScope
export type DiningTable = CatalogScope & { id: number | string; name: string; status: string; isOpen?: boolean }

export function inScope(row: CatalogScope, scope: Scope) {
  return (row.restaurant_id == null || row.restaurant_id === scope.restaurantId)
    && (row.outlet_id == null || row.outlet_id === scope.outletId)
}

export function tableMatches(table: DiningTable, identifier: unknown) {
  if (typeof identifier !== "string" && typeof identifier !== "number") return false
  const key = String(identifier).trim().toLowerCase()
  const number = /^(?:table\s+)?0*(\d+)$/.exec(key)?.[1]
  return key === String(table.id).toLowerCase() || key === table.name.toLowerCase() || number === String(table.id)
}

export function orderType(value: unknown) {
  return choice(value ?? "dine-in", ORDER_TYPES, "order type")
}

export function checkoutItems(raw: unknown, catalog: CatalogItem[], orderId: string) {
  if (!Array.isArray(raw) || !raw.length || raw.length > 200) throw new OrderError("Cart must contain 1–200 lines.")
  return raw.map(line => {
    const item = object(line)
    const id = item.menu_item_id ?? item.menuItemId ?? item.id
    if (typeof id !== "string") throw new OrderError("Menu item ID is required.")
    const suffix = /__(half|full)$/i.exec(id)
    const baseId = suffix ? id.slice(0, suffix.index) : id
    const menu = catalog.find(row => row.id === baseId)
    if (!menu || menu.isAvailable === false) throw new OrderError("Menu item is unavailable.", 409)
    const fromName = typeof item.name === "string" && /\s*\((half|full)\)$/i.exec(item.name)
    const portions = [item.portion, suffix?.[1].toLowerCase(), fromName ? fromName[1].toLowerCase() : undefined]
      .filter(p => p !== undefined && p !== null)
    const portion = portions.length ? choice(portions[0], ["half", "full"] as const, "portion") : menu.hasPortionOptions ? "full" : null
    if (portions.some(p => p !== portion) || (portion && !menu.hasPortionOptions)) throw new OrderError("Unsupported or conflicting portion.")
    const price = portion === "half" ? menu.halfPrice : portion === "full" ? menu.fullPrice ?? menu.price : menu.price
    if (typeof price !== "number" || !Number.isFinite(price) || price < 0 || price > 1_000_000) {
      throw new OrderError("Menu item has no valid price.", 409)
    }
    const quantity = item.quantity
    if (typeof quantity !== "number" || !Number.isInteger(quantity) || quantity < 1 || quantity > 999) {
      throw new OrderError("Quantity must be an integer between 1 and 999.")
    }
    const name = portion ? `${menu.name} (${portion === "half" ? "Half" : "Full"})` : menu.name
    return {
      id: randomUUID(), order_id: orderId, menu_item_id: menu.id, portion, name, quantity,
      unit_price: round2(price), special_instructions: optionalText(item.special_instructions ?? item.specialInstructions, 300),
      station: menu.station ?? (menu.category === "drinks" ? "bar" : "kitchen"),
      status: KDS_STAGES[0], MenuItem: { name },
    }
  })
}

export function checkoutAmounts(items: ReturnType<typeof checkoutItems>, settings: RestaurantSettings, type: string) {
  const subtotal = round2(items.reduce((sum, item) => sum + item.quantity * item.unit_price, 0))
  function configured(value: number, max: number) {
    if (!Number.isFinite(value) || value < 0 || value > max) throw new OrderError("Invalid billing settings.", 409)
    return value
  }
  const rateAmount = (rate: number) => round2(subtotal * configured(rate, 100) / 100)
  const cgst = rateAmount(settings.cgstRate)
  const sgst = rateAmount(settings.sgstRate)
  const service = type === "dine-in" && settings.serviceChargeEnabled ? rateAmount(settings.serviceChargeRate) : 0
  const packing = type === "dine-in" ? 0 : round2(configured(settings.packagingFeeInr, 1_000_000))
  const gross = round2(subtotal + cgst + sgst + service + packing)
  const total = settings.roundOffBills ? Math.round(gross) : gross
  return {
    subtotal_amount: subtotal, cgst_amount: cgst, sgst_amount: sgst, tax_amount: round2(cgst + sgst),
    service_charge_amount: service, packaging_fee: packing, round_off_amount: round2(total - gross),
    discount_amount: 0, total_amount: total,
  }
}

export function checkoutPayment(input: Record<string, unknown>, id: string, total: number, at: string, defaultMethod = "MANUAL") {
  const method = choice(input.payment_method ?? input.paymentMethod ?? defaultMethod, PAYMENT_METHODS, "payment method")
  const requested = input.payment_status ?? input.paymentStatus
  const amount = input.amount_paid ?? input.amountPaid
  const paid = amount === undefined ? (requested === "PAID" ? total : 0) : amount
  if (typeof paid !== "number" || !Number.isFinite(paid) || paid < 0 || paid > total || round2(paid) !== paid) {
    throw new OrderError("Paid amount must be between zero and the order total.")
  }
  const balance = round2(total - paid)
  const status = requested === "REFUNDED" && paid === 0 ? "REFUNDED"
    : paid === 0 && requested !== "PAID" ? "UNPAID" : balance === 0 ? "PAID" : "PARTIAL"
  if (requested !== undefined && choice(requested, PAYMENT_STATUSES, "payment status") !== status) {
    throw new OrderError("Payment status does not match the paid amount.")
  }
  return {
    payment_status: status, payment_method: method, amount_paid: paid, balance_due: balance,
    Payment: paid > 0 ? [{
      id: randomUUID(), order_id: id, amount: paid, status, payment_method: method, recorded_at: at,
    }] : [],
  }
}
