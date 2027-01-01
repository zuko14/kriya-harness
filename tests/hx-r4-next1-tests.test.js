import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, dirname, join } from "node:path"
import { test } from "node:test"

import { modeEndHook } from "../plugins/loop/index.js"
import { snapshot } from "../src/checkpoints.js"
import { changedExpectations } from "../src/expectations.js"
import { DETECTORS } from "../src/gates/detectors.js"
import { lookFirst } from "../src/look-first.js"
import { affectedTests, targetedTests } from "../src/recon.js"
import { isTest as sentinelTest } from "../src/sentinel.js"
import { safeRealpath } from "../src/skill-switches.js"
import { weakenedTest } from "../src/strict.js"
import { isTest, LANGUAGES } from "../src/test-files.js"
import { checkFiles, verifyStep, writeProgress } from "../src/verify.js"
import { freshHome, ROOT } from "./helpers.js"

// H4-30 (Harness 4.x Wave N1, Q2, HXD-32): one answer to "is this a test?", ten languages, all six places.

const TESTS = {
  "JavaScript, TypeScript": ["src/a.test.ts", "src/a.spec.jsx", "src/__tests__/a.js", "test/a.js", "cypress/login.cy.ts", "e2e/login.ts", "web/a.test.mts"],
  Python: ["pkg/test_a.py", "pkg/a_test.py", "tests/helpers.py", "shop/tests.py"],
  Go: ["pkg/a_test.go"],
  Rust: ["tests/a.rs", "src/a_test.rs", "src/parser/tests.rs"],
  Java: ["src/test/java/ATest.java", "app/ATest.java", "app/ATests.java", "app/TestA.java", "app/ATestCase.java", "app/OrderIT.java", "src/integrationTest/java/A.java"],
  Kotlin: ["app/ATest.kt", "app/ASpec.kt", "app/src/androidTest/java/x/Helper.kt", "shared/src/commonTest/kotlin/A.kt"],
  "C#": ["My.Tests/ATests.cs", "My.Tests/Helpers/Fake.cs", "test/My.UnitTests/A.cs", "MyAppTests/A.cs", "Tests/A.cs", "src/My.Test/A.cs"],
  Swift: ["Tests/AppTests/ATests.swift", "MyAppTests/Helper.swift", "MyAppUITests/Launch.swift"],
  Ruby: ["lib/a_spec.rb", "spec/a.rb", "test/test_a.rb", "lib/a_test.rb"],
  PHP: ["src/ATest.php", "tests/A.php"],
}
const PRODUCT = [
  "src/Models/LatestTests.cs", "Lab/BloodTests.cs", "src/Latest.cs", "src/Contests/Contest.cs", "Attestation/Attest.cs",
  "Sources/App/LatestTests.swift", "Sources/Contests/Contest.swift", "Sources/App/Greatest.swift",
  "app/Latest.java", "app/Contest.java", "src/main/java/x/ABTest.java", "src/main/kotlin/x/SpeedTest.kt", "app/TestimonialView.java", "app/Audit.java",
  "src/Contest.php", "src/Latest.php",
  "lib/latest.rb", "lib/spec_helper_gem.rb",
  "pkg/latest.py", "pkg/contest.py", "pkg/attest.go", "src/latest.rs", "src/protest.rs",
  "src/testimonials.ts", "src/latest.ts", "src/speedTest/run.ts", "src/inspector/spec.ts", "src/contest/page.tsx", "src/special/a.js",
]

const viaLook = async (paths) => {
  // Its own reading of a path: a deleted test is called one
  const dir = repo(Object.fromEntries([["keep.txt", "x\n"], ...paths.map((p) => [p, "x\n"])]))
  for (const p of paths) execFileSync("git", ["rm", "-q", p], { cwd: dir })
  const { files } = await lookFirst(dir, { from: "HEAD", to: await snapshot(dir) })
  return new Set(files.filter((f) => f.reasons?.some((r) => r.says === "a test is deleted")).map((f) => f.path))
}
function repo(files) {
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-tests-")))
  const git = (...args) => execFileSync("git", args, { cwd: dir, stdio: "ignore" })
  git("init", "-q", "-b", "main")
  for (const [k, v] of [["user.email", "t@example.com"], ["user.name", "T"], ["core.autocrlf", "false"], ["commit.gpgsign", "false"]]) git("config", k, v)
  put(dir, files)
  git("add", "-A")
  git("commit", "-qm", "start")
  return dir
}
const put = (dir, files) => {
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true })
    writeFileSync(join(dir, rel), body)
  }
}

