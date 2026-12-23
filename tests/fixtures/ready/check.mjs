// The app's check: serves on its port, writes one row to its database, and expects to find only that one
import { readFileSync } from "node:fs"
import { createServer } from "node:http"

const { port, db } = JSON.parse(readFileSync("defaults.json", "utf8"))
const listen = Number(process.env.PORT ?? port)
const table = `http://127.0.0.1:${process.env.DB_PORT}`
const name = process.env.DB_NAME ?? db
const me = String(process.pid)
const headers = { authorization: process.env.DB_PASSWORD ?? "" }
const server = createServer((_request, response) => response.end(me))
await new Promise((ok, fail) => server.once("error", fail).listen(listen, "127.0.0.1", ok))
const call = async (path, method = "POST") => {
  const reply = await fetch(`${table}/${path}`, { method, headers })
  if (!reply.ok) throw new Error(`${path}: ${reply.status}`)
  return reply.text()
}
await call(`insert/${name}/${me}`)
// Everyone here at once, so sharing anything shows
await call("meet")
const rows = await call(`rows/${name}`, "GET")
const served = await (await fetch(`http://127.0.0.1:${listen}`)).text()
server.close()
server.closeAllConnections()
if (rows !== me || served !== me) throw new Error(`crossed: rows ${rows}, served ${served}, I am ${me}`)
console.log(`ok on ${listen} with ${name}`)
