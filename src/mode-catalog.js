import { existsSync, readFileSync, statSync } from "node:fs"
import { isAbsolute, join, relative } from "node:path"

import { globRegex } from "./cartridges.js"

// Harness 3.0 mode catalogue (HX3; Kriya-Tavi docs/kriya-harness/upgrade_3.0/MODES.md §3, §4, §7):
// the nine scenario modes beside the six work modes of src/work.js, as data. src/work.js merges
// them only with KRIYA_MODES3=on, so off nothing here is reached. Pure: no model call, no I/O
// except the contract checks reading the project's own files (findings, references).

/** Tool families a mode hides (src/work.js turns each into a deny function) */
export const HIDE = Object.freeze({
  // Every write: the work-mode WRITES list plus the PR and deploy tools (Investigate's list predates them)
  writes: "writes",
  none: "none",
})

const VERIFY = Object.freeze(["none", "findings", "required"])
export const VERIFY_RANK = Object.freeze({ none: 0, findings: 1, required: 2 })
/** What a mode may have looked at by code when a turn ends (Harness 4.x H4-38, src/exit-checks.js), and what it shows. A name without its check has no place here */
export const EXIT_TITLES = Object.freeze({
  cited: "Every package that moved was looked up",
  compatible: "Every break of the interface is named",
  measured: "Timed on both versions",
  pins: "New tests hold on the code as it was",
  repro: "A test shows the bug",
  resolved: "The conflicts are settled",
  "same-tree": "The parts give the original tree",
})
export const EXIT_CHECKS = Object.freeze(Object.keys(EXIT_TITLES))

const FINDINGS_FORMAT =
  "End with your findings, most severe first, one per line: `- [severity] path:line: what is wrong; evidence: the code or output that shows it; fix: the change you suggest`, severity one of critical, high, medium, low. Every path:line must be a real line of a real file: Kriya checks each one and drops any that isn't. If nothing is wrong, write exactly `No findings.`"

export const PLAN_SECTIONS = Object.freeze(["Goal", "Success criteria", "Changes", "Data and API", "Edge cases", "Tests", "Risks"])

export const SECURITY_CLASSES = Object.freeze(["authz", "injection", "secrets", "ssrf", "deserialisation", "dependency"])

/**
 * The nine modes (MODES §3). Fields as src/work.js's six, plus: group (the picker's group),
 * guarantee (the picker's hint), verify (turn-end policy, §4), contract (the extra check), exit (EXIT_CHECKS),
 * autoPick (whether pickWork3 may choose it), hide (a HIDE family or tool names).
 */
