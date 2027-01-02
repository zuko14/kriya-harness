import { readKit } from "./video-kit.js"
import { randomUUID } from "node:crypto"
import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { isAbsolute, join } from "node:path"

import { kriyaHome, PACKAGE_ROOT, writeAtomic } from "./paths.js"
import { FOOTAGE, readiness } from "./video-footage.js"
import { guideText } from "./video-import.js"
import { ASPECTS, damaged, editProject, FORMATS, locked, one, readKind, STYLE_LISTS, STYLE_TEXTS, VERSION, videoDir, VideoError } from "./video-store.js"

// What makes a session a Video session (Harness 4.x, H4-42 D2, D8, D9, D16; Kriya-Tavi docs/kriya-harness/upgrade_4.0/
// VIDEO_SPACE_SPEC.md): one file, written before DSH makes the session, with the words it is told. They don't change
// afterwards: the person can say what it knew, and the cached prefix doesn't move. A file that can't be understood still
// makes it a Video session, one with nothing: never a coding session by mistake.

export const MAX_STYLES = 3
const STYLE_ROOM = 12_000
const NOTE_ROOM = 4000
const MAX_LISTED = 200
const SESSION = /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/
export const PHASE = /^(c[0-9a-f]{6})\/(?:p\d{1,2}|plan)$/

const dir = (home) => join(videoDir(home), "sessions")
const fileOf = (id, home) => join(dir(home), `${id}.json`)

/** One session's record; undefined for a session that isn't Video's; `damaged` says why it can't be read */
export function bindingOf(id, home = kriyaHome()) {
  if (!SESSION.test(String(id))) return undefined
  const file = fileOf(id, home)
  let text
  try {
    text = readFileSync(file, "utf8")
  } catch (error) {
    return error.code === "ENOENT" ? undefined : { session: id, damaged: damaged(file, error.code).message }
  }
  try {
    const b = JSON.parse(text)
    if (b?.v === VERSION && b.session === id && typeof b.text === "string" && typeof b.name === "string" && isAbsolute(String(b.folder)) && Array.isArray(b.styles) && Array.isArray(b.guides) && Number.isFinite(b.at) && (b.connectors === undefined || Array.isArray(b.connectors)) && [b.model, b.mode].every((x) => x === undefined || typeof x?.id === "string") && (b.limit === undefined || Number.isSafeInteger(b.limit?.calls))) return b
  } catch {
    // Said below
  }
  return { session: id, damaged: damaged(file, "it isn't what Kriya writes").message }
}

/** The record a session goes by: its own, or that of the session it came from (a helper, a fork) */
export function rootBinding(id, headerOf = () => undefined, home = kriyaHome()) {
  for (let at = String(id ?? ""), i = 0; at && i < 8; i++) {
    const found = bindingOf(at, home)
    if (found) return found
    at = String(headerOf(at)?.parentSession ?? "")
  }
  return undefined
}

function write(binding, home) {
  locked(home, () => {
    mkdirSync(dir(home), { recursive: true, mode: 0o700 })
    writeAtomic(fileOf(binding.session, home), `${JSON.stringify(binding)}\n`)
  })
  return binding
}

export const dropBinding = (id, home = kriyaHome()) => {
  if (SESSION.test(String(id))) rmSync(fileOf(id, home), { force: true })
}

/** Every Video session, newest first; a damaged one is there with its error */
export function listBindings(home = kriyaHome()) {
  let names
  try {
    names = readdirSync(dir(home))
  } catch (error) {
    if (error.code === "ENOENT") return []
    throw damaged(dir(home), error.code)
  }
  return names.filter((n) => n.endsWith(".json")).map((n) => bindingOf(n.slice(0, -5), home)).filter(Boolean).sort((a, b) => (b.at ?? Infinity) - (a.at ?? Infinity)).slice(0, MAX_LISTED)
}

/* ───────────────────────── the craft guides ───────────────────────── */

