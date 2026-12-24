import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"

import { blastRadius, blindSpot, impact, impactText, importers, importGraph, outlineText, targetedTests } from "../src/recon.js"
import { rankedMap } from "../src/repo-map.js"
import { shapeShell } from "../src/shell-output.js"
import { ladder, saysNothing } from "../src/strict.js"
import { firstFailure, shapeTestOutput } from "../src/test-shape.js"
import { discoverChecks } from "../src/verify.js"
import { freshHome } from "./helpers.js"

// Harness 4.x Wave N5, H4-31: more languages are read. One small real-looking project per language with known callers,
// and a caller Kriya must say it can't see.

function project(files) {
  freshHome()
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "kriya-n5-lang-")))
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true })
    writeFileSync(join(dir, rel), body)
  }
  return dir
}
const names = (text, ext) => outlineText(text, ext).map((s) => `${s.line} ${s.kind} ${s.name}`)
const users = (dir, rel) => importers(dir, rel).sort()

const GO = {
  "go.mod": "module example.com/shop\n\ngo 1.22\n",
  "store/store.go": 'package store\n\nimport "fmt"\n\ntype Cart struct{ Total int }\n\nfunc Add(c *Cart, n int) { c.Total += n }\nfunc (c *Cart) String() string { return fmt.Sprint(c.Total) }\n',
  "store/format.go": "package store\n\nfunc Show(c *Cart) string { return c.String() }\n",
  "store/store_test.go": 'package store\n\nimport "testing"\n\nfunc TestAdd(t *testing.T) { c := &Cart{}; Add(c, 2) }\n',
  "api/handler.go": 'package api\n\nimport (\n\t"net/http"\n\n\tshop "example.com/shop/store"\n)\n\nfunc Handle(w http.ResponseWriter, r *http.Request) { shop.Add(&shop.Cart{}, 1) }\n',
  "api/handler_test.go": 'package api\n\nimport "testing"\n\nfunc TestHandle(t *testing.T) { Handle(nil, nil) }\n',
  "cmd/main.go": 'package main\n\nimport "example.com/shop/api"\n\nfunc main() { _ = api.Handle }\n',
  "docs/note.go": 'package docs\n\n// import "example.com/shop/store" is only said here\nfunc Note() string { return `import "example.com/shop/store"` }\n',
}

test("H4-31a: Go imports go through the module path; files of one package use each other by name", () => {
  const dir = project(GO)
  assert.deepEqual(users(dir, "store/store.go"), ["api/handler.go", "store/format.go", "store/store_test.go"])
  assert.deepEqual(users(dir, "api/handler.go"), ["api/handler_test.go", "cmd/main.go"])
  assert.deepEqual(targetedTests(dir, ["store/store.go"]), ["api/handler_test.go", "store/store_test.go"])
  assert.equal(impactText(impact(dir, "store/store.go")), "Imported by:\napi/handler.go\nstore/format.go\nstore/store_test.go")
})

test("H4-31b: with tiered tests the Go packages the change reaches are tested first, module by module", () => {
  const dir = project({ ...GO, "tools/go.mod": "module example.com/tools\n", "tools/gen/gen.go": "package gen\n\nfunc Gen() {}\n", "tools/gen/gen_test.go": 'package gen\nimport "testing"\nfunc TestGen(t *testing.T) { Gen() }\n' })
  const tests = targetedTests(dir, ["store/store.go", "tools/gen/gen.go"])
  const go = (project) => ladder(dir, ["store/store.go", "tools/gen/gen.go"], tests, [], "linux", project).filter((r) => r.runner === "go")
  assert.deepEqual(go({}), [], "without tiered tests the rungs are as before")
  const rungs = go({ tiered: true })
  assert.deepEqual(rungs.map((r) => r.command), ["go test './api/...' './store/...'", "go test -C 'tools' './gen/...'"])
  assert.ok(rungs.every((r) => r.targeted && r.level === 3))
  // A package with no test of its own gets none: "no test files" would pass with nothing run
  assert.deepEqual(ladder(dir, ["docs/note.go"], [], [], "linux", { tiered: true }).filter((r) => r.runner === "go"), [])
  // Windows quoting, and a `go` that isn't there says nothing
  assert.equal(go({ tiered: true }).length, 2)
  assert.equal(saysNothing(rungs[0], { exitCode: 127, output: "go: command not found" }), true)
  assert.equal(saysNothing(rungs[0], { exitCode: 1, output: "go : The term 'go' is not recognized as the name of a cmdlet" }), true)
  assert.equal(saysNothing(rungs[0], { exitCode: 1, output: "--- FAIL: TestAdd\nFAIL" }), false)
})

