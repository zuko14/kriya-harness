import { createServer } from "node:http"

/**
 * A database server on loopback for the ready-worktrees tests: create, drop, insert and rows, each with the password.
 * `meet` answers once `meetAt` copies are there (or after `patienceMs`), so whatever they share is shared at that moment.
 */
export async function startDb({ databases, password, patienceMs = 3000 }) {
  const waiting = []
  const db = { meetAt: 3, met: 0 }
  const server = createServer((request, response) => {
    const [, action, name, row] = request.url.split("/")
    const done = (code, text = "") => (response.writeHead(code), response.end(text))
    if (request.headers.authorization !== password) return done(401)
    if (action === "meet") {
      // They met already: a later check doesn't wait for the others again
      if (db.met >= db.meetAt) return done(200)
      waiting.push(done)
      const go = () => ((db.met = Math.max(db.met, waiting.length)), waiting.splice(0).forEach((d) => d(200)))
      return waiting.length >= db.meetAt ? go() : void setTimeout(go, patienceMs).unref()
    }
    if (action === "create") return databases.has(name) ? done(409) : (databases.set(name, []), done(200))
    if (action === "drop") return done(databases.delete(name) ? 200 : 404)
    if (!databases.has(name)) return done(404)
    if (action === "insert") return databases.get(name).push(row), done(200)
    return done(200, databases.get(name).join(","))
  })
  await new Promise((go) => server.listen(0, "127.0.0.1", go))
  db.port = server.address().port
  db.close = () => (server.close(), server.closeAllConnections())
  return db
}
