import { parseLimit, SpendError } from "../../src/connector-spend.js"
import { oauthStatus, signIn, signOut } from "../../src/mcp-oauth.js"
import { addServer, CATALOG, catalogEntry, keyStatus, PRESETS, readServers, removeServer, ServersError, setServerKey, spends, updateServer } from "../../src/my-mcp.js"
import { clearSearchKey, saveSearchKey, SEARCH_PROVIDERS, SearchError, searchStatus } from "../../src/web-search.js"
import { acceptChanges, oauthFailed, serverStatus, syncServers } from "../my-mcp/index.js"

// The MCP page, node half (Kriya-Tavi docs/kriya-harness/MCP_SERVERS.md):
// routes inside Connection's fence, as plugins/skills. Every write is the
// person's click; none is an agent tool. A change starts or stops servers
// right away (plugins/my-mcp syncServers) without waiting for them.

export const name = "kriya-mcp-servers"
export const inject = ["connection"]

export const ROUTES = { list: "/api/kriya.mcp.servers", add: "/api/kriya.mcp.add", update: "/api/kriya.mcp.update", remove: "/api/kriya.mcp.remove", searchKey: "/api/kriya.search.key", searchClear: "/api/kriya.search.clear", serverKey: "/api/kriya.mcp.key" }
// HX15 (mcp-oauth): registered only with the switch on, so the routes above stay as they were off
export const OAUTH_ROUTES = { login: "/api/kriya.mcp.login", logout: "/api/kriya.mcp.logout", accept: "/api/kriya.mcp.accept" }

const json = async (request) => {
  if (!/^application\/json\b/i.test(request.headers.get("content-type") ?? "")) throw new ServersError("Send JSON.")
  const body = await request.json().catch(() => null)
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new ServersError("Send a JSON object.")
  return body
}

/** The page's limit as it is stored: { calls, amount } in the person's own figures, or null for none */
const limitOf = (limit) => {
  if (limit === null) return null
  const { calls, amount } = limit && typeof limit === "object" ? limit : {}
  return parseLimit(calls, amount)
}