test("H4-31c: a change in a language Kriya can't follow is never decided by the targeted tests", () => {
  const dir = project({ ...GO, "native/fast.rs": "pub fn fast() {}\n" })
  const changed = ["store/store.go", "native/fast.rs"]
  const rungs = ladder(dir, changed, targetedTests(dir, changed), [], "linux", { tiered: true }).filter((r) => r.runner === "go")
  assert.equal(rungs.length, 1)
  assert.equal(rungs[0].targeted, undefined)
})

const JAVA = {
  "src/main/java/com/shop/money/Money.java": "package com.shop.money;\n\npublic final class Money {\n  public static Money of(long v) { return new Money(); }\n  Money plus(Money other) {\n    return other;\n  }\n}\n",
  "src/main/java/com/shop/money/Tax.java": "package com.shop.money;\n\nclass Tax {\n  Money on(Money m) { return m; }\n}\n",
  "src/main/java/com/shop/cart/Cart.java": "package com.shop.cart;\n\nimport com.shop.money.Money;\nimport java.util.List;\n\npublic record Cart(List<Money> lines) {}\n",
  "src/main/java/com/shop/cart/Receipt.java": "package com.shop.cart;\n\nimport static com.shop.money.Money.of;\n\nclass Receipt { Object zero() { return of(0); } }\n",
  "src/main/java/com/shop/web/Page.java": "package com.shop.web;\n\nimport com.shop.money.*;\n\nclass Page { Money price; }\n",
  "src/main/java/com/shop/web/Blank.java": "package com.shop.web;\n\nimport com.shop.money.*;\n\nclass Blank {}\n",
  "src/test/java/com/shop/money/MoneyTest.java": "package com.shop.money;\n\nclass MoneyTest { void adds() { Money.of(1); } }\n",
}

test("H4-31d: Java imports, static and wildcard imports, and a package's own users", () => {
  const dir = project(JAVA)
  assert.deepEqual(users(dir, "src/main/java/com/shop/money/Money.java"), [
    "src/main/java/com/shop/cart/Cart.java",
    "src/main/java/com/shop/cart/Receipt.java",
    "src/main/java/com/shop/money/Tax.java",
    "src/main/java/com/shop/web/Page.java",
    "src/test/java/com/shop/money/MoneyTest.java",
  ])
  assert.deepEqual(targetedTests(dir, ["src/main/java/com/shop/money/Money.java"]), ["src/test/java/com/shop/money/MoneyTest.java"])
  assert.deepEqual(names(JAVA["src/main/java/com/shop/money/Money.java"], ".java"), ["3 class Money", "4 method of", "5 method plus"])
  assert.deepEqual(names("public interface Store {\n  void save(Cart c);\n}\nenum Kind { A }\n@Test void rounds() {\n", ".java"), ["1 interface Store", "2 method save", "4 enum Kind"])
})

const KOTLIN = {
  "src/main/kotlin/shop/money/Money.kt": "package shop.money\n\ndata class Money(val paise: Long)\n\nfun rupees(n: Long): Money = Money(n * 100)\nfun Money.double() = Money(paise * 2)\n",
  "src/main/kotlin/shop/money/Tax.kt": "package shop.money\n\nobject Tax { fun on(m: Money) = m }\n",
  "src/main/kotlin/shop/cart/Cart.kt": "package shop.cart\n\nimport shop.money.rupees\n\nclass Cart { val total = rupees(1) }\n",
  "src/main/kotlin/shop/web/Page.kt": "package shop.web\n\nimport shop.money.Money as Price\n\nprivate const val ZERO = 0\nsealed interface Page { val price: Price }\n",
}

