import { existsSync, lstatSync, mkdirSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"

import { redactLine } from "./critic.js"
import { visible } from "./expectations.js"
import { checkGateCommand, COMMAND_GATES, gateCommands, useGateCommand } from "./gate-commands.js"
import { commandsOf, parseHooks, projectHooksFile } from "./hooks.js"
import { kriyaHome, writeAtomic } from "./paths.js"
import { adoptRules, listRules, RULE } from "./rules.js"
import { projectRoot } from "./skill-switches.js"
import { checkStack, readStack, useStack } from "./stack.js"
import { sha256, trust, trustedText, trustFile, untrust } from "./trust.js"
import { checkCommand, confirmCheck, confirmedCheck } from "./verify.js"
import { projectKey } from "./runrecord.js"

// The project pack (Harness 4.0 H4-17, HXD-28): what one person confirmed for a project, in one readable file a
// teammate can accept. `.kriya/pack.json`:
//
//   { "version": 1,
//     "verify": "npm test",                                  the check (kriya verify use)
//     "gates": { "data": { "command": "…", "output": "…" } }, the gates' commands (kriya gates use)
//     "stack": { "app": "http://localhost:3000/", "db": "postgres://app:{password}@localhost/app", "services": { … } },
//     "rules": ["…"],                                        confirmed rules, word for word
//     "hooks": "<sha256 of .kriya/hooks.json>" }             trusted hooks, by their hash
//
// - A cloned pack does nothing. The person reads it and accepts it by the sha256 of its exact bytes; one other byte
//   is another pack. No session, tool or start accepts one, and a session's shell can't (bin/kriya.js personOnly).
// - Everything in it goes through the checks the person's own commands go through, all before anything is saved.
// - A key that isn't above is an error, so it can't carry a permission, a mode, an approval or a secret.

export const PACK_FILE = ".kriya/pack.json"
const MAX_BYTES = 32 * 1024
const MAX_RULES = 50
const PASSWORD = "{password}"

export class PackError extends Error {}
const bad = (why) => new PackError(`${PACK_FILE}: ${why}`)

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v)
function onlyKeys(value, allowed, where) {
  if (!isObject(value)) throw bad(`${where} must be an object.`)
  const other = Object.keys(value).filter((k) => !allowed.includes(k))
  if (other.length) throw bad(`${where} has ${other.map((k) => JSON.stringify(k)).join(", ")}, which a pack can't hold. It takes ${allowed.join(", ")}: never a secret, an approval, a mode or a permission.`)
}

/** Whether a command or address holds a value that shouldn't be in a shared file. `$NAME` and {password} are fine */
const holdsSecret = (text, env = {}) => {
  const plain = text.replaceAll(PASSWORD, "").replace(/\$\{?\w+\}?/g, "")
  return redactLine(plain, env) !== plain || /pass(?:word|wd)\w*["']?\s*[:=]\s*["']?[^\s"']/i.test(plain) || /[?&][^=&]*(?:pass|secret|token|key)[^=&]*=/i.test(plain)
}

/** Every text in the pack is what it looks like, and none is a secret */
function plainTexts(value, where, env) {
  if (typeof value === "string") {
    if (visible(value) !== value) throw bad(`${where} has a character that doesn't show.`)
    // A rule is prose ("password: never log it"), so only a real value counts there
    if (where.startsWith("rules") ? redactLine(value, env) !== value : holdsSecret(value, env)) throw bad(`${where} looks like it holds a secret, and this file is shared. Take the value out, or name a variable ($NAME).`)
  } else if (value && typeof value === "object") for (const [key, v] of Object.entries(value)) plainTexts(v, `${where ? `${where}.` : ""}${visible(key)}`, env)
}

// A gate's saved settings as the options of `kriya gates use`
const optionsOf = ({ command: _, ...saved }) => Object.fromEntries(Object.entries(saved).map(([k, v]) => [k, k === "key" || k === "required" ? [v].flat().join(",") : k === "max" || k === "min" ? Object.entries(v ?? {}).map(([n, x]) => `${n}=${x}`) : v]))
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

/** What the commands' own checks refuse is refused here in the pack's name */
function checked(where, work) {
  try {
    return work()
  } catch (error) {
    if (error instanceof PackError || error instanceof TypeError) throw bad(`${where} can't be read.`)
    throw bad(`${where}: ${error.message}`)
  }
}

