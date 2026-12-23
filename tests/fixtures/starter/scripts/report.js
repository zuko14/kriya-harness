const fs = require("fs")
const { totals } = require("./lib/totals.js")

const rows = fs.readFileSync(process.argv[2] || "sales.csv", "utf8").trim().split("\n").slice(1).map((line) => line.split(","))
for (const [city, total] of Object.entries(totals(rows))) console.log(`${city}: ${total}`)
