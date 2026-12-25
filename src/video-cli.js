import { resolve } from "node:path"

import { amountText, compact, readLedger, report, tokensOf } from "./activity-stats.js"
import { addServer, readServers, serversDamage, ServersError, updateServer } from "./my-mcp.js"
import { kriyaHome } from "./paths.js"
import { look, readiness, takeIn } from "./video-footage.js"
import { addFolder, folders, preview, removeFolder } from "./video-import.js"
import { listBindings, styleText } from "./video-session.js"
import { addNote, addProject, addStyle, confirmItem, copyStyle, editProject, editStyle, forgetItem, FORMATS, pinItem, PRESETS, readAll, readKind, removeProject, STYLE_LISTS, STYLE_TEXTS, VideoError } from "./video-store.js"

// `kriya video` (Harness 4.x, H4-42; Kriya-Tavi docs/kriya-harness/upgrade_4.0/VIDEO_SPACE_SPEC.md): what Video Agent's
// page does, in a terminal. The whole command is the person's (bin/kriya.js); a session's agent is refused.

export const USAGE = `kriya video [list]                                  your projects
  add <folder> [--name <name>] [--format short|long|podcast|motion] [--make]
  show <project>                                    its footage, what was made, its styles
  footage <project> <file…>                         copies files into its footage/
  use <project> [<style>…]                          which styles go with it (none: no style)
  run <project> "<what it should be>" [--style <style>]… [--mode ask|auto|read]
  sessions                                          what ran, and what it cost
  remove <project>                                  off this list; the folder stays
  tools                                             FFmpeg, Whisper and the rest, on this computer
  styles | style <style>
  style new [--from short|long|podcast|motion] [--name <name>] [--set <field>=<text>]…
  style edit <style> --set <field>=<text>…          a list's lines are separated by ;
  style copy <style>
  notes | note "<words>" [--project <project>]
  confirm <id> [--read] | pin <id> | unpin <id> | forget <id>      a style or a note
  connectors                                        what Video sessions can use
  connect <name> [--url https://… [--key] | -- <program> [args…]]  for Video only, asks before it acts
  share <name> | unshare <name>                     a coding connector Video may use too
  guides | guides look <folder> | guides add <folder> <word> | guides remove <id>
Keys, sign-in, trust, limits and removing a connector: kriya mcp key | login | trust | limit | remove <name>.
A project or a style is named by its id, or by its name.`

const TAKES = new Set(["--name", "--format", "--style", "--mode", "--from", "--set", "--project", "--url"])
const FLAGS = new Set(["--make", "--read", "--key"])
const FIELDS = ["name", "format", "aspect", "shot", "loudness", ...Object.keys(STYLE_TEXTS), ...Object.keys(STYLE_LISTS)]

function words(args) {
  const values = { style: [], set: [] }
  const rest = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === "--") return { values, rest, program: args.slice(i + 1) }
    if (FLAGS.has(a)) values[a.slice(2)] = true
    else if (TAKES.has(a)) {
      if (args[i + 1] === undefined) throw new VideoError(`${a} needs a value.`)
      const key = a.slice(2)
      if (Array.isArray(values[key])) values[key].push(args[++i])
      else values[key] = args[++i]
    } else if (a.startsWith("--")) throw new VideoError(`There is no option ${a}. kriya video help lists what there is.`)
    else rest.push(a)
  }
  return { values, rest }
}

/** By id, or by a name only one of them has */
function named(kind, wanted, home) {
  const what = kind.slice(0, -1)
  if (!wanted) throw new VideoError(`Name the ${what}.`)
  const items = readKind(kind, home)
  const byId = items.filter((x) => x.id === wanted)
  const found = byId.length ? byId : items.filter((x) => x.name.toLowerCase() === wanted.toLowerCase())
  if (found.length > 1) throw new VideoError(`${found.length} ${kind} are called ${wanted}. Name it by its id: ${found.map((x) => x.id).join(", ")}.`)
  if (!found.length) throw new VideoError(`There is no ${what} ${wanted}.`)
  return found[0]
}
const kindOfId = (id) => (/^s[0-9a-f]{8}$/.test(id ?? "") ? "styles" : /^n[0-9a-f]{8}$/.test(id ?? "") ? "notes" : undefined)

