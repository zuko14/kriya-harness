import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { createRequire } from "node:module"
import { pathToFileURL } from "node:url"
import { dirname, join, relative, resolve } from "node:path"

import { PACKAGE_ROOT, kriyaHome, writeAtomic } from "./paths.js"
import { catalogIdentity } from "./catalog-identity.js"
import { rankSkills } from "./intent.js"
import { offFor, projectRoot, safeRealpath as realPath } from "./skill-switches.js"

// `kriya skills`: local SKILL.md skills (superpowers, ponytail, ECC, your
// own) for the agent on this machine. DSH reads them from the folder's
// .dsh/skills and .agents/skills, ~/.kriya/skills and ~/.agents/skills; Kriya
// account skills come on top through the kriya bundle (H7) and aren't listed.

const require = createRequire(join(PACKAGE_ROOT, "package.json"))

/** Where `kriya skills link` puts skills: DSH_HOME/skills for every Kriya profile. */
export const skillsDir = () => join(kriyaHome(), "skills")

// The catalog renders at most this much of each description (dsh-tool-skill's
// catalogDescriptionMaxLength default), plus the name
const CATALOG_DESCRIPTION = 500

// Keep the durable source entries intact: DSH hashes them before publishing an update.
// Only shorten the already escaped display lines, never a loaded skill or user message.
export function catalogSnapshot() {
  const last = new WeakMap()
  return (session, messages) => {
    if (!session) return messages
    let previous = last.get(session)
    return messages.map(message => {
      const { kind, entries } = message.source ?? {}
      if (kind !== "skill-catalog" || !Array.isArray(entries)) return message
      const identity = catalogIdentity(entries)
      const unchanged = previous === identity
      previous = identity
      last.set(session, identity)
      if (!unchanged || !Array.isArray(message.content)) return message
      return { ...message, content: message.content.map(part => part.type !== "text" ? part : {
        ...part, text: part.text.replace("The available skill catalog changed", "The available skill catalog is unchanged"),
      }) }
    })
  }
}

