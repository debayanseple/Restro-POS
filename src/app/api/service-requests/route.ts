import { NextResponse } from "next/server"
import { readStore, writeStore, tenantFile } from "@/lib/serverless-store"
import { getVerifiedSession, requireRole } from "@/lib/server-auth"
import { verifyTableQrToken } from "@/lib/table-qr-token"

export const dynamic = "force-dynamic"

export type ServiceRequestType = "clean" | "waiter" | "bill"

export interface ServiceRequest {
  id: string
  table: string
  tableNumber: number
  type: ServiceRequestType
  title: string
  status: "pending" | "in-progress" | "resolved"
  createdAt: string
  clearedAt?: string
  clearedBy?: string
  message?: string
  notes?: string
}

const DEFAULT_SERVICE_REQUESTS: ServiceRequest[] = [
  {
    id: "req_demo_1",
    table: "Table 03",
    tableNumber: 3,
    type: "waiter",
    title: "Call Waiter",
    status: "pending",
    createdAt: new Date(Date.now() - 2 * 60 * 1000).toISOString(),
  },
  {
    id: "req_demo_2",
    table: "Table 07",
    tableNumber: 7,
    type: "clean",
    title: "Clean Table",
    status: "pending",
    createdAt: new Date(Date.now() - 6 * 60 * 1000).toISOString(),
  },
]

function getServiceRequests(restaurantId: string): ServiceRequest[] {
  const fallback = restaurantId === "demo-restaurant-1" ? DEFAULT_SERVICE_REQUESTS : []
  return readStore<ServiceRequest[]>(tenantFile("service-requests.json", restaurantId), fallback)
}

function saveServiceRequests(requests: ServiceRequest[], restaurantId: string) {
  writeStore(tenantFile("service-requests.json", restaurantId), requests)
}

function parseTableNumber(tableStr: string): number {
  const match = tableStr.match(/\d+/)
  return match ? parseInt(match[0], 10) : 1
}

// GET: Return all service requests
export async function GET() {
  const auth = await requireRole(["restaurant-admin", "pos-*", "super-admin"])
  if (auth.error) return auth.error

  const requests = getServiceRequests(auth.session.restaurantId)
  return NextResponse.json({ success: true, requests })
}