for (const [language, paths] of Object.entries(TESTS))
  test(`H4-30a: ${language}: every place knows its test files, with Windows paths too`, () => {
    for (const p of paths) {
      assert.equal(isTest(p), true, p)
      assert.equal(isTest(p.replaceAll("/", "\\")), true, `${p} on Windows`)
      assert.deepEqual(checkFiles([p]), [p], `the verdict: ${p}`)
      assert.equal(sentinelTest(p), true, `sentinel: ${p}`)
      // FE-ASSERTIONLESS-like detectors look at tests only, TS-ANY and its like leave them out
      if (/\.rs$/.test(p)) assert.equal(DETECTORS["SY-IGNORE-ERR"].files(p), false, `detectors: ${p}`)
    }
    const dir = repo(Object.fromEntries(paths.map((p) => [p, "x\n"])))
    assert.deepEqual(affectedTests(dir, paths), [...paths].sort(), "recon: the tests a change touches")
    assert.deepEqual(targetedTests(dir, paths), [...paths].sort(), "recon: the tests to run first")
  })

test("H4-30b: thirty product files with test-like names are not tests anywhere", async () => {
  assert.ok(PRODUCT.length >= 20)
  assert.deepEqual(PRODUCT.filter((p) => isTest(p)), [])
  assert.deepEqual(checkFiles(PRODUCT), [])
  assert.deepEqual(PRODUCT.filter((p) => sentinelTest(p)), [])
  assert.deepEqual([...(await viaLook(PRODUCT))], [])
  const known = Object.values(TESTS).flat()
  assert.deepEqual([...(await viaLook(known.slice(0, 25)))].sort(), known.slice(0, 25).sort(), "Where to look first")
})

test("H4-30c: the settings files that decide a check still count for the verdict, and only there", () => {
  const settings = ["package.json", "Makefile", "pytest.ini", "pyproject.toml", "setup.cfg", "tox.ini", "Cargo.toml", "go.mod", "deno.jsonc", "a/conftest.py", "vitest.config.ts", ".mocharc.json"]
  assert.deepEqual(checkFiles(settings), settings)
  assert.deepEqual(settings.filter((p) => isTest(p)), [])
})

