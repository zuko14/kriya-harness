import { createServer } from "node:http"

/**
 * A database server on loopback for the ready-worktrees tests: create, drop, insert and rows, each with the password.
 * `meet` answers once `meetAt` copies are there, so whatever they share is shared at that moment. It gives up after
 * `patienceMs` in which nobody did anything: a copy that is only slow to arrive is still seen working, by its own calls
 * here or by `db.alive()` (HXR-257: on a loaded computer the third came later than any fixed time after the first).
 */
export async function startDb({ databases, password, patienceMs = 3000 }) {
  const waiting = []
  const db = { meetAt: 3, met: 0 }
  let timer
  const go = () => {
    clearTimeout(timer)
    db.met = Math.max(db.met, waiting.length)
    waiting.splice(0).forEach((d) => d(200))
  }
  db.alive = () => {
    clearTimeout(timer)
    if (waiting.length) timer = setTimeout(go, patienceMs).unref()
  }
  const server = createServer((request, response) => {
    const [, action, name, row] = request.url.split("/")
    const done = (code, text = "") => (response.writeHead(code), response.end(text))
    if (request.headers.authorization !== password) return done(401)
    db.alive()
    if (action === "meet") {
      // They met already: a later check doesn't wait for the others again
      if (db.met >= db.meetAt) return done(200)
      waiting.push(done)
      return waiting.length >= db.meetAt ? go() : db.alive()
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