test("H4-31e: Kotlin imports a class or a top-level function, renamed or not", () => {
  const dir = project(KOTLIN)
  assert.deepEqual(users(dir, "src/main/kotlin/shop/money/Money.kt"), ["src/main/kotlin/shop/cart/Cart.kt", "src/main/kotlin/shop/money/Tax.kt", "src/main/kotlin/shop/web/Page.kt"])
  assert.deepEqual(names(KOTLIN["src/main/kotlin/shop/money/Money.kt"], ".kt"), ["3 class Money", "5 function rupees", "6 function double"])
  assert.deepEqual(names(KOTLIN["src/main/kotlin/shop/web/Page.kt"], ".kts"), ["5 const ZERO", "6 interface Page"])
})

const BLIND = {
  "Shop/Money.cs": "namespace Shop;\n\npublic sealed record Money(long Paise)\n{\n    public static Money Zero() => new(0);\n    public async Task<Money> Add(Money other) { return other; }\n}\npublic interface IStore { }\n",
  "Shop/Cart.cs": "namespace Shop;\npublic class Cart { Money total = Money.Zero(); }\n",
  "lib/money.rb": "module Shop\n  class Money\n    RATE = 18\n    def self.zero\n    end\n    def taxed?\n    end\n  end\nend\n",
  "lib/cart.rb": "require_relative 'money'\nShop::Money.zero\n",
  "src/Money.php": "<?php\nnamespace Shop;\n\nfinal class Money {\n  public const RATE = 18;\n  public static function zero(): self { return new self(); }\n}\ntrait Rounds {}\n",
  "src/Cart.php": "<?php\nuse Shop\\Money;\n$total = Money::zero();\n",
  "Sources/Money.swift": "public struct Money {\n    public static func zero() -> Money { Money() }\n    class func make() {}\n}\nextension Money {}\nprotocol Priced {}\n",
  "Sources/Cart.swift": "let total = Money.zero()\n",
  "native/money.rs": "pub fn zero() {}\n",
}

test("H4-31f: C#, Ruby, PHP, Swift and Rust are outlined, and their users are said to be unknown, never none", () => {
  const dir = project(BLIND)
  assert.deepEqual(names(BLIND["Shop/Money.cs"], ".cs"), ["3 class Money", "5 method Zero", "6 method Add", "8 interface IStore"])
  assert.deepEqual(names(BLIND["lib/money.rb"], ".rb"), ["1 module Shop", "2 class Money", "3 const RATE", "4 function zero", "6 function taxed?"])
  assert.deepEqual(names(BLIND["src/Money.php"], ".php"), ["4 class Money", "5 const RATE", "6 function zero", "8 interface Rounds"])
  assert.deepEqual(names(BLIND["Sources/Money.swift"], ".swift"), ["1 type Money", "2 function zero", "3 function make", "5 type Money", "6 type Priced"])
  for (const [rel, language] of [["Shop/Money.cs", "C#"], ["lib/money.rb", "Ruby"], ["src/Money.php", "PHP"], ["Sources/Money.swift", "Swift"], ["native/money.rs", "Rust"]]) {
    assert.equal(blindSpot(rel), language)
    const said = impactText(impact(dir, rel))
    assert.match(said, new RegExp(`can't follow imports in ${language.replace("#", "#")}`), rel)
    assert.doesNotMatch(said, /Nothing in this project/, rel)
  }
  const map = rankedMap(importGraph(dir))
  assert.match(map, /can't follow imports in C#, PHP, Ruby, Rust, Swift: there, no "imported by" doesn't mean unused/)
  assert.match(map, /Shop\/Money\.cs: Money, Zero, Add, IStore/)
  // A Ruby method's `?` is a name, not a pattern
  assert.doesNotThrow(() => blastRadius(importGraph(dir), [{ rel: "lib/money.rb", before: "", after: BLIND["lib/money.rb"] }]))
})