/** @param {{ home?: string, sync?: () => Promise<void>, status?: () => any[] }} [host] */
export function handlers(host = {}) {
  const sync = host.sync ?? (() => syncServers())
  const status = host.status ?? (() => serverStatus(host.home))
  const changed = () => {
    // Started in the background: a first npx download can take a minute
    Promise.resolve(sync()).catch(() => {})
    return list()
  }
  // The catalogue beside the two ready-made servers, with mcp-oauth on. What is for video has its own page (H4-43 D2)
  const catalog = (servers) =>
    process.env.KRIYA_MCP_OAUTH === "on"
      ? CATALOG.filter((c) => c.server && c.domain !== "video").map((c) => ({ id: c.id, name: c.name, about: c.about, domain: c.domain, signIn: c.signIn, needsKey: c.signIn === "key", ...(c.spends && { spends: c.spends }), source: c.source, added: servers.some((s) => s.id === c.id) }))
      : []
  function list() {
    const live = new Map(status().map((s) => [s.id, s]))
    // Keys: names, whether set and the last four characters; never a value
    const servers = readServers(host.home).map((s) => ({ ...s, keys: keyStatus(s, host.home), keysHelp: PRESETS[s.preset]?.keys ?? catalogEntry(s)?.keys ?? null, status: live.get(s.id) ?? { state: s.enabled ? "waiting" : "off", tools: 0, error: null, names: [] }, ...(s.oauth && { oauth: oauthStatus(s.id, host.home) }), ...(spends(s) && { spends: spends(s) }) }))
    return {
      servers,
      presets: Object.values(PRESETS).map((p) => ({ id: p.id, name: p.name, about: p.about, needsKey: Boolean(p.bearer || p.env?.length), added: servers.some((s) => s.id === p.id) })).concat(catalog(servers)),
      // Web search: the provider and the key's last four characters, never the key
      search: searchStatus(host.home),
      searchProviders: Object.values(SEARCH_PROVIDERS),
    }
  }
  return {
    list: async () => list(),
    add: async (request) => {
      const body = await json(request)
      addServer(body.preset !== undefined ? { preset: body.preset, trust: body.trust } : body, host.home)
      return changed()
    },
    update: async (request) => {
      const body = await json(request)
      updateServer(String(body.id ?? ""), { ...(body.enabled !== undefined && { enabled: body.enabled }), ...(body.trust !== undefined && { trust: body.trust }), ...(body.limit !== undefined && { limit: limitOf(body.limit) }) }, host.home)
      return changed()
    },
    serverKey: async (request) => {
      const body = await json(request)
      setServerKey(String(body.id ?? ""), String(body.name ?? ""), body.value ?? "", host.home)
      return changed()
    },
    searchKey: async (request) => {
      const body = await json(request)
      saveSearchKey(body.provider, body.key, host.home)
      return list()
    },
    searchClear: async () => {
      clearSearchKey(host.home)
      return list()
    },
    // HX15 (mcp-oauth): the person's click; the browser flow finishes in the background (≤ 5 minutes)
    login: async (request) => {
      if (process.env.KRIYA_MCP_OAUTH !== "on") throw new ServersError("Signing in with OAuth needs mcp-oauth.")
      const id = String((await json(request)).id ?? "")
      const server = readServers(host.home).find((s) => s.id === id && s.oauth)
      if (!server) throw new ServersError("No such OAuth server.")
      oauthFailed(server.id, null)
      // A failed sign-in is kept for the page (serverStatus), not swallowed
      Promise.resolve((host.signIn ?? signIn)(server, { home: host.home })).then(
        () => sync(),
        (error) => oauthFailed(server.id, error),
      )
      return { ...list(), started: server.id }
    },
    logout: async (request) => {
      const id = String((await json(request)).id ?? "")
      const server = readServers(host.home).find((s) => s.id === id && s.oauth)
      if (!server) throw new ServersError("No such OAuth server.")
      signOut(server.id, host.home)
      oauthFailed(server.id, null)
      return changed()
    },
    // The person read which tools changed and accepts them as they are now
    accept: async (request) => {
      if (!(host.accept ?? acceptChanges)(String((await json(request)).id ?? ""))) throw new ServersError("That server isn't connected right now.")
      return list()
    },
    remove: async (request) => {
      removeServer(String((await json(request)).id ?? ""), host.home)
      return changed()
    },
  }
}

const reply = (body, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } })

export async function answer(route, request, log = () => {}) {
  try {
    return reply(await route(request))
  } catch (error) {
    if (error instanceof ServersError || error instanceof SearchError || error instanceof SpendError) return reply({ error: error.message }, 400)
    log(error)
    return reply({ error: "Kriya couldn't do that; see the terminal for details." }, 500)
  }
}

export function apply(ctx) {
  const routes = handlers()
  const log = (error) => ctx.logger("kriya-mcp-servers").warn(error)
  const register = (path, method, route) => ctx.effect(() => ctx.connection.fetch.register({ path, methods: [method], requestBody: "buffered", fetch: (request) => answer(route, request, log) }))
  register(ROUTES.list, "GET", routes.list)
  register(ROUTES.add, "POST", routes.add)
  register(ROUTES.update, "POST", routes.update)
  register(ROUTES.remove, "POST", routes.remove)
  register(ROUTES.serverKey, "POST", routes.serverKey)
  register(ROUTES.searchKey, "POST", routes.searchKey)
  register(ROUTES.searchClear, "POST", routes.searchClear)
  if (process.env.KRIYA_MCP_OAUTH === "on") {
    register(OAUTH_ROUTES.login, "POST", routes.login)
    register(OAUTH_ROUTES.logout, "POST", routes.logout)
    register(OAUTH_ROUTES.accept, "POST", routes.accept)
  }
}