const withPassword = (url) => url.includes(PASSWORD)
const stackArgs = ({ app, db, services = {} }) => ({ app, db: db?.replace(PASSWORD, "x"), services: Object.entries(services).map(([n, url]) => `${n}=${String(url).replace(PASSWORD, "x")}`) })

/** The pack in `text`, checked whole, or a PackError. `env`: whose secret-named variables to look for */
export function parsePack(text, { env = {} } = {}) {
  if (Buffer.byteLength(text) > MAX_BYTES) throw bad("it is over 32 KB.")
  let pack
  try {
    pack = JSON.parse(text)
  } catch {
    throw bad("it isn't valid JSON.")
  }
  onlyKeys(pack, ["version", "verify", "gates", "stack", "rules", "hooks"], "the pack")
  // JSON takes a key given twice silently, and \u0063 is a "c" nobody reads as one: what is read must be what is shown
  if ((text.match(/"(?:[^"\\]|\\.)*"|[^\s"]+/g) ?? []).join("") !== JSON.stringify(pack)) throw bad("a key is there twice, or something is written in a roundabout way.")
  if (pack.version !== 1) throw bad("this Kriya reads version 1.")
  plainTexts(pack, "", env)
  if (pack.verify !== undefined) checked("verify", () => checkCommand(pack.verify))
  if (pack.gates !== undefined) {
    onlyKeys(pack.gates, Object.keys(COMMAND_GATES), "gates")
    for (const [gate, saved] of Object.entries(pack.gates)) {
      onlyKeys(saved, ["command", ...COMMAND_GATES[gate].options, "timeoutMin"], `gates.${gate}`)
      const { confirmedAt: _, ...entry } = checked(`gates.${gate}`, () => checkGateCommand(gate, saved.command, optionsOf(saved)))
      const odd = Object.keys(saved).find((k) => !same(saved[k], entry[k]))
      if (odd) throw bad(`gates.${gate}.${odd} isn't a value kriya gates use would save.`)
    }
  }
  if (pack.stack !== undefined) {
    onlyKeys(pack.stack, ["app", "db", "services"], "stack")
    if (pack.stack.services !== undefined && !isObject(pack.stack.services)) throw bad("stack.services must be an object of names and addresses.")
    checked("stack", () => checkStack("", stackArgs(pack.stack)))
  }
  if (pack.rules !== undefined && (!Array.isArray(pack.rules) || pack.rules.length > MAX_RULES || !pack.rules.every((r) => typeof r === "string" && r.trim() && r.length <= RULE && !/[\r\n]/.test(r)))) throw bad(`rules is a list of at most ${MAX_RULES} lines, each at most ${RULE} characters.`)
  if (pack.hooks !== undefined && !/^[0-9a-f]{64}$/.test(pack.hooks)) throw bad("hooks is the sha256 of .kriya/hooks.json.")
  if (Object.keys(pack).length === 1) throw bad("it says nothing.")
  return pack
}

const packPath = (root) => join(root, ...PACK_FILE.split("/"))
// Beside the trusted hashes, where no tool reads or writes (plugins/keyguard)
const acceptedPath = (root, home) => join(dirname(trustFile(home)), "packs", `${projectKey(root)}.json`)
const bytes = (path) => {
  try {
    return readFileSync(path)
  } catch {
    return undefined
  }
}

/**
 * The project's pack as it is now, or undefined. `accepted`: these exact bytes are the ones the person accepted;
 * `before`: the text accepted last, when it was another
 * @returns {{ text: string, id: string, accepted: boolean, before?: string, pack?: any, error?: string } | undefined}
 */
export function readPack(cwd, home = kriyaHome()) {
  const root = projectRoot(cwd)
  const now = bytes(packPath(root))
  if (!now) return undefined
  const last = bytes(acceptedPath(root, home))
  const text = now.toString("utf8")
  const found = { text, id: sha256(now), accepted: Boolean(last?.equals(now)), ...(last && !last.equals(now) && { before: last.toString("utf8") }) }
  try {
    return { ...found, pack: parsePack(text) }
  } catch (error) {
    if (!(error instanceof PackError)) throw error
    return { ...found, error: error.message }
  }
}

