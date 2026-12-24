import { extname } from "node:path"

import { treeChanges, treeFile } from "./checkpoints.js"
import { tokenize } from "./named.js"

// Harness 4.x H4-36, "is this only a rename?" (`kriya look`, and the pull request's text under steer). Both versions of
// each changed file are cut into pieces, one per token with what follows it. A file is "only old → new" when the two
// sides differ in names alone, by one one-to-one mapping: every string, number, comment and space is byte for byte the
// same, the new name wasn't in the old file and the old one isn't left in the new. Anything doubtful "has more".
// It says which names changed, never that the code still does the same.
//
// shortcut: JavaScript, TypeScript and Python only, by the tokenizer of src/named.js, not a parser: a quote inside a
// pattern written right after a `)` can be misread, and a changed comment counts as more, even one that only names the
// new name. A file that didn't change and still uses the old name isn't looked for: the project's check finds that.

const CODE = /\.(?:[cm]?[jt]sx?|py)$/i
const MAY_HOLD_JSX = /\.(?:[cm]?js|jsx|tsx)$/i
const HOLDS_JSX = /<\/[A-Za-z][\w.:-]*\s*>|<\/>|\/>/
// Text a browser shows: after a tag's or an expression's end, up to the next tag or expression
const JSX_TEXT = [/(?<![=-])>([^<>{}]*)(?=\{|<[A-Za-z/>])/dg, /\}([^<>{}]*)(?=<\/)/dg, /\}([^<>{};=()]*)(?=<[A-Za-z>])/dg]
const NAME = /^[\p{L}_$][\p{L}\p{N}_$]*$/u
// A changed one of these is a change of what the code does, never a rename
const KEYWORDS = new Set(
  "abstract and any as assert async await boolean break case catch class const continue debugger declare def default del delete do elif else enum except export extends False false finally for from function get global if implements import in infer instanceof interface is keyof lambda let namespace never new None nonlocal not null number object of or pass private protected public raise readonly return satisfies set static string super switch symbol this throw True true try type typeof undefined unique unknown var void while with yield".split(" "),
)
const MAX_FILES = 300
const MAX_BYTES = 1_000_000
const SHOWN = 5

/** Each token with everything up to the next one, and what stands before the first */
function pieces(rel, text) {
  const py = rel.endsWith(".py")
  // `</p>` reads as a pattern to the tokenizer; a space in its place keeps every position
  const tokens = tokenize(MAY_HOLD_JSX.test(rel) ? text.replaceAll("</", "< ") : text, py)
  return { lead: text.slice(0, tokens[0]?.at ?? text.length), list: tokens.map((k, i) => ({ t: k.t, at: k.at, raw: text.slice(k.at, tokens[i + 1]?.at ?? text.length) })) }
}

const shownText = (rel, text) => (MAY_HOLD_JSX.test(rel) && HOLDS_JSX.test(text) ? JSX_TEXT.flatMap((re) => [...text.matchAll(re)].map((m) => m.indices[1])) : [])

/**
 * The names one file renamed, as [old, new] pairs; undefined when anything else differs.
 * @returns {[string, string][] | undefined}
 */
export function renamedIn(rel, before, after) {
  if (before === after) return []
  if (!CODE.test(rel) || before.length > MAX_BYTES || after.length > MAX_BYTES) return undefined
  const [a, b] = [pieces(rel, before), pieces(rel, after)]
  if (a.lead !== b.lead || a.list.length !== b.list.length) return undefined
  const [textA, textB] = [shownText(rel, before), shownText(rel, after)]
  const shown = (spans, at) => spans.some(([from, to]) => at >= from && at < to)
  const to = new Map()
  const from = new Map()
  for (let i = 0; i < a.list.length; i++) {
    const [x, y] = [a.list[i], b.list[i]]
    if (x.raw === y.raw) continue
    if (!NAME.test(x.t) || !NAME.test(y.t) || KEYWORDS.has(x.t) || KEYWORDS.has(y.t) || !x.raw.startsWith(x.t) || !y.raw.startsWith(y.t) || x.raw.slice(x.t.length) !== y.raw.slice(y.t.length)) return undefined
    if (shown(textA, x.at) || shown(textB, y.at)) return undefined
    if ((to.get(x.t) ?? y.t) !== y.t || (from.get(y.t) ?? x.t) !== x.t) return undefined
    to.set(x.t, y.t)
    from.set(y.t, x.t)
  }
  // A new name that was already there, or an old one left behind: two things may have become one, or one two
  const [hadOld, hasNew] = [new Set(a.list.map((k) => k.t)), new Set(b.list.map((k) => k.t))]
  if ([...to].some(([old, now]) => hadOld.has(now) || hasNew.has(old))) return undefined
  return [...to]
}

/**
 * What of a change is only a rename, between two trees. A moved file is compared with where it was.
 * @returns {Promise<{ pairs: [string, string][], only: string[], more: string[], moved: number, unread: number }>}
 */
export async function renames(root, { from, to }) {
  const changes = await treeChanges(root, from, to)
  const more = []
  const found = []
  let moved = 0
  for (const f of changes.slice(0, MAX_FILES)) {
    const [before, after] = f.status === "added" || f.status === "deleted" || f.binary ? [] : await Promise.all([treeFile(root, from, f.from ?? f.path), treeFile(root, to, f.path)])
    const pairs = before === undefined || after === undefined ? undefined : renamedIn(f.path, before, after)
    if (!pairs) more.push(f.path)
    else if (pairs.length) found.push({ path: f.path, pairs })
    else moved++
  }
  // One mapping for the whole change: the pairs most files agree on win, and a file with another is one with more
  const count = new Map()
  for (const { pairs } of found) for (const [old, now] of pairs) count.set(`${old}\0${now}`, (count.get(`${old}\0${now}`) ?? 0) + 1)
  const chosen = new Map()
  const taken = new Set()
  for (const [key] of [...count].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))) {
    const [old, now] = key.split("\0")
    if (chosen.has(old) || taken.has(now)) continue
    chosen.set(old, now)
    taken.add(now)
  }
  const fits = ({ pairs }) => pairs.every(([old, now]) => chosen.get(old) === now)
  const only = found.filter(fits)
  more.push(...found.filter((f) => !fits(f)).map((f) => f.path))
  const used = new Set(only.flatMap((f) => f.pairs.map(([old]) => old)))
  return { pairs: [...chosen].filter(([old]) => used.has(old)), only: only.map((f) => f.path), more: more.sort(), moved, unread: Math.max(0, changes.length - MAX_FILES) }
}

const files = (n) => `${n} file${n === 1 ? "" : "s"}`
/** The finding in one paragraph, or "" when no file is only a rename */
export function renameText(r, { code = true } = {}) {
  if (!r.only.length) return ""
  const name = (text) => {
    const plain = String(text).replace(/[\p{Cc}`]/gu, "'")
    return code ? `\`${plain}\`` : plain
  }
  const list = (items, one) => `${items.slice(0, SHOWN).map(one).join(", ")}${items.length > SHOWN ? ` and ${items.length - SHOWN} more` : ""}`
  return [
    `${files(r.only.length)}: only ${list(r.pairs, ([old, now]) => `${name(old)} → ${name(now)}`)}.`,
    r.more.length && `${files(r.more.length)} ${r.more.length === 1 ? "has" : "have"} more: ${list(r.more, name)}.`,
    r.moved && `${files(r.moved)} only moved.`,
    r.unread && `${files(r.unread)} weren't compared.`,
  ].filter(Boolean).join(" ")
}
