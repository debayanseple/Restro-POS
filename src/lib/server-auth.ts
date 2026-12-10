import { cookies } from "next/headers"
import { NextResponse } from "next/server"
import {
  SESSION_COOKIE_NAME,
  SessionPayload,
  signSessionToken,
  verifySessionToken,
} from "@/lib/session-token"

export async function getVerifiedSession(): Promise<SessionPayload | null> {
  try {
    const cookieStore = cookies()
    const token = cookieStore.get(SESSION_COOKIE_NAME)?.value
    return await verifySessionToken(token)
  } catch {
    return null
  }
}

export async function requireAuth(): Promise<
  { session: SessionPayload; error?: never } | { session?: never; error: NextResponse }
> {
  const session = await getVerifiedSession()
  if (!session) {
    return {
      error: NextResponse.json(
        { error: "Unauthorized. Please sign in." },
        { status: 401 }
      ),
    }
  }
  return { session }
}

export async function requireRole(
  allowedRoles: string[]
): Promise<
  { session: SessionPayload; error?: never } | { session?: never; error: NextResponse }
> {
  const auth = await requireAuth()
  if (auth.error) return auth
  const { session } = auth
  const matches = allowedRoles.some(
    (r) => session.role === r || (r.endsWith("*") && session.role.startsWith(r.slice(0, -1)))
  )
  if (!matches) {
    return {
      error: NextResponse.json(
        { error: "Forbidden. Insufficient permissions." },
        { status: 403 }
      ),
    }
  }
  return { session }
}

export async function attachSessionCookie(
  response: NextResponse,
  payload: Omit<SessionPayload, "exp">,
  ttlSeconds = 86400
): Promise<NextResponse> {
  const token = await signSessionToken({
    ...payload,
    exp: Date.now() + ttlSeconds * 1000,
  })
  response.cookies.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: ttlSeconds,
  })
  const options = { path: "/", maxAge: ttlSeconds, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production" }
  response.cookies.set("restaurant_id", payload.restaurantId, options)
  response.cookies.set("outlet_id", payload.outletId, options)
  response.cookies.set("user_role", payload.role, options)
  response.cookies.set("pos_role", payload.posRole || "", { ...options, maxAge: payload.posRole ? ttlSeconds : 0 })
  return response
}

export function clearSessionCookies(response: NextResponse): NextResponse {
  const opts = { path: "/", maxAge: 0 }
  response.cookies.set(SESSION_COOKIE_NAME, "", { ...opts, httpOnly: true })
  response.cookies.set("restaurant_id", "", opts)
  response.cookies.set("outlet_id", "", opts)
  response.cookies.set("user_role", "", opts)
  response.cookies.set("pos_role", "", opts)
  return response
}
