import { projectsOf } from "../mission/index.js"
import { createRepo, RepoError, runner } from "../repo/repo.js"
import { projectRoot } from "../../src/skill-switches.js"

// The GitHub review loop, node half (Harness 3.0 HX15; Kriya-Tavi docs/kriya-harness/upgrade_3.0/
// CONNECTIVITY.md §5, UX_SPEC §8). One read-only route: the current branch's pull request review comments
// for a project, through the person's own `gh` login (plugins/repo's pr_comments), redacted. Nothing here
// writes to GitHub: reply drafts are text the person copies and posts on GitHub themself, never a tool.
// Off unless KRIYA_REVIEW_LOOP=on.

export const name = "kriya-review"
export const inject = []
export const ROUTE = "/api/kriya.review"

export function reviewRoute({ projects = () => [], run = runner() } = {}) {
  return async (request) => {
    const reply = (body, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } })
    const list = projects()
    const url = new URL(request.url)
    const id = url.searchParams.get("project")
    const project = list.find((p) => p.id === id)
    if (!id || !project?.directory) return reply({ projects: list.map(({ directory, ...p }) => p) })
    try {
      const n = url.searchParams.get("number")
      const pr = await createRepo({ root: projectRoot(project.directory), run }).prComments(n ? { number: Number(n) } : {})
      // No prototype: a comment on a file named "constructor" or "__proto__" is just a path
      const groups = Object.create(null)
      for (const c of pr.comments) (groups[c.path || "(general)"] ??= []).push(c)
      return reply({ projects: list.map(({ directory, ...p }) => p), project: id, number: pr.number, url: pr.url, reviews: pr.reviews, groups: Object.entries(groups).map(([path, comments]) => ({ path, comments })) })
    } catch (error) {
      return reply({ projects: list.map(({ directory, ...p }) => p), project: id, error: error instanceof RepoError ? error.message : "Couldn't read the pull request; see the terminal." }, error instanceof RepoError ? 200 : 500)
    }
  }
}

export function apply(ctx) {
  if (!ctx?.inject) throw new Error("kriya-review: the DSH seam ctx.inject is missing; the review loop can't load.")
  ctx.inject(["connection"], (web) => web.effect(() => web.connection.fetch.register({ path: ROUTE, methods: ["GET"], requestBody: "buffered", fetch: reviewRoute({ projects: () => projectsOf(ctx.get("workspaceRegistry")) }) })))
}
