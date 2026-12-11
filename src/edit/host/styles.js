// A person's Styles (owner's brief 2026-12-11, behind editing.assembly): the Brief's choices under a name, kept on
// this computer outside every project, so one setup carries to every video. Only the person saves, applies or deletes
// one, in the Studio. Choices only, each checked here: no path, URL, command or code (track E rule 4).

import { randomBytes } from "node:crypto"
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

import { PLAYBOOKS } from "../director/playbooks.js"
import { editHome } from "./paths.js"

export const MAX_STYLES = 40
const WORD = /^[a-z0-9:_-]{1,40}$/i
const COLOUR = /^#[0-9a-f]{6}$/i

// The Brief's controls a Style may hold, each with its own check
const FIELDS = {
  format: (v) => ["9:16", "16:9", "1:1", "4:5"].includes(v),
  seconds: (v) => Number.isInteger(v) && v >= 5 && v <= 600,
  captions: (v) => v === "" || WORD.test(v),
  grade: (v) => v === "" || WORD.test(v),
  music: (v) => v === "" || WORD.test(v),
  voice: (v) => v === "" || v === "clean",
  angles: (v) => typeof v === "boolean",
  broll: (v) => typeof v === "boolean",
  titles: (v) => typeof v === "boolean",
  autoColour: (v) => typeof v === "boolean",
  stylePack: (v) => v === "" || WORD.test(v),
  type: (v) => v === "" || WORD.test(v),
  bar: (v) => ["", "progress", "chapters"].includes(v),
  ink: (v) => v === "" || COLOUR.test(v),
  accent: (v) => v === "" || COLOUR.test(v),
  genre: (v) => v === "" || Object.hasOwn(PLAYBOOKS, v),
}

/** The settings as kept: known fields that pass their check; anything else is dropped. */
export function cleanSettings(settings) {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) return {}
  return Object.fromEntries(Object.entries(FIELDS).filter(([key, ok]) => Object.hasOwn(settings, key) && ok(settings[key])).map(([key]) => [key, settings[key]]))
}

const cleanName = (name) => String(name ?? "").replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, 48)

export function createStyles({ home, now = () => new Date().toISOString() }) {
  const file = join(editHome(home), "styles.json")
  const read = () => {
    try {
      const kept = JSON.parse(readFileSync(file, "utf8"))
      return Array.isArray(kept.styles) ? kept.styles.filter((s) => s && typeof s.id === "string" && typeof s.name === "string") : []
    } catch {
      return []
    }
  }
  const write = (styles) => {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(`${file}.tmp`, JSON.stringify({ styles }), { mode: 0o600 })
    renameSync(`${file}.tmp`, file)
  }
  const genres = Object.entries(PLAYBOOKS).map(([id, playbook]) => ({ id, label: playbook.label }))
  const list = () => ({ styles: read().map((s) => ({ ...s, settings: cleanSettings(s.settings) })), genres })

  return {
    list,
    /**
     * Saves a new Style, or replaces one by id. `isDefault` makes it the one a project starts with (only one is).
     * @returns {{ styles: object[], genres: object[], saved: string } | { error: string }}
     */
    save({ id, name, settings, isDefault = false }) {
      const named = cleanName(name)
      if (!named) return { error: "A Style needs a name." }
      const styles = read()
      const at = typeof id === "string" ? styles.findIndex((s) => s.id === id) : -1
      if (typeof id === "string" && at < 0) return { error: "That Style isn't there any more." }
      if (at < 0 && styles.length >= MAX_STYLES) return { error: `Up to ${MAX_STYLES} Styles. Delete one first.` }
      const style = { id: at < 0 ? `s${randomBytes(6).toString("hex")}` : id, name: named, settings: cleanSettings(settings), isDefault: isDefault === true, at: now() }
      if (style.isDefault) for (const other of styles) other.isDefault = false
      if (at < 0) styles.push(style)
      else styles[at] = style
      write(styles)
      return { ...list(), saved: style.id }
    },
    remove(id) {
      const styles = read()
      const left = styles.filter((s) => s.id !== id)
      if (left.length === styles.length) return null
      write(left)
      return list()
    },
  }
}
