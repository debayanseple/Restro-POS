import { NextResponse } from "next/server"
import { supabase } from "@/lib/supabase"
import { readStore, writeStore, tenantFile, getRequestRestaurantId } from "@/lib/serverless-store"
import { MASTER_MENU_CATALOG } from "@/lib/menu-catalog"
import { getVerifiedSession, requireRole } from "@/lib/server-auth"
import { issueOrderReceipt, readOrderReceipt } from "@/lib/order-receipt"
import { getQrTables, verifyTableQrToken } from "@/lib/table-qr-token"
import { DEFAULT_RESTAURANT_SETTINGS, type RestaurantSettings } from "@/lib/restaurant-settings"
import { ORDER_TYPES, PAYMENT_METHODS, PAYMENT_STATUSES, generateOrderNumber, round2 } from "@/lib/order-utils"

export const dynamic = "force-dynamic"

function resolveCatalogItemPrice(
  item: any,
  catalog: any[]
): number {
  const rawName = String(item?.MenuItem?.name || item?.name || item?.title || "").trim()
  const isHalf = /\(half\)$/i.test(rawName)
  const isFull = /\(full\)$/i.test(rawName)
  const baseName = rawName.replace(/\s*\((half|full)\)$/i, "").toLowerCase().trim()
  const rawId = String(item?.menu_item_id || item?.menuItemId || item?.id || "").replace(/__(half|full)$/i, "")

  const found = catalog.find(
    (m: any) => (rawId && m.id === rawId) || (baseName && String(m.name || "").toLowerCase().trim() === baseName)
  )
  if (found) {
    if (isHalf && found.halfPrice) return Number(found.halfPrice)
    if (isFull && found.fullPrice) return Number(found.fullPrice)
    if (Number(found.price) > 0) return Number(found.price)
  }

  const rawPrice = Number(item?.unit_price ?? item?.unitPrice ?? item?.price ?? 0)
  return rawPrice > 0 ? rawPrice : 0
}

function findCatalogItem(item: any, catalog: any[]) {
  const rawId = String(item?.baseItemId || item?.menu_item_id || item?.menuItemId || item?.id || "")
    .replace(/__(half|full)$/i, "")
  if (rawId) {
    const byId = catalog.find((m: any) => String(m?.id) === rawId)
    if (byId) return byId
  }
  const baseName = String(item?.MenuItem?.name || item?.name || item?.title || "")
    .replace(/\s*\((half|full)\)$/i, "")
    .toLowerCase()
    .trim()
  return baseName
    ? catalog.find((m: any) => String(m?.name || "").toLowerCase().trim() === baseName) || null
    : null
}

// Strictly resolve an item against the live catalog. Unlike the history helper,
// this never falls back to a price supplied by the caller.
function authoritativeLine(item: any, catalog: any[]) {
  const menu = findCatalogItem(item, catalog)
  if (!menu || menu.isAvailable === false) return null
  const rawId = String(item?.menu_item_id || item?.menuItemId || item?.id || "")
  const rawName = String(item?.MenuItem?.name || item?.name || item?.title || "").trim()
  const requestedPortion = String(item?.portion || "").toLowerCase()
  const isHalf =
    /\(half\)$/i.test(rawName) || /__half$/i.test(rawId) || requestedPortion === "half"
  const isFull =
    /\(full\)$/i.test(rawName) || /__full$/i.test(rawId) || requestedPortion === "full"
  if (isHalf && isFull) return null
  if ((isHalf || isFull) && !menu.hasPortionOptions) return null
  let price: number | undefined
  if (isHalf) price = menu.halfPrice
  else if (isFull) price = menu.fullPrice ?? menu.price
  else price = menu.price
  const quantity = Number(item?.quantity)
  if (
    typeof price !== "number" ||
    !Number.isFinite(price) ||
    price < 0 ||
    price > 1_000_000 ||
    !Number.isInteger(quantity) ||
    quantity < 1 ||
    quantity > 999
  ) {
    return null
  }
  return {
    menu,
    quantity,
    unitPrice: round2(price),
    name: isHalf ? `${menu.name} (Half)` : isFull ? `${menu.name} (Full)` : menu.name,
  }
}

