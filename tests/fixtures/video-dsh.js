import { writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { apply as applyMcp, syncServers } from "../../plugins/my-mcp/index.js"
import { freshHome } from "../helpers.js"

// A stand-in for DSH's tool registry with its rules, for the Video tests: an agent's own layer, masks, guards.

export function dsh() {
  const global = new Map()
  const listeners = []
  // The person says yes to everything, and it is written down that they were asked
  const asked = []
  const put = (map) => (def) => (map.set(def.name, def), () => map.delete(def.name))
  const ctx = { logger: () => ({ warn() {} }), effect: (fn) => listeners.push(fn()), get: (n) => (n === "approval" ? { request: async (q) => (asked.push(q), "allowed-once") } : undefined), tools: { register: put(global) } }
  const agent = (id, header = {}) => {
    const [own, denied, guards, sections] = [new Map(), new Set(), [], new Map()]
    const visible = () => [...new Map([...[...global].filter(([n]) => !denied.has(n)), ...own])].map(([, d]) => d)
    const a = {
      id, session: { id, header: { cwd: tmpdir(), ...header } }, sections, own,
      names: () => visible().map((d) => d.name).sort(),
      // As DSH does: every guard first, then the tool this agent sees by that name
      call: async (name, args = {}) => {
        const exec = { name, arguments: args, agent: a }
        for (const g of guards) { const why = g(exec); if (why) return `refused: ${why}` }
        const def = own.get(name) ?? (denied.has(name) ? undefined : global.get(name))
        if (!def) return "refused: no such tool"
        try { return JSON.stringify(await def.execute(args, exec)) } catch (e) { return `error: ${e.message}` }
      },
    }
    a.ctx = {
      tools: {
        register: put(own), schemas: () => visible(),
        restrict: ({ deny }) => { if (!deny.length || deny.some((n) => !global.has(n))) throw new Error("unknown tool in deny"); deny.forEach((n) => denied.add(n)); return () => deny.forEach((n) => denied.delete(n)) },
        guard: (g) => (guards.push(g), () => guards.splice(guards.indexOf(g), 1)),
      },
      systemPrompt: { section: (s) => (sections.set(s.name, s), () => sections.delete(s.name)) },
    }
    return a
  }
  return { ctx, global, agent, asked, stop: () => listeners.forEach((d) => d?.()) }
}
/** Kriya's connector plugin on it, with these servers; `env` is put back by `stop` */
export async function hub(servers, env = {}) {
  const home = freshHome()
  const before = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]))
  Object.assign(process.env, env)
  writeFileSync(join(home, "mcp-servers.json"), JSON.stringify({ servers }))
  const host = dsh()
  applyMcp(host.ctx)
  await syncServers()
  return { home, ...host, stop: () => { host.stop(); for (const [k, v] of Object.entries(before)) v === undefined ? delete process.env[k] : (process.env[k] = v) } }
}
