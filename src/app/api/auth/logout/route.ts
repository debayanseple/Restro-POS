import { NextResponse } from "next/server"
import { clearSessionCookies } from "@/lib/server-auth"

export const dynamic = "force-dynamic"

export async function POST() {
  const response = NextResponse.json({ success: true })
  return clearSessionCookies(response)
}
