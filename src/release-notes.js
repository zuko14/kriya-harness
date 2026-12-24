import { readdirSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"

import { breaks, breaksText } from "./breaks.js"
import { trackedRoot } from "./checkpoints.js"
import { git } from "./git.js"
import { projectRoot } from "./skill-switches.js"
import { fingerprintOf, progressFiles, verdict, verdictText, VerifyError } from "./verify.js"

// Harness 4.x H4-37, release notes from what was proved: `kriya notes --since <tag>`. The commits since the tag, by
// type, each with what Kriya checked of it. A check counts for a commit only when the files it ran on were exactly
// that commit's: its fingerprint (src/verify.js) is worked out again from git, for the check run before the commit (the
// changes staged or not) and after it. A merge that holds a commit counts for it too. Everything else is "not checked
// by Kriya". Nothing is committed, tagged or published.
//
// shortcut: a check run while other files lay changed or untracked in the folder matches no commit, and a commit made
// of a part of the checked files doesn't either. Both read "not checked", never the other way round.

export const UNCHECKED = "not checked by Kriya"
const MAX_COMMITS = 500
const TYPES = [
  ["feat", "Features"],
  ["fix", "Fixes"],
  ["perf", "Performance"],
  ["refactor", "Refactoring"],
  ["docs", "Documentation"],
  ["test", "Tests"],
  ["build", "Build and upkeep"],
  ["ci", "Build and upkeep"],
  ["chore", "Build and upkeep"],
  ["revert", "Reverted"],
]
const OTHER = "Other"

// A commit's words are whoever wrote it: nothing in them moves the terminal or makes a second line
const plain = (text) => String(text).replace(/[\p{Cc}\p{Cf}]+/gu, " ").trim().slice(0, 200)

/** Every check run this project has a record of, by the fingerprint of the files it ran on; the newest wins */
function checkedRuns(root) {
  const dir = dirname(progressFiles(root, "x").json)
  const found = new Map()
  let names = []
  try {
    names = readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "milestones.json")
  } catch {
    // Nothing was ever checked here
  }
  let unread = 0
  for (const file of names) {
    try {
      // Read here, not by readProgress, which gives a damaged record as an empty one
      const progress = JSON.parse(readFileSync(join(dir, file), "utf8"))
      progress.runs.forEach((run, i) => {
        if (run.tree && !(found.get(run.tree)?.at > run.at)) found.set(run.tree, { at: run.at, progress, i })
      })
    } catch {
      unread++
    }
  }
  return { found, unread }
}

/** What a run's record says, in the receipt's words: the verdict as it stood when that run ended */
function labelOf({ progress, i }) {
  const v = verdict({ ...progress, runs: progress.runs.slice(0, i + 1) })
  const words = { "not checked": UNCHECKED, failed: "Kriya's check failed", blocked: "Kriya's check was blocked", partial: "only part of the plan was checked by Kriya" }
  const flaky = progress.runs.some((r) => r.flaky && r.tree === progress.runs[i].tree)
  return `${words[v.status] ?? verdictText(v)}${flaky ? " (the check also gave the other answer)" : ""}`
}

/** The fingerprints a check of exactly this commit's content could have had */
async function fingerprints(root, sha, parent) {
  const clean = fingerprintOf(sha, "", "")
  if (!parent) return [clean]
  const { code, stdout } = await git(["diff-tree", "-r", "-z", "--no-renames", parent, sha], { cwd: root })
  if (code !== 0) return [clean]
  const parts = stdout.split("\0")
  const changes = []
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [, , , blob, status] = parts[i].split(" ")
    changes.push({ status, blob, path: parts[i + 1] })
  }
  // `git status` before the commit: tracked changes in path order, then the new files; or all of it staged
  const seen = (list, code) => fingerprintOf(parent, list.map((c) => `${code(c)} ${c.path}\0`).join(""), list.filter((c) => c.status !== "D").map((c) => `${c.blob}\n`).join(""))
  const unstaged = [...changes.filter((c) => c.status !== "A"), ...changes.filter((c) => c.status === "A")]
  return [clean, seen(unstaged, (c) => (c.status === "A" ? "??" : ` ${c.status}`)), seen(changes, (c) => `${c.status} `)]
}

/**
 * @param {string} cwd
 * @param {{ since: string }} options
 */
