import { NextResponse } from "next/server"
import type { NextRequest } from "next/server"
import { updateSession } from "@/utils/supabase/middleware"
import { SESSION_COOKIE_NAME, verifySessionToken } from "@/lib/session-token"

export async function middleware(request: NextRequest) {
  const { pathname, searchParams } = request.nextUrl

  // Allow static assets, images, API
  if (
    pathname.startsWith("/_next") ||
    pathname.startsWith("/api") ||
    pathname.includes(".") ||
    pathname === "/favicon.ico"
  ) {
    return NextResponse.next()
  }

  // Refresh Supabase user session cookies
  let response = await updateSession(request)

  // Allow login pages, auth callbacks, customer QR menu, and landing page
  if (
    pathname.startsWith("/restaurant-admin/login") ||
    pathname.startsWith("/pos/login") ||
    pathname.startsWith("/auth") ||
    pathname.startsWith("/menu") ||
    pathname === "/"
  ) {
    return response
  }

  const sessionToken = request.cookies.get(SESSION_COOKIE_NAME)?.value
  const verifiedSession = await verifySessionToken(sessionToken)

  // Block unauthenticated or cookie-spoofed access to any protected route
  if (!verifiedSession) {
    const loginUrl = request.nextUrl.clone()
    loginUrl.pathname = pathname.startsWith("/pos") ? "/pos/login" : "/restaurant-admin/login"
    loginUrl.search = ""
    return NextResponse.redirect(loginUrl)
  }

  // Prevent non-super-admin users from accessing super-admin routes via URL manipulation
  const requestedRole = searchParams.get("role")
  if (
    (pathname === "/super-admin" || requestedRole === "super-admin") &&
    verifiedSession.role !== "super-admin"
  ) {
    const safeUrl = request.nextUrl.clone()
    safeUrl.pathname = "/restaurant-admin"
    safeUrl.searchParams.set("role", verifiedSession.role)
    safeUrl.searchParams.set("tab", "dashboard")
    return NextResponse.redirect(safeUrl)
  }

  // Map individual module routes into unified portal tabs
  const moduleTabs = [
    "tables",
    "dashboard",
    "pos",
    "orders",
    "reservations",
    "kds",
    "customers",
    "inventory",
    "my-deliveries",
    "team",
    "accounting",
    "reports",
    "marketing",
    "operations",
    "attendance",
    "settings",
    "super-admin",
  ]
  const matchedTab = moduleTabs.find((tab) => pathname === `/${tab}`)
  if (matchedTab) {
    const url = request.nextUrl.clone()
    url.pathname = "/restaurant-admin"
    url.searchParams.set("tab", matchedTab)
    return NextResponse.redirect(url)
  }

  return response
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico).*)",
  ],
}
