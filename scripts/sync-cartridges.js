import { createHash } from "node:crypto"
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

// Copies Kriya's 16 role cartridges into cartridges/index.json, and Kriya's
// default skills (kriya-*) and Editing Studio skills (kriya-edit-*) into
// kriya-skills/index.json with their notices, so they work with Kriya
// unreachable (Standalone Mode). Kriya's skills-harness/ stays the source: run
// `node scripts/sync-cartridges.js <path to the Kriya repository>` after a
// skill changes there, and commit the result with cartridges/SOURCE.md.
// tests/crew.test.js and tests/standalone-skills.test.js check every body
// against its sha256.

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..")
const kriya = resolve(process.argv[2] ?? join(ROOT, "..", "Kriya-Tavi"))
const roles = JSON.parse(readFileSync(join(ROOT, "contract", "contract.json"), "utf8")).cartridgeIds.roles

// What Kriya serves (lib/skill-engine.ts readSkill): the text after the frontmatter, trimmed
function bodyOf(id, max) {
  const raw = readFileSync(join(kriya, "skills-harness", id, "SKILL.md"), "utf8")
  const body = /^---\n[\s\S]*?\n---\n([\s\S]*)$/.exec(raw)?.[1].trim()
  if (!body) throw new Error(`${id}: SKILL.md has no frontmatter or no body.`)
  if (body.length > max) throw new Error(`${id}: the body is longer than its limit.`)
  return body
}
const sha = (text) => createHash("sha256").update(text).digest("hex")

const items = roles.map((role) => {
  const id = `kriya-role-${role}`
  const manifest = JSON.parse(readFileSync(join(kriya, "skills-harness", id, "kriya.json"), "utf8"))
  const { id: _id, ...cartridge } = JSON.parse(readFileSync(join(kriya, "skills-harness", "cartridges", `${id}.json`), "utf8"))
  const body = bodyOf(id, cartridge.maxPromptChars)
  return { id, name: manifest.name, description: manifest.description, version: manifest.version, cartridge, body, sha256: sha(body) }
})
writeFileSync(join(ROOT, "cartridges", "index.json"), `${JSON.stringify({ kind: "kriya-cartridges", items }, null, 2)}\n`)
console.log(`sync-cartridges: ${items.length} cartridges from ${kriya}`)

// Default skills (every device) and Editing Studio skills (only with KRIYA_EDIT on), never the role cartridges
const skills = readdirSync(join(kriya, "skills-harness"))
  .filter((id) => /^kriya-[a-z0-9-]+$/.test(id) && !id.startsWith("kriya-role-"))
  .sort()
  .map((id) => {
    const m = JSON.parse(readFileSync(join(kriya, "skills-harness", id, "kriya.json"), "utf8"))
    if (m.id !== id || m.status !== "active") return null
    const body = bodyOf(id, m.limits.maxChars)
    return { id, name: m.name, description: m.description, version: m.version, keywords: m.activation?.keywords ?? [], editing: id.startsWith("kriya-edit-"), license: m.license, body, sha256: sha(body) }
  })
  .filter(Boolean)
mkdirSync(join(ROOT, "kriya-skills"), { recursive: true })
writeFileSync(join(ROOT, "kriya-skills", "index.json"), `${JSON.stringify({ kind: "kriya-skills", items: skills }, null, 2)}\n`)
copyFileSync(join(kriya, "skills-harness", "NOTICES.md"), join(ROOT, "kriya-skills", "NOTICES.md"))
console.log(`sync-cartridges: ${skills.length} Kriya skills (${skills.filter((s) => s.editing).length} for the Editing Studio)`)
