import { spawn } from "node:child_process"
import { appendFileSync, writeFileSync } from "node:fs"

// A session that hangs, for the crash tests: it notes that it started, leaves half its work and starts a process of its own
let prompt = ""
for await (const chunk of process.stdin) prompt += chunk
const start = (env = process.env) => spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", detached: process.platform !== "win32", env })
// macOS hides the holder's mark on its own programs; without it, this one can only be known from having been seen
const child = start(process.env.CAMPAIGN_LEAVES ? { ...process.env, KRIYA_HELD: "" } : process.env)
// Or it starts one more in a group of its own the moment it is told to stop, and is gone before anyone looks
if (process.env.CAMPAIGN_LATE) process.on("SIGTERM", () => (writeFileSync(process.env.CAMPAIGN_LATE, String(start().pid)), process.exit(1)))
writeFileSync("half.txt", "half\n")
appendFileSync(process.env.CAMPAIGN_NOTES, `${JSON.stringify({ pid: process.pid, child: child.pid, prompt: prompt.length, key: process.env.KRIYA_CAMPAIGN_PHASE, args: process.argv.slice(2) })}\n`)
// Or it ends well and forgets what it started
if (process.env.CAMPAIGN_LEAVES) child.unref(), console.log("done"), setTimeout(() => {}, 4000)
else setInterval(() => {}, 1000)
