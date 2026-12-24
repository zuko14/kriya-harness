import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { git } from "./git.js"

// A big change as small ones, provably the same (Harness 4.x M4-03, the Split mode's `same-tree` exit check). The agent
// only says which files and hunks make each part; code builds the parts as commits, from Git's own objects, and the last
// one's tree has to be the original's, hash for hash. Nothing is checked out here, the person's index and branch are not
// touched, and no ref is written until the hashes agree (saveParts: new kriya/split-… branches only).

export class SplitError extends Error {}

const MAX_PARTS = 20
const ZERO = "0".repeat(40)

/**
 * The last ```split block of an answer:
 *   ```split <base>
 *   ## title of a part
 *   path            (the whole file)
 *   path#1,3        (those hunks of `git diff -U3 <base>`, counted from 1)
 *   ```
 * @returns {{ base: string, parts: { title: string, items: { path: string, hunks?: number[] }[] }[] } | undefined}
 */
export function parseSplit(text) {
  const block = [...String(text ?? "").matchAll(/^[ \t]*```split[ \t]+(\S+)[ \t]*\r?\n([\s\S]*?)^[ \t]*```[ \t]*$/gm)].at(-1)
  if (!block) return undefined
  const parts = []
  for (const raw of block[2].split(/\r?\n/)) {
    const line = raw.trim().replace(/^[-*]\s+/, "")
    if (!line) continue
    const title = /^#{1,6}\s+(.+)$/.exec(line)?.[1] ?? /^part\s+\d+\s*:\s*(.+)$/i.exec(line)?.[1]
    if (title) {
      parts.push({ title: title.slice(0, 120), items: [] })
      continue
    }
    if (!parts.length) throw new SplitError("each part starts with a `## title` line")
    const hunks = /#(\d+(?:\s*,\s*\d+)*)$/.exec(line)
    const path = (hunks ? line.slice(0, hunks.index) : line).replace(/^`|`$/g, "").replaceAll("\\", "/").replace(/^\.\//, "")
    parts.at(-1).items.push({ path, ...(hunks && { hunks: hunks[1].split(",").map(Number) }) })
  }
  return { base: block[1], parts }
}

/** The hunks of one unified diff, its bytes kept as latin1: { from, count, lines: the new text's lines there } */
export function hunksOf(patch) {
  const out = []
  let hunk
  let last
  for (const line of patch.split(/(?<=\n)/)) {
    const head = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@/.exec(line)
    if (head) {
      const count = Number(head[2] ?? 1)
      // With nothing taken out, the new lines go after line `from`
      hunk = { from: count ? Number(head[1]) - 1 : Number(head[1]), count, lines: [] }
      out.push(hunk)
    } else if (hunk) {
      // "\ No newline at end of file" says it of the line above
      if (line.startsWith("\\")) {
        if (last !== "-") hunk.lines.push(hunk.lines.pop().replace(/\n$/, ""))
      } else if (line.startsWith(" ") || line.startsWith("+")) hunk.lines.push(line.slice(1))
      last = line[0]
    }
  }
  return out
}

/** `base` with these hunks applied: hunks of one diff never overlap */
function compose(base, hunks) {
  const old = base ? base.split(/(?<=\n)/) : []
  let out = ""
  let at = 0
  for (const h of [...hunks].sort((a, b) => a.from - b.from)) {
    out += old.slice(at, h.from).join("") + h.lines.join("")
    at = h.from + h.count
  }
  return out + old.slice(at).join("")
}

/**
 * The parts as commits on `base`, and what keeps them from being the original change.
 * @param {string} root
 * @param {ReturnType<typeof parseSplit>} split
 * @param {string} original the tree the last part has to give
 * @returns {Promise<{ problems: string[], commits: { title: string, commit: string, tree: string }[] }>}
 */
export async function buildSplit(root, { base, parts }, original) {
  const dir = mkdtempSync(join(tmpdir(), "kriya-split-"))
  // Literal: in `app/[id]/page.tsx` the brackets are the name, not a pattern
  const env = { GIT_INDEX_FILE: join(dir, "index"), GIT_OPTIONAL_LOCKS: "0", GIT_LITERAL_PATHSPECS: "1" }
  const ask = async (args, more) => {
    const r = await git(args, { cwd: root, env, ...more })
    if (r.code !== 0) throw new SplitError(`git ${args[0]} didn't work: ${String(r.stderr).trim().split("\n")[0].slice(0, 200)}`)
    return r.stdout
  }
  try {
    // The parts are the person's commits. Without a name and an address of theirs (a new computer, CI) Git makes none
    const own = await Promise.all(["user.name", "user.email"].map((key) => git(["config", "--get", key], { cwd: root })))
    if (own.some((r) => r.code !== 0 || !r.stdout.trim())) Object.assign(env, { GIT_AUTHOR_NAME: "Kriya", GIT_AUTHOR_EMAIL: "kriya@localhost", GIT_COMMITTER_NAME: "Kriya", GIT_COMMITTER_EMAIL: "kriya@localhost" })
    if (base.startsWith("-") || (await git(["rev-parse", "--verify", "-q", `${base}^{commit}`], { cwd: root })).code !== 0) throw new SplitError(`there's no commit ${base.slice(0, 60)} to split from`)
    const from = (await ask(["rev-parse", "--verify", `${base}^{commit}`])).trim()
    if ((await git(["merge-base", "--is-ancestor", from, "HEAD"], { cwd: root })).code !== 0) throw new SplitError("the base isn't a commit this branch was made from")
    if (!parts.length || parts.length > MAX_PARTS) throw new SplitError(`a split has 1 to ${MAX_PARTS} parts`)

    // What has to be covered: every file that differs, with what it becomes
    const fields = (await ask(["diff-tree", "-r", "-z", "--no-renames", "--full-index", from, original])).split("\0")
    const changed = new Map()
    for (let i = 0; i + 1 < fields.length; i += 2) {
      const [oldMode, mode, oldSha, sha, status] = fields[i].slice(1).split(" ")
      changed.set(fields[i + 1], { oldMode, mode, oldSha, sha, status })
    }
    const problems = []
    const taken = new Map()
    const hunks = new Map()
    const blob = async (sha) => (await ask(["cat-file", "blob", sha], { encoding: "latin1" }))
    const hunkList = async (path) => {
      if (!hunks.has(path)) {
        const patch = await ask(["diff-tree", "-r", "-p", "-U3", "--diff-algorithm=myers", "--inter-hunk-context=0", "--no-renames", from, original, "--", path], { encoding: "latin1" })
        hunks.set(path, /^@@ /m.test(patch) ? hunksOf(patch) : [])
      }
      return hunks.get(path)
    }
    const commits = []
    await ask(["read-tree", from])
    let parent = from
    for (const [n, part] of parts.entries()) {
      for (const item of part.items) {
        const file = changed.get(item.path)
        if (!file) {
          problems.push(`part ${n + 1}: ${item.path} isn't changed`)
          continue
        }
        const had = taken.get(item.path) ?? new Set()
        if (had === "all" || (!item.hunks && had.size)) {
          problems.push(`part ${n + 1}: ${item.path} is already in an earlier part`)
          continue
        }
        if (!item.hunks) {
          taken.set(item.path, "all")
          if (file.status === "D") await ask(["update-index", "--force-remove", "--", item.path])
          else await ask(["update-index", "--add", "--cacheinfo", `${file.mode},${file.sha},${item.path}`])
          continue
        }
        const all = file.status === "M" && file.oldMode === file.mode ? await hunkList(item.path) : []
        const wrong = item.hunks.filter((h) => !all[h - 1] || had.has(h))
        if (!all.length) problems.push(`part ${n + 1}: ${item.path} can only go whole (new, deleted, binary or its mode changed)`)
        else if (wrong.length) problems.push(`part ${n + 1}: ${item.path} has no hunk ${wrong.join(", ")} left (it has ${all.length})`)
        if (!all.length || wrong.length) continue
        for (const h of item.hunks) had.add(h)
        taken.set(item.path, had)
        const text = compose(await blob(file.oldSha), [...had].map((h) => all[h - 1]))
        const sha = (await ask(["hash-object", "-w", "--no-filters", "--stdin"], { input: Buffer.from(text, "latin1") })).trim()
        await ask(["update-index", "--add", "--cacheinfo", `${file.mode},${sha},${item.path}`])
      }
      const tree = (await ask(["write-tree"])).trim()
      const commit = (await ask(["commit-tree", tree, "-p", parent, "-m", part.title])).trim()
      commits.push({ title: part.title, commit, tree })
      parent = commit
    }
    if (commits.at(-1).tree !== original) {
      const missing = []
      for (const [path, file] of changed) {
        const had = taken.get(path)
        if (had === "all") continue
        const count = file.status === "M" && file.oldMode === file.mode ? (await hunkList(path)).length : 0
        if (!had) missing.push(path)
        else if (had.size < count) missing.push(`${path}#${Array.from({ length: count }, (_, i) => i + 1).filter((h) => !had.has(h)).join(",")}`)
      }
      problems.push(`the last part doesn't give the original tree${missing.length ? `: not in any part: ${missing.slice(0, 12).join(", ")}${missing.length > 12 ? ` and ${missing.length - 12} more` : ""}` : ""}`)
    }
    return { problems, commits }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * New branches for the parts, named by the original tree, so a second look finds its own. An existing branch is never
 * moved: one with other content is said.
 * @returns {Promise<{ branches: string[], problem?: string }>}
 */
export async function saveParts(root, commits) {
  const last = commits.at(-1).tree.slice(0, 7)
  const branches = []
  for (const [i, part] of commits.entries()) {
    const branch = `kriya/split-${last}-${i + 1}`
    const have = await git(["rev-parse", "--verify", "-q", `refs/heads/${branch}^{tree}`], { cwd: root })
    if (have.code === 0 && have.stdout.trim() !== part.tree) return { branches, problem: `a branch ${branch} already holds something else` }
    if (have.code !== 0) {
      const made = await git(["update-ref", `refs/heads/${branch}`, part.commit, ZERO], { cwd: root })
      if (made.code !== 0) return { branches, problem: `git couldn't make ${branch}` }
    }
    branches.push(branch)
  }
  return { branches }
}
