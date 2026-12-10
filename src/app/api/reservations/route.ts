import { NextResponse } from "next/server"
import { readStore, writeStore, tenantFile, getRequestRestaurantId } from "@/lib/serverless-store"
import { requireRole } from "@/lib/server-auth"

export const dynamic = "force-dynamic"

export interface ReservationItem {
  id: string
  guestName: string
  phone: string
  guests: number
  time: string
  table: string
  status: "Confirmed" | "Arrived" | "Seated" | "Completed" | "Cancelled" | string
  notes?: string
}

const DEFAULT_RESERVATIONS: ReservationItem[] = [
  {
    id: "RES-101",
    guestName: "Aarav Mehta",
    phone: "+91 98201 23456",
    guests: 4,
    time: "19:00 Today",
    table: "Table 3",
    status: "Confirmed",
    notes: "Window booth preferred, celebrating anniversary",
  },
  {
    id: "RES-102",
    guestName: "Priya Sharma",
    phone: "+91 98302 34567",
    guests: 2,
    time: "19:30 Today",
    table: "Table 1",
    status: "Confirmed",
    notes: "First time dining, VIP guest",
  },
  {
    id: "RES-103",
    guestName: "Rohan Malhotra",
    phone: "+91 98403 45678",
    guests: 6,
    time: "20:15 Today",
    table: "Table 6",
    status: "Confirmed",
    notes: "Corporate dinner, pre-ordered mocktails",
  },
  {
    id: "RES-104",
    guestName: "Ananya Iyer",
    phone: "+91 98104 56789",
    guests: 2,
    time: "21:00 Today",
    table: "Table 2",
    status: "Confirmed",
    notes: "Requested quiet corner",
  },
]

const DEFAULT_TABLES = [
  { id: 1, name: "Table 1", seats: 4, status: "available", isOpen: false },
  { id: 2, name: "Table 2", seats: 4, status: "available", isOpen: false },
  { id: 3, name: "Table 3", seats: 6, status: "available", isOpen: false },
  { id: 4, name: "Table 4", seats: 4, status: "available", isOpen: false },
  { id: 6, name: "Table 6", seats: 6, status: "available", isOpen: false },
  { id: 7, name: "Table 7", seats: 4, status: "available", isOpen: false },
  { id: 8, name: "Table 8", seats: 4, status: "available", isOpen: false },
]

function getReservations(restaurantId = getRequestRestaurantId()): ReservationItem[] {
  return readStore<ReservationItem[]>(
    tenantFile("reservations.json", restaurantId),
    restaurantId === "demo-restaurant-1" ? DEFAULT_RESERVATIONS : []
  )
}

function saveReservations(items: ReservationItem[], restaurantId = getRequestRestaurantId()) {
  writeStore(tenantFile("reservations.json", restaurantId), items)
}

function getTables(restaurantId = getRequestRestaurantId()): any[] {
  return readStore<any[]>(tenantFile("tables.json", restaurantId), DEFAULT_TABLES)
}

function saveTables(tables: any[], restaurantId = getRequestRestaurantId()) {
  writeStore(tenantFile("tables.json", restaurantId), tables)
}

function findTableInList(tableStr: string, tables: any[]) {
  if (!tableStr) return null
  const clean = tableStr.trim().toLowerCase()
  const num = parseInt(clean.replace(/\D/g, ""), 10)
  return tables.find((t) => t.name.toLowerCase() === clean || t.id === num) || null
}

export async function GET() {
  const auth = await requireRole(["restaurant-admin", "pos-*", "super-admin"])
  if (auth.error) return auth.error

  const reservations = getReservations(auth.session.restaurantId)
  return NextResponse.json({ success: true, reservations })
}

