import { WebError } from "@deepseek-ai/dsh-web"

import { searchProvider } from "../../src/web-search.js"

// Web search (Kriya-Tavi docs/kriya-harness/MCP_SERVERS.md §4): registers the
// `kriya-search` provider, which bundle/cordis.patch.yml pins for ctx.web, so
// DSH's web_search tool works on this computer with the person's own key.
// Nothing here talks to Kriya.

export const name = "kriya-web-search"
export const inject = ["web"]

export function apply(ctx) {
  ctx.web.registerSearchProvider(searchProvider((e) => new WebError(e.message, e.code)))
}
