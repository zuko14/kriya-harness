import { defineTool } from "@deepseek-ai/dsh-tools"

import { ACTIONS, actionHash, approvalText, auditOf, executeAction, GithubWriteError, preview, REVIEW_EVENTS, runGh, validateAction } from "../../src/github-write.js"
import { record } from "../../src/runrecord.js"

// GitHub pull request writes, node half (Harness 3.1, switch github-write; Kriya-Tavi REAUDIT HXR-71).
// The agent's gh_pr_write runs only after the person approves the exact action and text through DSH's
// own approval: it asks in Ask and refuses in Auto, Read only and Full access (approval `never`); Read
// only is refused before asking. The "Post to GitHub" page's route is the person's own click: POST preview returns
// exactly what would be sent and its hash, POST execute sends it only if the hash still matches; Read
// only refuses it too. Every approved, declined, executed or failed write is in the run record (hash and
// size, never the text). The review loop (plugins/review) stays read-only. Off unless KRIYA_GITHUB_WRITE=on.

export const name = "kriya-github-write"
export const inject = ["tools"]
export const TOOL = "gh_pr_write"
export const ROUTE = "/api/kriya.github-write"
export const DECLINED = "The person didn't approve it (in Auto, Read only or Full access mode Kriya can't ask, so it refuses: use Ask mode)."

const OBJECT = { schema: { type: "object", additionalProperties: true, properties: {} } }

/** The tool, apart from DSH so tests drive it with their own approval, mode and gh */
export function writeTool(host) {
  return defineTool({
    name: TOOL,
    description:
      "Write to a GitHub pull request through the person's own gh login, only after they approve the exact action and text: create_draft_pr (a draft, never from main or master), post_pr_comment, reply_review_comment (to a review comment id) or submit_pr_review (COMMENT, REQUEST_CHANGES, or APPROVE with the person's words \"approve #<pr>\"). Never merges, closes, deletes branches, force-pushes or starts workflows. Refused in Auto and Read only.",
    parameters: {
      action: { type: "string", required: true, enum: [...ACTIONS], description: ACTIONS.join(", ") },
      repo: { type: "string", required: true, description: "owner/name" },
      pr: { type: "number", description: "The pull request number (not for create_draft_pr)." },
      body: { type: "string", required: true, description: "The exact text to post, at most 16,000 characters." },
      head: { type: "string", description: "create_draft_pr: the branch with the changes (already pushed)." },
      base: { type: "string", description: "create_draft_pr: the branch to merge into later." },
      title: { type: "string", description: "create_draft_pr: the title." },
      commentId: { type: "number", description: "reply_review_comment: the review comment's id." },
      event: { type: "string", enum: Object.keys(REVIEW_EVENTS), description: "submit_pr_review: COMMENT, REQUEST_CHANGES or APPROVE." },
      confirm: { type: "string", description: "submit_pr_review APPROVE only: the person's exact words, approve #<pr>." },
    },
    output: { ...OBJECT, render: (_a, v) => [{ type: "text", text: `Done on GitHub (${v.action}): ${v.url ?? "gh reported no address"}` }] },
    async execute(args, exec) {
      const a = validateAction(args ?? {})
      if (host.readOnly(exec)) throw new GithubWriteError("Read only mode writes nothing to GitHub.")
      const hash = actionHash(a)
      if (!(await host.approve(exec, approvalText(a)))) {
        host.note(exec, auditOf(a, "declined"))
        throw new GithubWriteError(DECLINED)
      }
      host.note(exec, auditOf(a, "approved"))
      try {
        const done = await executeAction(a, hash, { run: host.run, cwd: exec?.agent?.session?.header?.cwd })
        host.note(exec, auditOf(a, "executed", { url: done.url }))
        return { action: a.action, ...done }
      } catch (error) {
        host.note(exec, auditOf(a, "failed"))
        throw error
      }
    },
    presentCall: (args) => ({ card: "generic", title: "GitHub write", kind: "execute", rawInput: `${String(args?.action ?? "")} ${String(args?.repo ?? "")}${args?.pr ? ` #${args.pr}` : ""}`.slice(0, 120) }),
  })
}

/** The "Post to GitHub" page's route: GET whether writes are on here; POST preview / execute, the person's click */
export function writeRoute({ env = process.env, run = runGh, note = () => {} } = {}) {
  const reply = (body, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } })
  const readOnly = () => env.KRIYA_SANDBOX === "read-only"
  return async (request) => {
    try {
      if (request.method === "GET") return reply({ enabled: true, readOnly: readOnly(), actions: ["post_pr_comment", "reply_review_comment", "submit_pr_review"] })
      const body = JSON.parse((await request.text()) || "{}")
      const a = validateAction(body.write ?? {})
      if (body.action === "preview") return reply({ preview: preview(a) })
      if (body.action === "execute") {
        if (readOnly()) throw new GithubWriteError("Kriya was started in Read only mode: it writes nothing to GitHub.")
        if (body.hash !== actionHash(a)) {
          note(auditOf(a, "refused", { why: "hash changed" }))
          throw new GithubWriteError("What you approved isn't what would be sent (the text or target changed): preview it again.")
        }
        note(auditOf(a, "approved", { by: "person" }))
        try {
          const done = await executeAction(a, body.hash, { run })
          note(auditOf(a, "executed", { by: "person", url: done.url }))
          return reply(done)
        } catch (error) {
          note(auditOf(a, "failed", { by: "person" }))
          throw error
        }
      }
      throw new GithubWriteError("Unknown action.")
    } catch (error) {
      if (error instanceof GithubWriteError || error instanceof SyntaxError) return reply({ error: error.message }, 400)
      return reply({ error: "Kriya couldn't do that; see the terminal." }, 500)
    }
  }
}

export function apply(ctx, env = process.env) {
  if (!ctx?.tools?.register) throw new Error("kriya-github-write: the DSH seam ctx.tools is missing; GitHub writes can't load.")
  const sandboxPolicy = ctx.get("sandboxPolicy")
  const rec = env.KRIYA_RUN_RECORD === "on"
  const host = {
    run: runGh,
    readOnly: (exec) => sandboxPolicy?.resolve({ session: exec.agent?.session })?.mode === "read-only",
    approve: async (exec, reason) => (await ctx.get("approval").request({ agent: exec.agent, toolName: exec.name ?? TOOL, callId: exec.callId, reason, signal: exec.signal })) === "allowed-once",
    note: (exec, fields) => {
      const cwd = exec?.agent?.session?.header?.cwd
      if (rec && cwd) record(cwd, exec.agent.session.id, "github-write", fields)
    },
  }
  const told = new Set()
  ctx.on?.("agent/created", ({ agent }) => {
    const id = agent?.session?.id
    const cwd = agent?.session?.header?.cwd
    if (!rec || !id || !cwd || told.has(id)) return
    told.add(id)
    record(cwd, id, env.KRIYA_REPO_TOOLS === "on" ? "engine" : "skip", { engine: "github-write", ...(env.KRIYA_REPO_TOOLS !== "on" && { reason: "needs --repo-tools" }) })
  })
  ctx.tools.register(writeTool(host))
  // The person's own clicks from the "Post to GitHub" page; recorded under the launch folder's project
  const log = (fields) => rec && record(process.cwd(), "review-page", "github-write", fields)
  ctx.inject(["connection"], (web) => web.effect(() => web.connection.fetch.register({ path: ROUTE, methods: ["GET", "POST"], requestBody: "buffered", fetch: writeRoute({ env, note: log }) })))
}