const clock = (s) => (s === undefined ? "--:--" : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`)
const markOf = (x) => (x.confirmed ? (x.pinned ? "*" : " ") : "!")
const waits = (x) => (x.confirmed ? "" : `  (not confirmed${x.untrusted ? ", written after reading the web or a connector" : ""})`)

function fieldsOf(list) {
  const pairs = list.map((pair) => {
    const at = pair.indexOf("=")
    if (at < 1) throw new VideoError("--set wants <field>=<text>, as in --set loudness=-14.")
    const [key, value] = [pair.slice(0, at), pair.slice(at + 1)]
    if (!FIELDS.includes(key)) throw new VideoError(`A style has no ${key}. It has ${FIELDS.join(", ")}.`)
    return [key, Object.hasOwn(STYLE_LISTS, key) ? value.split(";") : value]
  })
  return Object.fromEntries(pairs)
}

/**
 * @param {string[]} args after `kriya video`
 * @param {{ say: (text: string) => void, run: (folder: string, value: string, brief: string, mode?: string) => Promise<number>, home?: string, env?: object }} io
 * @returns {Promise<number>} the exit code
 */
export async function videoCommand(args, { say, run, home = kriyaHome(), env = process.env }) {
  try {
    const { values: v, rest, program } = words(args)
    const [sub = "list", id, ...more] = rest
    const project = () => named("projects", id, home)

    if (sub === "list") {
      const items = readKind("projects", home)
      if (!items.length) say("No projects yet. Open a folder with footage: kriya video add <folder>")
      for (const p of items) say(`${p.id}  ${p.name}${p.format ? `, ${FORMATS[p.format].label.toLowerCase()}` : ""}\n           ${p.folder}`)
    } else if (sub === "add") {
      if (!id) throw new VideoError("Name the folder.")
      const p = addProject({ folder: resolve(id), name: v.name, format: v.format ?? null, create: v.make === true }, home)
      say(`${p.name} is in Video as ${p.id}. Look at it with kriya video show ${p.id}.`)
    } else if (sub === "show") {
      const p = project()
      const f = await look(p.folder, { env, waitMs: 20_000 })
      const line = (x) => `  ${clock(x.seconds).padStart(7)}  ${(x.width ? `${x.width}x${x.height}` : "").padEnd(10)}  ${x.file}${x.unread === "unread" ? "  (ffprobe can't read it)" : ""}`
      say(`${p.name}\n${p.folder}`)
      say(f.footage.length ? `Footage, for sessions to read only:\n${f.footage.map(line).join("\n")}` : "No footage yet: kriya video footage <project> <file…>")
      if (f.footage.some((x) => x.unread === "none")) say("  Length and frame need ffprobe: kriya video tools")
      if (f.more) say("  There is more in this folder than is listed.")
      if (f.made.length) say(`Made here:\n${f.made.map(line).join("\n")}`)
      const names = readKind("styles", home).filter((s) => p.styles.includes(s.id)).map((s) => s.name)
      say(names.length ? `Styles: ${names.join(", ")}` : "No style goes with it.")
    } else if (sub === "footage") {
      const p = project()
      if (!more.length) throw new VideoError("Name the files to copy in.")
      for (const file of more) say(`Copied to ${takeIn(p.folder, resolve(file)).file}`)
    } else if (sub === "use") {
      const p = project()
      const styles = more.map((s) => named("styles", s, home))
      const open = styles.find((s) => !s.confirmed)
      if (open) throw new VideoError(`${open.name} isn't confirmed yet: kriya video confirm ${open.id}`)
      editProject(p.id, { styles: styles.map((s) => s.id) }, home)
      say(styles.length ? `${p.name} goes with ${styles.map((s) => s.name).join(", ")}.` : `${p.name} goes with no style.`)
    } else if (sub === "run") {
      const p = project()
      const brief = more.join(" ").trim()
      if (!brief) throw new VideoError('Say what the video should be: kriya video run <project> "…"')
      if (v.mode && !["ask", "auto", "read"].includes(v.mode)) throw new VideoError("The mode is ask, auto or read.")
      const styles = v.style.map((s) => named("styles", s, home).id)
      return await run(p.folder, styles.length ? `${p.id}:${styles.join(",")}` : p.id, brief, v.mode)
    } else if (sub === "sessions") {
      const list = listBindings(home)
      if (!list.length) say("No Video session yet.")
      const ledger = list.length ? await readLedger(home) : undefined
      for (const s of list) {
        if (s.damaged) {
          say(`! ${s.damaged}`)
          continue
        }
        const r = report(ledger, { range: "all", session: s.session, limit: 1 })
        say(`${new Date(s.at).toLocaleString()}  ${s.name}${s.title ? `: ${s.title.slice(0, 60)}` : ""}\n  ${s.session}${r.totals.requests ? `, ${compact(tokensOf(r.totals))} tokens. ${amountText(r)}` : ""}${s.changed?.length ? `\n  ! Changed or gone while it worked: ${s.changed.join(", ")}` : ""}`)
      }
    } else if (sub === "remove") {
      const p = project()
      removeProject(p.id, home)
      say(`${p.name} is off the list. ${p.folder} is as it was.`)
    } else if (sub === "tools") {
      for (const t of await readiness({ env, fresh: true })) say(`${t.state === "ready" ? "ready   " : t.needed ? "missing " : "not here"}  ${`${t.name}${t.version ? ` ${t.version}` : ""}`.padEnd(22)}  ${t.what}${t.hint ? `. Install it yourself: ${t.hint}` : t.get ? `. Get it from ${t.get}` : ""}`)
    } else if (sub === "styles") {
      const items = readKind("styles", home)
      if (!items.length) say("No style yet: kriya video style new --from short")
      for (const s of items) say(`${markOf(s)} ${s.id}  ${s.name}${waits(s)}`)
    } else if (sub === "style") {
      const given = fieldsOf(v.set)
      if (id === "new") {
        if (v.from && !Object.hasOwn(PRESETS, v.from)) throw new VideoError(`Start from one of ${Object.keys(PRESETS).join(", ")}.`)
        const s = addStyle({ ...(v.from && PRESETS[v.from]), ...(v.name && { name: v.name }), ...given }, { home })
        say(`${s.name} is kept as ${s.id}.`)
      } else if (id === "edit") {
        if (!v.set.length) throw new VideoError("Nothing to change: give --set <field>=<text>.")
        say(`${editStyle(named("styles", more[0], home).id, given, home).name} is changed. Sessions that run already keep the style they started with.`)
      } else if (id === "copy") {
        const s = copyStyle(named("styles", more[0], home).id, home)
        say(`${s.name} is kept as ${s.id}.`)
      } else {
        const s = named("styles", id, home)
        say(`${s.id}${waits(s)}\n${styleText(s)}`)
      }
    } else if (sub === "notes") {
      const { projects, notes, errors } = readAll(home)
      if (errors.notes) throw new VideoError(errors.notes)
      if (!notes.length) say('No notes yet: kriya video note "<words>"')
      for (const n of notes) say(`${markOf(n)} ${n.id}  ${n.text}${n.project ? `  (only ${projects.find((p) => p.id === n.project)?.name ?? "a project that was removed"})` : ""}${waits(n)}`)
    } else if (sub === "note") {
      say(`Kept as ${addNote({ text: rest.slice(1).join(" "), project: v.project ? named("projects", v.project, home).id : null }, { home }).id}.`)
    } else if (["confirm", "pin", "unpin", "forget"].includes(sub)) {
      const kind = kindOfId(id)
      if (!kind) throw new VideoError(`Name a style or a note by its id: kriya video ${sub} <id>.`)
      if (sub === "confirm") confirmItem(kind, id, { read: v.read === true, home })
      else if (sub === "forget") forgetItem(kind, id, home)
      else pinItem(kind, id, sub === "pin", home)
      say({ confirm: "Confirmed: new sessions can use it.", forget: "Forgotten.", pin: "Pinned.", unpin: "Unpinned." }[sub])
    } else if (sub === "connectors") {
      const bad = serversDamage(home)
      if (bad) throw new VideoError(bad)
      const here = readServers(home).filter((s) => s.scope)
      if (!here.length) say("None. Video sessions work with this computer's tools only: kriya video connect <name> …")
      for (const s of here) say(`${s.id}  ${s.enabled ? "on" : "off"}, ${s.trust === "ask" ? "asks before it acts" : "acts without asking"}${s.scope === "both" ? ", coding sessions use it too" : ""}\n  ${s.transport === "http" ? s.url : [s.command, ...s.args].join(" ")}`)
    } else if (sub === "connect") {
      if (!id) throw new VideoError("Name the connector.")
      const base = { trust: "ask", scope: "video" }
      if (v.url) addServer({ id, name: id, transport: "http", url: v.url, bearer: v.key === true, ...base }, home)
      else if (program?.length) addServer({ id, name: id, transport: "stdio", command: program[0], args: program.slice(1), ...base }, home)
      else addServer({ preset: id, ...base }, home)
      say(`${id} is in Video, for Video only, and asks before it acts. Its key: kriya mcp key ${id}. A limit: kriya mcp limit ${id}.`)
    } else if (sub === "share" || sub === "unshare") {
      const s = readServers(home).find((x) => x.id === id)
      if (!s) throw new VideoError(`There is no connector ${id ?? "with no name"}. kriya mcp lists yours.`)
      if (sub === "unshare" && s.scope !== "both") throw new VideoError(`${id} isn't shared.${s.scope ? ` It is Video's own: kriya mcp remove ${id} takes it out.` : ""}`)
      if (sub === "share" && s.scope) throw new VideoError(`Video uses ${id} already.`)
      updateServer(id, { scope: sub === "share" ? "both" : null }, home)
      say(sub === "share" ? `Video can use ${id} too.` : `${id} is for coding sessions only again.`)
    } else if (sub === "guides") {
      if (id === "look" || id === "add") {
        if (!more[0]) throw new VideoError("Name the folder.")
        const plan = preview(resolve(more[0]))
        if (id === "add") {
          const { left } = addFolder(plan.folder, more[1], home)
          say([`${plan.name} is in Video.`, ...left.map((x) => `left out  ${x.part}: ${x.why}`)].join("\n"))
        } else {
          say(`${plan.name}, ${plan.folder}`)
          for (const g of plan.guides) say(`guide      ${g.name}: ${g.about || "it doesn't say what it is for"}`)
          for (const s of plan.servers) say(`connector  ${s.id}: ${s.runs}${s.transport === "stdio" ? "  (runs on your computer, outside the sandbox)" : ""}`)
          for (const x of plan.left) say(`left out   ${x.part}: ${x.why}`)
          say(`Nothing was added. To add exactly this: kriya video guides add ${JSON.stringify(plan.folder)} ${plan.seen}`)
        }
      } else if (id === "remove") say(`${removeFolder(more[0], home).name} is out of Video. Its folder is as it was.`)
      else if (id) throw new VideoError("It is guides look <folder>, guides add <folder> <word>, or guides remove <id>.")
      else {
        const packs = folders(readKind("guides", home))
        if (!packs.length) say("Only Kriya's own. Look at a folder of yours: kriya video guides look <folder>")
        for (const g of packs) say(`${g.id}  ${g.name}: ${g.guides.map((x) => `${x.name}${x.state === "ready" ? "" : ` (${x.state}, not used)`}`).join(", ") || "connectors only"}\n           ${g.folder}`)
      }
    } else throw new VideoError(`There is no "${sub}" here. kriya video help lists what there is.`)
    return 0
  } catch (error) {
    if (!(error instanceof VideoError) && !(error instanceof ServersError)) throw error
    process.stderr.write(`kriya video: ${error.message}\n`)
    return 1
  }
}