// These two are about the Editing Studio, which Video Agent has nothing to do with
const STUDIO = new Set(["kriya-edit-core", "kriya-edit-handoff"])
let shipped
/** The editing guides Kriya ships, by their short name ("shorts") */
export function craft() {
  shipped ??= new Map(JSON.parse(readFileSync(join(PACKAGE_ROOT, "kriya-skills", "index.json"), "utf8")).items.filter((s) => s.editing && !STUDIO.has(s.id)).map((s) => [s.id.replace("kriya-edit-", ""), { name: s.name, about: s.description, body: s.body }]))
  return shipped
}

/** A guide by name: one Kriya ships, or one the person added */
export function readGuide(name, home = kriyaHome()) {
  const wanted = String(name ?? "").toLowerCase().replace(/^kriya-edit-/, "")
  const own = craft().get(wanted)
  if (own) return { text: own.body }
  for (const pack of readKind("guides", home)) {
    const guide = pack.guides.find((g) => g.name === wanted)
    if (guide) return { ...guideText(pack, guide), foreign: true }
  }
  return { why: `There is no guide "${wanted.slice(0, 64)}".` }
}

/* ───────────────────────── what a session is told ───────────────────────── */

export function styleText(s) {
  const facts = [s.format && `for ${FORMATS[s.format].label.toLowerCase()}`, s.aspect && ASPECTS.includes(s.aspect) && `frame ${s.aspect}`, s.shot !== null && `a shot lasts about ${s.shot} s`, s.loudness !== null && `loudness ${s.loudness} LUFS`].filter(Boolean)
  return [
    `### ${s.name}`,
    facts.length && `${facts.join(", ")}.`,
    ...Object.entries(STYLE_TEXTS).map(([k, label]) => s[k] && `- ${label}: ${s[k].replace(/\n+/g, " ")}`),
    ...Object.entries(STYLE_LISTS).map(([k, label]) => s[k].length && `- ${label}:\n${s[k].map((x) => `  - ${x}`).join("\n")}`),
  ].filter(Boolean).join("\n")
}

/** Everything a Video session knows from the start */
export function sectionOf({ project, styles = [], notes = [], tools = [], packs = [], phase = false }) {
  const guides = project.format ? FORMATS[project.format].guides : ["story", "review"]
  const ready = tools.filter((t) => t.state === "ready").map((t) => `${t.name}${t.version ? ` ${t.version}` : ""}`)
  const missing = tools.filter((t) => t.state !== "ready").map((t) => t.name)
  const others = [...[...craft()].filter(([n]) => !guides.includes(n)).map(([n, g]) => `${n} (${g.name.toLowerCase()})`), ...packs.flatMap((p) => p.guides.map((g) => `${g.name} (from ${p.name}${g.about ? `: ${g.about.slice(0, 120)}` : ""})`))]
  return [
    "# Video",
    `You edit video for the person, in the project "${project.name}" (${project.folder}). They work with you from Video, a part of Kriya with its own styles, notes and connectors, apart from their coding sessions.`,
    [
      "## Footage and files",
      `- The person's footage is read-only: everything in ${FOOTAGE}/, and the video, sound and pictures that were here when this session began. Never write, move, rename or delete it. It can't be shot again.`,
      ...(phase
        ? [`- You work in a copy of the project that doesn't have the footage. It is in ${project.folder}: read it there by its whole path.`, "- Write what the next step needs as text files (transcripts, cut lists, captions, render commands). Don't put video files in this copy, and don't render the final video: the person does that in a Video session."]
        : ["- What you make on the way goes in work/, what the person gets goes in renders/, each version under a new name."]),
      "- Give ffmpeg -n, so it never replaces a file.",
    ].join("\n"),
    [
      "## How to work",
      "- Look before you cut: read each clip with ffprobe, and look at frames or a transcript of the parts you will use.",
      "- Say the plan in a few lines before a long render: what stays, what goes, how long it will be.",
      "- Try a short, small version first. Run a render of more than a few minutes in the background, and look at it again.",
      "- Check what you made with a tool before you say it is done: its length, frame and sound with ffprobe, its loudness with ffmpeg's ebur128 filter. Say what you didn't check.",
      "- Video’s Search footage uses local samples. Cite original stream, half-open PTS range, time base and coverage. Have the person check the source frames and uncertain speech. Keep audio and pictures local without approval for that destination and budget. Text-only models get timing and coverage.",
      "- For handoff, ask the person to run otio.preflight to compare cuts-only OTIO and the decoded master to the approved manifest. Report omissions. Media promotion needs otio.confirm from the person after checking the receiving build, before planning the pack. Use pack.cleanup to preview abandoned copies and confirm the exact preview to remove them.",
      "- Never make up a quote, a number, a person's face or a voice.",
      "- When the person tells you how they like their videos, offer to keep it: kriya_video_note for one thing, kriya_video_style for a whole look. They confirm it in Video.",
    ].join("\n"),
    ready.length || missing.length ? `## Tools on this computer\n${[ready.length && `Ready: ${ready.join(", ")}.`, missing.length && `Not here: ${missing.join(", ")}. Don't install anything: work with what is here, or say which one is needed and why.`].filter(Boolean).join("\n")}` : "",
    styles.length ? `## The person's style${styles.length > 1 ? "s" : ""}\nThey chose ${styles.length > 1 ? "these" : "this"} for this session. ${styles.length > 1 ? "Where two disagree, the first one counts." : "Follow it, and say so where the footage doesn't allow it."}\n\n${styles.map(styleText).join("\n\n")}` : "",
    notes.length ? `## The person's editing notes\n${notes.map((n) => `- ${n.text.replace(/\n+/g, " ")}`).join("\n")}` : "",
    `## Craft\n${guides.map((n) => craft().get(n)?.body.replace(/^#+ /gm, (m) => `##${m}`)).filter(Boolean).join("\n\n")}`,
    others.length ? `More guides, read with kriya_video_guide: ${others.join("; ")}.` : "",
  ].filter(Boolean).join("\n\n")
}

