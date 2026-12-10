import { NextResponse } from "next/server"
import { attachSessionCookie } from "@/lib/server-auth"
import { demoAccountRoles } from "@/lib/demo-accounts"
import { toPosRole } from "@/lib/roles"
import { demoLoginPassword, isDemoLoginEnabled } from "@/lib/supabase-config"

export const dynamic = "force-dynamic"

export async function POST(request: Request) {
  try {
    const body = await request.json()
    const { email, password } = body

    if (!email || !password) {
      return NextResponse.json(
        { error: "Email and password are required" },
        { status: 400 }
      )
    }

    const lowerEmail = email.toLowerCase().trim()
    const assignedRole = demoAccountRoles.get(lowerEmail)
    if (!assignedRole || !isDemoLoginEnabled() || !demoLoginPassword || password !== demoLoginPassword) {
      return NextResponse.json({ error: "Invalid email or password." }, { status: 401 })
    }
    const posRole = toPosRole(assignedRole)

    const restaurantId = "demo-restaurant-1"
    const outletId = "demo-outlet-1"

    const response = NextResponse.json({
      success: true,
      restaurantId,
      outletId,
      role: assignedRole,
      posRole,
      user: {
        id: "user-1",
        email,
        name: email.split("@")[0],
        role: assignedRole,
        posRole,
      },
    })

    await attachSessionCookie(response, {
      email: lowerEmail,
      role: assignedRole,
      posRole,
      restaurantId,
      outletId,
    })

    return response
  } catch (error) {
    return NextResponse.json(
      { error: "Invalid request" },
      { status: 400 }
    )
  }
}