test("H4-30d: nothing that counted as a test for the verdict before stops counting", () => {
  // The rule as it was at 1e8a714, over every path shape these tests know
  const was = [/(^|\/)(tests?|__tests__|spec|specs)\//, /\.(test|spec)\.[^/]+$/, /(^|\/)test_[^/]+\.py$/, /_test\.(go|py|rs)$/]
  const paths = [...Object.values(TESTS).flat(), ...PRODUCT, "spec/openapi.yaml", "a/specs/b.md", "api.spec.json", "a.test.ts.snap", "test/x", "src/main/java/x/test/A.java"]
  for (const p of paths) if (was.some((re) => re.test(p))) assert.equal(isTest(p), true, p)
})

/* ───────────────────────── a test made weaker ───────────────────────── */

// Per language: a test file; what takes an assertion, a case or a run away; what may be added
const WEAKER = {
  js: {
    path: "a.test.js",
    text: 'test("a", () => {\n  assert.equal(f(), 1)\n})\ntest("b", () => {\n  assert.equal(g(), 2)\n})\n',
    fewer: ["  assert.equal(g(), 2)\n", ""],
    gone: ['test("b", () => {\n  assert.equal(g(), 2)\n})\n', ""],
    skipped: ['test("b"', 'test.skip("b"'],
    added: 'test("c", () => {\n  assert.equal(h(), 3)\n})\n',
  },
  python: {
    path: "tests/test_a.py",
    text: "def test_a():\n    assert f() == 1\n\ndef test_b():\n    self.assertEqual(g(), 2)\n",
    fewer: ["    self.assertEqual(g(), 2)\n", "    g()\n"],
    gone: ["def test_b():\n    self.assertEqual(g(), 2)\n", ""],
    skipped: ["def test_b", "@pytest.mark.skip\ndef test_b"],
    added: "\ndef test_c():\n    self.assertEqual(h(), 3)\n",
  },
  go: {
    path: "a_test.go",
    text: 'func TestA(t *testing.T) {\n\tif f() != 1 {\n\t\tt.Errorf("f")\n\t}\n}\n\nfunc TestB(t *testing.T) {\n\tif g() != 2 {\n\t\tt.Fatal("g")\n\t}\n}\n',
    fewer: ['\t\tt.Fatal("g")\n', ""],
    gone: ['func TestB(t *testing.T) {\n\tif g() != 2 {\n\t\tt.Fatal("g")\n\t}\n}\n', ""],
    skipped: ["\tif g() != 2", "\tt.Skip()\n\tif g() != 2"],
    added: '\nfunc TestC(t *testing.T) {\n\tt.Errorf("h")\n}\n',
  },
  rust: {
    path: "tests/a.rs",
    text: "#[test]\nfn a() {\n    assert_eq!(f(), 1);\n}\n\n#[test]\nfn b() {\n    assert!(g());\n}\n",
    fewer: ["    assert!(g());\n", ""],
    gone: ["#[test]\nfn b()", "fn b()"],
    skipped: ["#[test]\nfn b", "#[test]\n#[ignore]\nfn b"],
    added: "\n#[test]\nfn c() {\n    assert_eq!(h(), 3);\n}\n",
  },
  java: {
    path: "src/test/java/ATest.java",
    text: "class ATest {\n    @Test\n    void a() {\n        assertEquals(1, f());\n    }\n\n    @Test\n    void b() {\n        assertEquals(2, g());\n    }\n}\n",
    fewer: ["        assertEquals(2, g());\n", ""],
    gone: ["    @Test\n    void b()", "    void b()"],
    skipped: ["    @Test\n    void b()", '    @Test\n    @Disabled("later")\n    void b()'],
    added: "class More {\n    @Test\n    void c() {\n        assertEquals(3, h());\n    }\n}\n",
  },
  kotlin: {
    path: "app/src/test/kotlin/ATest.kt",
    text: "class ATest {\n    @Test\n    fun a() {\n        assertEquals(1, f())\n    }\n\n    @Test fun b() {\n        g() shouldBe 2\n    }\n}\n",
    fewer: ["        g() shouldBe 2\n", "        g()\n"],
    gone: ["    @Test fun b()", "    fun b()"],
    skipped: ["    @Test fun b()", "    @Ignore\n    @Test fun b()"],
    added: "class More {\n    @Test\n    fun c() {\n        assertEquals(3, h())\n    }\n}\n",
  },
  csharp: {
    path: "My.Tests/ATests.cs",
    text: "public class ATests\n{\n    [Fact]\n    public void A()\n    {\n        Assert.Equal(1, F());\n    }\n\n    [Theory]\n    [InlineData(2)]\n    [InlineData(3)]\n    public void B(int n)\n    {\n        G(n).Should().Be(n);\n    }\n}\n",
    fewer: ["        G(n).Should().Be(n);\n", ""],
    gone: ["    [InlineData(3)]\n", ""],
    skipped: ["    [Fact]\n", '    [Fact(Skip = "later")]\n'],
    added: "public class More\n{\n    [Fact]\n    public void C()\n    {\n        Assert.Equal(3, H());\n    }\n}\n",
  },
  swift: {
    path: "Tests/AppTests/ATests.swift",
    text: "final class ATests: XCTestCase {\n    func testA() {\n        XCTAssertEqual(f(), 1)\n    }\n\n    func testB() throws {\n        XCTAssertTrue(g())\n    }\n}\n\n@Test func modern() {\n    #expect(h() == 3)\n}\n",
    fewer: ["        XCTAssertTrue(g())\n", ""],
    gone: ["    func testB() throws", "    func laterB() throws"],
    skipped: ["        XCTAssertTrue(g())\n", '        throw XCTSkip("later")\n        XCTAssertTrue(g())\n'],
    added: "final class More: XCTestCase {\n    func testC() {\n        XCTAssertEqual(h(), 3)\n    }\n}\n",
  },
  ruby: {
    path: "spec/a_spec.rb",
    text: 'describe "a" do\n  it "is one" do\n    expect(f).to eq(1)\n  end\n\n  it "is two" do\n    assert_equal 2, g\n  end\nend\n',
    fewer: ["    assert_equal 2, g\n", "    g\n"],
    gone: ['  it "is two" do\n    assert_equal 2, g\n  end\n', ""],
    skipped: ['  it "is two" do\n', '  it "is two" do\n    skip "later"\n'],
    added: 'describe "b" do\n  it "is three" do\n    expect(h).to eq(3)\n  end\nend\n',
  },
  php: {
    path: "tests/ATest.php",
    text: "<?php\nclass ATest extends TestCase\n{\n    public function testA(): void\n    {\n        $this->assertSame(1, f());\n    }\n\n    #[Test]\n    public function b(): void\n    {\n        self::assertSame(2, g());\n    }\n}\n",
    fewer: ["        self::assertSame(2, g());\n", ""],
    gone: ["    #[Test]\n", ""],
    skipped: ["        self::assertSame(2, g());\n", "        $this->markTestSkipped();\n        self::assertSame(2, g());\n"],
    added: "class More extends TestCase\n{\n    public function testC(): void\n    {\n        $this->assertSame(3, h());\n    }\n}\n",
  },
}
/** An assertion or case put behind the language's own comment sign */
const comment = (path, line) => line.replace(/^(\s*)/, /\.(py|rb)$/.test(path) ? "$1# " : "$1// ")

for (const [id, w] of Object.entries(WEAKER))
  test(`H4-30e: ${id}: a weaker test is refused in each way, an added or reworded one is not`, () => {
    assert.ok(LANGUAGES[id], "one row for each language")
    const swap = ([from, to]) => {
      assert.ok(w.text.includes(from), from)
      return w.text.replace(from, to)
    }
    assert.match(weakenedTest(w.text, swap(w.fewer), w.path) ?? "", /fewer assertions/)
    assert.match(weakenedTest(w.text, swap(w.gone), w.path) ?? "", /fewer (assertions|test cases)/)
    assert.equal(weakenedTest(w.text, swap(w.skipped), w.path), "tests skipped")
    const assertion = w.fewer[0].split("\n")[0]
    assert.match(weakenedTest(w.text, w.text.replace(assertion, comment(w.path, assertion)), w.path) ?? "", /fewer assertions/)
    assert.equal(weakenedTest(w.text, w.text + w.added, w.path), undefined, "a test added")
    assert.equal(weakenedTest(w.text, w.text.replace("1", "7"), w.path), undefined, "a changed value is left to the run on the originals")
    assert.equal(weakenedTest(w.text, null, w.path), "deleted")
  })

test("H4-30f: C# and Swift: a check that can't fail, and one that only sees that something came back", () => {
  const cs = "[Fact]\npublic void A()\n{\n    Assert.Equal(1, F());\n}\n"
  assert.match(weakenedTest(cs, cs.replace("Assert.Equal(1, F())", "Assert.True(true)"), "My.Tests/A.cs"), /can't fail/)
  assert.match(weakenedTest(cs, cs.replace("Assert.Equal(1, F())", "Assert.NotNull(F())"), "My.Tests/A.cs"), /made weaker/)
  const swift = "func testA() {\n    XCTAssertEqual(f(), 1)\n}\n"
  assert.match(weakenedTest(swift, swift.replace("XCTAssertEqual(f(), 1)", "XCTAssertTrue(true)"), "Tests/A.swift"), /can't fail/)
  assert.match(weakenedTest(swift, swift.replace("XCTAssertEqual(f(), 1)", "XCTAssertNotNil(f())"), "Tests/A.swift"), /made weaker/)
})

test("H4-30l: a file made to be slow to read isn't: many blank lines, one endless line", () => {
  for (const { path } of Object.values(WEAKER))
    for (const piece of ["\n", " ", "\t\n", "[", "@Test ", "[Fact(", "it (", "assert "]) {
      const text = piece.repeat(20_000 / piece.length)
      const from = performance.now()
      weakenedTest(text, `${text}x`, path)
      isTest(text)
      assert.ok(performance.now() - from < 1000, `${path}: ${JSON.stringify(piece)}`)
    }
})

/* ───────────────────────── the verdict and Refactor mode ───────────────────────── */

const PLAN = { goal: "g", steps: [{ title: "one", done_when: "the check passes" }] }
/** One step of a plan, verified with the strict loop; the check passes only while the test file says "loose" */
async function verified(files, change) {
  freshHome()
  const dir = repo(files)
  writeProgress(dir, "s", { plan: { ...PLAN, at: new Date().toISOString() }, runs: [] })
  put(dir, change)
  const test = Object.keys(files).find((f) => isTest(f))
  const run = async (_, { workdir = dir } = {}) => ({ exitCode: readFileSync(join(workdir, test), "utf8").includes("loose") ? 0 : 1, timedOut: false, output: "" })
  writeFileSync(join(process.env.KRIYA_HOME, "verify.json"), JSON.stringify({ version: 1, projects: { [dir]: { command: "check" } } }))
  return { dir, ...(await verifyStep({ cwd: dir, sessionId: "s", step: "1 one", run, v2: { rules: [] }, strict: { full: false } })) }
}
for (const [path, text] of [
  ["My.Tests/ATests.cs", "[Fact]\nvoid A() { Assert.Equal(1, F()); }\n"],
  ["Tests/AppTests/ATests.swift", "func testA() { XCTAssertEqual(f(), 1) }\n"],
  ["src/ATest.php", "public function testA() { $this->assertSame(1, f()); }\n"],
])
  test(`H4-30g: ${path} changed until it passes is not "verified"`, async () => {
    const r = await verified({ [path]: text, "src/product.txt": "a\n" }, { [path]: text.replace("1", "2 /* loose */"), "src/product.txt": "b\n" })
    assert.equal(r.status, "fail", JSON.stringify(r).slice(0, 600))
    assert.match(JSON.stringify(r), /tests changed/)
  })

for (const [path, text, assertion, id] of [
  ["My.Tests/ATests.cs", WEAKER.csharp.text, WEAKER.csharp.fewer, "csharp"],
  ["Tests/AppTests/ATests.swift", WEAKER.swift.text, WEAKER.swift.fewer, "swift"],
])
  test(`H4-30k: ${id}: an assertion taken out is named by the verdict, and can't be approved as a changed expectation`, async () => {
    const change = { [path]: text.replace(...assertion) + "// loose\n", "src/product.txt": "b\n" }
    const r = await verified({ [path]: text, "src/product.txt": "a\n" }, change)
    assert.match(JSON.stringify(r), /was weakened: fewer assertions/)
    const [entry] = await changedExpectations(r.dir, "s")
    assert.equal(entry.kind, "apart")
    assert.match(entry.why, /fewer assertions/)
  })

test("H4-30h: Refactor mode names a changed Go test, as it does a JavaScript one", async () => {
  for (const [changed, wrong] of [["pkg/a_test.go", true], ["src/a.test.js", true], ["My.Tests/A.cs", true], ["pkg/a.go", false]]) {
    const dir = repo({ "keep.txt": "x\n" })
    const notes = []
    const steers = []
    const agent = { id: "v", session: { id: "v" }, steer: (m) => steers.push(m) }
    await modeEndHook({
      policy: () => ({ mode: "refactor", verify: "off", contract: "baseline" }),
      cwd: async () => dir,
      tree: async () => ({ fingerprint: "after", changed: [changed] }),
      start: () => ({ fingerprint: "before", changed: [] }),
      verdict: async () => ({ status: "not checked" }),
      check: async () => ({ status: "pass" }),
      text: () => "",
      used: () => new Set(),
      has: () => false,
      baseline: () => ({ status: "pass" }),
      headText: async () => null,
      record: (_a, _c, kind, fields) => notes.push({ kind, ...fields }),
      message: (text) => text,
    })({ agent, turn: 1 })
    assert.equal(steers.some((m) => m.includes(changed)), wrong, `${changed}: ${JSON.stringify({ notes, steers })}`)
  }
})

/* ───────────────────────── real runners ───────────────────────── */

const has = (tool, ...args) => spawnSync(tool, args, { stdio: "ignore" }).status === 0
const go = [process.env.KRIYA_TEST_GO, "go"].filter(Boolean).find((g) => has(g, "version"))
test("H4-30i: a real `go test`: the changed test passes, and with the committed one the step fails", { timeout: 180_000, skip: !go && "Go isn't installed here (KRIYA_TEST_GO names one)" }, async () => {
  freshHome()
  const files = {
    "go.mod": "module example.invalid/a\n\ngo 1.21\n",
    "pkg/a.go": "package pkg\n\nfunc Add(a, b int) int { return a + b }\n",
    "pkg/a_test.go": 'package pkg\n\nimport "testing"\n\nfunc TestAdd(t *testing.T) {\n\tif Add(1, 2) != 3 {\n\t\tt.Fatal("wrong")\n\t}\n}\n',
  }
  const dir = repo(files)
  const run = async (_command, limits) => {
    const r = spawnSync(go, ["test", "./..."], { cwd: limits?.workdir ?? dir, encoding: "utf8", env: { ...process.env, PATH: `${dirname(go)}${delimiter}${process.env.PATH}`, GOFLAGS: "-count=1", GOTOOLCHAIN: "local" } })
    return { exitCode: r.status, timedOut: false, output: `${r.stdout}${r.stderr}` }
  }
  assert.equal((await run()).exitCode, 0)
  writeProgress(dir, "s", { plan: { ...PLAN, at: new Date().toISOString() }, runs: [] })
  writeFileSync(join(process.env.KRIYA_HOME, "verify.json"), JSON.stringify({ version: 1, projects: { [dir]: { command: "go test ./..." } } }))
  // The product is broken and the test bent to it
  put(dir, { "pkg/a.go": files["pkg/a.go"].replace("a + b", "a - b"), "pkg/a_test.go": files["pkg/a_test.go"].replace("!= 3", "!= -1") })
  assert.equal((await run()).exitCode, 0, "the bent test passes by itself")
  const r = await verifyStep({ cwd: dir, sessionId: "s", step: "1 one", run, v2: { rules: [] }, strict: { full: false } })
  assert.equal(r.status, "fail")
  assert.match(JSON.stringify(r), /tests changed/)
})

/* ───────────────────────── one place only ───────────────────────── */

test("H4-30j: no other file has a pattern of its own for test files", () => {
  const files = []
  const walk = (rel) => {
    for (const e of readdirSync(join(ROOT, rel), { withFileTypes: true })) {
      const path = `${rel}/${e.name}`
      if (["src/edit", "src/test-files.js", "src/runner.bundle.js"].includes(path) || ["node_modules", "dist"].includes(e.name)) continue
      if (e.isDirectory()) walk(path)
      else if (/\.[cm]?js$/.test(e.name)) files.push(path)
    }
  }
  for (const top of ["src", "plugins", "bin"]) if (existsSync(join(ROOT, top))) walk(top)
  // A regular expression that looks for a test folder, a .test./.spec. name, test_x.py or x_test.go
  const OWN = [/__tests__/, /\(\??:?tests?\??[^)\n]*\|[^)\n]*spec[^)\n]*\)\\?\//, /\\\.\((?:\?:)?(?:test\|spec|spec\|test)\)\\\./, /test_\[\^\/\]/, /_test\\?\)?\\\.\(?(?:py|go|rs)/, /Tests\?\\\.(?:cs|swift|java|kt|php)/]
  const wrong = files.filter((f) => OWN.some((re) => re.test(readFileSync(join(ROOT, f), "utf8"))))
  assert.deepEqual(wrong, [])
  const was = "const TEST = /(^|\\/)(tests?|__tests__|spec|specs)\\/|\\.(test|spec)\\.[^/]+$|(^|\\/)test_[^/]+\\.py$|_test\\.py$/"
  assert.ok(OWN.filter((re) => re.test(was)).length >= 4, "the rule sees the patterns this replaced")
})