export const MODE_CATALOG = Object.freeze({
  design: {
    label: "Design",
    what: "Design a feature before building it: a plan you approve, no code yet.",
    group: "Make",
    guarantee: "changes nothing; a plan to approve",
    effort: "high",
    engines: ["grounding", "cartridges"],
    hide: HIDE.writes,
    readOnly: true,
    verify: "none",
    contract: "plan",
    autoPick: true,
    guidance: [
      "Kriya mode: Design. Design the change; build nothing. No edits, no plans to run, no commits.",
      "1. Read what the change touches and how the project already does similar things; check package APIs with api_lookup when offered.",
      `2. Answer with the plan, one heading per section, in this order: ${PLAN_SECTIONS.join(", ")}. Under Changes, group the edits by subsystem with the files; under Tests, the checks that will prove it.`,
      "3. Name every decision the person must make. The build starts only when they approve the plan.",
    ].join("\n"),
  },
  review: {
    label: "Review",
    what: "Review a branch, the working tree or a pull request: ranked findings with evidence.",
    group: "Check",
    guarantee: "changes nothing; every finding points at a real line",
    effort: "high",
    engines: ["gates", "grounding"],
    hide: HIDE.writes,
    readOnly: true,
    verify: "findings",
    contract: "findings",
    autoPick: true,
    guidance: [
      "Kriya mode: Review. Review the change; change nothing. The shell is for reading only (git diff, git log, running the checks).",
      "- Read the diff, then the code connected to it: callers, tests, contracts.",
      "- Look for correctness, edge and error cases, security, missing tests and needless code. Report a problem only with evidence.",
      `- ${FINDINGS_FORMAT}`,
    ].join("\n"),
  },
  test: {
    label: "Test",
    what: "Write or repair tests, and prove they pass.",
    group: "Make",
    guarantee: "proves with your tests; flags any change outside test files",
    effort: "medium",
    engines: ["critic", "cartridges"],
    hide: ["kriya_swarm"],
    verify: "required",
    contract: "test-scope",
    autoPick: true,
    guidance: [
      "Kriya mode: Test. Write or repair tests; change product code only if a test proves it wrong, and say so.",
      "1. Read the code under test and the project's existing tests; follow their style and helpers.",
      "2. Each new test must fail for the right reason before the code makes it pass (or name the behaviour it pins).",
      "3. Never weaken, skip or delete an existing test to get a pass.",
      "4. Kriya runs the project's check when you finish and lists any file you changed outside test paths for the person to keep or undo.",
    ].join("\n"),
  },
  refactor: {
    label: "Refactor",
    what: "Change structure, not behaviour, at any scale.",
    group: "Make",
    guarantee: "proves with your tests before and after; no test weakened",
    effort: "high",
    engines: ["critic", "milestones"],
    hide: HIDE.none,
    verify: "required",
    contract: "baseline",
    autoPick: true,
    guidance: [
      "Kriya mode: Refactor. Behaviour must not change.",
      "1. Kriya runs the project's check before your first edit (the baseline) and again when you finish; both must pass.",
      "2. Before changing something shared, list its callers (code_impact, grep) and change them in the same step.",
      "3. Never delete, skip or weaken a test, and keep every exported name unless the task says to remove it: Kriya compares them.",
      "4. Work in small steps, each passing the check. More than about five files: kriya_plan (or kriya_milestones), one move per step, the check in each step's done_when.",
      "5. If the check fails after a step, repair or undo that step before the next one; never build on a failing check.",
    ].join("\n"),
  },
  migrate: {
    label: "Migrate",
    what: "Upgrade a framework or dependency, citing each breaking change.",
    group: "Make",
    guarantee: "proves with your tests; each breaking change cited",
    effort: "high",
    engines: ["grounding", "milestones", "critic"],
    hide: HIDE.none,
    verify: "required",
    contract: "migrate",
    exit: Object.freeze(["cited"]),
    autoPick: true,
    guidance: [
      "Kriya mode: Migrate. Upgrade, then prove nothing broke.",
      "1. Find the installed and target versions; list the breaking changes between them with api_changes (when offered) before editing, one call for each package you bump: Kriya checks that each was asked about.",
      "2. Fix each breaking change the code touches, citing it; then the build and tests must pass.",
      "3. Work one breaking change (or one package) at a time, the check between them. Across many files: kriya_milestones, one per package or breaking change, each ending on a passing check.",
      "4. End with notes: what changed, what you couldn't upgrade and why.",
    ].join("\n"),
  },
  frontend: {
    label: "Frontend",
    what: "Pages and components, checked in the browser.",
    group: "Make",
    guarantee: "proves with your tests and the page itself",
    effort: "high",
    engines: ["cartridges", "gates", "explore"],
    hide: HIDE.none,
    verify: "required",
    contract: "none",
    autoPick: true,
    guidance: [
      "Kriya mode: Frontend. Build the page or component, then look at it.",
      "1. Follow the project's existing components, tokens and styles; add no new colours or fonts.",
      "2. Render it in the browser tools when offered, at a narrow and a wide width; check the console; judge from the page, not the code.",
      "3. Every control reachable by keyboard and at least 44 px on a phone. Build and look at each state it can be in: loading, empty, error, long text.",
      "4. Kriya runs the project's check when you finish; if no local stack is confirmed, say \"UI not checked\".",
    ].join("\n"),
  },
  ship: {
    label: "Ship",
    what: "Release: checks, a draft pull request after you approve, the receipt.",
    group: "Ship",
    guarantee: "draft PR only after you approve; never merges",
    effort: "medium",
    engines: ["gates"],
    hide: HIDE.none,
    verify: "required",
    contract: "release",
    autoPick: false,
    guidance: [
      "Kriya mode: Ship. Get the work ready to merge; never merge, and never push a default branch.",
      "1. Run release_check (G-RELEASE) on the current commit; a draft pull request (pr_create) is refused until it passes.",
      "2. Commit on a kriya/ branch, push it and open the draft pull request; the person approves each. Do this yourself, not as a plan step: a builder can't ask the person.",
      "3. Report the checks, the gates and the pull request's address.",
    ].join("\n"),
  },
  security: {
    label: "Security",
    what: "Is this safe? Findings by class with evidence; no fixes applied.",
    group: "Check",
    guarantee: "changes nothing; every finding points at a real line",
    effort: "high",
    engines: ["gates", "cartridges"],
    hide: HIDE.writes,
    readOnly: true,
    verify: "findings",
    contract: "findings",
    autoPick: true,
    guidance: [
      "Kriya mode: Security. Find out whether this is safe; change nothing.",
      `- Follow untrusted input from where it enters to where it is used. Check these classes: ${SECURITY_CLASSES.join(", ")}.`,
      "- Report a problem only when you can name the path: who can send the input, the lines it passes, and the check that is missing. What you couldn't trace is a question, not a finding.",
      `- ${FINDINGS_FORMAT.replace("`- [severity] path:line:", "`- [severity][class] path:line:")}`,
    ].join("\n"),
  },
  learn: {
    label: "Learn",
    what: "Explain the codebase to me, with file:line references.",
    group: "Check",
    guarantee: "changes nothing; points at the code",
    effort: "medium",
    engines: [],
    hide: HIDE.writes,
    readOnly: true,
    verify: "none",
    contract: "references",
    autoPick: true,
    guidance: [
      "Kriya mode: Learn. Explain; change nothing.",
      "- Start from the big picture, then the parts the question touches.",
      "- Back every claim with a path:line reference to a real line (Kriya checks them).",
      "- Offer one or two small exercises the person can run to see it work.",
    ].join("\n"),
  },
})

