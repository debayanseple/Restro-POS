import fs from "fs"
import path from "path"
import os from "os"
import { cookies } from "next/headers"

// Global in-memory cache preserved across hot serverless executions
declare global {
  // eslint-disable-next-line no-var
  var __restro_store_cache: Record<string, any> | undefined
}

if (!globalThis.__restro_store_cache) {
  globalThis.__restro_store_cache = {}
}

const memoryCache = globalThis.__restro_store_cache

const LOCAL_DATA_DIR = path.join(process.cwd(), "data")
const TMP_DATA_DIR = path.join(os.tmpdir(), "restro-data")

/**
 * Safely reads a store file with support for:
 * 1. Global in-memory cache (fastest, keeps state alive across hot serverless invocations)
 * 2. Writable /tmp in serverless environments (e.g. Vercel)
 * 3. Seed data bundled in process.cwd()/data
 * 4. In-code fallback default
 */
export function readStore<T>(filename: string, fallback: T): T {
  // 1. Check in-memory cache
  if (memoryCache[filename] !== undefined) {
    return memoryCache[filename] as T
  }

  // 2. Check /tmp in serverless environments
  try {
    const tmpFile = path.join(TMP_DATA_DIR, filename)
    if (fs.existsSync(tmpFile)) {
      const content = fs.readFileSync(tmpFile, "utf-8")
      const parsed = JSON.parse(content)
      if (parsed !== undefined) {
        memoryCache[filename] = parsed
        return parsed as T
      }
    }
  } catch {
    // Continue to next source
  }

  // 3. Check bundled seed data in process.cwd()/data
  try {
    const localFile = path.join(LOCAL_DATA_DIR, filename)
    if (fs.existsSync(localFile)) {
      const content = fs.readFileSync(localFile, "utf-8")
      const parsed = JSON.parse(content)
      if (parsed !== undefined) {
        memoryCache[filename] = parsed
        return parsed as T
      }
    }
  } catch {
    // Continue to fallback
  }

  // 4. Fallback
  memoryCache[filename] = fallback
  return fallback
}

/**
 * Safely writes a store file:
 * 1. Updates global in-memory cache
 * 2. Writes to process.cwd()/data (if writable, e.g. local dev)
 * 3. Writes to /tmp/restro-data (writable on Vercel / serverless)
 */
export function writeStore<T>(filename: string, data: T): void {
  const serialized = JSON.stringify(data, null, 2)

  // Try writing to local data dir (local dev)
  let localError: unknown = null
  try {
    const localFile = path.join(LOCAL_DATA_DIR, filename)
    const localDir = path.dirname(localFile)
    if (!fs.existsSync(localDir)) {
      fs.mkdirSync(localDir, { recursive: true })
    }
    fs.writeFileSync(localFile, serialized, "utf-8")
  } catch (err) {
    // Expected on read-only serverless filesystems like Vercel
    localError = err
  }

  // Always write to /tmp in serverless environments
  let tmpError: unknown = null
  try {
    const tmpFile = path.join(TMP_DATA_DIR, filename)
    const tmpDir = path.dirname(tmpFile)
    if (!fs.existsSync(tmpDir)) {
      fs.mkdirSync(tmpDir, { recursive: true })
    }
    fs.writeFileSync(tmpFile, serialized, "utf-8")
  } catch (err) {
    tmpError = err
    console.warn(`[serverless-store] Failed to write to /tmp for ${filename}:`, err)
  }

  // Only publish the new value once at least one durable location accepted it.
  // Otherwise callers would report success for a change that disappears on restart.
  if (localError && tmpError) {
    throw new Error(
      `Could not persist ${filename}: ${(tmpError as Error)?.message || String(tmpError)}`
    )
  }

  // Update in-memory cache
  memoryCache[filename] = data
}

export function getRequestRestaurantId(): string {
  try {
    const cookieStore = cookies()
    const sessionToken = cookieStore.get("restro_session")?.value
    if (sessionToken) {
      const [encodedPayload] = sessionToken.split(".")
      if (encodedPayload) {
        const padded =
          encodedPayload.replace(/-/g, "+").replace(/_/g, "/") +
          "===".slice((encodedPayload.length + 3) % 4)
        const parsed = JSON.parse(Buffer.from(padded, "base64").toString("utf-8"))
        if (parsed?.restaurantId && typeof parsed.restaurantId === "string") {
          return parsed.restaurantId.trim()
        }
      }
    }
    const val = cookieStore.get("restaurant_id")?.value
    if (val && val.trim()) return val.trim()
  } catch {
    // Outside request context
  }
  return "demo-restaurant-1"
}

export function tenantFile(filename: string, restaurantId?: string | null): string {
  const rid = (restaurantId || getRequestRestaurantId() || "demo-restaurant-1").trim()
  if (!rid || rid === "demo-restaurant-1") return filename
  const safeRid = rid.replace(/[^a-zA-Z0-9_-]/g, "_")
  return `tenants/${safeRid}/${filename}`
}
