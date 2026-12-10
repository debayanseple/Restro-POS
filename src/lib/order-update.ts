import { checkoutPayment, choice, optionalText, OrderError } from "@/lib/order-checkout"
import { isBarItem, KDS_STAGES, ORDER_STATUSES, type KdsStage } from "@/lib/order-utils"

type Station = "kitchen" | "bar"
type TicketItem = {
  id: string
  station?: Station
  name?: string
  MenuItem?: { name: string }
  status?: string
}

export interface StoredOrder {
  id: string
  order_number: string
  restaurant_id?: string
  outlet_id?: string
  total_amount: number
  payment_status: string
  payment_method: string
  status: string
  kds_stage?: string
  kitchen_stage?: string
  bar_stage?: string
  order_items?: TicketItem[]
  notes?: string
  updated_at: string
}

const stageStatuses = { new: "OPEN", preparing: "PREPARING", ready: "READY", completed: "CLOSED" } as const
const stations = ["kitchen", "bar"] as const

function stationOf(item: TicketItem): Station {
  return item.station ?? (isBarItem(item.name ?? item.MenuItem?.name ?? "") ? "bar" : "kitchen")
}

function aggregate(stages: string[]): KdsStage {
  if (stages.length && stages.every(stage => stage === "completed")) return "completed"
  if (stages.length && stages.every(stage => stage === "ready" || stage === "completed")) return "ready"
  return stages.some(stage => stage !== "new") ? "preparing" : "new"
}

export function updateOrder(original: StoredOrder, input: Record<string, unknown>, kitchenOnly: boolean) {
  const order = { ...original }
  const at = new Date().toISOString()
  const hasPayment = ["payment_status", "paymentStatus", "amount_paid", "amountPaid", "payment_method", "paymentMethod"].some(k => k in input)
  if (hasPayment) {
    if (kitchenOnly) throw new OrderError("Checkout access required.", 403)
    if ((input.payment_status ?? input.paymentStatus ?? input.amount_paid ?? input.amountPaid) == null) {
      throw new OrderError("Specify payment status or paid amount.")
    }
    const payment = checkoutPayment(input, order.id, order.total_amount, at, order.payment_method || "MANUAL")
    if (payment.payment_status === "REFUNDED" && !["PAID", "PARTIAL", "REFUNDED"].includes(order.payment_status)) {
      throw new OrderError("Only a collected payment can be refunded.", 409)
    }
    Object.assign(order, payment)
  }
  if ("notes" in input) order.notes = optionalText(input.notes, 2000)
  const station = input.station === undefined ? undefined : choice(input.station, stations, "station")
  const status = input.status === undefined ? undefined : choice(input.status, ORDER_STATUSES, "order status")
  const stage = input.kds_stage ?? input.stage
  const hasStages = [stage, input.kitchen_stage, input.bar_stage, input.item_id, input.item_status, station].some(value => value !== undefined)
  if (!hasStages && !status && !hasPayment && !("notes" in input)) throw new OrderError("No order update supplied.")
  if (original.status === "CANCELLED" && (hasStages || (status && status !== "CANCELLED"))) {
    throw new OrderError("Order is cancelled.", 409)
  }
  if (hasStages || (status && status !== "CANCELLED")) {
    const items = (order.order_items ?? []).map(item => ({ ...item }))
    const itemId = input.item_id
    if (input.item_status !== undefined && !itemId) throw new OrderError("Item ID is required.")
    if (station && stage === undefined && input[`${station}_stage`] === undefined && !itemId) {
      throw new OrderError("Station stage is required.")
    }
    const statusStage = KDS_STAGES.find(s => stageStatuses[s] === status)
    for (const target of stations) {
      const field = `${target}_stage` as const
      const explicit = input[field]
      if (station && station !== target && explicit !== undefined) throw new OrderError("Conflicting station.")
      const change = explicit ?? ((!station || station === target) && !itemId ? stage : undefined)
        ?? (!hasStages ? statusStage : undefined)
      if (change === undefined) continue
      const next = choice(change, KDS_STAGES, "station stage")
      order[field] = next
      for (const it of items) if (stationOf(it) === target) it.status = next
    }
    if (itemId !== undefined) {
      const item = items.find(it => it.id === itemId)
      if (!item || (station && stationOf(item) !== station)) throw new OrderError("Order item not found.", 404)
      item.status = choice(input.item_status ?? stage ?? "ready", KDS_STAGES, "item stage")
      const target = stationOf(item)
      order[`${target}_stage`] = aggregate(items.filter(it => stationOf(it) === target).map(it => it.status || "new"))
    }
    const active = stations.filter(target => items.some(it => stationOf(it) === target))
    const overall = aggregate(active.map(target => order[`${target}_stage`] ?? "new"))
    if (status && status !== "CANCELLED" && status !== stageStatuses[overall]) throw new OrderError("Conflicting order stages.")
    order.kds_stage = overall
    order.status = stageStatuses[overall]
    order.order_items = items
  }
  if (status === "CANCELLED") {
    if (kitchenOnly) throw new OrderError("Checkout access required.", 403)
    order.status = status
  }
  return { ...order, updated_at: at }
}
