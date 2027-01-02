import { mkdirSync, readFileSync, rmSync } from "node:fs"
import { dirname, join } from "node:path"

import { kriyaHome, writeAtomic } from "./paths.js"

// Web search for the agent's web_search tool (Kriya-Tavi docs/kriya-harness/MCP_SERVERS.md §4):
// DSH's tool asks ctx.web for a search provider; the Kriya profile had none
// usable (DeepSeek's own search is off: it needs a DeepSeek sign-in), so every
// web_search failed. This provider uses the person's own key for an official
// search API. The key lives only in ~/.kriya/web-search.json (mode 600), is
// read at call time, never put in an environment, a log, a result or the Web
// UI (last four characters only), and sent only to its provider's address.

export const SEARCH_PROVIDERS = Object.freeze({
  brave: { id: "brave", name: "Brave Search", keys: "https://api-dashboard.search.brave.com/app/keys" },
  tavily: { id: "tavily", name: "Tavily", keys: "https://app.tavily.com/home" },
})
export const KRIYA_SEARCH_ID = "kriya-search"
const KEY = /^[\x21-\x7e]{8,400}$/

export class SearchError extends Error {
  constructor(message, code = "WEB_PROVIDER_ERROR") {
    super(message)
    this.code = code
  }
}

const file = (home = kriyaHome()) => join(home, "web-search.json")

/** { provider, key } or null; a broken or unknown setting is null. */
export function readSearchKey(home = kriyaHome()) {
  try {
    const v = JSON.parse(readFileSync(file(home), "utf8"))
    return Object.hasOwn(SEARCH_PROVIDERS, v?.provider) && typeof v.key === "string" && KEY.test(v.key) ? { provider: v.provider, key: v.key } : null
  } catch {
    return null
  }
}

/** What the Web UI may show: the provider and the key's last four characters. */
export function searchStatus(home = kriyaHome()) {
  const s = readSearchKey(home)
  return s ? { provider: s.provider, name: SEARCH_PROVIDERS[s.provider].name, last4: s.key.slice(-4) } : null
}

export function saveSearchKey(provider, key, home = kriyaHome()) {
  if (!Object.hasOwn(SEARCH_PROVIDERS, provider)) throw new SearchError("Choose Brave Search or Tavily.")
  const k = typeof key === "string" ? key.trim() : ""
  if (!KEY.test(k)) throw new SearchError("That doesn't look like an API key.")
  const path = file(home)
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  writeAtomic(path, `${JSON.stringify({ provider, key: k })}\n`)
  return searchStatus(home)
}

export const clearSearchKey = (home = kriyaHome()) => rmSync(file(home), { force: true })

export const searchReady = (home) => Boolean(readSearchKey(home))

const NO_KEY =
  "Web search has no key yet. Tell the person: add a Brave Search or Tavily API key on the MCP page of Kriya Harness (both have free tiers). Until then, read pages you know with web_fetch, or search through the Playwright browser if it is added there."

const clip = (text, n) => (typeof text === "string" ? text.replace(/\s+/g, " ").trim().slice(0, n) : undefined)

/** One search through the person's provider. `fetchImpl` for tests. */
export async function searchWeb({ query, maxResults = 8 }, { signal, home, fetchImpl = fetch } = {}) {
  const setting = readSearchKey(home)
  if (!setting) throw new SearchError(NO_KEY, "WEB_PROVIDER_UNAVAILABLE")
  const count = Math.max(1, Math.min(20, Number(maxResults) || 8))
  const timeout = AbortSignal.timeout(30_000)
  const both = signal ? AbortSignal.any([signal, timeout]) : timeout
  let response
  try {
    response =
      setting.provider === "brave"
        ? await fetchImpl(`https://api.search.brave.com/res/v1/web/search?${new URLSearchParams({ q: query, count: String(count) })}`, {
            headers: { accept: "application/json", "x-subscription-token": setting.key },
            redirect: "error",
            signal: both,
          })
        : await fetchImpl("https://api.tavily.com/search", {
            method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${setting.key}` },
            body: JSON.stringify({ query, max_results: count, include_answer: true }),
            redirect: "error",
            signal: both,
          })
  } catch (error) {
    if (signal?.aborted) throw new SearchError("Search cancelled.", "WEB_CANCELLED")
    throw new SearchError(`${SEARCH_PROVIDERS[setting.provider].name} didn't answer (${error?.name === "TimeoutError" ? "timed out" : "network error"}).`)
  }
  if (response.status === 401 || response.status === 403) throw new SearchError(`${SEARCH_PROVIDERS[setting.provider].name} refused the key (${response.status}). Tell the person to check it on the MCP page.`)
  if (response.status === 429) throw new SearchError(`${SEARCH_PROVIDERS[setting.provider].name}'s limit is reached (429); try again later.`)
  if (!response.ok) throw new SearchError(`${SEARCH_PROVIDERS[setting.provider].name} answered ${response.status}.`)
  const body = await response.json().catch(() => null)
  if (!body) throw new SearchError(`${SEARCH_PROVIDERS[setting.provider].name} sent something that isn't JSON.`)
  const raw = setting.provider === "brave" ? (body.web?.results ?? []) : (body.results ?? [])
  if (!Array.isArray(raw)) throw new SearchError(`${SEARCH_PROVIDERS[setting.provider].name} sent results Kriya can't read.`)
  const sources = raw
    .filter((r) => typeof r?.url === "string" && /^https?:\/\//.test(r.url))
    .map((r) => ({
      url: r.url,
      ...(clip(r.title, 200) && { title: clip(r.title, 200) }),
      ...(clip(r.description ?? r.content, 500) && { snippet: clip(r.description ?? r.content, 500) }),
      ...(typeof (r.page_age ?? r.published_date) === "string" && { publishedAt: r.page_age ?? r.published_date }),
    }))
  const answer = setting.provider === "tavily" ? clip(body.answer, 2000) : undefined
  return { ...(answer && { content: answer }), sources, truncated: false }
}

/**
 * The ctx.web provider. Always "available": without a key its search says
 * exactly what the person can do, rather than DSH's generic "unavailable".
 * @param {(error: SearchError) => Error} wrap DSH's WebError constructor
 */
export const searchProvider = (wrap = (e) => e, home) => ({
  id: KRIYA_SEARCH_ID,
  available: () => true,
  async search(request, signal) {
    try {
      return await searchWeb(request, { signal, home })
    } catch (error) {
      throw error instanceof SearchError ? wrap(error) : error
    }
  },
})
