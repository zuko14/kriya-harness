import { spawn } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import { createServer } from "node:http"
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

import { McpError } from "./mcp.js"
import { kriyaHome } from "./paths.js"

// OAuth for the person's own remote MCP servers (Harness 3.0 HX15; Kriya-Tavi docs/kriya-harness/upgrade_3.0/
// CONNECTIVITY.md §4). The authorization-code flow with PKCE (S256, RFC 7636) in the person's own browser,
// a loopback redirect on 127.0.0.1 at a random port (RFC 8252), the server's metadata found as the MCP
// authorization spec says (RFC 9728 protected-resource metadata, then RFC 8414 authorization-server
// metadata, then dynamic client registration, RFC 7591). The tokens go to ~/.kriya/mcp-secrets.json (mode
// 600, keyguard-protected) under the server's `token` and `refresh` keys (and `clientSecret`, where the server
// issues one to Kriya) and nothing else: never logged,
// never in a tool result, a run record or the page. The non-secret part (endpoints, client id, expiry) is
// in ~/.kriya/mcp-oauth.json. Owner-registry servers keep Kriya's sealed tokens (track N rule 7).

export const CALLBACK = "/callback"
export const FLOW_MS = 5 * 60_000
const REFRESH_EARLY_MS = 60_000

export const b64url = (buf) => Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")

/** A PKCE pair: a 43-character verifier and its S256 challenge */
export function pkcePair(bytes = randomBytes(32)) {
  const verifier = b64url(bytes)
  return { verifier, challenge: b64url(createHash("sha256").update(verifier).digest()), method: "S256" }
}

const metaFile = (home) => join(home, "mcp-oauth.json")
const secretsFile = (home) => join(home, "mcp-secrets.json")
const readJson = (file) => {
  try {
    const v = JSON.parse(readFileSync(file, "utf8"))
    return v && typeof v === "object" && !Array.isArray(v) ? v : {}
  } catch {
    return {}
  }
}
const writeJson = (file, value) => {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  writeFileSync(`${file}.saving`, `${JSON.stringify(value)}\n`, { mode: 0o600 })
  renameSync(`${file}.saving`, file)
}

/** The server's OAuth state as the page and `kriya mcp` show it: never a token */
export function oauthStatus(id, home = kriyaHome(), now = Date.now()) {
  const meta = readJson(metaFile(home))[id]
  const secret = readJson(secretsFile(home))[id] ?? {}
  if (!meta) return { signedIn: false }
  return { signedIn: typeof secret.token === "string", expires: meta.expiresAt ?? null, expired: Boolean(meta.expiresAt && meta.expiresAt < now), refreshable: typeof secret.refresh === "string", issuer: meta.issuer ?? null }
}

function saveTokens(id, tokens, meta, home, now, clientSecret) {
  const all = readJson(secretsFile(home))
  all[id] = { ...(all[id] ?? {}), token: tokens.access_token, ...(tokens.refresh_token ? { refresh: tokens.refresh_token } : {}), ...(clientSecret && { clientSecret }) }
  writeJson(secretsFile(home), all)
  const metas = readJson(metaFile(home))
  metas[id] = { ...meta, expiresAt: Number.isFinite(Number(tokens.expires_in)) ? now + Number(tokens.expires_in) * 1000 : null }
  writeJson(metaFile(home), metas)
}

// A place with no metadata may answer 404, a web page or a redirect: all of them are "not here", so the next place is tried
async function getJson(fetchImpl, url) {
  const r = await fetchImpl(url, { headers: { accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(15_000) }).catch(() => null)
  if (!r?.ok) return null
  return r.json().catch(() => null)
}

const httpsOrLocal = (u) => {
  const url = new URL(u)
  if (url.protocol === "https:" || (url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))) return url
  throw new McpError("OAuth endpoints are https (or http on this computer).")
}

/** What the server's own 401 says about signing in (MCP authorization spec): where its metadata is and which scopes to ask for */
async function challenge(fetchImpl, base) {
  let r
  try {
    r = await fetchImpl(base, { headers: { accept: "application/json, text/event-stream" }, redirect: "manual", signal: AbortSignal.timeout(15_000) })
  } catch (error) {
    throw new McpError(`${base.host} couldn't be reached${typeof error?.cause?.code === "string" ? ` (${error.cause.code})` : ""}.`)
  }
  const header = r.headers.get("www-authenticate") ?? ""
  await r.body?.cancel().catch(() => {})
  const value = (name) => new RegExp(`\\b${name}="([^"]{1,1000})"`).exec(header)?.[1]
  const metadata = value("resource_metadata")
  // Only on the server's own site: another site can't say where this one signs in
  const own = metadata && URL.canParse(metadata) && new URL(metadata).origin === base.origin
  return { metadata: own ? metadata : null, scopes: value("scope")?.split(/\s+/).filter(Boolean) ?? null }
}

