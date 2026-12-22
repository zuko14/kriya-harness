import { spawnSync } from "node:child_process"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

// `npm run test:fast`: the test files that never start kriya, DSH or a browser, for a quick answer while editing.
// It replaces nothing: `npm test` and `npm run check` run every file.

const root = fileURLToPath(new URL("..", import.meta.url))
const HEAVY = /"kriya\.js"|bin\/kriya\.js|hx\/spike\.js|startFakeKriya|chromium|playwright|edit\/host/i
const SLOW = /-run\.test\.js$|^hx-(bench|spike)/
const all = readdirSync(join(root, "tests")).filter((f) => f.endsWith(".test.js"))
const fast = all.filter((f) => !SLOW.test(f) && !HEAVY.test(readFileSync(join(root, "tests", f), "utf8")))
console.log(`Fast tier: ${fast.length} of ${all.length} test files (npm test runs them all).`)
process.exit(spawnSync(process.execPath, ["--test", ...process.argv.slice(2), ...fast.map((f) => join("tests", f))], { cwd: root, stdio: "inherit" }).status ?? 1)
