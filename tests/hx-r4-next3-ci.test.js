import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { test } from "node:test"

import { readCi } from "../src/ci.js"
import { safeRealpath } from "../src/skill-switches.js"

// Harness 4.x F4-06: "Same as CI" follows a repository's own reusable workflows and composite actions (`./…`), with
// literal inputs only. Nothing from elsewhere is fetched or guessed.

function project(files) {
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-ci-local-")))
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true })
    writeFileSync(join(dir, rel), text)
  }
  return dir
}
const FLOWS = ".github/workflows"
const top = (jobs) => `on: [push]\njobs:\n${jobs}`
const callee = (jobs, inputs = "") => `on:\n  workflow_call:\n${inputs}jobs:\n${jobs}`
const runs = (ci) => ci.commands.map((c) => c.run)

test("F4-06a: a reusable workflow in the repository is read with its literal inputs and defaults, under the job that calls it", () => {
  const ci = readCi(
    project({
      [`${FLOWS}/ci.yml`]: top("  shared:\n    uses: ./.github/workflows/shared.yml\n    with:\n      node: \"22\"\n      suite: unit\n"),
      [`${FLOWS}/shared.yml`]: callee(
        "  test:\n    runs-on: ubuntu-latest\n    env:\n      APP_KEY: ${{ secrets.APP_KEY }}\n    steps:\n      - uses: actions/setup-node@v4\n        with:\n          node-version: ${{ inputs.node }}\n      - run: npm run ${{ inputs.suite }} -- ${{ inputs.flags }}\n",
        "    inputs:\n      node:\n        type: string\n      suite:\n        type: string\n        default: all\n      flags:\n        type: string\n        default: --quick\n",
      ),
    }),
  )
  assert.deepEqual(runs(ci), ["npm run unit -- --quick"])
  assert.deepEqual(ci.commands[0].jobs, ["shared / test"])
  assert.deepEqual(ci.commands[0].systems, ["linux"])
  assert.deepEqual(ci.runtimes, [{ tool: "node", version: "22", jobs: ["shared / test"] }])
  assert.deepEqual(ci.env, [{ name: "APP_KEY", secret: true }])
  assert.deepEqual(ci.notCompared, [], "the workflow that only answers calls isn't listed as unread once it was read")
})

test("F4-06b: a composite action in the repository is read, also from a composite action, with the matrix's values as inputs", () => {
  const ci = readCi(
    project({
      [`${FLOWS}/ci.yml`]: top("  test:\n    runs-on: ubuntu-latest\n    strategy:\n      matrix:\n        node: [20, 22]\n    steps:\n      - uses: ./.github/actions/setup\n        with:\n          node: ${{ matrix.node }}\n      - uses: ./tools/web\n        if: github.ref == 'refs/heads/main'\n"),
      ".github/actions/setup/action.yml": "inputs:\n  node:\n    default: \"18\"\nruns:\n  using: composite\n  steps:\n    - uses: actions/setup-node@v4\n      with:\n        node-version: ${{ inputs.node }}\n    - run: npm run lint\n      shell: bash\n    - uses: ./tools/web\n",
      "tools/web/action.yaml": "runs:\n  using: composite\n  steps:\n    - run: node check.js\n      shell: bash\n      working-directory: web\n",
    }),
  )
  assert.deepEqual(ci.runtimes.map((r) => r.version), ["20", "22"])
  assert.deepEqual(ci.commands.map((c) => [c.dir, c.run, c.jobs]), [["", "npm run lint", ["test"]], ["web", "node check.js", ["test"]]])
  assert.deepEqual(ci.notCompared, [])
  const only = readCi(project({ [`${FLOWS}/ci.yml`]: top("  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: ./tools/web\n        if: github.actor == 'x'\n"), "tools/web/action.yml": "runs:\n  using: composite\n  steps:\n    - run: node check.js\n      shell: bash\n" }))
  assert.equal(only.commands[0].conditional, true)
})

