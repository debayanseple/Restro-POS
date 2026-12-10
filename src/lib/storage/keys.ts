export const DEMO_TENANT = "demo-restaurant-1"
const PLATFORM_FILES = new Set(["tenants.json", "audit-logs.json", "demo-requests.json", "platform-settings.json"])

export function tenantScope(id: string) {
  if (typeof id !== "string" || !/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error("Invalid store tenant ID")
  return `tenant:${id}`
}

export function checkFilename(filename: string) {
  if (!/^[a-zA-Z0-9_-]+\.json$/.test(filename)) throw new Error("Invalid store filename")
}

export function tenantPath(filename: string, id: string) {
  checkFilename(filename)
  tenantScope(id)
  if (PLATFORM_FILES.has(filename)) throw new Error("Platform filename used as tenant document")
  return id === DEMO_TENANT ? filename : `tenants/${id}/${filename}`
}

export function documentKey(path: string, restaurantId: string) {
  const parts = path.split("/")
  const filename = parts[parts.length - 1]
  checkFilename(filename)
  if (parts.length === 1) {
    return { scope: PLATFORM_FILES.has(filename) ? "platform" : tenantScope(restaurantId), filename }
  }
  if (parts.length !== 3 || parts[0] !== "tenants" || PLATFORM_FILES.has(filename)) throw new Error("Invalid store path")
  return { scope: tenantScope(parts[1]), filename }
}

export type StoreKey = ReturnType<typeof documentKey>
export type Document = StoreKey & { value: unknown; version: string }
export type Entry = StoreKey & { version: string; value?: unknown }
export const keyId = (key: StoreKey) => `${key.scope}/${key.filename}`

export class StoreConflict extends Error {}