export const CATALOG_NAMES = Object.freeze(Object.keys(MODE_CATALOG))

/** The picker's groups (UX_SPEC §3), each listing built-in ids; "Yours" (custom modes) and "Auto" follow */
export const MODE_GROUPS = Object.freeze([
  ["Do", ["quick", "boost", "marathon", "swarm", "lean"]],
  ["Make", ["design", "frontend", "test", "refactor", "migrate"]],
  ["Check", ["review", "security", "investigate", "learn"]],
  ["Ship", ["ship"]],
])

for (const [name, mode] of Object.entries(MODE_CATALOG)) {
  if (!VERIFY.includes(mode.verify)) throw new Error(`mode ${name}: verify ${mode.verify}`)
  if (mode.guidance.length > 1500) throw new Error(`mode ${name}: guidance over 1,500 characters`)
}

/* ───────────────────────── pickWork3 (MODES §7) ───────────────────────── */

// A change verb: the request asks for code to change
const CHANGE =
  /\b(fix\w*|implement\w*|add\w*|build\w*|creat\w*|chang\w*|updat\w*|refactor\w*|writ\w*|make|remov\w*|delet\w*|migrat\w*|rewrit\w*|replac\w*|renam\w*|upgrad\w*|install\w*|set ?up|ship\w*|deploy\w*|convert\w*|port|optimi[sz]\w*|improv\w*|patch\w*|extract\w*|mov\w*|split\w*|repair\w*|style|restyl\w*|clean ?up|dedup\w*|restructur\w*|reorgani[sz]\w*|bump\w*)\b/i

