import { file } from "./file.js"

// Session 1B: false findings the sweep over both repositories turned up, kept
// as cases. [id, clean code that must stay quiet]
export const SWEPT = [
  ["QA-NO-ASSERT", file("tests/a.test.ts", 'it("a decline stops the flow", async () => {\n  await expect(answer(id)).rejects.toThrow(/isn\'t waiting/)\n  expect(text).toMatch(/[^)]+\\(/)\n})')],
  ["QA-TAUTOLOGY", file("tests/a.test.js", "assert.match(weakened(JS, JS.replace(\"x\", \"expect(true).toBe(true)\")), /can't fail/)\nwriteFileSync(path, \"assert(true)\\n\")")],
  ["MB-CLEARTEXT", file("server/index.ts", 'const url = new URL(req.url ?? "/", "http://runner")')],
  ["MB-CLEARTEXT", file("server/index.ts", 'const docs = "http://docs.acme.dev"')],
  ["SEC-PATH", file("scripts/eval.js", "const job = \"Check this route: res.sendFile(dir + req.query.name)\"")],
  ["FE-TINY-TEXT", file("src/A.tsx", '<span className="font-mono text-[10.5px]">3</span>')],
  ["FE-KEY", file("src/A.tsx", "export function Steps({ steps }) {\n  return steps.map((s, i) => <li key={i}>{s}</li>)\n}")],
  ["FE-LABEL", file("src/A.tsx", '<input ref={picker} type="file" className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => pick(e.target.files)} />')],
  ["OPS-SHELL", file("scripts/probe.sh", "#!/usr/bin/env bash\nset -u\nuname -a\ndf -h\nfree -m")],
  ["BE-LOG-PII", file("scripts/grant.ts", "console.log(`Granted owner for ${email} (${user.id}).`)")],
  ["SD-LIVE-NET", file("tests/a.test.ts", 'await expect(fetch("https://mcp.svc.internal/mcp")).rejects.toThrow()')],
  ["GM-ALLOC-TICK", file("actions/account.ts", "await db\n  .update(profiles)\n  .set({\n    onboardedAt: new Date(),\n  })")],
  ["BE-SQL-INTERP", file("lib/owner.ts", "const parts = [sql`a`, sql`, `]\nconst email = sql<string>`select email from users where id = ${id}`\nconst note = `, updated from ${old} set to ${now}`")],
  ["BE-NO-TIMEOUT", file("src/live.tsx", 'const res = await fetch(`/api/live?${query}`, { cache: "no-store" })')],
  ["SEC-EVAL", file("tests/runner.test.ts", "import { spawn } from 'node:child_process'\nconst { events } = await exec(r, { command: 'ls' })")],
  ["QA-SKIP", file("tests/strict.test.js", "assert.equal(weakened(was, was.replace('test(\"a\"', 'test.skip(\"a\"')), 'tests skipped')")],
  ["QA-ONLY", file("tests/strict.test.js", "assert.equal(weakened(was, 'it.only(\"a\")'), 'focused')")],
  ["SEC-EVAL", file("src/cockpit.js", "import { spawnSync } from 'node:child_process'\nconst account = /account\\s+(\\w+)/.exec(`${s.stdout}\\n${s.stderr}`)?.[1]\nawait pg.exec(`alter table ${table} disable trigger t`)")],
]