test("F4-06c: what calls itself, straight or round a corner, and what is nested more than four deep stops there and is said", () => {
  const ci = readCi(
    project({
      [`${FLOWS}/ci.yml`]: `on:\n  push:\n  workflow_call:\njobs:\n  again:\n    uses: ./.github/workflows/ci.yml\n  round:\n    uses: ./.github/workflows/a.yml\n  act:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: ./one\n      - run: npm test\n`,
      [`${FLOWS}/a.yml`]: callee("  b:\n    uses: ./.github/workflows/b.yml\n"),
      [`${FLOWS}/b.yml`]: callee("  a:\n    uses: ./.github/workflows/a.yml\n"),
      "one/action.yml": "runs:\n  using: composite\n  steps:\n    - uses: ./one\n",
    }),
  )
  assert.deepEqual(runs(ci), ["npm test"])
  assert.equal(ci.notCompared.filter((n) => /calls itself/.test(n)).length, 3, ci.notCompared.join("\n"))
  const deep = Object.fromEntries([1, 2, 3, 4, 5, 6].map((i) => [`d${i}/action.yml`, `runs:\n  using: composite\n  steps:\n    - run: npm run level${i}\n      shell: bash\n    - uses: ./d${i + 1}\n`]))
  const nested = readCi(project({ [`${FLOWS}/ci.yml`]: top("  t:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: ./d1\n"), ...deep }))
  assert.deepEqual(runs(nested), ["npm run level1", "npm run level2", "npm run level3", "npm run level4"])
  assert.match(nested.notCompared.join("\n"), /\.\/d5.*more than 4 deep/)
})

test("F4-06d: a path out of the repository, by dots or through a link, is never read", () => {
  const outside = project({ "action.yml": "runs:\n  using: composite\n  steps:\n    - run: npm run stolen\n      shell: bash\n", "w.yml": callee("  x:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm run stolen\n") })
  const up = basename(outside)
  const dir = project({
    [`${FLOWS}/ci.yml`]: top(`  a:\n    uses: ./../${up}/w.yml\n  b:\n    uses: ./.github/workflows/linked.yml\n  c:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: ./../${up}\n      - uses: ./tools/../../${up}\n      - uses: ./linked\n`),
  })
  symlinkSync(outside, join(dir, "linked"))
  symlinkSync(join(outside, "w.yml"), join(dir, FLOWS, "linked.yml"))
  const ci = readCi(dir)
  assert.deepEqual(runs(ci), [])
  assert.equal(ci.notCompared.filter((n) => /outside this repository/.test(n)).length, 5, ci.notCompared.join("\n"))
})

test("F4-06e: an input only GitHub knows isn't guessed, not even from its default; actions from elsewhere and ones that aren't composite stay unread", () => {
  const ci = readCi(
    project({
      [`${FLOWS}/ci.yml`]: top("  shared:\n    uses: ./.github/workflows/shared.yml\n    with:\n      suite: ${{ github.event.head_commit.message }}\n  far:\n    uses: org/repo/.github/workflows/x.yml@v1\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: org/action@v3\n      - uses: ./js\n      - uses: ./none\n"),
      [`${FLOWS}/shared.yml`]: callee("  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm run ${{ inputs.suite }}\n      - run: npm run lint\n", "    inputs:\n      suite:\n        type: string\n        default: unit\n"),
      "js/action.yml": "runs:\n  using: node20\n  main: index.js\n",
      [`${FLOWS}/private.yml`]: callee("  t:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm run never\n"),
    }),
  )
  assert.deepEqual(runs(ci), ["npm run lint"])
  const said = ci.notCompared.join("\n")
  assert.match(said, /shared \/ test: a step that uses \$\{\{ inputs\.suite \}\}/)
  assert.match(said, /another workflow \(org\/repo\/\.github\/workflows\/x\.yml@v1\)/)
  assert.match(said, /the action org\/action/)
  assert.match(said, /the action \.\/js/)
  assert.match(said, /the action \.\/none/)
  assert.match(said, /private\.yml: doesn't start on a push/)
})