const SECURITY_TERM =
  /\b(is (?:it|this|that)(?: \w+){0,3} (?:safe|secure)|security|secure\b|vulnerab\w*|(?<!dependency )injection|sqli|xss|csrf|ssrf|xxe|rce|remote code execution|idor|insecure direct object references?|bola|bfla|path traversal|directory traversal|open redirect|clickjacking|prototype pollution|mass assignment|session fixation|account takeover|deseriali[sz]ation|cross[- ]tenant|tenant isolation|rls bypass|secrets? (?:leak\w*|exposed)|leak\w* (?:secrets?|keys?|tokens?|credentials?)|hard[- ]?coded (?:secrets?|keys?|passwords?|tokens?|credentials?|api keys?)|authz|broken (?:object[- ]level |function[- ]level )?(?:authz|authori[sz]ation|authentication|access control)|missing (?:authz|authori[sz]ation|authentication|access control)|access[- ]control (?:bypass|bug|check|flaw|hole|issue|missing|vulnerab\w*)|auth(?:entication|ori[sz]ation)? bypass|bypass(?:ing)? (?:the )?(?:auth\w*|access control|permissions?|rls)|authori[sz]ation (?:hole|bug|check|issue|flaw|bypass)\w*|privilege escalation|exploit\w*|owasp|cve-\d+|insecure|threat model)\b/i

