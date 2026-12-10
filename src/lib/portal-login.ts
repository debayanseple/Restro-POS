import { demoAccountRoles } from "@/lib/demo-accounts"
import { isSupabaseConfigured, supabase } from "@/lib/supabase"

async function requestSession(path: string, body: Record<string, unknown>) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  const data = await response.json()
  if (!response.ok || !data.role || !data.restaurantId) {
    throw new Error(data.error || "Could not establish a restaurant session.")
  }
  return data as { role: string; posRole: string | null }
}

export function resolvePortalSession(email: string, registration?: { restaurantName: string; plan: string }) {
  return requestSession("/api/auth/resolve-tenant", {
    email,
    mode: registration ? "signup" : "signin",
    ...registration,
  })
}

export async function signInToPortal(email: string, password: string) {
  if (isSupabaseConfigured()) {
    const { data, error } = await supabase.auth.signInWithPassword({ email, password }).catch((error: Error) => ({
      data: { user: null }, error,
    }))
    if (!error && data.user) return resolvePortalSession(email)
    if (!demoAccountRoles.has(email.trim().toLowerCase())) {
      throw new Error(error?.message || "Sign-in failed.")
    }
  }
  return requestSession("/api/auth/login", { email, password })
}
