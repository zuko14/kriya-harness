import { createHash } from "node:crypto"

// Compare the published catalog independent of enumeration order or object identity.
export function catalogIdentity(entries) {
  const canonical = (_, value) => value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value
  const rows = entries.map(entry => JSON.stringify(entry, canonical)).sort()
  return createHash("sha256").update(JSON.stringify(rows)).digest("hex")
}