// A checkout on Windows may write other line ends; in JSON they mean nothing
const hooksHash = (content) => sha256(content.toString("utf8").replace(/\r\n/g, "\n"))

/** What the person confirmed here, as a pack, and what stays on this computer */
export function buildPack(cwd) {
  const root = projectRoot(cwd)
  const left = []
  const pack = { version: 1 }
  const check = confirmedCheck(root)
  if (check?.starter) left.push("the starter check: it is made of what this project does on this computer")
  else if (check?.auto) left.push("the check Kriya picked by itself: confirm one with kriya verify use")
  else if (check && check.source !== "KRIYA_VERIFY_CHECK") pack.verify = check.command
  const gates = Object.fromEntries(Object.entries(gateCommands(root)).map(([gate, { confirmedAt: _, ...saved }]) => [gate, saved]))
  if (Object.keys(gates).length) pack.gates = gates
  const { app, db, services, cluster, data, artifacts, device } = readStack(root)
  // Not through URL: it would write {password} in its own code
  const open = (url) => url.replace(/^([^:]+:\/\/[^:@/]*):[^@/]*@/, `$1:${PASSWORD}@`)
  const stack = { ...(app && { app }), ...(db && { db: open(db) }), ...(services && { services: Object.fromEntries(Object.entries(services).map(([n, url]) => [n, open(url)])) }) }
  if (Object.keys(stack).length) pack.stack = stack
  if (cluster || data || artifacts || device) left.push("the stack's cluster, folders and device: they are this computer's own")
  const rules = listRules(root).confirmed
  if (rules.length) pack.rules = rules
  const hooks = projectHooksFile(root)
  const trusted = trustedText(hooks)
  if (trusted !== null) pack.hooks = hooksHash(Buffer.from(trusted))
  else if (existsSync(hooks)) left.push(".kriya/hooks.json: you haven't trusted it")
  return { pack, left }
}

/** The person writes the pack. Never committed by Kriya; never over a teammate's changes they haven't accepted */
export function writePack(cwd, home = kriyaHome()) {
  const root = projectRoot(cwd)
  const { pack, left } = buildPack(root)
  if (Object.keys(pack).length === 1) throw new PackError("You haven't confirmed anything here yet that a pack can hold: a check, a gate's command, a stack, a rule or hooks.")
  const text = `${JSON.stringify(pack, null, 2)}\n`
  parsePack(text, { env: process.env })
  const file = packPath(root)
  // A link here could lead anywhere the person can write
  for (const path of [dirname(file), file]) if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw new PackError(`${path} is a link; nothing was written.`)
  const now = readPack(root, home)
  if (now && !now.accepted) throw new PackError("The pack here isn't one you accepted, so it isn't written over. Read it with kriya pack, then accept it or delete the file.")
  mkdirSync(dirname(file), { recursive: true })
  writeAtomic(file, text, 0o644)
  keep(root, Buffer.from(text), home)
  return { file, pack, left }
}

function keep(root, content, home) {
  mkdirSync(dirname(acceptedPath(root, home)), { recursive: true, mode: 0o700 })
  writeAtomic(acceptedPath(root, home), content)
}

/** The project's hooks file as the pack names it: its commands, or why accepting must wait */
function packHooks(root, pack) {
  if (!pack.hooks) return undefined
  const file = projectHooksFile(root)
  const content = bytes(file)
  if (!content) return { error: "the pack names hooks, and there is no .kriya/hooks.json" }
  if (hooksHash(content) !== pack.hooks) return { error: ".kriya/hooks.json isn't the one the pack names" }
  try {
    return { file, content, commands: commandsOf(parseHooks(content.toString("utf8"), { v2: true })) }
  } catch (error) {
    return { error: error.message }
  }
}

/**
 * The person accepts the pack they read, by the sha256 of its bytes. Everything is checked before anything is saved.
 * @returns {{ done: string[], yours: string[] }} what is confirmed now, and what still needs this person's own value
 */