function rate(value: unknown) {
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : 0
}

function loadSavedOrders(restaurantId?: string | null): any[] {
  return readStore<any[]>(tenantFile("orders.json", restaurantId), [])
}

function saveOrdersToDisk(orders: any[], restaurantId?: string | null) {
  writeStore(tenantFile("orders.json", restaurantId), orders)
}

function isBarItem(name: string): boolean {
  const lower = (name || "").toLowerCase()
  return (
    lower.includes("beer") ||
    lower.includes("wine") ||
    lower.includes("fizz") ||
    lower.includes("cocktail") ||
    lower.includes("macchiato") ||
    lower.includes("coffee") ||
    lower.includes("drink") ||
    lower.includes("juice") ||
    lower.includes("beverage") ||
    lower.includes("tea") ||
    lower.includes("smoothie") ||
    lower.includes("soda") ||
    lower.includes("water") ||
    lower.includes("latte") ||
    lower.includes("espresso")
  )
}

function markTableOccupied(tableIdentifier: string | null, restaurantId?: string | null) {
  if (!tableIdentifier) return
  try {
    let tables = readStore<any[]>(tenantFile("tables.json", restaurantId), [])
    if (Array.isArray(tables) && tables.length > 0) {
      const clean = String(tableIdentifier).toLowerCase().trim()
      tables = tables.map((t: any) => {
        const match1 = t.name && t.name.toLowerCase().trim() === clean
        const match2 = `table ${t.id}` === clean
        const match3 = `table 0${t.id}` === clean
        const match4 = String(t.id) === clean
        if (match1 || match2 || match3 || match4) {
          return { ...t, status: "occupied", isOpen: true }
        }
        return t
      })
      writeStore(tenantFile("tables.json", restaurantId), tables)
    }
  } catch (err) {
    console.warn("Could not mark table occupied:", err)
  }
}

// Persistent runtime cache for orders
let cachedOrders: any[] = []

