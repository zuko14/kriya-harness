import { basename } from "node:path"

// One answer to "is this a test?" (Harness 4.x H4-30, HXD-32). The verdict, the strict loop, the sentinel, the project
// map, Where to look first and the detectors each had a pattern of their own, and no two agreed: a C# or Swift test
// could be bent until it passed. Nothing else may keep one (tests/hx-r4-next1-tests.test.js).
//
// shortcut: names and lines, not a syntax tree. A test in a file nothing names as one (Rust's `mod tests` inside
// lib.rs, `LatestTests.cs` outside a test project) isn't seen; a parser is worth its size once real work shows misses.

// Any language: a folder of tests, and a.test.ts / a.spec.rb
const FOLDER = /(^|\/)([Tt]ests?|__tests__|specs?|e2e)\//
const DOTTED = /\.(test|spec)\.[^/]+$/

const SLASHES = /^\s*(\/\/|\/\*|\*)/
const HASH = /^\s*#/
// An agent writes the files these read: a pattern starts within its line (never `^\s*`, which runs on over blank ones)
const JUNIT = {
  path: /(^|\/)(?:Test[A-Z][^/]*|[^/]*(?:Tests?|TestCase|[a-z0-9]IT))\.(?:java|kt|groovy)$|(^|\/)src\/(?:test[A-Z]\w*|\w+Test)\/.*\.(?:java|kt|groovy)$/,
  // A product may be about tests (an A/B test, a speed test); its own source folder says that it is product
  not: /(^|\/)src\/(?:main|\w+Main)\//,
  case: /@(?:Test|ParameterizedTest|RepeatedTest|TestFactory)\b/gm,
  assertion: /\b(?:assert\w+|verify|fail)\s*\(|\bshould[A-Z]\w*\b/g,
  skip: /@(?:Disabled|Ignore)\b|\bassume(?:True|False|That)\s*\(/g,
  weak: /\bassertNotNull\s*\(|\bshouldNotBeNull\b|\bisNotNull\s*\(/g,
  empty: /\bassertTrue\s*\(\s*true\s*\)|\bassertEquals\s*\(\s*([\w.]+)\s*,\s*\1\s*\)/g,
  comment: SLASHES,
}

/**
 * One row for each language. ext: its files; path: files whose name says they are tests; case, assertion, skip: what a line of one
 * opens, checks and leaves out; weak: a check that only sees that something came back; empty: one that can't fail.
 */
export const LANGUAGES = {
  js: {
    ext: /\.[cm]?[jt]sx?$/,
    path: /\.(?:test|spec|cy|e2e)\.[cm]?[jt]sx?$/,
    case: /(^|[^.\w])(it|test)\s*\(\s*["'`]/gm,
    assertion: /\b(assert\w*|expect|should|t\.(is|not|deepEqual|true|false|throws)|require\.\w+)\s*[.(]/g,
    skip: /\b(it|test|describe)\.(skip|todo|only|skipIf|fails)\b|\bx(it|describe|test)\(/g,
    weak: /\.(toBeDefined|toBeTruthy|toBeFalsy|toBeUndefined|toBeNull|toBeInstanceOf)\(|\.not\.toThrow\(|\bassert\.ok\(/g,
    empty:
      /expect\(\s*(true|false|null|undefined|\d+|"[^"]*"|'[^']*')\s*\)\s*\.(?:toBe|toEqual|toStrictEqual)\(\s*\1\s*\)|\bassert(?:\.ok)?\(\s*(?:true|1)\s*\)|\bassert\.(?:equal|strictEqual|deepEqual|deepStrictEqual)\(\s*([\w.]+)\s*,\s*\2\s*\)|expect\(\s*([\w.]+)\s*\)\s*\.(?:toBe|toEqual)\(\s*\3\s*\)/g,
    comment: SLASHES,
  },
  python: {
    ext: /\.py$/,
    path: /(^|\/)(?:test_[^/]*|[^/]*_test|tests)\.py$/,
    case: /^[ \t]*(async\s+)?def\s+test_\w*\s*\(/gm,
    assertion: /^[ \t]*assert\b|\bself\.assert\w*\s*\(|\bpytest\.raises\s*\(/gm,
    skip: /@pytest\.mark\.(skip|xfail)|@unittest\.skip|\bpytest\.skip\s*\(|\bself\.skipTest\s*\(/g,
    weak: /\bassert(Is)?NotNone\(|\bassert\s+\w+(\s+is\s+not\s+None)?[ \t\r]*$/gm,
    empty: /\bassert\s+(?:True|1)[ \t\r]*$|\bassertTrue\(\s*True\s*\)/gm,
    comment: HASH,
  },
  go: {
    ext: /\.go$/,
    path: /_test\.go$/,
    case: /^[ \t]*func\s+Test\w*\s*\(/gm,
    assertion: /\bt\.(Errorf?|Fatalf?)\(|\b(?:assert|require)\.\w+\(/g,
    skip: /\bt\.Skip(Now|f)?\(/g,
    comment: SLASHES,
  },
  rust: {
    ext: /\.rs$/,
    path: /_test\.rs$|(^|\/)tests\.rs$/,
    case: /#\[(\w+::)?test\b[^\]]*\]/gm,
    assertion: /\b(assert|assert_eq|assert_ne|debug_assert\w*)!\(/g,
    skip: /#\[ignore\b[^\]]*\]/g,
    empty: /\bassert!\(\s*true\s*\)|\bassert_eq!\(\s*([\w.]+)\s*,\s*\1\s*\)/g,
    comment: SLASHES,
  },
  java: { ...JUNIT, ext: /\.(?:java|groovy)$/ },
  // The same names, and the specs of Kotest and Spock
  kotlin: { ...JUNIT, ext: /\.kts?$/, path: /[^/]Spec\.(?:kt|groovy)$/ },
  // By the project's folder only: `LatestTests.cs` may be a class of the product
  csharp: {
    ext: /\.cs$/,
    path: /(^|\/)[^/]*(?:\.(?:Unit|Integration|Functional|Acceptance)?Tests?|[a-z0-9_](?:Unit|Integration|UI)?Tests)\/.*\.cs$/,
    case: /^[ \t]*\[(?:\w+\s*(?:\([^)\n]*\))?\s*,\s*)?(?:Fact|Theory|Test|TestCase|TestMethod|DataTestMethod|InlineData|DataRow)\b/gm,
    assertion: /\b(?:Assert|CollectionAssert|StringAssert)\.\w+|\.Should\w*\s*\(/g,
    skip: /\bSkip\s*=\s*(?!null\b)|\[(?:Ignore|Explicit)\b|\bAssert\.(?:Ignore|Inconclusive|Skip)\s*\(/g,
    weak: /\bAssert\.(?:Is)?NotNull\s*\(|\.NotBeNull\s*\(/g,
    empty: /\bAssert\.(?:Is)?True\s*\(\s*true\s*\)|\bAssert\.(?:Are)?Equal\s*\(\s*([\w.]+)\s*,\s*\1\s*\)/g,
    comment: SLASHES,
  },
  swift: {
    ext: /\.swift$/,
    path: /(^|\/)[^/]*[a-z0-9](?:UI)?Tests\/.*\.swift$/,
    case: /\bfunc\s+test\w*\s*\(|@Test\b/gm,
    assertion: /\bXCT(?:Assert\w*|Fail|Unwrap)\s*\(|#(?:expect|require)\s*\(/g,
    skip: /\bXCTSkip\w*\s*\(|@(?:Test|Suite)\b[^\n@]*\.disabled\s*\(/g,
    weak: /\bXCTAssertNotNil\s*\(/g,
    empty: /\bXCTAssert(?:True)?\s*\(\s*true\s*\)|#expect\s*\(\s*(?:true|Bool\(true\))\s*\)|\bXCTAssertEqual\s*\(\s*([\w.]+)\s*,\s*\1\s*\)/g,
    comment: SLASHES,
  },
  ruby: {
    ext: /\.rb$/,
    path: /(^|\/)(?:test_[^/]*|[^/]*_(?:spec|test))\.rb$/,
    case: /^[ \t]*(?:it|specify|scenario|test)\s*\(?\s*["']|^[ \t]*def\s+test_\w+/gm,
    assertion: /\bexpect\s*[({]|\b(?:assert|refute)(?:_\w+)?\b|\bmust_\w+/g,
    skip: /^[ \t]*(?:skip|pending)\b|^[ \t]*x(?:it|describe|context|specify)\b|,\s*(?:skip|pending):/gm,
    weak: /\b(?:refute_nil|assert_not_nil)\b|\bnot_to\s+be_nil\b/g,
    empty: /\bassert\s*\(?\s*true\b|\bexpect\(\s*true\s*\)\.to\s+(?:be\s+true|be_truthy|eq\(\s*true\s*\))/g,
    comment: HASH,
  },
  php: {
    ext: /\.php$/,
    path: /(^|\/)[^/]+Test\.php$/,
    case: /\bfunction\s+test\w*\s*\(|#\[(?:Test|DataProvider|TestWith)\b|@test\b|^[ \t]*(?:it|test)\s*\(\s*["']/gm,
    assertion: /(?:->|::)assert\w+\s*\(|->expectException\w*\s*\(|\bexpect\s*\(/g,
    skip: /->markTest(?:Skipped|Incomplete)\s*\(|->(?:skip|todo)\s*\(/g,
    weak: /(?:->|::)assertNotNull\s*\(/g,
    empty: /(?:->|::)assertTrue\s*\(\s*true\s*\)|(?:->|::)assert(?:Same|Equals)\s*\(\s*([\w.$]+)\s*,\s*\1\s*\)/g,
    // `#[Test]` is an attribute, not a comment
    comment: /^[ \t]*(\/\/|\/\*|\*|#(?!\[))/,
  },
}

const unix = (rel) => String(rel).replaceAll("\\", "/")

/** Whether this path (relative to the project, either slash) is a test file */
export function isTest(rel) {
  const path = unix(rel)
  return FOLDER.test(path) || DOTTED.test(path) || Object.values(LANGUAGES).some((l) => l.path.test(path) && !l.not?.test(path))
}

// These four always count, whatever the file: a test is often written in, or shelled out of, another language's file
const ANY = [LANGUAGES.js, LANGUAGES.python, LANGUAGES.go, LANGUAGES.rust]
const joined = (rows, key) => new RegExp(rows.flatMap((row) => row[key]?.source ?? []).join("|"), "gm")
const lines = (row) => {
  const rows = [...new Set([...(row ? [row] : []), ...ANY])]
  return {
    ...Object.fromEntries(["case", "assertion", "skip", "weak"].map((key) => [key, joined(rows, key)])),
    // Not joined: each looks back at its own first value
    empty: rows.flatMap((r) => r.empty ?? []),
    comment: row?.comment ?? /^[ \t]*(\/\/|#(?!\[)|\*|\/\*)/,
  }
}
const READ = new Map([undefined, ...Object.values(LANGUAGES)].map((row) => [row, lines(row)]))
/** How to read the lines of this file as a test: { case, assertion, skip, weak, empty: [], comment } */
export const testLines = (rel) => READ.get(rel && Object.values(LANGUAGES).find((l) => l.ext.test(unix(rel))))

/** What a runner collects when it is given files by name; narrower than isTest: pytest skips `tests/helpers.py` */
export const COLLECTS = {
  pytest: (rel) => /(^|\/)(test_[^/]*|[^/]*_test)\.py$/.test(unix(rel)),
  vitest: (rel) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(unix(rel)),
  jest: (rel) => /\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)__tests__\/.*\.[cm]?[jt]sx?$/.test(unix(rel)),
}

/** What a test file is about, by name: foo for foo.ts, foo.test.ts, test_foo.py, foo_test.go */
export const caseName = (rel) =>
  basename(unix(rel))
    .replace(/\.(test|spec)\.[^.]+$/, "")
    .replace(/^test_/, "")
    .replace(/_test\.(py|go)$/, "")
    .replace(/\.[^.]+$/, "")
