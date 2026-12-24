import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { checkSteps, forPerson, personsOnly, prepareStep, readState } from "../src/release.js"
import { safeRealpath } from "../src/skill-switches.js"
import { split, stepOf } from "../src/steps.js"
import { freshHome } from "./helpers.js"

// F4-13: `gh secret` is the person's, and its check reads names only

const step = (command) => stepOf(command, personsOnly(command), ".")

test("F4-13a: gh secret set and delete are the person's; list is not", () => {
  for (const c of ["gh secret set TOKEN", "gh secret delete TOKEN", "gh secret remove TOKEN -R o/r", "gh secret -R o/r set TOKEN", "echo x | gh secret set TOKEN"])
    assert.equal(personsOnly(c), "changes secrets on GitHub", c)
  for (const c of ["gh secret list", "gh secret list --env set", "gh secret list --json name", "gh variable list"]) assert.equal(personsOnly(c), undefined, c)
})

test("F4-13b: no value is kept, however it was given", () => {
  const value = "made-up-value"
  for (const c of [
    `gh secret set TOKEN --body ${value}`,
    `gh secret set TOKEN --body="${value}"`,
    `gh secret set TOKEN -b ${value}`,
    `gh secret set TOKEN -b"${value}"`,
    `gh secret set TOKEN -b${value}`,
    `gh secret set -b '${value}' TOKEN`,
    `echo ${value} | gh secret set TOKEN`,
    `printf %s "${value}" | gh secret set TOKEN`,
    `gh secret set TOKEN <<< "${value}"`,
    `gh secret set TOKEN <<EOF\n${value}\nEOF`,
    `gh secret set -b $(printf %s ${value}) TOKEN`,
    `gh secret set TOKEN ${value}`,
    `VALUE=${value} gh secret set TOKEN`,
    `gh secret set <<<"${value}" TOKEN`,
    `gh secret set -b "ab\\"${value}" TOKEN`,
  ]) {
    const s = step(c)
    assert.ok(!JSON.stringify(s).toLowerCase().includes(value), `${c} -> ${JSON.stringify(s)}`)
    assert.match(s.command, /^gh secret set (TOKEN|<name>)/, c)
  }
  assert.equal(step(`gh secret set TOKEN --env production -R o/r --body ${value}`).command, "gh secret set TOKEN --env production --repo o/r")
  assert.equal(step("gh secret set -f .env.prod --org acme --visibility selected --repos a,b").command, "gh secret set --env-file .env.prod --org acme --visibility selected --repos a,b")
  const both = split("gh secret set A -b one && gh secret set B -b two", personsOnly).map(([c]) => step(c).command)
  assert.deepEqual(both, ["gh secret set A", "gh secret set B"])
})

test("F4-13c: the look reads names only, where the command wrote, and says when it can't tell", async () => {
  freshHome()
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-gh-")))
  const names = ["OLD_KEY", "GONE_SOON"]
  const log = []
  const run = async (file, args) => (log.push([file, ...args].join(" ")), { code: 0, stdout: JSON.stringify(names.map((name) => ({ name }))), stderr: "" })
  const add = async (c) => prepareStep(dir, forPerson(dir, c, personsOnly(c)).id, { run })
  await add("gh secret set new_token --env production -R o/r --body made-up-value")
  await add("gh secret set OLD_KEY")
  await add("gh secret delete GONE_SOON")
  await add("gh secret set -f .env")
  await add("cd ../other && gh secret set TOKEN")
  names.splice(names.indexOf("GONE_SOON"), 1)
  names.push("NEW_TOKEN")
  const [fresh, old, gone, file, elsewhere] = await checkSteps(dir, { run })
  assert.equal(fresh.state, "verified")
  assert.equal(gone.state, "verified")
  assert.equal(old.state, "open")
  assert.match(old.note, /was there before/)
  assert.equal(file.check, undefined)
  assert.equal(elsewhere.check, undefined)
  assert.equal(elsewhere.command, "cd ../other && gh secret set TOKEN")
  assert.ok(log.includes("gh secret list --json name --env production --repo o/r"), log.join("\n"))
  for (const line of log) assert.match(line, /^gh secret list --json name\b/)
  assert.ok(!JSON.stringify(readState(dir)).includes("made-up"))
})