test("H4-31g: .cts, and the script blocks of .vue and .svelte, are read with their line numbers", () => {
  const vue = '<template>\n  <p>function fake() {}</p>\n</template>\n<script setup lang="ts">\nimport { rupees } from "../lib/money"\nimport Row from "./Row.vue"\nfunction total() {}\n</script>\n<style>\n.a {}\n</style>\n'
  const svelte = '<script>\n  import { rupees } from "../lib/money"\n  export function label() {}\n</script>\n<h1>class Nothing</h1>\n'
  const dir = project({
    "lib/money.ts": "export const rupees = (n: number) => n\n",
    "lib/pay.cts": 'export function pay() {}\nconst m = require("./money")\n',
    "ui/Cart.vue": vue,
    "ui/Row.vue": "<template><tr/></template>\n",
    "ui/Row.ts": "export const unrelated = 1\n",
    "ui/Price.svelte": svelte,
  })
  assert.deepEqual(users(dir, "lib/money.ts"), ["lib/pay.cts", "ui/Cart.vue", "ui/Price.svelte"])
  assert.deepEqual(users(dir, "ui/Row.vue"), ["ui/Cart.vue"], "the file named as written, not its .ts neighbour")
  assert.deepEqual(names(vue, ".vue"), ["7 function total"])
  assert.deepEqual(names(svelte, ".svelte"), ["3 function label"])
  assert.deepEqual(names("export class A {}\n", ".cts"), ["1 class A"])
})

test("H4-31h: hostile long lines and unclosed blocks don't hold the reader", () => {
  const at = Date.now()
  for (const ext of [".java", ".kt", ".cs", ".rb", ".php", ".swift"]) outlineText(`public ${"static ".repeat(40_000)}\n${" ".repeat(200_000)}x\n`, ext)
  outlineText("<script>\n".repeat(50_000), ".vue")
  importGraph(project({ "a.go": `package a\n${"import (\n".repeat(20_000)}func F() {}\n` }))
  assert.ok(Date.now() - at < 10_000, `${Date.now() - at} ms`)
})

test("H4-31i: the checks of .NET, PHPUnit, RSpec, Gradle and Maven are found", () => {
  const commands = (files) => discoverChecks(project(files)).map((c) => c.command)
  assert.deepEqual(commands({ "Shop.sln": "" }), ["dotnet test"])
  assert.deepEqual(commands({ "Shop.Tests.csproj": "<Project/>" }), ["dotnet test"])
  assert.deepEqual(commands({ "phpunit.xml.dist": "<phpunit/>" }), ["php vendor/bin/phpunit"])
  assert.deepEqual(commands({ "composer.json": '{"require-dev":{"phpunit/phpunit":"^11"}}' }), ["php vendor/bin/phpunit"])
  assert.deepEqual(commands({ Gemfile: 'source "x"\ngem "rspec-rails"\n' }), ["bundle exec rspec"])
  assert.deepEqual(commands({ ".rspec": "--color\n" }), ["bundle exec rspec"])
  assert.deepEqual(commands({ "build.gradle.kts": "" }), ["gradle test"])
  assert.deepEqual(commands({ mvnw: "", "pom.xml": "<project/>" }), ["./mvnw -q test"])
  assert.deepEqual(commands({ "composer.json": "{}", Gemfile: 'gem "rails"\n' }), [])
  assert.deepEqual(commands({ "server/Api.csproj": "<Project/>" }), ["cd server && dotnet test"])
})