/** RFC 9728 then RFC 8414 (and OpenID's) metadata for a server address */
export async function discover(serverUrl, { fetchImpl = fetch } = {}) {
  const base = new URL(serverUrl)
  const asked = await challenge(fetchImpl, base)
  // RFC 9728 §3.1: for a resource with a path the well-known part goes before it; the root form as a fallback
  const wellKnown = "/.well-known/oauth-protected-resource"
  const resource =
    (asked.metadata && (await getJson(fetchImpl, new URL(asked.metadata)))) ||
    (base.pathname !== "/" && (await getJson(fetchImpl, new URL(`${wellKnown}${base.pathname}`, base)))) ||
    (await getJson(fetchImpl, new URL(wellKnown, base)))
  const issuer = httpsOrLocal(resource?.authorization_servers?.[0] ?? base.origin)
  // RFC 8414 §3.1: an issuer with a path puts the well-known part before it; the root form as a fallback
  const path = issuer.pathname.replace(/\/+$/, "")
  const meta = (path && (await getJson(fetchImpl, new URL(`/.well-known/oauth-authorization-server${path}`, issuer)))) || (await getJson(fetchImpl, new URL("/.well-known/oauth-authorization-server", issuer))) || (await getJson(fetchImpl, new URL("/.well-known/openid-configuration", issuer)))
  if (!meta?.authorization_endpoint || !meta?.token_endpoint) throw new McpError("The server doesn't publish OAuth metadata, so Kriya can't sign in to it. Add it with a token instead.")
  if (meta.code_challenge_methods_supported && !meta.code_challenge_methods_supported.includes("S256")) throw new McpError("The server's sign-in doesn't support PKCE (S256).")
  // The name the server gives itself (RFC 8707 `resource`), only on its own site; else its address without the query
  const named = typeof resource?.resource === "string" && URL.canParse(resource.resource) && new URL(resource.resource).origin === base.origin ? resource.resource : `${base.origin}${base.pathname}`
  const methods = Array.isArray(meta.token_endpoint_auth_methods_supported) ? meta.token_endpoint_auth_methods_supported : ["none"]
  const auth = ["none", "client_secret_post", "client_secret_basic"].find((m) => methods.includes(m))
  if (!auth) throw new McpError("The server's sign-in needs a kind of client Kriya isn't. Add it with a token instead.")
  const scopes = asked.scopes ?? (Array.isArray(resource?.scopes_supported) ? resource.scopes_supported : null)
  return { issuer: issuer.href, authorization: httpsOrLocal(meta.authorization_endpoint).href, token: httpsOrLocal(meta.token_endpoint).href, registration: meta.registration_endpoint ? httpsOrLocal(meta.registration_endpoint).href : null, resource: named, auth, scopes: scopes?.slice(0, 100) ?? null }
}