// POST: Add a new service request from customer QR menu
export async function POST(request: Request) {
  try {
    const body = await request.json()
    const qrToken = body.qr_token ?? body.qrToken ?? body.table_token ?? body.tableToken
    const qrScope = qrToken ? await verifyTableQrToken(qrToken) : null
    if (qrToken && !qrScope) {
      return NextResponse.json({ error: "Ask staff to reprint this table QR code." }, { status: 403 })
    }
    const session = await getVerifiedSession()
    if (!session && !qrScope) {
      return NextResponse.json({ error: "A verified staff session or table QR code is required." }, { status: 401 })
    }
    // With a verified table token, derive its table from the token. Staff
    // requests use the verified session's tenant and the selected table.
    const table = qrScope && !session ? `Table ${qrScope.tableId}` : body.table
    const { type } = body
    const restaurantId = session?.restaurantId || qrScope!.restaurantId

    if (!table) {
      return NextResponse.json({ error: "Table identifier is required" }, { status: 400 })
    }

    // Defensive check: If this is an isolated demo/sandbox table, return simulated success without adding to queue
    if (String(table).toLowerCase().includes("demo") || body.isDemo === true) {
      return NextResponse.json({
        success: true,
        isDemo: true,
        message: `Demo service request simulated for ${table}. Not added to live staff queue.`,
      })
    }

    const validTypes: ServiceRequestType[] = ["clean", "waiter", "bill"]
    const reqType: ServiceRequestType = validTypes.includes(type) ? type : "waiter"

    const titleMap: Record<ServiceRequestType, string> = {
      clean: "Clean Table",
      waiter: "Call Waiter",
      bill: "Ask for Bill",
    }

    const requests = getServiceRequests(restaurantId)
    const tableNumber = qrScope && !session ? Number(qrScope.tableId) : parseTableNumber(table)
    const formattedTable = tableNumber < 10 ? `Table 0${tableNumber}` : `Table ${tableNumber}`

    // Check if an identical request is already pending for this table
    const existingIndex = requests.findIndex(
      (r) => r.tableNumber === tableNumber && r.type === reqType && r.status === "pending"
    )

    if (existingIndex !== -1) {
      // Refresh the timestamp and message
      requests[existingIndex].createdAt = new Date().toISOString()
      if (body.message) requests[existingIndex].message = body.message
      saveServiceRequests(requests, restaurantId)
      return NextResponse.json({ success: true, request: requests[existingIndex] })
    }

    const newRequest: ServiceRequest = {
      id: `req_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      table: formattedTable,
      tableNumber,
      type: reqType,
      title: titleMap[reqType],
      status: "pending",
      createdAt: new Date().toISOString(),
      message: body.message || undefined,
    }

    requests.unshift(newRequest)
    saveServiceRequests(requests, restaurantId)

    return NextResponse.json({ success: true, request: newRequest })
  } catch (err: any) {
    return NextResponse.json({ error: err.message || "Failed to create service request" }, { status: 500 })
  }
}

// PATCH: Clear / Resolve a service request
export async function PATCH(request: Request) {
  const auth = await requireRole(["restaurant-admin", "pos-*", "super-admin"])
  if (auth.error) return auth.error

  try {
    const body = await request.json()
    const { id, status, clearedBy, clearAllTable } = body

    const restaurantId = auth.session.restaurantId
    let requests = getServiceRequests(restaurantId)

    // If clearing all requests for a specific table
    if (clearAllTable) {
      const tblNum = parseTableNumber(clearAllTable)
      requests = requests.map((r) => {
        if (r.tableNumber === tblNum && r.status === "pending") {
          return {
            ...r,
            status: "resolved",
            clearedAt: new Date().toISOString(),
            clearedBy: clearedBy || "Front Desk",
          }
        }
        return r
      })
      saveServiceRequests(requests, restaurantId)
      return NextResponse.json({ success: true, requests })
    }

    if (!id) {
      return NextResponse.json({ error: "Request ID is required" }, { status: 400 })
    }

    const index = requests.findIndex((r) => r.id === id)
    if (index === -1) {
      return NextResponse.json({ error: "Request not found" }, { status: 404 })
    }

    requests[index] = {
      ...requests[index],
      status: status || "resolved",
      clearedAt: new Date().toISOString(),
      clearedBy: clearedBy || "Front Desk",
    }

    saveServiceRequests(requests, restaurantId)
    return NextResponse.json({ success: true, request: requests[index], requests })
  } catch (err: any) {
    return NextResponse.json({ error: err.message || "Failed to update service request" }, { status: 500 })
  }
}

// DELETE: Delete a request or clear all resolved
export async function DELETE(request: Request) {
  const auth = await requireRole(["restaurant-admin", "pos-*", "super-admin"])
  if (auth.error) return auth.error

  try {
    const { searchParams } = new URL(request.url)
    const id = searchParams.get("id")
    const clearResolved = searchParams.get("clearResolved") === "true"

    const restaurantId = auth.session.restaurantId
    let requests = getServiceRequests(restaurantId)

    if (clearResolved) {
      requests = requests.filter((r) => r.status === "pending")
      saveServiceRequests(requests, restaurantId)
      return NextResponse.json({ success: true, requests })
    }

    if (!id) {
      return NextResponse.json({ error: "Request ID is required" }, { status: 400 })
    }

    requests = requests.filter((r) => r.id !== id)
    saveServiceRequests(requests, restaurantId)

    return NextResponse.json({ success: true, requests })
  } catch (err: any) {
    return NextResponse.json({ error: err.message || "Failed to delete service request" }, { status: 500 })
  }
}