export function acceptPack(cwd, id, home = kriyaHome()) {
  const root = projectRoot(cwd)
  const found = readPack(root, home)
  if (!found) throw new PackError(`This project has no ${PACK_FILE}.`)
  if (found.error) throw new PackError(found.error)
  if (found.id !== String(id).toLowerCase()) throw new PackError("The pack here isn't the one with that hash; one changed byte is enough. Read it again: kriya pack.")
  const { pack } = found
  const hooks = packHooks(root, pack)
  if (hooks?.error) throw new PackError(`Nothing was accepted: ${hooks.error}.`)
  const done = []
  const yours = []
  if (hooks) {
    // What is trusted must be what was read just now
    if (trust(hooks.file, home) !== sha256(hooks.content)) {
      untrust(hooks.file, home)
      throw new PackError("Nothing was accepted: .kriya/hooks.json changed just now.")
    }
    done.push(`hooks: ${hooks.commands.length} trusted`)
  }
  if (pack.verify) done.push(`check: ${confirmCheck(root, pack.verify).command}`)
  for (const [gate, saved] of Object.entries(pack.gates ?? {})) done.push(`${COMMAND_GATES[gate].id}: ${useGateCommand(root, gate, saved.command, optionsOf(saved)).command}`)
  if (pack.stack) {
    const { app, db, services = {} } = pack.stack
    const plain = { app, db: db && !withPassword(db) ? db : undefined, services: Object.fromEntries(Object.entries(services).filter(([, url]) => !withPassword(url))) }
    if (plain.app || plain.db || Object.keys(plain.services).length) {
      useStack(root, stackArgs(plain))
      done.push("stack")
    }
    if (db && withPassword(db)) yours.push(`kriya stack use --db "${db}"`)
    for (const [name, url] of Object.entries(services)) if (withPassword(url)) yours.push(`kriya stack use --service "${name}=${url}"`)
  }
  if (pack.rules) done.push(`rules: ${adoptRules(root, pack.rules).length} new of ${pack.rules.length}`)
  keep(root, Buffer.from(found.text), home)
  return { done, yours }
}

/* ───────────────── showing it ───────────────── */

/** What accepting would run or change here, commands first, each beside what is confirmed now */
export function packEffects(cwd, pack) {
  const root = projectRoot(cwd)
  const beside = (next, now) => (now === undefined ? next : now === next ? `${next}  (as you have it)` : `${next}\n      replaces yours: ${visible(now)}`)
  const lines = []
  if (pack.verify) lines.push(`check: ${beside(pack.verify, confirmedCheck(root)?.command)}`)
  for (const [gate, saved] of Object.entries(pack.gates ?? {})) lines.push(`${COMMAND_GATES[gate].id}: ${beside(saved.command, gateCommands(root)[gate]?.command)}`)
  const hooks = packHooks(root, pack)
  if (hooks?.error) lines.push(`hooks: can't be accepted, ${hooks.error}`)
  for (const c of hooks?.commands ?? []) lines.push(`hook ${c.event} (${visible(c.matcher)}): ${visible(c.command ?? `asks a model: ${c.prompt}`)}`)
  if (pack.stack) lines.push(`stack: ${[pack.stack.app, pack.stack.db, ...Object.values(pack.stack.services ?? {})].filter(Boolean).join(", ")}`)
  if (pack.rules) lines.push(`rules the agent will read: ${pack.rules.length}`)
  return lines
}

/** The changed middle of two texts, old lines then new ones: nothing that differs is left out */
export function packDiff(before, now) {
  const [a, b] = [before.split("\n"), now.split("\n")]
  let top = 0
  while (top < a.length && top < b.length && a[top] === b[top]) top++
  let end = 0
  while (end < a.length - top && end < b.length - top && a.at(-1 - end) === b.at(-1 - end)) end++
  return [...a.slice(top, a.length - end).map((l) => `- ${visible(l)}`), ...b.slice(top, b.length - end).map((l) => `+ ${visible(l)}`)].join("\n")
}

/** One line for the start of Kriya, when there is a pack the person hasn't accepted as it is */
export function packNotice(cwd, home = kriyaHome()) {
  const root = projectRoot(cwd)
  if (!existsSync(packPath(root))) return undefined
  const found = readPack(root, home)
  return !found || found.accepted ? undefined : `this project's pack ${found.before ? "changed since you accepted it" : "isn't accepted"}, so nothing in it applies${found.before ? " beyond what you accepted" : ""}: kriya pack shows it.`
}
