import fs from "node:fs"
import path from "node:path"
import { createHash, randomUUID } from "node:crypto"
import { DEMO_TENANT, documentKey, tenantScope, StoreConflict, type Document, type Entry, type StoreKey } from "./keys"

const root = () => path.resolve(process.env.RESTRO_STORE_DIR || path.join(process.cwd(), "data"))
const journal = () => path.join(root(), ".restro-store-journal")
const demo = tenantScope(DEMO_TENANT)

function filePath({ scope, filename }: StoreKey) {
  return scope === "platform" || scope === demo ? path.join(root(), filename)
    : path.join(root(), "tenants", scope.slice("tenant:".length), filename)
}

function readFile(key: StoreKey): Document | undefined {
  try {
    const content = fs.readFileSync(filePath(key), "utf8")
    return { ...key, value: JSON.parse(content), version: createHash("sha256").update(content).digest("hex") }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
  }
}

function replaceFile(file: string, content: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${randomUUID()}.tmp`
  try {
    fs.writeFileSync(temp, content, { flag: "wx", mode: 0o600 })
    fs.renameSync(temp, file)
  } finally {
    fs.rmSync(temp, { force: true })
  }
}

function applyJournal(writes: Entry[]) {
  for (const entry of writes) replaceFile(filePath(entry), JSON.stringify(entry.value, null, 2))
  fs.unlinkSync(journal())
}

// All cooperating local readers and writers take this lock. After an interrupted
// multi-file commit, replay the complete journal before exposing any document.
function locked<T>(work: () => T): T {
  fs.mkdirSync(root(), { recursive: true })
  const lock = path.join(root(), ".restro-store-lock")
  try {
    fs.writeFileSync(lock, String(process.pid), { flag: "wx", mode: 0o600 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new StoreConflict("Local store is locked")
    throw error
  }
  try {
    if (fs.existsSync(journal())) applyJournal(JSON.parse(fs.readFileSync(journal(), "utf8")))
    return work()
  } finally {
    fs.unlinkSync(lock)
  }
}

function files(dir: string) {
  try { return fs.readdirSync(dir, { withFileTypes: true }) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return []
    throw error
  }
}

export function localSnapshot(scope: string, teamDirectory: boolean) {
  return locked(() => {
    const documents: Document[] = []
    const add = (key: StoreKey) => {
      const doc = readFile(key)
      if (doc) documents.push(doc)
    }
    for (const file of files(root())) {
      if (!file.isFile() || !file.name.endsWith(".json")) continue
      const key = documentKey(file.name, DEMO_TENANT)
      if (key.scope === "platform" || key.scope === scope || (teamDirectory && key.filename === "team.json")) add(key)
    }
    if (scope !== demo) {
      for (const file of files(path.dirname(filePath({ scope, filename: "team.json" })))) {
        if (file.isFile() && file.name.endsWith(".json")) add(documentKey(`tenants/${scope.slice(7)}/${file.name}`, DEMO_TENANT))
      }
    }
    if (teamDirectory) {
      for (const dir of files(path.join(root(), "tenants"))) {
        if (dir.isDirectory() && tenantScope(dir.name) !== scope && dir.name !== DEMO_TENANT) {
          add({ scope: tenantScope(dir.name), filename: "team.json" })
        }
      }
    }
    return documents
  })
}

export function localCommit(entries: Entry[]) {
  locked(() => {
    for (const entry of entries) {
      if ((readFile(entry)?.version ?? "0") !== entry.version) throw new StoreConflict("Store version conflict")
    }
    const writes = entries.filter(entry => "value" in entry)
    replaceFile(journal(), JSON.stringify(writes))
    applyJournal(writes)
  })
}

// For local scripts that call the synchronous API outside a request.
export const localRead = (key: StoreKey) => locked(() => readFile(key))
export const localWrite = (key: StoreKey, value: unknown) => locked(() => replaceFile(filePath(key), JSON.stringify(value, null, 2)))
