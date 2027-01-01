import { WebError } from "@deepseek-ai/dsh-web"

import { searchProvider, searchReady } from "../../src/web-search.js"

// Web search (Kriya-Tavi docs/kriya-harness/MCP_SERVERS.md §4): registers the
// `kriya-search` provider, which bundle/cordis.patch.yml pins for ctx.web, so
// DSH's web_search tool works on this computer with the person's own key.
// Nothing here talks to Kriya.

export const name = "kriya-web-search"
export const inject = ["web", "systemPrompt"]

export function apply(ctx) {
  // Historical profiles keep their schemas. The bare tools profile still offers setup help.
  if (process.env.KRIYA_CONTEXT_ENGINE === "on" || process.env.KRIYA_TOOL_SEARCH === "on") {
    if (process.env.KRIYA_LOOP === "off") {
      ctx.systemPrompt.context({
        name: "kriya:search-readiness", order: 10268, interpolate: false,
        text: () => searchReady() ? "" : "web_search is unconfigured. Use web_fetch for known URLs. A Brave Search or Tavily key enables search.",
      })
    } else maskUnavailable(ctx)
  }
  ctx.web.registerSearchProvider(searchProvider((e) => new WebError(e.message, e.code)))
}

function maskUnavailable(ctx) {
  const masks = new WeakMap()
  const refresh = ({ agent }) => {
    if (searchReady()) {
      masks.get(agent)?.()
      masks.delete(agent)
    } else if (!masks.has(agent)) masks.set(agent, agent.ctx.tools.restrict({ deny: ["web_search"] }))
  }
  ctx.on("agent/created", refresh)
  ctx.on("agent/inbox/inserted", refresh)
}