const RUNS = {
  "dotnet test": {
    fail: "  Determining projects to restore...\n  Failed Shop.Tests.CartTests.Total_rounds [5 ms]\n  Error Message:\n   Assert.Equal() Failure: Values differ\nExpected: 3\nActual:   2\n  Stack Trace:\n     at Shop.Tests.CartTests.Total_rounds() in /work/Shop.Tests/CartTests.cs:line 12\n\nFailed!  - Failed:     1, Passed:     3, Skipped:     0, Total:     4, Duration: 8 ms - Shop.Tests.dll (net8.0)\n",
    head: /^dotnet test: 1 failed, 3 passed/,
    name: "Shop.Tests.CartTests.Total_rounds",
    assertion: "Assert.Equal() Failure: Values differ",
    at: "/work/Shop.Tests/CartTests.cs:12",
    pass: "Passed!  - Failed:     0, Passed:     4, Skipped:     0, Total:     4, Duration: 8 ms - A.dll (net8.0)\nPassed!  - Failed:     0, Passed:     2, Skipped:     0, Total:     2, Duration: 3 ms - B.dll (net8.0)\n",
    passed: /dotnet test: 6 passed, 0 failed/,
  },
  "php vendor/bin/phpunit": {
    fail: "PHPUnit 11.0.0 by Sebastian Bergmann and contributors.\n\n.F                                                                  2 / 2 (100%)\n\nThere was 1 failure:\n\n1) Tests\\CartTest::testTotalRounds\nFailed asserting that 2 is identical to 3.\n\n/work/tests/CartTest.php:12\n\nFAILURES!\nTests: 2, Assertions: 2, Failures: 1.\n",
    head: /^PHPUnit: 1 failed, 1 passed/,
    name: "Tests\\CartTest::testTotalRounds",
    assertion: "Failed asserting that 2 is identical to 3.",
    at: "/work/tests/CartTest.php:12",
    pass: "PHPUnit 11.0.0 by Sebastian Bergmann and contributors.\n\n....\n\nOK (4 tests, 6 assertions)\n",
    passed: /PHPUnit: 4 passed, 0 failed/,
  },
  "bundle exec rspec": {
    fail: "F.\n\nFailures:\n\n  1) Cart total rounds\n     Failure/Error: expect(cart.total).to eq(3)\n\n       expected: 3\n            got: 2\n     # ./spec/cart_spec.rb:7:in `block (2 levels) in <top (required)>'\n\nFinished in 0.01 seconds (files took 0.1 seconds to load)\n2 examples, 1 failure\n\nFailed examples:\n\nrspec ./spec/cart_spec.rb:5 # Cart total rounds\n",
    head: /^RSpec: 1 failed, 1 passed/,
    name: "Cart total rounds",
    assertion: "Failure/Error: expect(cart.total).to eq(3)",
    at: "./spec/cart_spec.rb:7",
    pass: "....\n\nFinished in 0.01 seconds (files took 0.1 seconds to load)\n4 examples, 0 failures\n",
    passed: /RSpec: 4 passed, 0 failed/,
  },
  "./gradlew test": {
    fail: "> Task :compileJava\n> Task :test FAILED\n\nCartTest > totalRounds() FAILED\n    org.opentest4j.AssertionFailedError at CartTest.java:12\n\n2 tests completed, 1 failed\n\nBUILD FAILED in 3s\n",
    head: /^Gradle test: 1 failed, 1 passed/,
    name: "CartTest > totalRounds()",
    assertion: "org.opentest4j.AssertionFailedError at CartTest.java:12",
    at: "CartTest.java:12",
  },
  "mvn -q test": {
    fail: "[ERROR] Tests run: 2, Failures: 1, Errors: 0, Skipped: 0, Time elapsed: 0.05 s <<< FAILURE! -- in com.shop.CartTest\n[ERROR] com.shop.CartTest.totalRounds -- Time elapsed: 0.01 s <<< FAILURE!\norg.opentest4j.AssertionFailedError: expected: <3> but was: <2>\n\tat com.shop.CartTest.totalRounds(CartTest.java:12)\n\n[INFO] Results:\n[ERROR] Failures: \n[ERROR]   CartTest.totalRounds:12 expected: <3> but was: <2>\n[ERROR] Tests run: 2, Failures: 1, Errors: 0, Skipped: 0\n",
    head: /^Maven test: 1 failed, 1 passed/,
    name: "com.shop.CartTest.totalRounds",
    assertion: "org.opentest4j.AssertionFailedError: expected: <3> but was: <2>",
    at: "CartTest.java:12",
    pass: "[INFO] Tests run: 2, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 0.05 s -- in com.shop.CartTest\n[INFO] Results:\n[INFO] Tests run: 2, Failures: 0, Errors: 0, Skipped: 0\n",
    passed: /Maven test: 2 passed, 0 failed/,
  },
}

test("H4-31j: a failing run of each is cut to what matters, on Windows line ends too; a passing one to its count", () => {
  for (const [command, run] of Object.entries(RUNS)) {
    for (const output of [run.fail, run.fail.replaceAll("\n", "\r\n")]) {
      const shaped = shapeTestOutput({ command, output, exitCode: 1, session: "n5", home: freshHome() })
      assert.match(shaped.text, run.head, command)
      assert.deepEqual(shaped.first, { name: run.name, assertion: run.assertion, at: run.at }, command)
    }
    // A record keeps the output without its command: the run is still known by its own form
    assert.equal(firstFailure(undefined, run.fail).name, run.name, command)
    if (!run.pass) continue
    const long = `${"restoring packages\n".repeat(200)}${run.pass}`
    const shaped = shapeShell({ tool: "bash", command, cwd: ".", root: ".", session: "n5", home: freshHome(), text: long, seen: () => undefined })
    assert.match(shaped.text, run.passed, command)
  }
})