export function compactSkillCatalog(message, query) {
  const entries = message.source?.entries
  if (message.source?.kind !== "skill-catalog" || !Array.isArray(entries) || entries.length < 50) return message
  const keep = new Set(rankSkills(String(query ?? "").slice(0, 4096), entries).slice(0, 10).map(r => r.name))
  const names = new Set(entries.map(e => e.name))
  const content = message.content.map(part => {
    if (part.type !== "text") return part
    const text = part.text.replace(/^- `([^`\n]+)`: (.+)$/gm, (line, name, description) => {
      if (!names.has(name) || keep.has(name) || description.length <= 72) return line
      const short = Array.from(description).slice(0, 72).join("").replace(/&[a-z]*$/i, "").trimEnd()
      return "- `" + name + "`: " + short + "…"
    })
    return { ...part, text }
  })
  return { ...message, content }
}
/** DSH's root labels, as folders a person recognises. */
export const SKILL_ROOTS = {
  "project-dsh": ".dsh/skills (this project)",
  "project-agents": ".agents/skills (this project)",
  custom: "custom folder",
  "user-dsh": "~/.kriya/skills",
  "user-agents": "~/.agents/skills",
}

/** Above this many catalog characters, `kriya skills` warns about the cost. */
export const HEAVY_CATALOG = 40_000

// Windows: a directory symlink needs administrator rights or Developer Mode; a junction doesn't
const LINK_TYPE = process.platform === "win32" ? "junction" : "dir"

/**
 * Removes a link itself, never what it points to. A Windows junction reports
 * as a directory, so unlink can refuse it; rmdir removes the junction only.
 * Missing: nothing to do.
 */
export function removeLink(path) {
  try {
    unlinkSync(path)
  } catch (error) {
    if (error?.code === "ENOENT") return
    if (process.platform !== "win32" && error?.code !== "EISDIR" && error?.code !== "EPERM") throw error
    rmdirSync(path)
  }
}

const isLink = (path) => {
  try {
    return lstatSync(path).isSymbolicLink()
  } catch {
    return false
  }
}

// A plugin cache pins each version in its own folder
// (…/plugins/cache/<marketplace>/<plugin>/<version>/<path>): an update
// deletes the old folder and every link into it breaks.
const VERSIONED = /^(.*[\\/]plugins[\\/]cache[\\/][^\\/]+[\\/][^\\/]+)[\\/]([^\\/]+)[\\/](.+)$/

/**
 * Re-points links in ~/.kriya/skills whose plugin moved to a new version to
 * the newest version that still has the same skill. Anything else (a folder
 * of yours, a link that works, a source that is really gone) is left alone.
 * @returns {string[]} the names re-pointed
 */
export function relinkMovedSkills() {
  const dir = skillsDir()
  if (!existsSync(dir)) return []
  const fixed = []
  for (const name of readdirSync(dir)) {
    const at = join(dir, name)
    if (!isLink(at) || existsSync(at)) continue
    const match = VERSIONED.exec(resolve(dir, readlinkSync(at)))
    if (!match) continue
    const [, plugin, gone, rest] = match
    let versions
    try {
      versions = readdirSync(plugin).filter((v) => v !== gone && existsSync(join(plugin, v, rest, "SKILL.md")))
    } catch {
      continue
    }
    if (!versions.length) continue
    const newest = versions
      .map((v) => ({ v, t: statSync(join(plugin, v)).mtimeMs }))
      .sort((a, b) => b.t - a.t)[0].v
    // Swap the link in one rename so the agent never sees it missing; one link that can't be swapped never stops the others
    const temp = join(dir, `.${name}.kriya-relink`)
    try {
      removeLink(temp)
      symlinkSync(join(plugin, newest, rest), temp, LINK_TYPE)
      // Windows can't rename a junction over another: the broken one goes first
      if (process.platform === "win32") removeLink(at)
      renameSync(temp, at)
      fixed.push(name)
    } catch {
      try {
        removeLink(temp)
      } catch {
        // Left for the next look; never fatal
      }
    }
  }
  return fixed
}

/**
 * The skills the agent's catalog gets in `cwd`, read by DSH's own provider so
 * this never disagrees with it. A name in several roots: the lower rank wins.
 * shortcut: a minimal stand-in for DSH's Context (logger, get, effect, on);
 * the exact DSH pin and tests/local-skills.test.js catch a change on upgrade.
 * @param {string} cwd
 * @param {{ agentsHome?: string }} [roots]
 */
export async function visibleSkills(cwd, roots = {}) {
  relinkMovedSkills()
  // A file URL, not a path: on Windows import("D:\\…") reads "d:" as a URL scheme and fails
  const { FileSystemSkillProvider } = await import(pathToFileURL(require.resolve("@deepseek-ai/dsh-skill-filesystem")).href)
  const warnings = []
  const note = (...args) => warnings.push(args.map(String).join(" "))
  // DSH calls both ctx.logger(name) and ctx.logger.warn(...)
  const logger = Object.assign(() => logger, { warn: note, error: note, info() {}, debug() {} })
  const ctx = { logger, get: () => undefined, effect() {}, on: () => () => {} }
  const provider = new FileSystemSkillProvider(
    ctx,
    { invalidate() {}, signal: new AbortController().signal },
    { dshHome: kriyaHome(), agentsHome: roots.agentsHome, watch: false }
  )
  const found = [...(await provider.list({ cwd }))].sort((a, b) => a.rank - b.rank)
  const skills = []
  const shadowed = []
  const real = (skill) => safeRealpath(skill.locator?.path ?? "") ?? skill.locator?.path
  for (const skill of found) {
    const winner = skills.find((s) => s.name === skill.name)
    if (!winner) skills.push(skill)
    // The same file seen from two roots (a project at ~ makes ~/.agents/skills both) is one skill, not a copy
    else if (real(winner) !== real(skill)) shadowed.push(skill)
  }
  // Turned off (src/skill-switches.js): listed, but out of the catalog
  const off = offFor(cwd)
  const chars = (s) => s.name.length + Math.min(s.description.replace(/\s+/g, " ").trim().length, CATALOG_DESCRIPTION)
  const invocable = skills.filter((s) => s.invocation?.modelInvocable !== false)
  const catalogChars = invocable.filter((s) => !off.has(s.name)).reduce((n, s) => n + chars(s), 0)
  const offChars = invocable.filter((s) => off.has(s.name)).reduce((n, s) => n + chars(s), 0)
  // Links in ~/.kriya/skills whose target is gone (a plugin updated or moved)
  const dir = skillsDir()
  const broken = existsSync(dir)
    ? readdirSync(dir).filter((name) => isLink(join(dir, name)) && !existsSync(join(dir, name)))
    : []
  // DSH's "failed to follow symbolic link" for those says the same thing again
  const said = broken.map((name) => join(dir, name))
  const rest = warnings.filter((w) => !(/symbolic link/.test(w) && said.some((path) => w.includes(`${path} `))))
  return { skills, shadowed, catalogChars, offChars, off, broken, warnings: rest }
}

export class SkillsError extends Error {}

/**
 * Links each `<name>/SKILL.md` bundle in `folder` into ~/.kriya/skills. A name
 * already there is left alone (yours, or linked before). Links, not copies,
 * so a `git pull` of the source reaches the agent.
 * @param {string} folder
 * @param {string[]} [only] names to link; all by default
 */
export function linkSkills(folder, only) {
  const from = resolve(folder)
  if (!existsSync(from)) throw new SkillsError(`${folder}: no such folder`)
  const bundles = readdirSync(from).filter((name) => existsSync(join(from, name, "SKILL.md")))
  if (only) {
    const unknown = only.filter((name) => !bundles.includes(name))
    if (unknown.length) throw new SkillsError(`not a skill in ${folder}: ${unknown.join(", ")}`)
  }
  if (bundles.length === 0) throw new SkillsError(`${folder} has no <name>/SKILL.md skills`)
  const target = skillsDir()
  mkdirSync(target, { recursive: true })
  const linked = []
  const kept = []
  for (const name of only ?? bundles) {
    const at = join(target, name)
    if (existsSync(at) || isLink(at)) {
      kept.push(name)
      continue
    }
    symlinkSync(join(from, name), at, LINK_TYPE)
    linked.push(name)
  }
  return { linked, kept }
}

/** Removes a linked skill; a real folder in ~/.kriya/skills is never deleted. */
export function unlinkSkill(name) {
  // A skill name, never a path out of ~/.kriya/skills
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(name)) throw new SkillsError(`${name} isn't a skill name`)
  const at = join(skillsDir(), name)
  if (!isLink(at)) {
    throw new SkillsError(
      existsSync(at) ? `${name} is a folder, not a link; remove it yourself if you mean to` : `${name} isn't linked`
    )
  }
  removeLink(at)
}

/* ─────────────────────── the Skills page (plugins/skills) ─────────────────────── */

/** A skill name as DSH accepts it: kebab-case. */
export const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
/** The largest SKILL.md the Skills page saves. */
export const MAX_SKILL_BYTES = 64 * 1024

const named = (name) => {
  if (typeof name !== "string" || !SKILL_NAME.test(name)) throw new SkillsError("That isn't a skill name.")
  return name
}

// linked: a link into ~/.kriya/skills or a project root (editing would change
// its source, a plugin or a repository); yours: a real folder you own
function describe(skill, off = new Map()) {
  const folder = skill.locator?.directory ?? dirname(skill.locator?.path ?? "")
  const linked = isLink(folder)
  return {
    name: skill.name,
    description: skill.description.replace(/\s+/g, " ").trim(),
    where: SKILL_ROOTS[skill.source] ?? skill.source,
    source: skill.source,
    path: skill.locator?.path ?? null,
    linked,
    linkTarget: linked ? safeRealpath(folder) : null,
    // A link in ~/.kriya/skills can become your own copy; elsewhere it can't
    canCopy: linked && skill.source === "user-dsh",
    editable: !linked && Boolean(skill.locator?.path),
    modelInvocable: skill.invocation?.modelInvocable !== false,
    userInvocable: skill.invocation?.userInvocable !== false,
    // "on", "off-here" (this project) or "off-everywhere"
    state: off.has(skill.name) ? `off-${off.get(skill.name)}` : "on",
  }
}

// skill-switches' resolver (realpathSync.native on Windows: 8.3 names, letter case); null when nothing is there
const safeRealpath = (path) => (path && existsSync(path) ? realPath(path) : null)

/** Everything the Skills page shows for the folder the agent works in. */
export async function skillsPage(cwd, roots = {}) {
  const seen = await visibleSkills(cwd, roots)
  return {
    skills: seen.skills.map((s) => describe(s, seen.off)),
    shadowed: seen.shadowed.map((s) => ({ ...describe(s, seen.off), usedFrom: describe(seen.skills.find((w) => w.name === s.name) ?? s).where })),
    broken: seen.broken,
    warnings: seen.warnings,
    catalogChars: seen.catalogChars,
    catalogTokens: Math.round(seen.catalogChars / 4),
    // What the skills turned off would cost on every request
    offTokens: Math.round(seen.offChars / 4),
    project: projectRoot(cwd),
    heavy: seen.catalogChars > HEAVY_CATALOG,
    skillsDir: skillsDir(),
  }
}

async function find(cwd, name, roots) {
  const { skills } = await visibleSkills(cwd, roots)
  const skill = skills.find((s) => s.name === named(name))
  if (!skill) throw new SkillsError(`No skill named ${name} here.`)
  return skill
}

/** One skill's SKILL.md, found through the catalog (never a path from the caller). */
export async function readSkillFile(cwd, name, roots = {}) {
  const skill = await find(cwd, name, roots)
  return { ...describe(skill, offFor(cwd)), content: readFileSync(skill.locator.path, "utf8") }
}

const frontmatterName = (content) => /^---\r?\n[\s\S]*?^name:\s*["']?([^"'\r\n]+?)["']?\s*$/m.exec(content)?.[1]

/**
 * Saves a skill you own. DSH's parser checks the result: if it would drop the
 * skill (bad frontmatter), the old file goes back and its warning is returned.
 */
export async function saveSkillFile(cwd, name, content, roots = {}) {
  if (typeof content !== "string") throw new SkillsError("Nothing to save.")
  if (Buffer.byteLength(content) > MAX_SKILL_BYTES) throw new SkillsError("A skill can be at most 64 KB.")
  const skill = await find(cwd, name, roots)
  const info = describe(skill)
  if (!info.editable) {
    throw new SkillsError(
      info.canCopy
        ? "This skill is linked from elsewhere. Make your own copy first, so the source stays as it is."
        : "This skill is linked from elsewhere; edit it where it comes from."
    )
  }
  if (frontmatterName(content) !== name) {
    throw new SkillsError(`Keep "name: ${name}" in the frontmatter; to rename, create a new skill.`)
  }
  // The file must really live in the skill's own folder (no link out of it)
  const file = skill.locator.path
  const real = safeRealpath(file)
  if (!real || relative(safeRealpath(dirname(file)), real).startsWith("..")) {
    throw new SkillsError("This skill's file is a link; edit it where it comes from.")
  }
  const before = readFileSync(file, "utf8")
  // The mode a plain write would give: it is the person's own skill file, not one of Kriya's
  writeAtomic(file, content, 0o666)
  const after = await visibleSkills(cwd, roots)
  if (!after.skills.some((s) => s.name === name)) {
    writeAtomic(file, before, 0o666)
    const why = after.warnings.find((w) => w.includes(file) || w.includes(name)) ?? after.warnings[0]
    throw new SkillsError(`Not saved: the agent couldn't read it${why ? ` (${why})` : ""}. Your previous version is kept.`)
  }
  return readSkillFile(cwd, name, roots)
}

/** Turns a link in ~/.kriya/skills into your own folder, a copy of its source. */
export async function copySkill(cwd, name, roots = {}) {
  const at = join(skillsDir(), named(name))
  if (!isLink(at)) throw new SkillsError(`${name} isn't a linked skill in ${skillsDir()}.`)
  const source = safeRealpath(at)
  if (!source) throw new SkillsError(`${name}'s source folder is gone; unlink it.`)
  const temp = join(skillsDir(), `.${name}.kriya-copy`)
  rmSync(temp, { recursive: true, force: true })
  cpSync(source, temp, { recursive: true, dereference: true })
  removeLink(at)
  renameSync(temp, at)
  return readSkillFile(cwd, name, roots)
}

/** A new skill of yours in ~/.kriya/skills, with a starting outline. */
export async function createSkill(cwd, name, description, roots = {}) {
  named(name)
  const text = typeof description === "string" ? description.replace(/\s+/g, " ").trim() : ""
  if (text.length < 10) throw new SkillsError("Say when the agent should use it (at least 10 characters).")
  if (text.length > 1000) throw new SkillsError("Keep the description under 1,000 characters.")
  const { skills } = await visibleSkills(cwd, roots)
  if (skills.some((s) => s.name === name)) throw new SkillsError(`There's already a skill named ${name}.`)
  const folder = join(skillsDir(), name)
  if (existsSync(folder) || isLink(folder)) throw new SkillsError(`${folder} already exists.`)
  mkdirSync(folder, { recursive: true })
  writeFileSync(
    join(folder, "SKILL.md"),
    `---\nname: ${name}\ndescription: ${JSON.stringify(text)}\n---\n\n# ${name}\n\nWrite how to do this job well: the steps, what to check, and what to avoid.\n`
  )
  return readSkillFile(cwd, name, roots)
}
