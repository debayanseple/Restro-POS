export const SESSION_COOKIE_NAME = "restro_session"

export interface SessionPayload {
  email: string
  role: string
  posRole: string | null
  restaurantId: string
  outletId: string
  exp: number
}

function getSessionSecret(): string {
  const secret = process.env.SESSION_SECRET || process.env.AUTH_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!secret) throw new Error("Configure a private session signing secret")
  return secret
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = ""
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

function fromBase64Url(str: string): Uint8Array {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((str.length + 3) % 4)
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

async function getHmacKey(): Promise<CryptoKey> {
  const enc = new TextEncoder()
  return crypto.subtle.importKey(
    "raw",
    enc.encode(getSessionSecret()),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"]
  )
}

export async function signSessionToken(payload: SessionPayload): Promise<string> {
  const enc = new TextEncoder()
  const encodedPayload = toBase64Url(enc.encode(JSON.stringify(payload)))
  const key = await getHmacKey()
  const sigBuffer = await crypto.subtle.sign("HMAC", key, enc.encode(`restro-session-v2:${encodedPayload}`))
  const sig = toBase64Url(new Uint8Array(sigBuffer))
  return `${encodedPayload}.${sig}`
}

export async function verifySessionToken(
  token: string | undefined | null
): Promise<SessionPayload | null> {
  if (!token || typeof token !== "string") return null
  const parts = token.split(".")
  if (parts.length !== 2) return null
  const [encodedPayload, encodedSig] = parts
  if (!encodedPayload || !encodedSig) return null

  try {
    const enc = new TextEncoder()
    const key = await getHmacKey()
    const sigBytes = fromBase64Url(encodedSig)
    const valid = await crypto.subtle.verify(
      "HMAC",
      key,
      sigBytes.buffer as ArrayBuffer,
      enc.encode(`restro-session-v2:${encodedPayload}`)
    )
    if (!valid) return null

    const payloadBytes = fromBase64Url(encodedPayload)
    const parsed = JSON.parse(new TextDecoder().decode(payloadBytes)) as SessionPayload
    if (!parsed || !parsed.role || !parsed.restaurantId) return null
    if (typeof parsed.exp !== "number" || Date.now() > parsed.exp) return null
    return parsed
  } catch {
    return null
  }
}