export async function POST(request: Request) {
  const auth = await requireRole(["restaurant-admin", "pos-*", "super-admin"])
  if (auth.error) return auth.error

  const { restaurantId } = auth.session
  try {
    const body = await request.json()
    const reservations = getReservations(restaurantId)

    const newRes: ReservationItem = {
      id: body.id || `RES-${Math.floor(100 + Math.random() * 900)}`,
      guestName: body.guestName || "Walk-in Guest",
      phone: body.phone || "",
      guests: Number(body.guests) || 2,
      time: body.time || "19:00 Today",
      table: body.table || "Table 1",
      status: body.status || "Confirmed",
      notes: body.notes || "",
    }

    // Creation must respect the same table-conflict rule as the update path,
    // otherwise a seated reservation can double-book an occupied table.
    let tables = getTables(restaurantId)
    const seating = newRes.status === "Arrived" || newRes.status === "Seated"
    const targetTable = seating ? findTableInList(newRes.table, tables) : null
    if (targetTable && targetTable.status !== "available") {
      return NextResponse.json(
        {
          success: false,
          conflict: true,
          error: `Table ${targetTable.name} is currently ${String(targetTable.status).toUpperCase()}! You cannot seat this reservation there. Please choose an available table.`,
        },
        { status: 409 }
      )
    }

    const updated = [newRes, ...reservations]
    saveReservations(updated, restaurantId)

    // If marked Arrived or Seated on creation, occupy the table
    if (targetTable) {
      tables = tables.map((t) =>
        t.id === targetTable.id ? { ...t, status: "occupied", isOpen: true } : t
      )
      saveTables(tables, restaurantId)
    }

    return NextResponse.json({ success: true, reservation: newRes, reservations: updated })
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
}

export async function PATCH(request: Request) {
  const auth = await requireRole(["restaurant-admin", "pos-*", "super-admin"])
  if (auth.error) return auth.error

  try {
    const body = await request.json()
    const { id, status, guestName, phone, guests, time, table, notes } = body

    if (!id) {
      return NextResponse.json({ error: "Reservation ID is required" }, { status: 400 })
    }

    const restaurantId = auth.session.restaurantId
    let reservations = getReservations(restaurantId)
    const original = reservations.find((r) => r.id === id)

    if (!original) {
      return NextResponse.json({ error: "Reservation not found" }, { status: 404 })
    }

    const newStatus = status || original.status
    const newTableStr = table || original.table
    let tables = getTables(restaurantId)

    // Conflict Check: If transitioning to "Arrived" or "Seated"
    if (newStatus === "Arrived" || newStatus === "Seated") {
      const targetTable = findTableInList(newTableStr, tables)
      const wasAlreadyOccupying =
        original.status === "Arrived" || original.status === "Seated"
      const tableChanged = original.table !== newTableStr

      // If table is busy and not already occupied by this party:
      if (targetTable && targetTable.status !== "available" && (!wasAlreadyOccupying || tableChanged)) {
        return NextResponse.json(
          {
            success: false,
            conflict: true,
            error: `Table ${targetTable.name} is currently ${targetTable.status.toUpperCase()}! You cannot seat or mark this reservation as ${newStatus}. Please wait until the table becomes available or edit the reservation to choose an open table.`,
          },
          { status: 409 }
        )
      }

      // If party changed tables while occupied, free old table
      if (wasAlreadyOccupying && tableChanged) {
        const oldTable = findTableInList(original.table, tables)
        if (oldTable) {
          tables = tables.map((t) =>
            t.id === oldTable.id ? { ...t, status: "available", isOpen: false } : t
          )
        }
      }

      // Occupy target table
      if (targetTable) {
        tables = tables.map((t) =>
          t.id === targetTable.id ? { ...t, status: "occupied", isOpen: true } : t
        )
        saveTables(tables, restaurantId)
      }
    } else if (newStatus === "Completed" || newStatus === "Cancelled") {
      // Free table if it was previously occupied
      if (original.status === "Arrived" || original.status === "Seated") {
        const targetTable = findTableInList(original.table, tables)
        if (targetTable) {
          tables = tables.map((t) =>
            t.id === targetTable.id ? { ...t, status: "available", isOpen: false } : t
          )
          saveTables(tables, restaurantId)
        }
      }
    } else if (original.table !== newTableStr && (original.status === "Arrived" || original.status === "Seated")) {
      // Table changed while occupied without status change
      const oldTable = findTableInList(original.table, tables)
      const newTable = findTableInList(newTableStr, tables)
      if (newTable && newTable.status !== "available") {
        return NextResponse.json(
          {
            success: false,
            conflict: true,
            error: `Table ${newTable.name} is currently ${newTable.status.toUpperCase()}! Please choose an open table.`,
          },
          { status: 409 }
        )
      }
      if (oldTable) {
        tables = tables.map((t) =>
          t.id === oldTable.id ? { ...t, status: "available", isOpen: false } : t
        )
      }
      if (newTable) {
        tables = tables.map((t) =>
          t.id === newTable.id ? { ...t, status: "occupied", isOpen: true } : t
        )
      }
      saveTables(tables, restaurantId)
    }

    const updatedItem: ReservationItem = {
      ...original,
      guestName: guestName !== undefined ? guestName : original.guestName,
      phone: phone !== undefined ? phone : original.phone,
      guests: guests !== undefined ? Number(guests) : original.guests,
      time: time !== undefined ? time : original.time,
      table: newTableStr,
      status: newStatus,
      notes: notes !== undefined ? notes : original.notes,
    }

    reservations = reservations.map((r) => (r.id === id ? updatedItem : r))
    saveReservations(reservations, restaurantId)

    return NextResponse.json({
      success: true,
      reservation: updatedItem,
      reservations,
      tables: getTables(restaurantId),
    })
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
}

export async function DELETE(request: Request) {
  const auth = await requireRole(["restaurant-admin", "pos-*", "super-admin"])
  if (auth.error) return auth.error

  try {
    const { searchParams } = new URL(request.url)
    const id = searchParams.get("id")

    if (!id) {
      return NextResponse.json({ error: "Reservation ID is required" }, { status: 400 })
    }

    const restaurantId = auth.session.restaurantId
    let reservations = getReservations(restaurantId)
    const target = reservations.find((r) => r.id === id)

    if (target && (target.status === "Arrived" || target.status === "Seated")) {
      let tables = getTables(restaurantId)
      const targetTable = findTableInList(target.table, tables)
      if (targetTable) {
        tables = tables.map((t) =>
          t.id === targetTable.id ? { ...t, status: "available", isOpen: false } : t
        )
        saveTables(tables, restaurantId)
      }
    }

    reservations = reservations.filter((r) => r.id !== id)
    saveReservations(reservations, restaurantId)

    return NextResponse.json({ success: true, reservations, tables: getTables(restaurantId) })
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
}