export async function POST(request: Request) {
  try {
    const body = await request.json()
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "Expected a JSON object." }, { status: 400 })
    }

    // Defensive check: If this is an isolated demo order, simulate success without touching live database, orders.json, or occupying real tables
    const isDemoOrder =
      body.isDemo === true ||
      body.mode === "demo" ||
      body.source === "DEMO_QR" ||
      body.source === "DEMO_QR_MENU" ||
      String(body.table_id || "").toLowerCase().includes("demo") ||
      String(body.tableId || "").toLowerCase().includes("demo")

    if (isDemoOrder) {
      const generatedOrderNumber =
        body.order_number ||
        body.orderNumber ||
        `DEMO-${Math.floor(1000 + Math.random() * 9000)}`
      return NextResponse.json({
        id: `demo_${Date.now()}`,
        order_number: generatedOrderNumber,
        isDemo: true,
        message: "Demo order simulated in sandbox. Not dispatched to live kitchen.",
        status: "OPEN",
        kitchen_stage: "new",
        bar_stage: "new",
        total_amount: Number(body.total_amount ?? 0),
        table_id: body.table_id || "Demo Table 01",
        items: body.items || [],
      })
    }

    // Tenant selection comes only from a trusted source: a verified staff
    // session or a signed table QR token. Caller-supplied IDs are ignored.
    const session = await getVerifiedSession()
    const qrToken = body.qr_token ?? body.qrToken ?? body.table_token ?? body.tableToken
    const qrScope = qrToken ? await verifyTableQrToken(qrToken) : null
    if (qrToken && !qrScope) {
      return NextResponse.json({ error: "Ask staff to reprint this table QR code." }, { status: 403 })
    }
    if (!session && !qrScope) {
      return NextResponse.json({ error: "A verified staff session or table QR code is required." }, { status: 401 })
    }

    const restaurant_id = session?.restaurantId || qrScope?.restaurantId || "demo-restaurant-1"
    const outlet_id = session?.outletId || qrScope?.outletId || null
    const user_id = session?.email || (qrScope ? "customer_qr" : "user-default")
    const requestedType = body.order_type ?? body.orderType ?? "dine-in"
    const order_type = (ORDER_TYPES as readonly string[]).includes(requestedType) ? requestedType : "dine-in"

    let table_id: string | null = null
    if (qrScope && outlet_id) {
      const qrTable = getQrTables(restaurant_id, outlet_id).find((t) => String(t.id) === qrScope.tableId)
      table_id = qrTable?.name || `Table ${qrScope.tableId}`
    } else {
      const requestedTable = body.table_id ?? body.tableId
      table_id = requestedTable ? String(requestedTable).slice(0, 80) : null
    }

    const source = session
      ? (typeof body.source === "string" ? body.source.slice(0, 40) : "pos")
      : qrScope ? "QR_MENU" : "demo"
    const customer_name = String(body.customer_name ?? body.customerName ?? "").trim().slice(0, 120) || null
    const customer_phone = String(body.customer_phone ?? body.customerPhone ?? "").trim().slice(0, 24) || null
    const notes = body.notes == null ? null : String(body.notes).slice(0, 2000)

    // Validate that items exist
    const items = body.items
    if (!Array.isArray(items) || items.length === 0 || items.length > 200) {
      return NextResponse.json(
        { error: "Cart must contain 1–200 lines." },
        { status: 400 }
      )
    }

    // The live catalog is the only source of item prices.
    const liveCatalog = readStore<any[]>(
      tenantFile("menu.json", restaurant_id),
      restaurant_id === "demo-restaurant-1" ? MASTER_MENU_CATALOG : []
    )
    if (!liveCatalog.length) {
      return NextResponse.json({ error: "The menu is unavailable. Please ask staff for help." }, { status: 409 })
    }

    const lines: Array<{ item: any; menu: any; quantity: number; unitPrice: number; name: string }> = []
    for (const item of items) {
      const line = authoritativeLine(item, liveCatalog)
      if (!line) {
        const label = String(item?.name || item?.title || item?.menu_item_id || item?.id || "An item")
        return NextResponse.json(
          { error: `"${label.slice(0, 120)}" is unavailable or has an invalid price or quantity.` },
          { status: 409 }
        )
      }
      lines.push({ item, ...line })
    }

    const itemsSubtotal = round2(lines.reduce((sum, line) => sum + line.quantity * line.unitPrice, 0))

    // Tax and discount are computed here, never copied from the request.
    const settings = {
      ...DEFAULT_RESTAURANT_SETTINGS,
      ...readStore<Partial<RestaurantSettings>>(tenantFile("settings.json", restaurant_id), {}),
    }
    const tax_amount = round2(
      round2(itemsSubtotal * rate(settings.cgstRate) / 100) +
      round2(itemsSubtotal * rate(settings.sgstRate) / 100)
    )
    const requestedDiscount = Number(body.discount_amount ?? body.discountAmount ?? 0)
    const discount_amount = session && Number.isFinite(requestedDiscount)
      ? Math.min(Math.max(round2(requestedDiscount), 0), itemsSubtotal)
      : 0
    const total_amount = round2(itemsSubtotal + tax_amount - discount_amount)

    const generatedOrderNumber = generateOrderNumber()
    const orderId = `ord_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`
    const at = new Date().toISOString()

    // Payment can only be recorded by an authenticated staff session. A
    // customer checkout is always an unpaid order.
    let payment_status = "UNPAID"
    let payment_method = "MANUAL"
    let payment: Record<string, unknown> | null = null
    if (session) {
      const requestedStatus = body.payment_status ?? body.paymentStatus
      const requestedMethod = String(body.payment_method ?? body.paymentMethod ?? "MANUAL").toUpperCase()
      const method = (PAYMENT_METHODS as readonly string[]).includes(requestedMethod) ? requestedMethod : "MANUAL"
      const requestedAmount = body.amount_paid ?? body.amountPaid
      if (requestedStatus !== undefined || requestedAmount !== undefined) {
        const paid = requestedAmount === undefined
          ? (requestedStatus === "PAID" ? total_amount : 0)
          : Number(requestedAmount)
        if (!Number.isFinite(paid) || paid < 0 || paid > total_amount || round2(paid) !== paid) {
          return NextResponse.json({ error: "Paid amount must be between zero and the order total." }, { status: 400 })
        }
        const balance = round2(total_amount - paid)
        const derived = requestedStatus === "REFUNDED" && paid === 0
          ? "REFUNDED"
          : paid === 0 && requestedStatus !== "PAID"
            ? "UNPAID"
            : balance === 0 ? "PAID" : "PARTIAL"
        if (requestedStatus !== undefined) {
          const normalized = String(requestedStatus).toUpperCase()
          if (!(PAYMENT_STATUSES as readonly string[]).includes(normalized) || normalized !== derived) {
            return NextResponse.json({ error: "Payment status does not match the paid amount." }, { status: 400 })
          }
        }
        payment_status = derived
        payment_method = method
        if (paid > 0) {
          payment = {
            id: `pay_${Date.now()}`,
            order_id: orderId,
            amount: paid,
            status: derived,
            payment_method: method,
            recorded_at: at,
          }
        }
      }
    }

    // Format order items with station categorization
    const formattedItems = lines.map((line, idx) => ({
      id: `it_${Date.now()}_${idx}`,
      order_id: orderId,
      menu_item_id: line.menu.id,
      quantity: line.quantity,
      unit_price: line.unitPrice,
      special_instructions: (() => {
        const text = line.item?.specialInstructions ?? line.item?.special_instructions
        return text == null ? null : String(text).slice(0, 300)
      })(),
      name: line.name,
      station: line.menu.station || (line.menu.category === "drinks" ? "bar" : "kitchen"),
      status: "new",
      MenuItem: {
        name: line.name,
      },
    }))

    // Construct the full order object with separate KDS stages for kitchen and bar
    const newOrder = {
      id: orderId,
      restaurant_id,
      outlet_id,
      user_id,
      status: "OPEN",
      kds_stage: "new",
      kitchen_stage: "new",
      bar_stage: "new",
      order_type,
      table_id: table_id
        ? String(table_id).startsWith("Table")
          ? String(table_id)
          : `Table ${table_id}`
        : order_type === "takeaway"
        ? "Takeaway"
        : order_type === "delivery"
        ? "Delivery"
        : "Counter",
      total_amount,
      tax_amount,
      discount_amount,
      payment_status,
      payment_method,
      source,
      order_number: generatedOrderNumber,
      customer_name,
      customer_phone,
      notes,
      created_at: at,
      updated_at: at,
      order_items: formattedItems,
      Payment: payment ? [payment] : [],
    }

    // 1. Try persisting to Supabase if tables exist. The order, its lines and
    // its payment are one unit: any failed child insert rolls the order back so
    // the kitchen can never receive an incomplete database order.
    try {
      const dbOrderType =
        order_type === "takeaway" ? "TAKEAWAY" : order_type === "delivery" ? "DELIVERY" : "DINE_IN"
      const dbPaymentMethod = ["CASH", "CARD", "UPI", "MANUAL"].includes(payment_method)
        ? payment_method
        : "MANUAL"
      const { error: orderError } = await supabase
        .from("Order")
        .insert({
          id: orderId,
          restaurant_id,
          outlet_id,
          user_id,
          status: "OPEN",
          order_type: dbOrderType,
          table_id: newOrder.table_id,
          total_amount,
          tax_amount,
          discount_amount,
          payment_status,
          payment_method: dbPaymentMethod,
          source,
          order_number: generatedOrderNumber,
          notes,
          created_at: at,
          updated_at: at,
        })
      if (orderError) throw orderError

      const dbItems = formattedItems.map((item) => ({
        order_id: orderId,
        menu_item_id: item.menu_item_id,
        quantity: item.quantity,
        unit_price: item.unit_price,
        special_instructions: item.special_instructions,
      }))
      const { error: itemsError } = await supabase.from("OrderItem").insert(dbItems)
      if (itemsError) {
        await supabase.from("Order").delete().eq("id", orderId)
        throw itemsError
      }

      if (payment) {
        const { error: paymentError } = await supabase.from("Payment").insert({
          order_id: orderId,
          restaurant_id,
          amount: payment.amount,
          status: payment.status,
          payment_method: dbPaymentMethod,
          recorded_at: at,
        })
        if (paymentError) {
          await supabase.from("OrderItem").delete().eq("order_id", orderId)
          await supabase.from("Order").delete().eq("id", orderId)
          throw paymentError
        }
      }
    } catch (dbErr: any) {
      console.warn("Supabase database insert note (cache fallback active):", dbErr?.message || dbErr)
    }

    // 2. Broadcast on Supabase real-time
    try {
      await supabase.channel("orders_changes").send({
        type: "broadcast",
        event: "new_order",
        payload: { order: newOrder },
      })
    } catch {}

    // 3. Prepend to latest orders store & persist to disk
    cachedOrders = loadSavedOrders(restaurant_id)
    cachedOrders.unshift(newOrder)
    saveOrdersToDisk(cachedOrders, restaurant_id)
    if (newOrder.table_id) {
      markTableOccupied(newOrder.table_id, restaurant_id)
    }

    const receiptToken = qrScope ? issueOrderReceipt({ restaurantId: restaurant_id, outletId: outlet_id!, orderId }) : null
    return NextResponse.json({ success: true, order: newOrder, ...(receiptToken ? { receiptToken } : {}) })
  } catch (error: any) {
    console.error("Error creating order:", error?.message || error)
    return NextResponse.json(
      { error: "Failed to create order", details: error?.message },
      { status: 500 }
    )
  }
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url)
    const status = searchParams.get("status")

    // Scope reads exactly like writes: verified staff session or signed table
    // token, never a caller-supplied tenant ID.
    const session = await getVerifiedSession()
    const qrToken = searchParams.get("qr") || searchParams.get("token")
    const qrScope = qrToken ? await verifyTableQrToken(qrToken) : null
    if (qrToken && !qrScope) {
      return NextResponse.json({ error: "Ask staff to reprint this table QR code." }, { status: 403 })
    }
    const receipt = request.headers.get("authorization")
      ? readOrderReceipt(request.headers.get("authorization")!)
      : null
    if (!session && !receipt) return NextResponse.json({ error: "Unauthorized." }, { status: 401 })
    if (!session && qrScope) return NextResponse.json({ error: "Use the order receipt to check order status." }, { status: 400 })
    if (!session && !receipt) return NextResponse.json({ error: "Unauthorized." }, { status: 401 })
    const restaurant_id = session?.restaurantId || receipt!.restaurantId
    const outlet_id = session?.outletId || receipt!.outletId

    // Receipt holders can retrieve only the order bound to their signed receipt.
    if (receipt) {
      const order = loadSavedOrders(restaurant_id).find((item) => item.id === receipt.orderId && item.outlet_id === outlet_id)
      return order
        ? NextResponse.json({ success: true, orders: [order] }, { headers: { "Cache-Control": "private, no-store" } })
        : NextResponse.json({ error: "Order not found." }, { status: 404 })
    }

    // 1. Try fetching from Supabase
    try {
      let query = supabase
        .from("Order")
        .select(`
          *,
          OrderItem(*),
          Payment(*)
        `)
        .order("created_at", { ascending: false })

      if (restaurant_id) query = query.eq("restaurant_id", restaurant_id)
      if (outlet_id) query = query.eq("outlet_id", outlet_id)
      if (status) query = query.eq("status", status)

      const { data: dbOrders, error } = await query

      if (!error && dbOrders && dbOrders.length > 0) {
        return NextResponse.json({
          success: true,
          orders: dbOrders,
        })
      }
    } catch (dbErr) {
      console.warn("Supabase fetch fallback to cached orders:", dbErr)
    }

    // 2. Return latest orders from shared store (hydrating any legacy 0-priced item rates from catalog)
    const liveCatalog = readStore<any[]>(
      tenantFile("menu.json", restaurant_id),
      !restaurant_id || restaurant_id === "demo-restaurant-1" ? MASTER_MENU_CATALOG : []
    )
    cachedOrders = loadSavedOrders(restaurant_id)
    let result = cachedOrders.map((o) => {
      if (!Array.isArray(o?.order_items)) return o
      return {
        ...o,
        order_items: o.order_items.map((it: any) => {
          // A recorded line price is the historical truth for old receipts: only
          // hydrate legacy rows that never stored a usable price.
          const recordedRaw = it?.unit_price ?? it?.unitPrice
          const recorded = Number(recordedRaw)
          const hasRecordedPrice = recordedRaw !== undefined && recordedRaw !== null && Number.isFinite(recorded) && recorded >= 0
          return {
            ...it,
            unit_price: hasRecordedPrice ? recorded : resolveCatalogItemPrice(it, liveCatalog),
          }
        }),
      }
    })
    result = result.filter((o) => !o.restaurant_id || o.restaurant_id === restaurant_id)
    if (outlet_id) result = result.filter((o) => !o.outlet_id || o.outlet_id === outlet_id)
    if (status) result = result.filter((o) => o.status === status)

    return NextResponse.json({
      success: true,
      orders: result,
    }, { headers: { "Cache-Control": "private, no-store" } })
  } catch (error: any) {
    console.error("Error fetching orders:", error?.message || error)
    return NextResponse.json({
      success: true,
      orders: cachedOrders,
    })
  }
}

