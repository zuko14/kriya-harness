const { createServer } = require("node:http")
const { readFileSync } = require("node:fs")
const { join } = require("node:path")

createServer((req, res) => {
  if (req.url === "/") return res.writeHead(200, { "content-type": "text/html" }).end(readFileSync(join(__dirname, "page.html")))
  res.writeHead(404).end()
}).listen(process.env.PORT, "127.0.0.1")