// `client`: how this server knows Kriya; a public client (PKCE alone) unless the server issued a secret
async function postForm(fetchImpl, url, form, { auth, secret } = {}) {
  const basic = secret && auth === "client_secret_basic" ? { authorization: `Basic ${Buffer.from(`${encodeURIComponent(form.client_id)}:${encodeURIComponent(secret)}`).toString("base64")}` } : {}
  const fields = secret && auth === "client_secret_post" ? { ...form, client_secret: secret } : form
  const r = await fetchImpl(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json", ...basic }, body: new URLSearchParams(fields).toString(), redirect: "error", signal: AbortSignal.timeout(20_000) })
  const body = await r.json().catch(() => null)
  // The error code only: an error body could carry anything
  if (!r.ok || !body?.access_token) throw new McpError(`The server refused the sign-in (${r.status}${body?.error ? `: ${String(body.error).slice(0, 60)}` : ""}).`)
  return body
}

/** The command that opens `url` in the person's browser; only an https or loopback http URL. Windows: no cmd.exe (it splits at `&`) */
export function browserCommand(url, platform = process.platform) {
  const href = httpsOrLocal(url).href
  return platform === "darwin" ? ["open", [href]] : platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", href]] : ["xdg-open", [href]]
}

function openBrowser(url) {
  try {
    const [command, args] = browserCommand(url)
    spawn(command, args, { stdio: "ignore", detached: true, windowsHide: true }).on("error", () => {}).unref()
  } catch {}
}

/**
 * The whole sign-in for one server: metadata, registration, PKCE, the loopback redirect, the exchange.
 * `open` shows the person the authorization URL (their browser). @returns the status (no token)
 */
export async function signIn(server, { home = kriyaHome(), fetchImpl = fetch, open = openBrowser, say = () => {}, now = Date.now, timeoutMs = FLOW_MS } = {}) {
  if (server.transport !== "http") throw new McpError("Only a server at an address signs in with OAuth.")
  const d = await discover(server.url, { fetchImpl })
  const state = b64url(randomBytes(16))
  const { verifier, challenge } = pkcePair()
  let done
  const result = new Promise((resolve, reject) => (done = { resolve, reject }))
  const loopback = createServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1")
    if (u.pathname !== CALLBACK) return res.writeHead(404).end()
    const error = u.searchParams.get("error")
    const ok = !error && u.searchParams.get("state") === state && u.searchParams.get("code")
    res.writeHead(ok ? 200 : 400, { "content-type": "text/html; charset=utf-8" }).end(ok ? "<p>Signed in. You can close this tab and go back to Kriya Harness.</p>" : "<p>That sign-in didn't match. Start again from Kriya Harness.</p>")
    if (ok) done.resolve(u.searchParams.get("code"))
    // A stray request (wrong state, no code) gets 400 and the flow keeps waiting; only a refusal or the timeout ends it
    else if (error) done.reject(new McpError(`The sign-in was refused (${String(error).slice(0, 60)}).`))
  })
  await new Promise((r) => loopback.listen(0, "127.0.0.1", r))
  const redirect = `http://127.0.0.1:${loopback.address().port}${CALLBACK}`
  const timer = setTimeout(() => done.reject(new McpError("The sign-in wasn't finished in 5 minutes.")), timeoutMs)
  try {
    let clientId = readJson(metaFile(home))[server.id]?.clientId
    const client = { auth: d.auth, secret: undefined }
    // A fresh registration for each sign-in: the redirect's port changes every time
    if (d.registration) {
      const r = await fetchImpl(d.registration, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Kriya Harness", redirect_uris: [redirect], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: d.auth }), redirect: "error", signal: AbortSignal.timeout(15_000) })
      const reg = await r.json().catch(() => null)
      if (!r.ok || !reg?.client_id) throw new McpError(`The server refused to register Kriya (${r.status}).`)
      clientId = reg.client_id
      if (typeof reg.client_secret === "string" && reg.client_secret) client.secret = reg.client_secret
      if (["none", "client_secret_post", "client_secret_basic"].includes(reg.token_endpoint_auth_method)) client.auth = reg.token_endpoint_auth_method
    }
    if (!clientId) throw new McpError("The server needs a client id and offers no registration.")
    const auth = new URL(d.authorization)
    for (const [k, v] of Object.entries({ response_type: "code", client_id: clientId, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: "S256", state, resource: d.resource, ...(d.scopes?.length && { scope: d.scopes.join(" ") }) })) auth.searchParams.set(k, v)
    say(`Opening your browser to sign in to ${server.name}. If it doesn't open, visit:\n${auth.href}`)
    open(auth.href)
    const code = await result
    const tokens = await postForm(fetchImpl, d.token, { grant_type: "authorization_code", code, redirect_uri: redirect, client_id: clientId, code_verifier: verifier, resource: d.resource }, client)
    saveTokens(server.id, tokens, { issuer: d.issuer, token: d.token, clientId, auth: client.auth, resource: d.resource }, home, now(), client.secret)
    return oauthStatus(server.id, home, now())
  } finally {
    clearTimeout(timer)
    loopback.closeAllConnections?.()
    loopback.close()
  }
}

/** The access token to send, refreshed first when it's about to expire; null when there's none */
export async function freshToken(id, { home = kriyaHome(), fetchImpl = fetch, now = Date.now, force = false } = {}) {
  const meta = readJson(metaFile(home))[id]
  const secret = readJson(secretsFile(home))[id] ?? {}
  if (!meta || typeof secret.token !== "string") return null
  // `force`: the server just answered 401, so the stored token is no good whatever its expiry says
  if (typeof secret.refresh !== "string" || (!force && (!meta.expiresAt || meta.expiresAt - now() > REFRESH_EARLY_MS))) return secret.token
  const tokens = await postForm(fetchImpl, meta.token, { grant_type: "refresh_token", refresh_token: secret.refresh, client_id: meta.clientId, resource: meta.resource }, { auth: meta.auth, secret: secret.clientSecret })
  saveTokens(id, { refresh_token: secret.refresh, ...tokens }, meta, home, now())
  return tokens.access_token
}

/** Forgets a server's tokens and OAuth state */
export function signOut(id, home = kriyaHome()) {
  const all = readJson(secretsFile(home))
  if (all[id]) {
    delete all[id].token
    delete all[id].refresh
    delete all[id].clientSecret
    if (!Object.keys(all[id]).length) delete all[id]
    writeJson(secretsFile(home), all)
  }
  const metas = readJson(metaFile(home))
  delete metas[id]
  writeJson(metaFile(home), metas)
}
