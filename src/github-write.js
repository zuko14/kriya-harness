import { spawn } from "node:child_process"
import { createHash } from "node:crypto"

import { SECRET_RULES } from "./gates/detectors.js"
import { toolEnv } from "./git.js"

// GitHub pull request writes (Harness 3.1, switch github-write; Kriya-Tavi REAUDIT HXR-71). Four actions
// through the person's own `gh` login: a draft pull request, a pull request comment, a reply to a review
// comment and a review. Each is validated by code, hashed over exactly what it will post, and runs only
// after the person approved that exact hash. Bodies go on stdin, never in argv; argv is an array (no
// shell). There is no merge, close, branch delete, force push, workflow dispatch, settings or secrets
// call here, and no way to add one from a request. Pure apart from runGh: no DSH.

export class GithubWriteError extends Error {}

export const ACTIONS = Object.freeze(["create_draft_pr", "post_pr_comment", "reply_review_comment", "submit_pr_review"])
/** Asked for by name, these are refused with this reason; anything else not in ACTIONS is refused too */
export const REFUSED = Object.freeze({
  merge: "Kriya never merges: merging is yours, on GitHub.",
  merge_pr: "Kriya never merges: merging is yours, on GitHub.",
  close: "Kriya never closes pull requests.",
  close_pr: "Kriya never closes pull requests.",
  delete_branch: "Kriya never deletes branches.",
  force_push: "Kriya never force-pushes.",
  push: "Pushing is repo_push's job, with its own approval; never a force push.",
  workflow_dispatch: "Kriya never starts workflows.",
  edit_settings: "Kriya never changes repository settings.",
  set_secret: "Kriya never touches repository secrets.",
})
export const REVIEW_EVENTS = Object.freeze({ COMMENT: "--comment", REQUEST_CHANGES: "--request-changes", APPROVE: "--approve" })
export const BODY_CHARS = 16_000
export const TITLE_CHARS = 256
export const REPO = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/
export const BRANCH = /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*@\{)(?!.*\.lock$)(?!\/)(?!.*\/$)[A-Za-z0-9._/-]{1,200}$/
export const PROTECTED_BRANCHES = Object.freeze(["main", "master", "trunk", "develop", "production", "release"])
const GH_ENV = { GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1", GIT_TERMINAL_PROMPT: "0" }

const positive = (value, name) => {
  const n = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value
  if (!Number.isSafeInteger(n) || n < 1) throw new GithubWriteError(`${name} is a positive whole number.`)
  return n
}

/** The secret rules that match a text (names only, never the match) */
export const secretsIn = (text) => SECRET_RULES.filter(([, re]) => new RegExp(re.source, re.flags.replace("g", "")).test(String(text ?? ""))).map(([why]) => why)

/**
 * One write, checked whole and normalized. Unknown actions and every refused one throw; APPROVE needs the
 * person's exact words "approve #<pr>"; a body with something that looks like a secret is refused.
 */
export function validateAction(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new GithubWriteError("A GitHub write is an object.")
  const action = String(input.action ?? "")
  if (Object.hasOwn(REFUSED, action)) throw new GithubWriteError(REFUSED[action])
  if (!ACTIONS.includes(action)) throw new GithubWriteError(`Kriya writes only these to GitHub: ${ACTIONS.join(", ")}.`)
  const repo = String(input.repo ?? "")
  if (!REPO.test(repo)) throw new GithubWriteError("repo is owner/name, e.g. octo-org/app.")
  const body = typeof input.body === "string" ? input.body.replace(/\r\n/g, "\n") : ""
  if (!body.trim()) throw new GithubWriteError("The text to post is empty.")
  if (body.length > BODY_CHARS) throw new GithubWriteError(`The text is at most ${BODY_CHARS} characters (this one has ${body.length}).`)
  const secrets = secretsIn(body)
  if (secrets.length) throw new GithubWriteError(`The text looks like it holds ${secrets.join(", ")}: remove it, then preview again.`)
  if (action === "create_draft_pr") {
    const head = String(input.head ?? "")
    const base = String(input.base ?? "")
    const title = String(input.title ?? "").trim()
    if (!BRANCH.test(head) || !BRANCH.test(base)) throw new GithubWriteError("head and base are branch names.")
    if (head === base) throw new GithubWriteError("head and base are different branches.")
    if (PROTECTED_BRANCHES.includes(head)) throw new GithubWriteError(`A pull request from ${head} isn't opened by Kriya: work on a branch of its own.`)
    if (!title || title.length > TITLE_CHARS) throw new GithubWriteError(`The title is 1–${TITLE_CHARS} characters.`)
    const inTitle = secretsIn(title)
    if (inTitle.length) throw new GithubWriteError(`The title looks like it holds ${inTitle.join(", ")}: remove it, then preview again.`)
    return { action, repo, target: { head, base, title }, body }
  }
  const pr = positive(input.pr, "pr")
  if (action === "post_pr_comment") return { action, repo, pr, target: null, body }
  if (action === "reply_review_comment") return { action, repo, pr, target: { commentId: positive(input.commentId, "commentId") }, body }
  const event = String(input.event ?? "")
  if (!Object.hasOwn(REVIEW_EVENTS, event)) throw new GithubWriteError(`A review is ${Object.keys(REVIEW_EVENTS).join(", ")}.`)
  if (event === "APPROVE" && String(input.confirm ?? "").trim() !== `approve #${pr}`) throw new GithubWriteError(`Approving pull request #${pr} needs the person's exact words: approve #${pr}.`)
  return { action, repo, pr, target: { event }, body }
}

/** The approval's identity: SHA-256 over exactly what will be posted, in a fixed key order */
export const actionHash = (a) => createHash("sha256").update(JSON.stringify({ action: a.action, repo: a.repo, pr: a.pr ?? null, target: a.target ?? null, body: a.body })).digest("hex")

/** What the person sees before approving: every field that will be sent, the size and the hash */
export function preview(a) {
  const what = { create_draft_pr: "Open a draft pull request", post_pr_comment: "Comment on the pull request", reply_review_comment: "Reply to a review comment", submit_pr_review: "Submit a review" }[a.action]
  const where = a.action === "create_draft_pr" ? `${a.repo}: ${a.target.head} → ${a.target.base}, "${a.target.title}"` : `${a.repo} #${a.pr}${a.target?.commentId ? `, comment ${a.target.commentId}` : ""}${a.target?.event ? `, ${a.target.event.replace("_", " ").toLowerCase()}` : ""}`
  return { what, where, action: a.action, repo: a.repo, pr: a.pr ?? null, target: a.target, body: a.body, chars: a.body.length, hash: actionHash(a) }
}

/** The approval text: the exact action, then the exact body (DSH shows it to the person as the reason) */
export const approvalText = (a) => {
  const p = preview(a)
  return `${p.what} on GitHub: ${p.where}\nApproval ${p.hash.slice(0, 12)}. Exact text (${p.chars} characters):\n${a.body}`
}

/** gh's argv (an array, never a shell string) and the stdin it reads the body from */
export function ghArgs(a) {
  if (a.action === "create_draft_pr") return { args: ["pr", "create", "--repo", a.repo, "--draft", "--head", a.target.head, "--base", a.target.base, "--title", a.target.title, "--body-file", "-"], stdin: a.body }
  if (a.action === "post_pr_comment") return { args: ["pr", "comment", String(a.pr), "--repo", a.repo, "--body-file", "-"], stdin: a.body }
  if (a.action === "reply_review_comment") return { args: ["api", "--method", "POST", `repos/${a.repo}/pulls/${a.pr}/comments/${a.target.commentId}/replies`, "--input", "-"], stdin: JSON.stringify({ body: a.body }) }
  return { args: ["pr", "review", String(a.pr), "--repo", a.repo, REVIEW_EVENTS[a.target.event], "--body-file", "-"], stdin: a.body }
}

/**
 * Runs gh with an argv array (shell: false), the body on stdin, no prompts, bounded. `command` is for tests
 * (a stub run with node). @returns {Promise<{ code: number | null, stdout: string, stderr: string, missing?: boolean }>}
 */
export async function runGh(args, stdin, { command = ["gh"], cwd, env = process.env, timeoutMs = 60_000 } = {}) {
  // gh starts Git in this folder
  const safe = await toolEnv(cwd, { ...env, ...GH_ENV })
  return new Promise((done) => {
    let child
    try {
      child = spawn(command[0], [...command.slice(1), ...args], { cwd, env: safe, shell: false, stdio: ["pipe", "pipe", "pipe"], windowsHide: true })
    } catch (error) {
      return done({ code: null, stdout: "", stderr: String(error?.message ?? error), missing: error?.code === "ENOENT" })
    }
    let stdout = ""
    let stderr = ""
    const timer = setTimeout(() => child.kill(), timeoutMs)
    child.stdout.on("data", (d) => (stdout = (stdout + d).slice(-64 * 1024)))
    child.stderr.on("data", (d) => (stderr = (stderr + d).slice(-16 * 1024)))
    child.on("error", (error) => (clearTimeout(timer), done({ code: null, stdout, stderr: String(error?.message ?? error), missing: error?.code === "ENOENT" })))
    child.on("close", (code) => (clearTimeout(timer), done({ code, stdout, stderr })))
    child.stdin.on("error", () => {})
    child.stdin.end(stdin)
  })
}

/** The address gh printed (a pull request, comment or review), else null */
export function urlOf(stdout) {
  try {
    const v = JSON.parse(stdout)
    if (typeof v?.html_url === "string") return v.html_url
  } catch {
    // gh's plain output: the address on its own line
  }
  return /https:\/\/github\.com\/[^\s"']+/.exec(String(stdout))?.[0] ?? null
}

/**
 * Runs one approved write. `approvedHash` must equal the hash of what is about to be sent: a changed body,
 * target or repo since the person approved refuses it. @returns {{ status: "executed", url: string | null }}
 */
export async function executeAction(a, approvedHash, { run = runGh, cwd } = {}) {
  if (typeof approvedHash !== "string" || approvedHash !== actionHash(a)) throw new GithubWriteError("What you approved isn't what would be sent (the text or target changed): preview it again.")
  const { args, stdin } = ghArgs(a)
  const r = await run(args, stdin, { cwd })
  if (r.missing) throw new GithubWriteError("The GitHub CLI (gh) isn't installed on this computer.")
  if (r.code !== 0) throw new GithubWriteError(`GitHub refused it: ${String(r.stderr || r.stdout).trim().split("\n").slice(-2).join(" ").slice(0, 300) || `gh exited ${r.code}`}`)
  return { status: "executed", url: urlOf(r.stdout) }
}

/** The run record's line: never the body or a token, only its hash and size */
export const auditOf = (a, status, extra = {}) => ({ engine: "github-write", action: a.action, repo: a.repo, ...(a.pr && { pr: a.pr }), status, hash: actionHash(a).slice(0, 12), chars: a.body.length, ...extra })
