import { type Document, type Entry, StoreConflict } from "./keys"

async function rpc(name: string, params: object) {
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY
  if (!url || !secret) throw new Error("Durable store requires a Supabase URL and server secret")
  const headers: Record<string, string> = { apikey: secret, "content-type": "application/json" }
  if (!secret.startsWith("sb_secret_")) headers.authorization = `Bearer ${secret}`
  const response = await fetch(`${url.replace(/\/$/, "")}/rest/v1/rpc/${name}`, {
    method: "POST", headers, body: JSON.stringify(params), cache: "no-store", redirect: "error",
    signal: AbortSignal.timeout(30000),
  })
  if (!response.ok) {
    const error = await response.json().catch(() => ({}))
    if (error?.code === "PT409") throw new StoreConflict("Store version conflict")
    // Database details can include document values. Log the operation and code only.
    throw new Error(`Store RPC ${name} failed (HTTP ${response.status}, ${error?.code ?? "unknown"})`)
  }
  return response
}

export async function remoteSnapshot(scope: string, teamDirectory: boolean): Promise<Document[]> {
  const response = await rpc("restro_store_snapshot", { tenant_scope: scope, team_directory: teamDirectory })
  const documents = await response.json()
  if (!Array.isArray(documents) || !documents.every(d => d && typeof d.filename === "string" &&
    (d.scope === scope || d.scope === "platform" || (teamDirectory && d.filename === "team.json")) &&
    typeof d.version === "string" && /^[1-9][0-9]*$/.test(d.version) && Object.hasOwn(d, "value"))) {
    throw new Error("Invalid durable store snapshot")
  }
  return documents
}

export async function remoteCommit(entries: Entry[]) {
  await rpc("restro_store_commit", { entries })
}