export async function releaseNotes(cwd, { since }) {
  const tracked = await trackedRoot(cwd)
  if (!tracked || tracked.shadow) throw new VerifyError("kriya notes needs a git repository.")
  const root = tracked.root
  const ask = async (args) => {
    const { code, stdout } = await git(args, { cwd: root })
    return code === 0 ? stdout : undefined
  }
  if (!since || since.startsWith("-") || (await ask(["rev-parse", "--verify", "-q", `${since}^{commit}`])) === undefined) throw new VerifyError(`Give --since a tag, branch or commit of this project${since ? `: there's no ${plain(since)}` : ""}.`)
  const log = await ask(["log", "--topo-order", `--max-count=${MAX_COMMITS + 1}`, "--format=%x01%H%x00%P%x00%s%x00%b", `${since}..HEAD`])
  if (log === undefined) throw new VerifyError("git couldn't read the commits.")
  const all = log.split("\x01").slice(1).map((entry) => {
    const [sha, parents, subject, body = ""] = entry.split("\0")
    return { sha, parents: parents.split(" ").filter(Boolean), subject: plain(subject), body }
  })
  const commits = all.slice(0, MAX_COMMITS)
  // By the folder's own spelling, as verifyStep files a run: on Windows Git's has other separators, and nothing would be found
  const { found, unread } = checkedRuns(projectRoot(cwd))
  const label = new Map()
  const exact = async (c) => {
    if (!label.has(c.sha)) {
      const hit = (await fingerprints(root, c.sha, c.parents.length === 1 ? c.parents[0] : undefined)).map((f) => found.get(f)).filter(Boolean).sort((a, b) => (a.at < b.at ? 1 : -1))[0]
      label.set(c.sha, hit ? labelOf(hit) : undefined)
    }
    return label.get(c.sha)
  }
  // What each merge brought in: its check counts for them, and its pull request is theirs
  const merged = new Map()
  for (const merge of commits.filter((c) => c.parents.length > 1)) {
    const inside = (await ask(["rev-list", `${merge.parents[0]}..${merge.parents[1]}`]))?.split("\n").filter(Boolean) ?? []
    let says = await exact(merge)
    // The merge holds exactly what its branch did: a check of the branch's tip was a check of the merge
    const [tree, branch] = (await ask(["rev-parse", `${merge.sha}^{tree}`, `${merge.parents[1]}^{tree}`]))?.split("\n") ?? []
    if (!says && tree && tree === branch) says = await exact({ sha: merge.parents[1], parents: (await ask(["rev-list", "--parents", "-n", "1", merge.parents[1]]))?.trim().split(" ").slice(1) ?? [] })
    const pr = /^Merge pull request (#\d+)/.exec(merge.subject)?.[1]
    for (const sha of inside) merged.set(sha, { says: merged.get(sha)?.says ?? (says && says !== UNCHECKED ? `${says}, on merge ${merge.sha.slice(0, 7)}` : undefined), pr: merged.get(sha)?.pr ?? pr })
  }
  const reverted = new Map(commits.flatMap((c) => [...c.body.matchAll(/This reverts commit ([0-9a-f]{40})/g)].map((m) => [m[1], c.sha])))
  const entries = []
  for (const c of commits) {
    if (c.parents.length > 1) continue
    const m = /^([a-z]+)(?:\(([^)]*)\))?(!)?:\s*(.+)$/i.exec(c.subject)
    const type = /^Revert "/.test(c.subject) ? "revert" : m?.[1].toLowerCase()
    const group = TYPES.find(([t]) => t === type)?.[1] ?? OTHER
    const own = await exact(c)
    const by = merged.get(c.sha)
    const text = group === OTHER || !m ? c.subject : `${m[2] ? `${m[2]}: ` : ""}${m[4]}`
    entries.push({
      sha: c.sha,
      group,
      text: by?.pr && !text.includes(by.pr) ? `${text} (${by.pr})` : text,
      says: (own !== UNCHECKED && own) || by?.says || UNCHECKED,
      ...(reverted.has(c.sha) && { revertedBy: reverted.get(c.sha) }),
      ...((m?.[3] || /^BREAKING[ -]CHANGE:/m.test(c.body)) && { marked: true }),
    })
  }
  // H4-35: what a caller loses, computed from the files; what it can't read is said there
  const broke = await breaks(root, { from: since, to: "HEAD" }).then((r) => breaksText(r, { quiet: true }), () => "Callers this may break: not checked.")
  return { since, entries, broke, unread, cut: all.length > MAX_COMMITS }
}

export function notesText({ since, entries, broke, unread, cut }) {
  const line = (e) => `- ${e.text} · ${e.sha.slice(0, 7)} · ${e.says}${e.revertedBy ? ` · reverted by ${e.revertedBy.slice(0, 7)}` : ""}`
  const marked = entries.filter((e) => e.marked)
  const groups = [...new Set([...TYPES.map(([, g]) => g), OTHER])]
  return [
    `# Changes since ${plain(since)}`,
    ...((marked.length || broke) ? ["", "## Breaking changes", "", ...marked.map(line), ...(broke ? [...(marked.length ? [""] : []), broke] : [])] : []),
    ...groups.flatMap((group) => {
      const mine = entries.filter((e) => e.group === group)
      return mine.length ? ["", `## ${group}`, "", ...mine.map(line)] : []
    }),
    ...(entries.length ? [] : ["", "No commits."]),
    "",
    "A label other than \"not checked by Kriya\" means a check on this computer ran on exactly that commit's files, or on a merge that holds it.",
    ...(cut ? [`Only the newest ${MAX_COMMITS} commits are listed.`] : []),
    ...(unread ? [`${unread} session record${unread === 1 ? "" : "s"} couldn't be read, so more may have been checked than is said.`] : []),
  ].join("\n")
}