/** Confirmed notes for this project, pinned ones first, as many as fit */
export function notesFor(project, notes) {
  let room = NOTE_ROOM
  return notes.filter((n) => n.confirmed && (n.project === null || n.project === project.id)).sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updated - a.updated).filter((n) => (room -= n.text.length + 3) >= 0)
}

function stylesFor(ids, home) {
  const all = readKind("styles", home)
  const chosen = [...new Set(ids)].map((id) => {
    const s = all.find((x) => x.id === id)
    if (!s) throw new VideoError("That style isn't there any more.")
    if (!s.confirmed) throw new VideoError(`"${s.name}" isn't confirmed yet. Read it and confirm it, then use it.`)
    return s
  })
  if (chosen.length > MAX_STYLES) throw new VideoError(`At most ${MAX_STYLES} styles go with a session.`)
  const size = chosen.reduce((n, s) => n + styleText(s).length, 0)
  if (size > STYLE_ROOM) throw new VideoError(`These styles are ${size.toLocaleString("en")} characters together; at most ${STYLE_ROOM.toLocaleString("en")} go with a session.`)
  return chosen
}

/**
 * Writes a session down as Video's, before it exists. `session`: its id, else a new one for `session.create`.
 * `model` and `mode` ({ id, name }), `connectors` (ids) and `limit` ({ calls }): the person's choice for this session
 * (H4-43 D10 to D14), checked by whoever asks (plugins/video); without them it is as any other session.
 * @returns the record
 */