// Each signal: the mode and what says it. Order is only a tie-break; two different modes signalled → uncertain
const SIGNALS = [
  [
    "review",
    /\b(review\w*|code review|before i (?:open|merge|send) (?:a|the|my) (?:pr|pull request)|look over|sanity[- ]check (?:my|the|this) (?:change|diff|branch|pr)|pr #?\d+|pull request #?\d+|#\d+ before)\b|^diff --git|^@@ /im,
  ],
  ["security", SECURITY_TERM],
  [
    "test",
    /\b(tests? for|unit tests?|integration tests?|e2e tests?|write (?:the |some |more )?tests?|add (?:a |the |some |more )?tests?|test coverage|coverage|flaky tests?|(?:repair|fix) (?:the )?(?:failing |broken )?tests?|missing tests?|snapshot tests?|property[- ]based tests?)\b/i,
  ],
  ["refactor", /\b(refactor\w*|without changing (?:the )?behaviou?r|behaviou?r[- ]preserving|behaviou?r (?:must|should) stay|restructur\w*|reorgani[sz]\w*|extract (?:\S+ ){0,3}(?:into|to|from)|rename (?:\S+ ){0,5}(?:across|everywhere|throughout)|move (?:\S+ ){0,4}(?:across|into|to) (?:a |the )?(?:\w+ )?(?:module|package|folder|file)s?|clean ?up (?:the )?(?:code|module)|dedup\w*|dry up|split (?:\S+ ){0,3}into)\b/i],
  ["migrate", /\b(migrat\w* (?:\S+ ){0,4}(?:from|to)\b|upgrad\w* (?:\S+ ){0,4}(?:from|to)\b|bump (?!(?:the |our |its )?version)(?:\S+ ){0,3}to\b|move (?:us )?from \S+ to \S+|(?<!default )port (?:\S+ ){0,3}(?:from|to) (?!\d)|v\d+(?:\.\d+)* to v?\d+|\d+\.x to \d+|breaking changes? in)\b/i],
  [
    "frontend",
    /\b(page|landing page|component|layout|css|tailwind|responsive|navbar|sidebar|modal|dialog|button|hero section|dark mode|ui|front[- ]?end|screen|stylesheet|flexbox|grid layout|animation|forms?|skeleton|dashboard|cards?|toast|tooltip|dropdown|icons?)\b/i,
  ],
  ["design", /\b(design (?:a|the|an|how)|architect\w*|system design|spec\b|spec out|specification|rfc\b|technical design|design doc|plan (?:out |for |how )|propose (?:a|an) (?:design|approach|architecture)|how should (?:we|i) (?:build|structure|design|implement))\b/i],
  // Not one of the nine: a request that opens as research is Investigate even when it names a build or a deploy
  // (pickWork reads "build" in "why the build fails" as a change and picks Quick, a mode that writes; PT-MODE-01)
  ["investigate", /^\s*(?:please |can you |could you )?(?:find out|figure out|look into|investigate|diagnose|root[- ]cause|what causes|trace where|why (?:does|do|is|are|did))\b/i],
  ["learn", /\b(explain\w*|teach me|walk me through|how does|how do (?:the|these|this)|what does|help me understand|give me (?:a |an )?(?:tour|overview)|onboard\w*|new to (?:this|the) (?:codebase|project|repo))\b/i],
]

// Signals that need "no change verb" (MODES §7): Learn and Design are about understanding or planning
const NO_CHANGE_ONLY = new Set(["learn", "design"])
// What makes Learn or Design hold even with a change verb in the request
const STRONG = {
  learn: /^\s*(?:can you |please |could you )?(?:explain|walk me through|teach me|help me understand|how does|how do|what does|give me (?:a |an )?(?:tour|overview))\b/i,
  design: /\b(technical design|design doc\w*|rfc\b|spec out|specification|plan out|plan for|propose (?:a|an) (?:design|approach|architecture)|architecture for)\b/i,
}
// A UI noun with a build verb is Frontend; without one, it's a question (left to pickWork)
const NEEDS_CHANGE = new Set(["frontend", "migrate", "refactor"])

// Acting on a numbered pull request ("post this comment on PR 7", "merge pull request 7") asks for no review
const PR_ACTION = /^\s*(?:(?:now|then|and|please|can you|could you)[ ,]+)*(?:post|comment|reply|respond|merge|close|reopen|open|push|approve|label)\b/i
const ASKS_REVIEW = /\breview|look over|sanity[- ]check/i

// The request tells the agent to change something: the verb itself, as an instruction. "I changed it, review it" and "is it safe
// to add…" don't; nor does writing the review up. Review and Security only report and have no edit tools, so they never fit it
const ORDERS =
  /(?:^|[.!?:;,\n]\s*(?:[-*•]|\d+[.)])?\s*|\b(?:and|then|please|can you|could you|you to|let's|(?:want|need) to)\s+)(?:also |now |then |please )*(?:(?:fix|implement|add|build|remove|delete|update|change|harden|rename|replace|upgrade|set up|convert|patch|protect|secure|encrypt|sanitize|escape|enable|prevent)\b|(?:write|create|make)\b(?! sure\b)(?!(?: up)?(?: [\w-]+){0,2} (?:reviews?|audit|report|summary|findings|threat model)\s*(?:$|[.,;:!?\n]|(?:of|on|for|about|with|and)\b)))/i

/**
 * The mode for one request by code (MODES §7): one of the nine new modes (or Investigate, for a
 * request that opens as research) when exactly one signal fits, else undefined (the caller falls
 * back to pickWork). Never Ship, Swarm or Lean.
 * @param {string} request
 * @param {{ images?: number }} [attachments]
 */
export function pickWork3(request, { images = 0 } = {}) {
  const text = String(request ?? "").trim()
  if (!text) return undefined
  const changes = CHANGE.test(text)
  const hits = new Set()
  for (const [mode, re] of SIGNALS) {
    if (!re.test(text)) continue
    // "Explain the build…" or "Write a technical design…": the opening or a design noun decides, not a verb inside it
    if (NO_CHANGE_ONLY.has(mode) && changes && !STRONG[mode].test(text)) continue
    if (NEEDS_CHANGE.has(mode) && !changes) continue
    hits.add(mode)
  }
  if (images > 0 && changes) hits.add("frontend")
  if (ORDERS.test(text)) for (const m of ["review", "security"]) hits.delete(m)
  if (hits.has("review") && PR_ACTION.test(text) && !ASKS_REVIEW.test(text)) hits.delete("review")
  // A review or security audit asks about code; a UI word in it ("review my page") doesn't make it Frontend
  if (hits.has("review") || hits.has("security")) hits.delete("frontend")
  // Tests named with a fix verb are Test ("fix the flaky test"), unless it says fix the bug
  if (hits.has("test") && /\bfix (?:the |a |this )?bug\b/i.test(text)) hits.delete("test")
  // A test request names code paths and verbs that also read as refactors or UI; the test noun decides
  if (hits.has("test")) for (const m of ["frontend", "refactor", "learn"]) hits.delete(m)
  // "Review the security of…" is Security; a security word inside a review request stays Review
  if (hits.has("security") && hits.has("review")) hits.delete(SECURITY_TERM.test(text.split(/[.!?\n]/)[0]) && !/\breview\b.{0,30}\b(pr|pull request|branch|diff|change|commit)/i.test(text) ? "review" : "security")
  // Upgrading a UI framework or moving code between packages is still the migration
  // "Why does the cache…" asks for a cause, not a tour; and a review or audit request is that, even if it starts "look into"
  if (hits.has("investigate")) hits.delete("learn")
  if (hits.has("investigate") && (hits.has("security") || hits.has("review"))) hits.delete("investigate")
  if (hits.has("migrate")) for (const m of ["refactor", "frontend"]) hits.delete(m)
  if (hits.size !== 1) return undefined
  return [...hits][0]
}

/* ───────────────────────── Contracts (MODES §4) ───────────────────────── */

const FINDING = /^\s*(?:[-*•]|\d+[.)])\s*\[(critical|high|medium|low)\](?:\s*\[([a-z-]+)\])?\s*`?([^\s`:]+?):(\d+)(?:-\d+)?`?\b/gim

/** Findings lines of a final answer: severity, optional class, file and line */
export function parseFindings(text) {
  return [...String(text ?? "").matchAll(FINDING)].map((m) => ({ severity: m[1].toLowerCase(), ...(m[2] && { class: m[2].toLowerCase() }), file: m[3], line: Number(m[4]) }))
}

export const NO_FINDINGS = /\bno findings\b/i

/** The number of lines of a file inside `root`, or undefined when it isn't one */
function lineCount(root, file) {
  const path = isAbsolute(file) ? file : join(root, file)
  const rel = relative(root, path)
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return undefined
  try {
    if (!statSync(path).isFile()) return undefined
    return readFileSync(path, "utf8").split("\n").length
  } catch {
    return undefined
  }
}

/** Splits findings into the ones whose file:line exists in `root` and the rest */
export function checkFindings(root, findings) {
  const valid = []
  const invalid = []
  for (const f of findings) {
    const n = lineCount(root, f.file)
    ;(n !== undefined && f.line >= 1 && f.line <= n ? valid : invalid).push(f)
  }
  return { valid, invalid }
}

const REFERENCE = /(?<![\w/.-])`?((?:[\w@.-]+\/)*[\w@.-]+\.[A-Za-z0-9]{1,8}):(\d+)\b/g

/** path:line references anywhere in a text */
export const parseReferences = (text) => [...String(text ?? "").matchAll(REFERENCE)].map((m) => ({ file: m[1], line: Number(m[2]) }))

/** The plan sections a Design answer is missing (headings or bold lines, any case) */
export function missingSections(text) {
  const lines = String(text ?? "")
    .split("\n")
    .map((l) => l.trim().toLowerCase())
  return PLAN_SECTIONS.filter((section) => {
    const s = section.toLowerCase()
    return !lines.some((l) => /^(#{1,6}\s|\*\*|__|\d+[.)]\s)/.test(l) && l.replace(/^(#{1,6}\s+|\d+[.)]\s+)/, "").replace(/[*_:]/g, "").trim().startsWith(s))
  })
}

/** Whether a path is inside the globs (`*`, `**`) of a scope; a bare name ("*.md") matches in any folder */
export const inScope = (path, globs) => globs.some((g) => globRegex(g.includes("/") ? g : `**/${g}`).test(path))

export const fileExists = (root, file) => existsSync(join(root, file))