// PATCH endpoint to advance KDS stage & order status independently for kitchen and bar
export async function PATCH(request: Request) {
  const auth = await requireRole(["restaurant-admin", "pos-*", "super-admin"])
  if (auth.error) return auth.error

  try {
    const rid = auth.session.restaurantId || getRequestRestaurantId()
    const body = await request.json()
    const {
      order_id,
      id,
      kds_stage,
      stage,
      status,
      station,
      kitchen_stage,
      bar_stage,
      item_id,
      item_status,
      payment_status,
      notes,
    } = body
    const targetId = order_id || id
    const targetStage = kds_stage || stage

    if (!targetId) {
      return NextResponse.json({ error: "order_id is required" }, { status: 400 })
    }

    if (payment_status !== undefined) {
      if (!["restaurant-admin", "pos-orders", "super-admin"].includes(auth.session.role)) {
        return NextResponse.json({ error: "Checkout access required to update payment status." }, { status: 403 })
      }
      if (!["PAID", "UNPAID"].includes(String(payment_status).toUpperCase())) {
        return NextResponse.json({ error: "Invalid payment status." }, { status: 400 })
      }
    }

    cachedOrders = loadSavedOrders(rid)
    const order = cachedOrders.find((o) => o.id === targetId || o.order_number === targetId)
    if (!order) return NextResponse.json({ error: "Order not found." }, { status: 404 })
    let newPayment: Record<string, unknown> | null = null
    if (payment_status !== undefined) {
      const nextPaymentStatus = String(payment_status).toUpperCase()
      if (nextPaymentStatus === "UNPAID" && order.payment_status === "PAID") {
        return NextResponse.json({ error: "A collected payment cannot be cleared. Record a refund instead." }, { status: 409 })
      }
      if (nextPaymentStatus === "PAID" && order.payment_status !== "PAID") {
        const amount = Number(order.total_amount)
        if (!Number.isFinite(amount) || amount < 0) {
          return NextResponse.json({ error: "Order total is invalid; payment cannot be recorded." }, { status: 409 })
        }
        const at = new Date().toISOString()
        newPayment = {
          id: `pay_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          order_id: order.id,
          amount,
          status: "PAID",
          payment_method: order.payment_method || "MANUAL",
          recorded_at: at,
        }
        order.Payment = [...(Array.isArray(order.Payment) ? order.Payment : []), newPayment]
        order.amount_paid = amount
        order.balance_due = 0
      }
      order.payment_status = nextPaymentStatus
    }
    {
      if (notes !== undefined) {
        order.notes = notes
      }
      // 1. Station-specific stage updates (Kitchen vs Bar are completely separate)
      if (station === "kitchen") {
        order.kitchen_stage = targetStage || kitchen_stage
        if (order.order_items) {
          order.order_items.forEach((it: any) => {
            const isBar = isBarItem(it.MenuItem?.name || it.name || "")
            if (!isBar) {
              it.status = targetStage || kitchen_stage
            }
          })
        }
      } else if (station === "bar") {
        order.bar_stage = targetStage || bar_stage
        if (order.order_items) {
          order.order_items.forEach((it: any) => {
            const isBar = isBarItem(it.MenuItem?.name || it.name || "")
            if (isBar) {
              it.status = targetStage || bar_stage
            }
          })
        }
      } else {
        if (kitchen_stage) order.kitchen_stage = kitchen_stage
        if (bar_stage) order.bar_stage = bar_stage
        if (targetStage) {
          order.kds_stage = targetStage
          if (!order.kitchen_stage) order.kitchen_stage = targetStage
          if (!order.bar_stage) order.bar_stage = targetStage
        }
      }

      // 2. Individual item status update
      if (item_id && order.order_items) {
        const targetItem = order.order_items.find((it: any) => it.id === item_id)
        if (targetItem) {
          targetItem.status = item_status || targetStage || "ready"
        }
      }

      // 3. Compute overall order status based on stations
      const kStage = order.kitchen_stage || "new"
      const bStage = order.bar_stage || "new"
      const hasKitchen = order.order_items?.some((it: any) => !isBarItem(it.MenuItem?.name || it.name || ""))
      const hasBar = order.order_items?.some((it: any) => isBarItem(it.MenuItem?.name || it.name || ""))

      const kDone = !hasKitchen || kStage === "completed"
      const bDone = !hasBar || bStage === "completed"

      if (kDone && bDone) {
        order.status = "CLOSED"
      } else if ((hasKitchen && kStage === "ready") || (hasBar && bStage === "ready")) {
        order.status = "READY"
      } else if ((hasKitchen && kStage === "preparing") || (hasBar && bStage === "preparing")) {
        order.status = "PREPARING"
      } else if (status) {
        order.status = status
      }

      order.updated_at = new Date().toISOString()
      saveOrdersToDisk(cachedOrders, rid)
    }

    // Update in Supabase if table exists
    try {
      const updateData: any = { updated_at: new Date().toISOString() }
      if (order?.status) updateData.status = order.status
      if (order?.payment_status) updateData.payment_status = order.payment_status
      let query = supabase.from("Order").update(updateData).eq("id", targetId)
      if (rid) query = query.eq("restaurant_id", rid)
      if (auth.session.outletId) query = query.eq("outlet_id", auth.session.outletId)
      if (newPayment) {
        await supabase.from("Payment").insert({
          order_id: order.id,
          restaurant_id: rid,
          amount: newPayment.amount,
          status: newPayment.status,
          payment_method: newPayment.payment_method,
          recorded_at: newPayment.recorded_at,
        })
      }
      await query
    } catch {}

    // Broadcast update to all connected screens
    try {
      await supabase.channel(`orders_changes:${rid}`).send({
        type: "broadcast", event: "order_updated",
        payload: { order_id: targetId, station, stage: targetStage, kitchen_stage: order?.kitchen_stage, bar_stage: order?.bar_stage, item_id, item_status, status: order?.status, payment_status: order?.payment_status },
      })
    } catch {}

    return NextResponse.json({
      success: true,
      order,
    })
  } catch (err: any) {
    return NextResponse.json(
      { error: "Failed to update order", details: err?.message },
      { status: 500 }
    )
  }
}