export async function bind({ project: wanted, styles, title = "", session = `session-${randomUUID()}`, campaign, tools, model, mode, connectors, limit } = {}, home = kriyaHome()) {
  if (!SESSION.test(session)) throw new VideoError("That isn't a session.")
  const project = one("projects", wanted, home)
  const pin = campaign ? project.campaignKits?.[campaign.split("/")[0]] : { hash: project.kitHash, epoch: 0 }
  const kit = pin?.hash && readKit(pin.hash, home)
  if (kit && (kit.project !== project.id || (styles && JSON.stringify(styles) !== JSON.stringify(kit.styles)))) throw new VideoError("Review the bound kit before changing styles.")
  const chosen = kit ? kit.sources : stylesFor(styles ?? project.styles, home)
  const notes = notesFor(project, readKind("notes", home))
  const packs = readKind("guides", home)
  const text = sectionOf({ project, styles: chosen, notes, packs, tools: tools ?? (await readiness({ folder: project.folder })), phase: Boolean(campaign) }) + (kit ? `\nApproved kit ${kit.kit} revision ${kit.revision} (${kit.hash}). Owner targets override inherited text. ${JSON.stringify(kit.targets)}` : "")
  return write({ v: VERSION, session, ...(kit && { kitHash: kit.hash, kitEpoch: pin.epoch }), project: project.id, name: project.name, folder: project.folder, format: project.format, styles: chosen.map((s) => ({ id: s.id, name: s.name })), notes: notes.length, guides: project.format ? FORMATS[project.format].guides : ["story", "review"], title: String(title).replace(/\s+/g, " ").trim().slice(0, 120), ...(campaign && { campaign }), ...(model && { model }), ...(mode && { mode }), ...(connectors && { connectors }), ...(limit && { limit }), text, at: Date.now() }, home)
}

/** A fork goes on as Video's, with the same words */
export const inherit = (from, session, home = kriyaHome()) => (from.damaged ? undefined : write({ ...from, session, from: from.session, at: Date.now() }, home))

/** An original that changed while the session ran, kept for the page */
export function noteChanged(id, files, home = kriyaHome()) {
  const b = bindingOf(id, home)
  if (b && !b.damaged) write({ ...b, changed: [...new Set([...(b.changed ?? []), ...files])].slice(0, 50) }, home)
}

/** The project a campaign was handed over from, if it was */
export const projectOfCampaign = (id, home = kriyaHome()) => readKind("projects", home).find((p) => p.campaigns.includes(id))

/* ───────────────────────── the hand-over to a campaign ───────────────────────── */

const STEPS = [
  ["Log the footage", "Files: log", "For every clip, write its length, frame, sound and what is in it to log/clips.md. Where people speak, write a transcript with times to log/transcript.md, with a tool that is on this computer; if there is none, say so and stop."],
  ["Choose the story", "Files: story.md", "From the log and the transcript, write story.md: what the video says, in order, with the clip and the times of every part, what is left out and why, and how long it will be."],
  ["Write the cut", "Files: cut", "Turn story.md into cut/list.md, one line for each shot: file, in, out, what it is for. Check every time against the clip's real length. Write cut/render.sh, the ffmpeg commands that make this cut from the originals, each with -n and with outputs in renders/."],
  ["Captions and titles", "Files: captions", "Write captions/captions.srt from the transcript, with the times of the cut, and captions/titles.md with every title and where it stands."],
  ["Sound", "Files: sound", "Write sound/mix.md and the ffmpeg filters for it: voices first, music under them, and the loudness the style asks for. Add them to a script, sound/mix.sh."],
  ["Review", "Mode: read", "Read everything as the audience would hear it. Check that every quote is whole and means what it meant, that every time is inside its clip, and that the style is kept. List what to change."],
]

/** The draft for a long video: words the person reads and changes before anything starts */
export function campaignText(project, goal, variants = []) {
  const what = String(goal ?? "").trim()
  if (!what) throw new VideoError("Say what the video should be first.")
  if (what.length > 4000) throw new VideoError("Say it in at most 4,000 characters.")
  return [
    `# ${project.name}: ${what.split("\n")[0].slice(0, 80)}`,
    what,
    `The footage is in ${project.folder} and is only read. These phases prepare the edit as text; the person makes the final render in a Video session.`,
    ...variants.map(({ variant, target, requiredFiles }) => `Prepare and check ${variant} (${target}): ${requiredFiles.map((f) => f.path).join(", ")}. Leave reframing, quote meaning, titles and final render to the person in Video.`),
    ...STEPS.map(([title, field, words], i) => `## Phase ${i + 1}: ${title}\n${i ? `After: ${i}\n` : ""}${field}\n${words}`),
  ].join("\n\n")
}

/** Keeps which campaign a project was handed to, so its phases are Video sessions */
export const noteCampaign = (project, campaign, home = kriyaHome()) => editProject(project, { campaign }, home)
