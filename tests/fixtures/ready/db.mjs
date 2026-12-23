// The app's setup and cleanup: a database of its own on the shared server (tests/hx-r4-wave2b-ready.test.js)
const [action, name] = process.argv.slice(2)
const reply = await fetch(`http://127.0.0.1:${process.env.DB_PORT}/${action}/${name}`, { method: "POST", headers: { authorization: process.env.DB_PASSWORD ?? "" } })
if (!reply.ok) {
  console.error(`${action} ${name}: ${reply.status} with password ${process.env.DB_PASSWORD}`)
  process.exit(1)
}
