const http = require("node:http")

const stock = { rice: 12, dal: 7 }

http
  .createServer((req, res) => {
    if (req.url === "/health") {
      res.setHeader("content-type", "application/json")
      return res.end(JSON.stringify({ ok: true, startedAt: Date.now() }))
    }
    if (req.url === "/stock") {
      res.setHeader("content-type", "application/json")
      return res.end(JSON.stringify(stock))
    }
    res.statusCode = 404
    res.end("not found")
  })
  .listen(process.env.PORT || 3000)
