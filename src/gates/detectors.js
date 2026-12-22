// Harness 2.0 W3: the fixed static detectors (Kriya-Tavi docs/kriya-harness/
// upgrade_2.0/CARTRIDGES.md §3–4, GATES.md G-DETECT). Each is plain code over
// one changed file: its path, its full text and the lines this work added.
// Findings point at added lines only, so code the project already had is
// never blamed. No detector runs anything, reads the network or takes a
// pattern from data: cartridges only name them by id, with a severity.
// Heuristic ones are warnings (feedback to the builder), never failures,
// unless a cartridge gives them severity "error".

const EXT = (re) => (path) => re.test(path)
const css = EXT(/\.(css|scss|sass|less)$/)
const ui = EXT(/\.(tsx|jsx|vue|svelte)$/)
const js = EXT(/\.(m?[jt]sx?|cjs)$/)
const py = EXT(/\.py$/)
const sql = EXT(/\.sql$/)
const tests = (path) => /(^|\/)(tests?|__tests__|spec|e2e)\//.test(path) || /\.(test|spec)\.[^/]+$/.test(path) || /(^|\/)test_[^/]+\.py$/.test(path)
const mobile = EXT(/\.(swift|kt|java|dart)$/)
const rnFile = (f) => f.content.includes("react-native") || /\.native\.|(^|\/)(mobile|expo)\//.test(f.path)
const reactNative = (path) => /\.native\.[jt]sx?$|(^|\/)(mobile|expo|app\/\(tabs\))\//.test(path) || /(^|\/)(App|index)\.(native\.)?[jt]sx?$/.test(path)
const iac = EXT(/\.(tf|tfvars|json|ya?ml)$/)
const tokensFile = (path) => /(^|\/)(tokens|design-tokens|theme|globals|variables|colors?)\.[^/]+$/i.test(path)
const commentLine = (text) => /^\s*(\/\/|#|\*|\/\*|--|<!--)/.test(text)

/** Lines matching `re` among the added ones, as findings with `why`. */
const onAdded = (file, re, why, skip = commentLine) =>
  file.added.filter(({ text }) => !skip(text) && re.test(text)).map(({ line }) => ({ line, why }))

/** The 1-based line of a character offset. */
const lineAt = (content, index) => content.slice(0, index).split("\n").length

/** Matches of a multi-line pattern whose first line was added. */
function onAddedSpans(file, re, why, keep = () => true) {
  const added = new Set(file.added.map((a) => a.line))
  const out = []
  for (const m of file.content.matchAll(re)) {
    const line = lineAt(file.content, m.index)
    if (added.has(line) && keep(m)) out.push({ line, why })
  }
  return out
}

const shannon = (s) => {
  const counts = new Map()
  for (const c of s) counts.set(c, (counts.get(c) ?? 0) + 1)
  let h = 0
  for (const n of counts.values()) h -= (n / s.length) * Math.log2(n / s.length)
  return h
}

/** 1-based line numbers inside the blocks whose opening line matches `header` (the callback's body). */
function blockLines(content, header) {
  const lines = content.split("\n")
  const hot = new Set()
  for (let i = 0; i < lines.length; i++) {
    if (!header.test(lines[i]) || !lines[i].includes("{")) continue
    let depth = 0
    for (let j = i; j < lines.length; j++) {
      depth += (lines[j].match(/\{/g) ?? []).length - (lines[j].match(/\}/g) ?? []).length
      if (j > i) hot.add(j + 1)
      if (depth <= 0 && j > i) break
    }
  }
  return hot
}
const ANIMATION = /\b(function\s+(animate|render|tick|loop|frame)\b|(animate|render|tick|loop|frame)\s*=\s*(async\s*)?(\([^)]*\)|\w+)\s*=>|setAnimationLoop\s*\(|useFrame\s*\(|requestAnimationFrame\s*\()/
const GPU_RESOURCE = /\bnew\s+(THREE\.)?(\w*Geometry|\w*Material|\w*Texture|WebGLRenderTarget|WebGLRenderer)\s*\(|\bTextureLoader\s*\(\s*\)\s*\.load\s*\(/
const ASSET = /(^|\/)(assets|public|static|models|textures|hdri|media)\/.*\.(glb|gltf|hdr|exr|ktx2|png|jpe?g)$/i

/** [first, last] 1-based lines of each block whose opening line matches `header`. */
function blocks(content, header) {
  const lines = content.split("\n")
  const out = []
  for (let i = 0; i < lines.length; i++) {
    if (!header.test(lines[i]) || !lines[i].includes("{")) continue
    let depth = 0
    for (let j = i; j < lines.length; j++) {
      depth += (lines[j].match(/\{/g) ?? []).length - (lines[j].match(/\}/g) ?? []).length
      if (depth <= 0 && j > i) {
        out.push([i + 1, j + 1])
        break
      }
    }
  }
  return out
}
// A suppression with a reason after it (`-- why` or a few words) is a decision, not an escape hatch
const UNJUSTIFIED = /@ts-nocheck\b|@ts-ignore\b(?!\s*(?:--|:)?\s*\w[^*]{9,})|eslint-disable(?:-next-line|-line)?\b(?![^\n]*--\s*\S)/
const SENSITIVE_PATH = /(auth|token|session|secur|crypto|passw|otp|csrf|nonce|secret|signup|login|reset|invite|apikey|api-key)/i
const SENSITIVE_LINE = /\b(token|nonce|secret|password|passwd|otp|salt|csrf|session|api_?key|apiKey|invite|reset)\w*/i
const WEAK_ASSERT = /\.(toBeDefined|toBeTruthy)\s*\(\s*\)|\.not\.toThrow\s*\(\s*\)/
const STRONG_ASSERT =
  /\.(toBe|toEqual|toStrictEqual|toMatch|toMatchObject|toMatchSnapshot|toMatchInlineSnapshot|toHaveLength|toContain|toContainEqual|toHaveBeenCalledWith|toHaveBeenCalledTimes|toHaveBeenNthCalledWith|toHaveProperty|toBeGreaterThan|toBeGreaterThanOrEqual|toBeLessThan|toBeLessThanOrEqual|toBeCloseTo|toHaveText|toHaveValue|toHaveURL|toHaveCount|toHaveAttribute|toBeInstanceOf|toThrow|toThrowError)\s*\(\s*[^)\s]|\.(toBeNull|toBeUndefined|toBeFalsy|toBeNaN)\s*\(|\bassert\.(equal|strictEqual|deepEqual|deepStrictEqual|notEqual|notStrictEqual|match|doesNotMatch|throws|rejects)\s*\(|^\s*assert\s+[^\n]*(==|!=|\bin\b|\bis\b)/

// ── Session 1B: helpers for the domain detectors ──
const pipeline = (path) => /(^|\/)(dags|pipelines?|etl|jobs|models)\//.test(path)
const python = (p) => py(p) || /\.ipynb$/.test(p)

/** The call's text from `index` through its closing bracket (strings and regexes skipped); the next 4,000 characters if it never closes. */
function callText(content, index) {
  let depth = 0
  let quote = ""
  for (let i = content.indexOf("(", index); i !== -1 && i < content.length; i++) {
    const c = content[i]
    if (quote) {
      if (c === "\\") i++
      else if (c === quote || (c === "\n" && quote !== "`")) quote = "" // an apostrophe in a comment ends with its line
    } else if (c === '"' || c === "'" || c === "`") quote = c
    else if (c === "/" && /[(,=:!&|?{;\n]\s*$/.test(content.slice(Math.max(0, i - 4), i))) i += (/^\/(?![/*])(\\.|\[(\\.|[^\]\\\n])*\]|[^/\\\n[])+\//.exec(content.slice(i, i + 500))?.[0].length ?? 1) - 1
    else if (c === "(") depth++
    else if (c === ")" && --depth === 0) return content.slice(index, i + 1)
  }
  return content.slice(index, index + 4000)
}

/** Python blocks by indentation: [{ line, body }] for each header line that matches. */
function pyBlocks(content, header) {
  const lines = content.split("\n")
  const indent = (l) => /^\s*/.exec(l)[0].length
  return lines.flatMap((l, i) => {
    if (!header.test(l)) return []
    let j = i + 1
    while (j < lines.length && (!lines[j].trim() || indent(lines[j]) > indent(l))) j++
    return [{ line: i + 1, body: lines.slice(i + 1, j).join("\n") }]
  })
}

/** Added lines inside the blocks `header` opens that match `re`. */
function inBlocks(file, header, re, why) {
  const hot = blockLines(file.content, header)
  return file.added.filter(({ line, text }) => hot.has(line) && !commentLine(text) && re.test(text)).map(({ line }) => ({ line, why }))
}
const FRAME = /\b([uU]pdate|LateUpdate|[fF]ixedUpdate|tick|onFrame)\s*\([^)]*\)/
const SIMULATION = /\b(step|tick|simulate|[fF]ixedUpdate)\s*\([^)]*\)/

/** Opening JSX tags named `names`: { index, end, name, attrs }; `>` inside braces or strings doesn't end one. */
function jsxTags(content, names) {
  const out = []
  for (const m of content.matchAll(new RegExp(`<(${names})(?=[\\s/>])`, "g"))) {
    let depth = 0
    let quote = ""
    for (let i = m.index + m[0].length; i < content.length; i++) {
      const c = content[i]
      if (quote) {
        if (c === quote) quote = ""
      } else if (c === '"' || c === "'" || c === "`") quote = c
      else if (c === "{") depth++
      else if (c === "}") depth--
      else if (c === ">" && depth <= 0) {
        out.push({ index: m.index, end: i + 1, name: m[1], attrs: content.slice(m.index + m[0].length, i) })
        break
      }
    }
  }
  return out
}
/** The tags whose first line was added and that `keep` accepts, as findings. */
function onAddedTags(file, names, why, keep) {
  const added = new Set(file.added.map((a) => a.line))
  return jsxTags(file.content, names)
    .filter((t) => keep(t))
    .map((t) => ({ line: lineAt(file.content, t.index), why }))
    .filter(({ line }) => added.has(line))
}
const NAMED = /\baria-label(ledby)?\s*=|\btitle\s*=|\{\s*\.\.\.|\baria-hidden\b/
const calmMotion = (f) => /prefers-reduced-motion|useReducedMotion|motion-(safe|reduce):/.test(f.content) || f.inProject?.("prefers-reduced-motion")
const ASSERTS = /\b(expect|assert|should|verify|ensure)\w*|\.(should|rejects|resolves)\b|\bthrows\b|\bt\.(is|ok|not|equal|deepEqual|true|false|pass|snapshot|throws)\s*\(|\bfail\s*\(/i
const testConfig = EXT(/(^|\/)(playwright|vitest|jest|cypress)\.config\.[cm]?[jt]s$/)
const manifest = EXT(/(^|\/)AndroidManifest\.xml$/)
const plist = EXT(/\.plist$/)

/** Code with its string literals blanked; what a template or f-string interpolates stays. */
const codeOnly = (text) =>
  text.replace(/(\bf)?(["'`])((?:\\.|(?!\2)[^\\])*)\2/g, (_, f, q, body) => q + (q === "`" ? (body.match(/\$\{[^}]*\}/g) ?? []).join(" ") : f ? (body.match(/\{[^}]*\}/g) ?? []).join(" ") : "") + q)

/** The file with its added lines as code only, for patterns that must not match text in a string. */
const codeLines = (file) => ({ ...file, added: file.added.map(({ line, text }) => ({ line, text: codeOnly(text) })) })

/** SQL statements with comments, string values and dollar-quoted bodies blanked: [{ line, text }]. */
function sqlStatements(content) {
  const blank = (s) => s.replace(/[^\n]/g, " ")
  const plain = content.replace(/--[^\n]*|\/\*[\s\S]*?\*\/|\$(\w*)\$[\s\S]*?\$\1\$|'(?:''|[^'])*'/g, blank)
  let at = 0
  return plain.split(";").flatMap((raw) => {
    const start = at + raw.length - raw.trimStart().length
    at += raw.length + 1
    return raw.trim() ? [{ line: lineAt(plain, start), end: lineAt(plain, at - 1), text: raw.trim() }] : []
  })
}
/** Findings for the SQL statements `keep` accepts, on their first added line. */
const onStatements = (file, why, keep) =>
  sqlStatements(file.content)
    .filter((s) => keep(s.text))
    .flatMap((s) => {
      const hit = file.added.find((a) => a.line >= s.line && a.line <= s.end)
      return hit ? [{ line: hit.line, why }] : []
    })

const REQUEST = String.raw`(?:(?:req|request)\.(?:body|query|params|args|form|GET|POST|query_params|values)\b|(?:\w+\.)*searchParams\.get\()`
/** Added lines where a value straight from the request reaches `call`; quiet when the file checks it (`guard`). */
function onRequestInput(file, call, guard, why) {
  if (guard.test(file.content)) return []
  const names = [...file.content.matchAll(new RegExp(String.raw`(?:^|[;{\s])(\w+)\s*=\s*(?:await\s+)?${REQUEST}`, "gm"))].map((m) => m[1])
  for (const m of file.content.matchAll(/\{([^{}]*)\}\s*=\s*(?:await\s+)?(?:req|request)\.(?:body|query|params|json\(\))/g)) names.push(...m[1].split(",").map((n) => n.trim().split(/\s*[:=]\s*/).at(-1)))
  const value = [REQUEST, ...names.filter((n) => /^\w+$/.test(n)).map((n) => `${n}\\b(?!\\s*[=.(])`)].join("|")
  return onAdded(codeLines(file), new RegExp(`${call}(?:${value})`), why)
}

const dockerfile = EXT(/(^|\/)(Dockerfile|[^/]*\.dockerfile)$/i)
const pipelineFile = EXT(/(^|\/)\.github\/workflows\/[^/]+\.ya?ml$|(^|\/)action\.ya?ml$|\.gitlab-ci\.yml$/)
const indentOf = (l) => /^\s*/.exec(l)[0].length
const MATTERS = /\b(tests?|lint|build|deploy|migrate|typecheck|tsc|pytest|audit|scan)\b/i

// ── HXR-112: infrastructure and credential helpers ──
const terraform = EXT(/\.tf$/)
const trial = (path) => /(^|\/)(dev|development|test|tests|sandbox|preview|examples?)\//.test(path)

/** Every `{…}` and `[…]` of an HCL or JSON text, outermost first: { kind, open, close, header (the text before it on its line), body }. */
function brackets(content) {
  const out = []
  const stack = []
  for (let i = 0; i < content.length; i++) {
    const c = content[i]
    if (c === '"') {
      for (i++; i < content.length && content[i] !== '"' && content[i] !== "\n"; i++) if (content[i] === "\\") i++
    } else if ((c === "#" || (c === "/" && content[i + 1] === "/")) && /(^|\n)\s*$/.test(content.slice(Math.max(0, i - 40), i))) {
      while (i < content.length && content[i] !== "\n") i++
    } else if (c === "{" || c === "[") {
      const b = { kind: c, open: i, close: content.length, header: content.slice(Math.max(content.lastIndexOf("\n", i - 1) + 1, i - 300), i).trim() }
      out.push(b)
      stack.push(b)
    } else if ((c === "}" || c === "]") && stack.length) stack.pop().close = i
  }
  return out.map((b) => ({ ...b, body: content.slice(b.open + 1, b.close) }))
}
/** The added lines `re` matches, each with the brackets around it, innermost first. */
function onAddedInside(file, re) {
  const hits = file.added.filter(({ text }) => !commentLine(text) && re.test(text))
  if (!hits.length) return []
  const all = brackets(file.content)
  const starts = [0]
  for (let i = file.content.indexOf("\n"); i !== -1; i = file.content.indexOf("\n", i + 1)) starts.push(i + 1)
  return hits.map(({ line, text }) => {
    const at = starts[line - 1] + text.search(re)
    return { line, text, around: all.filter((b) => b.open < at && b.close > at).reverse() }
  })
}
/** Terraform blocks of `kind` ("resource", "module", …): { line, end, type, name, body, isAdded (its first line is this work's) }. */
function tfBlocks(file, kind) {
  const added = new Set(file.added.map((a) => a.line))
  return brackets(file.content).flatMap((b) => {
    const m = b.kind === "{" && new RegExp(`^${kind}\\s+"([^"]*)"(?:\\s+"([^"]*)")?$`).exec(b.header)
    if (!m) return []
    const line = lineAt(file.content, b.open)
    return [{ line, end: lineAt(file.content, b.close), type: m[1], name: m[2] ?? m[1], body: b.body, isAdded: added.has(line) }]
  })
}
/** Is this line inside a policy statement that denies? A wildcard there narrows access. */
function denied({ line, around }, content, path) {
  const DENY = /["']?\b[eE]ffect["']?\s*[:=]\s*["']?Deny\b/
  const statement = around.find((b) => b.kind === "{")
  if (!/\.ya?ml$/.test(path) || statement) return Boolean(statement) && DENY.test(statement.body)
  // A YAML statement is a list item: from its dash to the next line that isn't deeper
  const lines = content.split("\n")
  let first = line - 1
  while (first > 0 && !/^\s*-\s/.test(lines[first])) first--
  const dash = indentOf(lines[first])
  let last = first + 1
  while (last < lines.length && (!lines[last].trim() || indentOf(lines[last]) > dash)) last++
  return DENY.test(lines.slice(first, last).join("\n"))
}

const CREDENTIAL = String.raw`(?:password|passwd|secret|api[_-]?key|private[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token)`
const SESSION_COOKIE = /^(?!.*(csrf|xsrf)).*(session|token|(^|[._-])(sid|auth|jwt)([._-]|$))/i

/** Detector id → { files, find(file) }; `file` = { path, content, added: [{ line, text }] }. */
export const DETECTORS = {
  "FE-HEX": {
    files: (p) => (ui(p) || css(p)) && !tokensFile(p),
    find: (f) => onAdded(f, /(?<![\w&/])#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b(?![\w-])/, "a raw colour value; use a design token"),
  },
  "FE-PX": {
    files: (p) => (ui(p) || css(p)) && !tokensFile(p),
    find: (f) =>
      f.added
        .filter(({ text }) => !commentLine(text))
        .flatMap(({ line, text }) =>
          [...text.matchAll(/\b(margin|padding|gap|top|left|right|bottom|inset)[\w-]*\s*:\s*['"]?([^;'"}]*)/gi)].flatMap((m) =>
            [...m[2].matchAll(/(\d+)px/g)].filter((n) => Number(n[1]) > 2 && Number(n[1]) % 4 !== 0).map(() => ({ line, why: "spacing off the 4 px grid" }))
          )
        ),
  },
  "FE-IMG-ALT": {
    files: ui,
    find: (f) => onAddedTags(f, "img", "an image without alt", (t) => !/\balt\s*=|\{\s*\.\.\./.test(t.attrs)),
  },
  "FE-CLICK-DIV": {
    files: ui,
    find: (f) =>
      onAddedTags(
        f,
        "div|span|li|td",
        "a click handler on a non-interactive element without a role and a key handler",
        // A group's click only passes focus on to the control inside it
        (t) => /\bonClick\s*=/.test(t.attrs) && !/\brole\s*=\s*["'](group|presentation|none)["']/.test(t.attrs) && !(/\brole\s*=/.test(t.attrs) && /\bonKey(Down|Up|Press)\s*=/.test(t.attrs))
      ),
  },
  "FE-FETCH-EFFECT": {
    files: (p) => ui(p) || js(p),
    find: (f) => {
      const inEffect = new Set()
      for (const m of f.content.matchAll(/\buseEffect\s*\(/g)) {
        const call = callText(f.content, m.index)
        if (/AbortController|\bsignal\b|\b(cancell?ed|ignore|stale|active|alive|mounted)\b/i.test(call)) continue
        const first = lineAt(f.content, m.index)
        for (let i = 0; i < call.split("\n").length; i++) inEffect.add(first + i)
      }
      return onAdded(f, /\bfetch\s*\(/, "a fetch in an effect that can't be cancelled").filter((h) => inEffect.has(h.line))
    },
  },
  "FE-GLASS-CONTENT": {
    files: css,
    find: (f) => onAddedSpans(f, /([^{}]*)\{[^{}]*backdrop-filter[^{}]*\}/g, "glass behind content; keep it for controls and navigation", (m) => /\b(article|prose|content|post|paragraph|body-text)\b/i.test(m[1])),
  },
  "FE-GLASS-FALLBACK": {
    files: (p) => css(p) || ui(p),
    find: (f) => {
      if (!f.added.some(({ text }) => /backdrop-filter\s*:/.test(text))) return []
      const missing = [
        [/prefers-reduced-transparency/, "prefers-reduced-transparency"],
        [/prefers-contrast/, "prefers-contrast"],
        [/@supports\s+not\s*\(\s*(-webkit-)?backdrop-filter/, "@supports not (backdrop-filter)"],
      ].filter(([re]) => !re.test(f.content))
      if (!missing.length) return []
      const line = f.added.find(({ text }) => /backdrop-filter\s*:/.test(text)).line
      return [{ line, why: `glass without its solid fallbacks: ${missing.map(([, n]) => n).join(", ")}` }]
    },
  },
  "FE-TROPE": {
    files: (p) => ui(p) || /\.(html|md|mdx)$/.test(p),
    find: (f) => [
      ...onAdded(f, /\blorem ipsum\b/i, "placeholder text", () => false),
      ...onAdded(f, />\s*\p{Extended_Pictographic}\s*</u, "an emoji used as an icon", () => false),
    ],
  },
  "FE-FONT-LICENCE": {
    files: EXT(/\.(woff2?|ttf|otf)$/),
    find: (f) => (f.isNew && !f.siblings.some((n) => /^(OFL|LICEN[CS]E|COPYING)/i.test(n)) ? [{ line: 1, why: "a font file without its licence beside it" }] : []),
  },
  // Harness 2.0 W13 (WD-17; THREE_D_AND_CREATIVE.md §2): graphics
  "GX-COLOR": {
    files: js,
    find: (f) =>
      /\boutputColorSpace\b|\boutputEncoding\b/.test(f.content) && /\btoneMapping\s*=/.test(f.content)
        ? []
        : onAdded(f, /\bnew\s+(THREE\.)?WebGL(GPU)?Renderer\s*\(/, "a renderer with no output colour space or tone mapping set; set renderer.outputColorSpace and one renderer.toneMapping"),
  },
  "GX-ALLOC-LOOP": {
    files: js,
    find: (f) => {
      const hot = blockLines(f.content, ANIMATION)
      return f.added
        .filter(({ line, text }) => hot.has(line) && !commentLine(text) && /\bnew\s+(THREE\.\w+|Vector[234]|Matrix[34]|Quaternion|Color|Euler|Box3|Sphere|Ray|Raycaster)\s*\(/.test(text))
        .map(({ line }) => ({ line, why: "an allocation in the animation callback; create it once outside and reuse it" }))
    },
  },
  "GX-NO-DISPOSE": {
    files: js,
    find: (f) => {
      if (/\.dispose\s*\(/.test(f.content)) return []
      const first = f.added.find(({ text }) => !commentLine(text) && GPU_RESOURCE.test(text))
      return first ? [{ line: first.line, why: "GPU resources created with no dispose path; dispose geometries, materials, textures and targets on unmount" }] : []
    },
  },
  "GX-DPR": {
    files: js,
    find: (f) => onAdded(f, /setPixelRatio\s*\((?![^)]*\b(Math\.min|min|clamp)\s*\()[^)]*\bdevicePixelRatio\b/, "the pixel ratio follows devicePixelRatio uncapped; use Math.min(devicePixelRatio, the tier's cap)"),
  },
  "FE-ASSET-LICENCE": {
    files: (p) => ASSET.test(p),
    find: (f) => (f.isNew && !f.assetLicensed(f.path) ? [{ line: 1, why: "a new asset with no entry in scene_direction.json assets (path, licence, source)" }] : []),
  },
  "BE-SQL-INTERP": {
    files: (p) => js(p) || py(p),
    find: (f) => [
      // A tagged template (sql`…`, db`…`) sends its values as parameters; a rate-limit key or a sentence isn't SQL
      ...(tests(f.path) ? [] : onAddedSpans(f, /([\w.>]*)`\s*(?:SELECT\b[^`]*\bFROM|INSERT\s+INTO|UPDATE\s+\S+\s+SET|DELETE\s+FROM)\b[^`]*\$\{[^`]*`/gi, "SQL built by string interpolation; use parameters", (m) => !m[1] || /raw|unsafe/i.test(m[1]))),
      ...onAdded(f, /\bf["'][^"']*\b(SELECT|INSERT|UPDATE|DELETE)\b[^"']*\{/i, "SQL built with an f-string; use parameters"),
      ...onAdded(f, /["'][^"']*\b(SELECT|INSERT|UPDATE|DELETE)\b[^"']*["']\s*\+\s*\w/i, "SQL built by concatenation; use parameters"),
    ],
  },
  "BE-EMPTY-CATCH": {
    files: (p) => js(p) || py(p) || /\.(java|kt|cs)$/.test(p),
    find: (f) => {
      const out = onAdded(f, /\bcatch\s*(\([^)]*\))?\s*\{\s*\}/, "an empty catch: the error disappears")
      const lines = f.content.split("\n")
      for (const { line, text } of f.added)
        if (/^\s*except\b[^:]*:\s*(pass)?\s*$/.test(text) && (/:\s*pass\s*$/.test(text) || /^\s*pass\s*$/.test(lines[line] ?? ""))) out.push({ line, why: "an except that only passes: the error disappears" })
      return out
    },
  },
  "BE-NO-TIMEOUT": {
    files: (p) => (js(p) || py(p)) && !tests(p),
    find: (f) =>
      py(f.path)
        ? onAddedSpans(f, /\brequests\.(get|post|put|patch|delete|request)\s*\(/g, "an outbound call without a timeout; requests waits for ever by default", (m) => !/\btimeout\s*=|\*\*/.test(callText(f.content, m.index)))
        : /AbortSignal\.timeout|signal\s*:|timeout\s*:/.test(f.content)
          ? []
          : // The page's own server isn't an outbound call
            onAdded({ ...f, added: f.added.filter(({ text }) => !/\bfetch\s*\(\s*["'`]\//.test(text)).map(({ line, text }) => ({ line, text: codeOnly(text) })) }, /\b(fetch|axios\.(get|post|put|patch|delete))\s*\(/, "an outbound call without a timeout or signal"),
  },
  "BE-LOG-SECRET": {
    files: (p) => js(p) || py(p),
    find: (f) =>
      onAdded(
        // Words inside a string are a message; only a value that is printed counts
        codeLines({ ...f, added: f.added.filter(({ text }) => !/\b(mask|redact|sanitize|obfuscate)\w*\s*\(/i.test(text)) }),
        // Not a check that it exists, its length, or a key whose value is written out
        new RegExp(String.raw`\b(console\.(log|info|warn|error|debug)|log(ger)?\.(info|warn|error|debug)|print)\s*\([^)]*(?<!(!|\b(Boolean|bool|len)\(|\btypeof\s)[\w.$]*)\b${CREDENTIAL}\b(?!\.length|\s*\?(?!\.)|\s*:\s*(["'${"`"}]|\w+\s*\?|!)|\s*[!=]==?|\s+is\b)`, "i"),
        "a log line that may print a secret",
      ),
  },
  "FS-DTO-DUP": {
    files: EXT(/\.tsx?$/),
    find: (f) => {
      const mine = new Set([...f.content.matchAll(/export\s+(?:interface|type)\s+(\w+)/g)].map((m) => m[1]))
      const dup = [...mine].filter((name) => f.others.some((o) => o.path !== f.path && new RegExp(`export\\s+(?:interface|type)\\s+${name}\\b`).test(o.content)))
      return dup.flatMap((name) => onAdded(f, new RegExp(`export\\s+(?:interface|type)\\s+${name}\\b`), `${name} is declared in two files; generate one from the contract`))
    },
  },
  "MB-SYNC-IO": {
    files: (p) => mobile(p) || (js(p) && reactNative(p)),
    find: (f) =>
      mobile(f.path)
        ? /Dispatchers\.IO|CoroutineWorker|@WorkerThread|Executors?\.|Task\.detached|DispatchQueue\.global|\bcompute\(|Isolate\./.test(f.content)
          ? []
          : onAdded(f, /^(?!.*\bawait\b).*(\b(Data|String)\(contentsOf:|readAsStringSync\(|readAsBytesSync\(|\.execute\(\)\s*;?\s*$)/, "synchronous I/O that can block the main thread")
        : // React Native: the JS thread is the UI's; sync file, SQLite and storage calls freeze it
          rnFile(f)
          ? onAdded(f, /\b(readFileSync|writeFileSync|execSync|runSync|getAllSync|getFirstSync|prepareSync|getItemSync|setItemSync)\s*\(|\blocalStorage\.(getItem|setItem)\s*\(/, "synchronous storage or file I/O on the JS thread; use the async API")
          : [],
  },
  "MB-HARDCODE-DIM": {
    files: mobile,
    find: (f) => onAdded(f, /\b(width|height)\s*[:=(]\s*(320|360|375|390|393|412|414|428|430|768|812|844|852|896|926|932|1024)\b/, "a hard-coded screen dimension"),
  },
  "GM-ALLOC-TICK": {
    files: (p) => js(p) || /\.(cs|cpp|cc|rs)$/.test(p),
    find: (f) => {
      const lines = f.content.split("\n")
      const hot = new Set()
      for (let i = 0; i < lines.length; i++) {
        // C# opens the body on the next line
        if (!/\b([uU]pdate|LateUpdate|tick|[fF]ixedUpdate|onFrame|step)\s*\([^)]*\)\s*(:\s*[\w<>[\]]+\s*)?(\{|$)/.test(lines[i]) || !(/\{\s*$/.test(lines[i]) || (!js(f.path) && /^\s*\{\s*$/.test(lines[i + 1] ?? "")))) continue
        let depth = 0
        for (let j = i; j < lines.length; j++) {
          depth += (lines[j].match(/\{/g) ?? []).length - (lines[j].match(/\}/g) ?? []).length
          if (j > i) hot.add(j + 1)
          if (depth <= 0 && j > i && lines[j].includes("}")) break
        }
      }
      // In C# only classes and arrays cost garbage; Vector3, Color and the like are values
      const alloc = /\.cs$/.test(f.path) ? /\bnew\s+(List|Dictionary|HashSet|Queue|Stack|StringBuilder|GameObject|\w+\s*\[)|\.To(List|Array)\s*\(/ : /\bnew\s+(?!Error\b|\w+Error\b)[A-Z]\w*\s*\(|=\s*\[\s*\]|=\s*\{\s*\}/
      return f.added.filter(({ line, text }) => hot.has(line) && !commentLine(text) && alloc.test(text)).map(({ line }) => ({ line, why: "an allocation in the per-frame loop; pool it" }))
    },
  },
  "GM-DT-MISSING": {
    files: (p) => js(p) || /\.(cs|gd|cpp|rs)$/.test(p),
    // A fixed-step simulation moves by whole steps, so its velocities already are per step
    find: (f) => (/\bFIXED_\w+|\baccumulator\b|\bfixedDelta\w*|\bTICK_RATE\b|_physics_process/i.test(f.content) ? [] : onAdded(f, /^(?!.*\b(dt|delta|deltaTime|elapsed|frameTime|step)\b).*\.(x|y|z)\s*[+-]=\s*[^;\n]*\b(speed|velocity|vel|v[xyz])\b/i, "movement without the timestep")),
  },
  "OPS-LATEST": {
    files: (p) => /(^|\/)(Dockerfile|[^/]*\.dockerfile)$/i.test(p) || /\.ya?ml$/.test(p),
    find: (f) => {
      // Of the YAML files, only Compose and Kubernetes name images to run
      if (/\.ya?ml$/.test(f.path) && !/(^|\/)(docker-)?compose[^/]*\.ya?ml$/.test(f.path) && !/^kind:\s*\w/m.test(f.content)) return []
      const stages = new Set([...f.content.matchAll(/^\s*FROM\s+\S+\s+AS\s+(\S+)/gim)].map((m) => m[1].toLowerCase()))
      return f.added.flatMap(({ line, text }) => {
        const from = /^\s*FROM\s+(?:--\S+\s+)*(\S+)/i.exec(text)?.[1]
        const image = from ?? /^\s*(?:-\s*)?image:\s*["']?([^"'\s]+)/.exec(text)?.[1]
        if (!image || image === "scratch" || stages.has(image.toLowerCase()) || /^\$|\{\{/.test(image)) return []
        if (image.includes("@sha256:")) return []
        const tag = /:([^/]+)$/.exec(image)?.[1]
        return !tag || tag === "latest" ? [{ line, why: `${image} isn't pinned to a version` }] : []
      })
    },
  },
  "OPS-SECRET-ENV": {
    files: (p) => /(^|\/)(Dockerfile|[^/]*\.dockerfile)$/i.test(p) || /(^|\/)\.github\/workflows\/|\.gitlab-ci\.yml$|(^|\/)render\.yaml$|docker-compose[^/]*\.ya?ml$/.test(p),
    find: (f) => [
      ...onAdded(f, /^\s*(ENV|ARG)\s+\w*(SECRET|TOKEN|PASSWORD|PASSWD|API_?KEY|PRIVATE_?KEY)\w*[= ]\s*\S+/i, "a secret given a value in the image"),
      ...onAdded(f, /\b\w*(secret|token|password|api_?key)\w*\s*:\s*["']?(?!\$\{\{)[A-Za-z0-9_\-/+=]{12,}["']?\s*$/i, "a secret written in a CI or deploy file"),
    ],
  },
  "OPS-MIGRATE-LOCK": {
    files: sql,
    find: (f) => {
      const lines = f.content.split("\n")
      // A table this file creates is empty: nothing to lock
      const fresh = (line, re) => {
        const table = re.exec(lines.slice(line - 1, line + 3).join(" "))?.[1]?.replace(/"/g, "")
        return Boolean(table) && new RegExp(`create\\s+table\\s+(if\\s+not\\s+exists\\s+)?${table.replace(/[^\w]/g, "\\$&")}(?![\\w.])`, "i").test(f.content.replace(/"/g, ""))
      }
      const altered = /\balter\s+table\s+(?:only\s+)?(?:if\s+exists\s+)?([\w."]+)/i
      return [
        ...onAdded(f, /\badd\s+column\b(?![^;]*\bdefault\b)[^;]*\bnot\s+null\b/i, "a NOT NULL column without a default locks and fails on a filled table"),
        ...onAdded(f, /\bcreate\s+(unique\s+)?index\b(?!\s+concurrently)/i, "an index built without CONCURRENTLY locks writes").filter((h) => !fresh(h.line, /\bon\s+(?:only\s+)?([\w."]+)/i)),
        ...onAdded(f, /\badd\s+constraint\b(?=.*\b(foreign\s+key|check)\b)(?!.*\bnot\s+valid\b)/i, "a constraint added without NOT VALID locks the table while it checks every row; add it NOT VALID, then validate").filter((h) => !fresh(h.line, altered)),
      ]
    },
  },
  "CL-IAM-STAR": {
    files: iac,
    find: (f) =>
      onAddedInside(f, /["']?(Action|Resource|actions|resources)["']?\s*[:=]\s*(\[\s*)?["']\*["']/)
        .filter((hit) => !denied(hit, f.content, f.path))
        .map(({ line }) => ({ line, why: "a wildcard permission" })),
  },
  "CL-PUBLIC": {
    files: iac,
    find: (f) => {
      const out = onAdded(f, /\bpublicly_accessible\s*=\s*true\b|\bacl\s*=\s*["']public-read(-write)?["']|\bblock_public_(acls|policy)\s*=\s*false\b/, "a publicly reachable data store")
      for (const { line, around } of onAddedInside(f, /0\.0\.0\.0\/0/)) {
        const rule = around.find((b) => b.kind === "{")
        // The nearest block that says which way the rule goes; an open way out isn't an open door
        const way = /\btype\s*=\s*"(ingress|egress)"/.exec(rule?.body ?? "")?.[1] ?? around.map((b) => /(?:^|[^a-z])(ingress|egress)(?:[^a-z]|$)/.exec(b.header)?.[1]).find(Boolean)
        const ports = [...(rule?.body ?? "").matchAll(/\b(?:from_port|to_port|port)\s*=\s*(\d+)/g)].map((m) => Number(m[1]))
        if (way === "ingress" && ports.some((p) => p !== 80 && p !== 443)) out.push({ line, why: "ingress from anywhere on a non-web port" })
      }
      return out
    },
  },
  "SY-UNSAFE-NOCOMMENT": {
    files: EXT(/\.rs$/),
    find: (f) => {
      const lines = f.content.split("\n")
      // The comment block right above, however long, or the line itself
      const safety = (line) => {
        let i = line - 2
        while (i >= 0 && /^\s*(\/\/|#\[|\*|\/\*)/.test(lines[i])) i--
        return lines.slice(Math.min(i + 1, Math.max(0, line - 4)), line).some((l) => /SAFETY:/i.test(l))
      }
      return f.added.filter(({ line, text }) => /\bunsafe\s*(\{|impl\b)/.test(text) && !safety(line)).map(({ line }) => ({ line, why: "an unsafe block without a SAFETY: comment" }))
    },
  },
  "SY-SPIN": {
    files: EXT(/\.(rs|c|cc|cpp|h|hpp|go|java|m?[jt]s)$/),
    find: (f) => onAdded(f, /^(?!\s*\}\s*while\b|.*\bawait\b).*\bwhile\s*\(.*\)\s*(\{\s*\}|;)\s*$|\bloop\s*\{\s*\}|\bfor\s*\(\s*;\s*;\s*\)\s*\{\s*\}/, "a busy wait without backoff"),
  },
  "DT-INSERT-NOKEY": {
    files: (p) => /(^|\/)(dags|pipelines?|etl|jobs|models)\//.test(p) && (sql(p) || py(p)),
    find: (f) => onAddedSpans(f, /\binsert\s+into\b[^;]*;?/gi, "an insert a retry would repeat; upsert or merge on a key", (m) => !/\bon\s+conflict\b|\bon\s+duplicate\s+key\b|\bmerge\b|\bnot\s+exists\b/i.test(m[0]) && !/\b(delete\s+from|truncate)\b/i.test(f.content.slice(0, m.index))),
  },
  "ML-FIT-TEST": {
    files: (p) => py(p) || /\.ipynb$/.test(p),
    find: (f) => onAdded(f, /\.(fit|fit_transform|partial_fit)\s*\([^)]*\b(X_test|x_test|test_x|test_X|test_data|test_df|test_set|y_test)\b/, "fitting on the test split"),
  },
  "ML-SEED": {
    files: (p) => /(^|\/)(train|training|eval|evaluate)[^/]*\.py$/.test(p),
    find: (f) => (f.isNew && !/random_state|manual_seed|set_seed|np\.random\.seed|random\.seed|seed\s*=/.test(f.content) ? [{ line: 1, why: "a training or evaluation entry point without a fixed seed" }] : []),
  },
  "SEC-BODY-ID": {
    files: (p) => js(p) || py(p),
    find: (f) => onAdded(f, /\b(req\.body|req\.query|req\.params|request\.json\(\)|request\.args|request\.form|searchParams\.get\(|body)\W{1,3}["']?(user_?id|tenant_?id|userId|tenantId|org_?id|orgId|owner_?id|ownerId)\b/, "an owner or tenant id taken from the request; take it from the verified session"),
  },
  "SEC-XSS": {
    files: (p) => js(p) || ui(p),
    find: (f) =>
      f.added
        // JSON-LD and a script kept in a constant carry nothing a person typed
        .filter(({ text }) => !commentLine(text) && !/__html\s*:\s*(JSON\.stringify\s*\(|[A-Z][A-Z0-9_]+\s*\})/.test(text) && /\bdangerouslySetInnerHTML\b|\.(innerHTML|outerHTML)\s*\+?=(?!=)|\binsertAdjacentHTML\s*\(|\bdocument\.write(ln)?\s*\(/.test(text) && !/\b(DOMPurify\.sanitize|sanitize\w*)\s*\(/.test(text))
        .map(({ line }) => ({ line, why: "HTML written from a string; render text, or sanitize it on this line" })),
  },
  "SEC-WEAK-RAND": {
    files: (p) => js(p) || py(p),
    find: (f) => {
      const hot = SENSITIVE_PATH.test(f.path)
      return f.added
        .filter(({ text }) => !commentLine(text) && /\bMath\.random\s*\(|(?<![\w.])random\.(random|randint|choice|choices|getrandbits|randrange)\s*\(/.test(text) && (hot || SENSITIVE_LINE.test(text)))
        .map(({ line }) => ({ line, why: "a guessable random value where security depends on it; use crypto.randomUUID, crypto.getRandomValues or secrets" }))
    },
  },
  "TS-SUPPRESS": {
    files: (p) => js(p) && !/\.d\.ts$/.test(p),
    find: (f) => [
      ...f.added.filter(({ text }) => UNJUSTIFIED.test(text)).map(({ line }) => ({ line, why: "a type or lint check switched off without a reason; fix the cause, or say why after --" })),
      ...(tests(f.path) ? [] : onAdded(f, /\bas\s+any\b|<any>\s*\w/, "an escape to any; type it, or narrow from unknown")),
    ],
  },
  "QA-WEAK-ASSERT": {
    files: (p) => tests(p) && js(p),
    find: (f) => {
      const added = new Set(f.added.map((a) => a.line))
      const lines = f.content.split("\n")
      return blocks(f.content, /\b(it|test)(\.\w+)?\s*\(/).flatMap(([a, b]) => {
        const body = lines.slice(a - 1, b)
        const weak = body.findIndex((l) => WEAK_ASSERT.test(l))
        if (weak === -1 || body.some((l) => STRONG_ASSERT.test(l)) || !added.has(a + weak)) return []
        return [{ line: a + weak, why: "this test only checks that something exists or doesn't throw; assert the value" }]
      })
    },
  },
  "SEC-EVAL": {
    files: (p) => js(p) || py(p),
    find: (f) => [
      // exec( is Python's; in JavaScript it is child_process's, or any function of that name
      ...onAdded(f, py(f.path) ? /(?<![\w.])(eval|exec)\s*\(/ : /child_process/.test(f.content) && !tests(f.path) ? /(?<![\w.])(eval|(?<!(function|async)\s+)exec(Sync)?)\s*\(|\bnew\s+Function\s*\(/ : /(?<![\w.])eval\s*\(|\bnew\s+Function\s*\(/, "code built from strings at run time"),
      ...onAdded(f, /(?<![\w.])((child_process|cp)\.)?(exec|execSync)\s*\(\s*`[^`]*\$\{|\bos\.system\s*\(\s*f["']|\bsubprocess\.\w+\([^)]*shell\s*=\s*True/, "a shell command built from input"),
    ],
  },
  "QA-ONLY": {
    files: tests,
    find: (f) => onAdded(codeLines(f), /\b(it|test|describe|context)\.only\s*\(|\bf(it|describe)\s*\(/, "a focused test that silences the rest"),
  },
  "QA-SKIP": {
    files: tests,
    // Playwright's test.skip(condition, reason) and pytest's skipif say when and why
    find: (f) => onAdded(codeLines(f), /\b(it|test|describe)\.skip\s*\(\s*(["'`)]|$)|\bx(it|describe)\s*\(|@pytest\.mark\.skip\b|\bt\.Skip\(/, "a newly skipped test"),
  },
  "SD-SLEEP": {
    files: tests,
    find: (f) => {
      const lines = f.content.split("\n")
      // The pause between two looks at a condition is the fix, not the defect
      const polls = (line) => /\b(while|for)\b|\b(until|poll|retry|attempt|deadline)\w*/i.test(lines.slice(Math.max(0, line - 5), line).join("\n"))
      return onAdded(f, /\bwaitForTimeout\s*\(|\bcy\.wait\s*\(\s*\d|\b(time|asyncio)\.(sleep|Sleep)\s*\((?!\s*0\s*\))|\bThread\.sleep\s*\(|\bthread::sleep\s*\(|\bawait\s+sleep\s*\(|new\s+Promise\s*\(\s*\(?\s*\w+\s*\)?\s*=>\s*setTimeout\s*\(/, "a fixed sleep in a test; wait for a condition").filter((h) => !polls(h.line))
    },
  },
  "SD-XPATH": {
    files: tests,
    find: (f) => onAdded(f, /xpath=|["']\/\/\w+\[|:nth-child\(|["']\/html\/body/, "a brittle selector; use role, label or test id"),
  },
  "DB-NO-RLS": {
    files: sql,
    find: (f) =>
      onAddedSpans(f, /\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?([\w."]+)/gi, "a table without row-level security in the same migration", (m) => {
        const name = m[1].replace(/"/g, "")
        if (!f.tenantTables(name)) return false
        const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
        return !new RegExp(`alter\\s+table\\s+(only\\s+)?"?${esc.replace(/\\\./g, '"?\\."?')}"?\\s+enable\\s+row\\s+level\\s+security`, "i").test(f.content)
      }),
  },
  "DB-FK-NOINDEX": {
    files: sql,
    find: (f) =>
      f.added.flatMap(({ line, text }) => {
        const col = /^\s*"?(\w+)"?\s+[\w ()]+\breferences\b/i.exec(text)?.[1]
        // A primary key or a unique column has its index already, as does the first column of a composite one
        if (!col || /\b(primary\s+key|unique)\b/i.test(text) || new RegExp(`\\b(primary\\s+key|unique)\\s*\\(\\s*"?${col}"?\\s*[,)]`, "i").test(f.content)) return []
        return new RegExp(`create\\s+(unique\\s+)?index[^;]*\\(\\s*"?${col}"?`, "i").test(f.content) ? [] : [{ line, why: `the foreign key ${col} has no index` }]
      }),
  },
  "DB-DROP": {
    files: sql,
    find: (f) => {
      // Undoing is what a down migration is for
      if (/(^|\/)(rollback|down)s?\/|\bdown\.sql$/i.test(f.path)) return []
      const down = f.content.split("\n").findIndex((l) => /^\s*--\s*(\+goose\s+down|migrate:down|down\b)/i.test(l)) + 1
      return onAdded(f, /\bdrop\s+(table|column)\b|\balter\s+column\s+\w+\s+(set\s+data\s+)?type\b/i, "a destructive change; plan it in two releases").filter((h) => !down || h.line < down)
    },
  },
  // ── Session 1B: data ──
  "DT-APPEND": {
    files: (p) => pipeline(p) && py(p),
    find: (f) =>
      /\b(delete\s+from|truncate|merge\s+into)\b|replaceWhere|partitionOverwriteMode|on\s+conflict/i.test(f.content)
        ? []
        : onAdded(f, /if_exists\s*=\s*["']append["']|\.mode\(\s*["']append["']\s*\)|\.to_csv\([^)]*\bmode\s*=\s*["']a["']/, "an append a retry would repeat; replace the run's partition or merge on a key"),
  },
  "DT-INCR-NOKEY": {
    files: sql,
    find: (f) => (/\bunique_key\b|\bincremental_strategy\b/.test(f.content) ? [] : onAdded(f, /materialized\s*=\s*["']incremental["']/, "an incremental model with no unique_key; late or repeated rows become duplicates")),
  },
  "DT-DROP-BAD": {
    files: py,
    find: (f) => [
      ...onAdded(f, /on_bad_lines\s*=\s*["']skip["']|error_bad_lines\s*=\s*False|DROPMALFORMED/, "bad rows are dropped without a count; quarantine and count them"),
      ...(/\b(isna|isnull|notna|notnull|dropna)\s*\(/.test(f.content) ? [] : onAdded(f, /errors\s*=\s*["']coerce["']/, "values that don't parse become nulls nobody counts; check how many")),
    ],
  },
  "DT-WALLCLOCK": {
    files: (p) => pipeline(p) && (py(p) || sql(p)),
    find: (f) =>
      py(f.path)
        ? onAdded(f, /\b(run_date|ds|partition(_date|_key)?|process(ing)?_date|start_date|end_date|since|cutoff|yesterday)\s*=\s*(datetime\.(now|utcnow|today)|date\.today|pendulum\.now)\(/, "a run date read from the clock; a backfill or retry handles the wrong day, so take the scheduled interval")
        : onAdded(f, /\b(where|and|on)\b.*[<>=]\s*(current_date|current_timestamp|now\(\)|getdate\(\))/i, "a model filtered by the clock; a backfill gives another answer, so filter by the run's date"),
  },
  "DT-INFER-SCHEMA": {
    files: py,
    find: (f) => onAdded(f, /inferSchema["']?\s*[,=]\s*["']?true|\bautodetect\s*=\s*True\b/i, "a schema guessed from the data; declare it, so a changed source fails instead of drifting"),
  },
  "DT-COLLECT": {
    files: py,
    find: (f) => (/\bpyspark\b/.test(f.content) ? onAdded(f, /^(?!.*\.(limit|agg|count|first|head|take)\().*(\.collect\(\)(?!\s*\[)|\.toPandas\(\))/, "the whole dataset is pulled onto the driver; aggregate or limit it first") : []),
  },
  // ── ml ──
  "ML-TUNE-TEST": {
    files: python,
    find: (f) => onAdded(f, /\b(eval_set|validation_data|eval_dataset|valid_sets|val_dataloaders)\s*=\s*[^=]*?\b([Xx]_test|test_(data|ds|df|set|dataset|loader)|dtest)\b/, "the test split steers training or early stopping; use a validation split and keep test for one final score"),
  },
  "ML-LEAK-SPLIT": {
    files: python,
    find: (f) => {
      const split = f.content.split("\n").findIndex((l) => /\btrain_test_split\s*\(/.test(l)) + 1
      return onAdded(f, /\b(\w*([sS]caler|[iI]mputer|[vV]ectori[sz]er|[sS]elector|pca|PCA|smote|SMOTE|tfidf)\w*|OneHotEncoder|TargetEncoder)(\([^)]*\))?\.(fit|fit_transform|fit_resample)\((?!\s*\w*(train|y\b))/, "a transform fitted before the split; the test rows leak into training, so split first").filter((h) => h.line < split)
    },
  },
  "ML-SPLIT-SEED": {
    files: python,
    find: (f) =>
      /np\.random\.seed|set_seed|seed_everything|manual_seed/.test(f.content)
        ? []
        : onAddedSpans(f, /\b(train_test_split|(?:Stratified|Group)?(?:Shuffle)?(?:KFold|Split)|random_split)\s*\(/g, "a random split with no seed; the score can't be reproduced", (m) => {
            const call = callText(f.content, m.index)
            if (/random_state|generator\s*=|shuffle\s*=\s*False/.test(call)) return false
            return !/KFold$/.test(m[1]) || /shuffle\s*=\s*True/.test(call)
          }),
  },
  "ML-EVAL-MODE": {
    files: python,
    find: (f) => {
      if (!/\bimport torch\b|\bfrom torch\b/.test(f.content) || /\.eval\(\)|\.train\(False\)/.test(f.content)) return []
      const added = new Set(f.added.map((a) => a.line))
      return pyBlocks(f.content, /^\s*def\s+(evaluate|validate|test|predict|infer)\w*\s*\(/)
        .filter(({ line, body }) => added.has(line) && /\b(self\.)?(model|net)\s*\(/.test(body))
        .map(({ line }) => ({ line, why: "evaluation without model.eval(); dropout and batch norm still behave as in training" }))
    },
  },
  // ── graphics ──
  "GX-PROJECTION": {
    files: js,
    find: (f) => (/updateProjectionMatrix\s*\(/.test(f.content) ? [] : onAdded(f, /\bcamera\.(aspect|fov|near|far|zoom)\s*=(?!=)/, "a camera change with no updateProjectionMatrix(); it has no effect")),
  },
  "GX-FRAME-STEP": {
    files: js,
    find: (f) => inBlocks(f, ANIMATION, /\.(rotation|position)\.[xyz]\s*[+-]=\s*[\d.]+\s*;?\s*$/, "motion by a fixed step per frame; it runs twice as fast at 120 Hz, so scale it by the elapsed time"),
  },
  "GX-READBACK": {
    files: js,
    find: (f) => inBlocks(f, ANIMATION, /\b(readRenderTargetPixels|readPixels|getImageData|toDataURL)\s*\(/, "a GPU read-back every frame; it stalls the pipeline, so do it on demand"),
  },
  // ── game ──
  "GM-NONDETERMINISM": {
    files: (p) => js(p) || /\.cs$/.test(p),
    find: (f) => inBlocks(f, SIMULATION, /\bMath\.random\s*\(|\bDate\.now\s*\(|\bperformance\.now\s*\(|(?<![\w.])Random\.(Range|value)\b/, "chance or the clock inside the simulation step; use a seeded generator and the step's own time, so replays match"),
  },
  "GM-CATCHUP": {
    files: (p) => js(p) || /\.(cs|cpp|cc|rs)$/.test(p),
    find: (f) => {
      const acc = /\bwhile\s*\(?\s*(\w*acc\w*)\s*>=?/i.exec(f.content)?.[1]
      if (!acc || /Math\.min\s*\(|Mathf\.Min\s*\(|std::min|\.min\(|clamp|max_?(steps|frame|catch)/i.test(f.content)) return []
      return onAdded(f, new RegExp(`\\b${acc}\\s*\\+=`), "a fixed-step loop with no cap on catch-up; one long frame makes every next one longer, so clamp the added time")
    },
  },
  "GM-LOOKUP-TICK": {
    files: (p) => js(p) || /\.cs$/.test(p),
    find: (f) => inBlocks(f, FRAME, /\b(GameObject\.Find\w*|FindObjects?OfType|GetComponent\w*)\s*[<(]|\bdocument\.(querySelector\w*|getElement\w+)\s*\(|\.getObjectByName\s*\(/, "a lookup every frame; find it once and keep the reference"),
  },
  // ── systems ──
  "SY-UNWRAP": {
    files: (p) => /\.rs$/.test(p) && !tests(p) && !/(^|\/)(examples|benches)\/|(^|\/)build\.rs$/.test(p),
    find: (f) => {
      const inTests = blockLines(f.content, /^\s*(pub\s+)?mod\s+tests?\b/)
      return onAdded(f, /\b(fs::|File::|TcpStream|TcpListener|UdpSocket|serde_json::|toml::|env::var|str::from_utf8)[^;]*\.unwrap\(\)|\.parse(::<[^>]+>)?\(\)\s*\.unwrap\(\)/, "an unwrap on input or I/O; one bad file or value stops the program, so return the error").filter((h) => !inTests.has(h.line))
    },
  },
  "SY-C-BOUNDS": {
    files: EXT(/\.(c|cc|cpp|cxx|h|hpp)$/),
    find: (f) => onAdded(f, /(?<![\w.>:])(strcpy|strcat|sprintf|vsprintf|gets)\s*\(|\bf?scanf\s*\([^)]*%s/, "a write with no bound on its length; use the sized form (snprintf, a width in scanf)"),
  },
  "SY-ALLOC": {
    files: EXT(/\.(c|h)$/),
    find: (f) => {
      const lines = f.content.split("\n")
      return f.added.flatMap(({ line, text }) => {
        if (commentLine(text)) return []
        if (/\b(\w+)\s*=\s*(\([^)]*\)\s*)?realloc\s*\(\s*\1\b/.test(text)) return [{ line, why: "realloc into its own pointer; when it fails the old block leaks and the pointer is null" }]
        const name = /\b(\w+)\s*=\s*(?:\([^)]*\)\s*)?(?:malloc|calloc|realloc)\s*\(/.exec(text)?.[1]
        if (!name || new RegExp(`(!\\s*|\\b)${name}\\s*(\\)|==|!=|\\|\\||&&)`).test(lines.slice(line, line + 5).join("\n"))) return []
        return [{ line, why: "an allocation used without checking it succeeded" }]
      })
    },
  },
  "SY-IGNORE-ERR": {
    files: (p) => /\.(go|rs)$/.test(p) && !tests(p) && !/_test\.go$/.test(p),
    find: (f) =>
      f.path.endsWith(".go")
        ? onAdded(f, /^\s*\w+,\s*_\s*:?=\s*(os|io|ioutil|json|http|sql|db|strconv|net|bufio|exec)\./, "an error thrown away; check it before using the value")
        : onAdded(f, /^\s*let\s+_\s*=\s*[^;]*\.(write_all|write|flush|sync_all|sync_data)\s*\(/, "a failed write is ignored; return or report the error"),
  },
  "SY-DETACH": {
    files: EXT(/\.(go|cc|cpp|cxx|hpp)$/),
    find: (f) => {
      if (!f.path.endsWith(".go")) return /\bstd::thread\b/.test(f.content) ? onAdded(f, /^\s*\w+(\.|->)detach\s*\(\s*\)\s*;/, "a detached thread nothing can stop or wait for; join it, or give it a stop token") : []
      const added = new Set(f.added.map((a) => a.line))
      const lines = f.content.split("\n")
      return blocks(f.content, /\bgo\s+func\b/)
        .filter(([a, b]) => added.has(a) && /\bfor\s*\{/.test(lines.slice(a, b).join("\n")) && !/Done\(\)|<-|\breturn\b|\bbreak\b/.test(lines.slice(a, b).join("\n")))
        .map(([line]) => ({ line, why: "a goroutine that never ends; watch ctx.Done() so it stops with its owner" }))
    },
  },
  "SY-LOCK-AWAIT": {
    files: EXT(/\.rs$/),
    find: (f) => {
      if (!/\bstd::sync::(\{[^}]*)?\b(Mutex|RwLock)\b/.test(f.content)) return []
      const lines = f.content.split("\n")
      return f.added.flatMap(({ line, text }) => {
        const guard = /^\s*let\s+(?:mut\s+)?(\w+)\s*=\s*[^;]*\.(?:lock|read|write)\(\)\s*\.(?:unwrap|expect)\(/.exec(text)?.[1]
        let depth = 0
        for (let i = line; guard && i < lines.length; i++) {
          depth += (lines[i].match(/\{/g) ?? []).length - (lines[i].match(/\}/g) ?? []).length
          if (depth < 0 || new RegExp(`\\bdrop\\(\\s*${guard}\\s*\\)`).test(lines[i])) break
          if (/\.await\b/.test(lines[i])) return [{ line, why: "a std lock held across an await; another task on this thread can deadlock, so drop it first" }]
        }
        return []
      })
    },
  },
  // ── mobile ──
  "MB-CLEARTEXT": {
    files: (p) => (manifest(p) || plist(p) || mobile(p) || (js(p) && reactNative(p))) && !/(^|\/)debug\//.test(p) && !tests(p),
    find: (f) => [
      ...(manifest(f.path) ? onAdded(f, /usesCleartextTraffic\s*=\s*"true"/, "plain HTTP allowed for the whole app") : []),
      ...(plist(f.path) ? onAddedSpans(f, /<key>NSAllowsArbitraryLoads<\/key>\s*<true\s*\/>/g, "plain HTTP allowed for the whole app") : []),
      ...(manifest(f.path) || plist(f.path) || (js(f.path) && !rnFile(f)) ? [] : onAdded(f, /["']http:\/\/(?!localhost|127\.|10\.|192\.168\.|172\.|schemas\.|www\.w3\.org|[\w.-]*\.local\b)[\w-]+\./, "a plain HTTP address; use HTTPS")),
    ],
  },
  "MB-PERMISSION": {
    files: (p) => manifest(p) || plist(p),
    find: (f) =>
      manifest(f.path)
        ? onAdded(f, /android\.permission\.(ACCESS_BACKGROUND_LOCATION|MANAGE_EXTERNAL_STORAGE|QUERY_ALL_PACKAGES|REQUEST_INSTALL_PACKAGES|READ_SMS|READ_CALL_LOG)\b/, "a restricted permission; the store asks for a declaration and often refuses it, so use a narrower one")
        : onAddedSpans(f, /<key>NS\w+UsageDescription<\/key>\s*<string>\s*<\/string>/g, "a permission with no reason text; iOS stops the app when it asks"),
  },
  "MB-LIFECYCLE": {
    files: (p) => mobile(p) || (js(p) && reactNative(p)),
    find: (f) => [
      ...(/\.kt$/.test(f.path) ? onAdded(f, /\bGlobalScope\.(launch|async)\b/, "work that outlives its screen; use the screen's or the view model's scope") : []),
      ...(/\.dart$/.test(f.path) && !/\bdispose\s*\(\s*\)/.test(f.content) ? onAdded(f, /=\s*(TextEditing|Animation|Scroll|Tab|Page|Video\w*|Stream)Controller(<[^>]*>)?\s*\(/, "a controller with no dispose(); it leaks when the screen closes") : []),
      ...(js(f.path) && !/\.remove\s*\(/.test(f.content) ? onAdded(f, /\b(AppState|Keyboard|BackHandler|Linking|Dimensions|NetInfo)\.(addEventListener|addListener)\s*\(/, "a listener that is never removed") : []),
    ],
  },
  "MB-NOTCH": {
    files: (p) => /\.kt$/.test(p) || js(p),
    find: (f) => [
      ...onAdded(f, /import\s*\{[^}]*\bSafeAreaView\b[^}]*\}\s*from\s*["']react-native["']/, "React Native's own SafeAreaView does nothing on Android; use react-native-safe-area-context"),
      ...(/\.kt$/.test(f.path) ? onAdded(f, /\bScaffold\b.*\{\s*_\s*->/, "the scaffold's padding is ignored; content goes under the system bars") : []),
    ],
  },
  "MB-FONT-LOCK": {
    files: (p) => mobile(p) || js(p),
    find: (f) => onAdded(f, /allowFontScaling\s*[=:]\s*\{?\s*false|maxFontSizeMultiplier\s*[=:]\s*\{?\s*1\s*[},]|TextScaler\.noScaling|textScaleFactor\s*:\s*1(\.0)?\s*[,)]/, "text that ignores the person's font size setting"),
  },
  // ── frontend, designer ──
  "FE-FOCUS": {
    files: (p) => ui(p) || css(p),
    find: (f) =>
      css(f.path)
        ? /:focus-(visible|within)/.test(f.content)
          ? []
          : onAdded(f, /\boutline\s*:\s*(none|0)\b/, "the focus outline is removed with nothing in its place; style :focus-visible")
        : onAddedTags(f, "button|a|input|select|textarea|summary", "the focus outline is removed with nothing in its place; add a focus-visible style", (t) => /\boutline-(none|hidden)\b/.test(t.attrs) && !/\bfocus(-visible|-within)?:/.test(t.attrs)),
  },
  "FE-LABEL": {
    files: ui,
    find: (f) => [
      ...onAddedTags(f, "button", "a button with no name for a screen reader; add aria-label or text", (t) => {
        if (NAMED.test(t.attrs) || t.attrs.endsWith("/")) return false
        const end = f.content.indexOf("</button>", t.end)
        if (end === -1) return false
        const inner = f.content.slice(t.end, end).replace(/<svg\b[\s\S]*?<\/svg>|<[A-Z][\w.]*(\s[^<]*)?\/>/g, "").trim()
        return !inner || /^([×✕✖✗+−–…⋮☰]|&times;)$/.test(inner)
      }),
      ...onAddedTags(f, "input|select|textarea", "a field with no label; tie one with htmlFor and id, or add aria-label", (t) => {
        if (NAMED.test(t.attrs) || /\bid\s*=|\btype\s*=\s*["'](hidden|submit|button|reset|image)["']/.test(t.attrs)) return false
        const before = f.content.slice(0, t.index)
        return before.lastIndexOf("<label") <= before.lastIndexOf("</label") && !/\blabel\s*=[^<]*>\s*$/.test(before.slice(-300))
      }),
    ],
  },
  "FE-KEY": {
    files: ui,
    find: (f) =>
      onAddedSpans(f, /\bkey=\{(i|idx|index)\}/g, "a list the screen can change is keyed by position; rows keep the wrong state when it is sorted or filtered, so key by id", (m) => {
        // Only a list held in state can reorder on screen; a fixed one may use its index
        const list = [...f.content.slice(0, m.index).matchAll(new RegExp(`\\b(\\w+)\\.map\\(\\s*\\([^()]*,\\s*${m[1]}\\s*\\)`, "g"))].at(-1)?.[1]
        return Boolean(list) && new RegExp(`\\[\\s*${list}\\s*,\\s*set\\w+\\s*\\]\\s*=\\s*useState`).test(f.content)
      }),
  },
  "FE-EFFECT-CLEANUP": {
    files: (p) => ui(p) || js(p),
    find: (f) =>
      onAddedSpans(f, /\buseEffect\s*\(/g, "an effect that listens or repeats and never cleans up; return a function that undoes it", (m) => {
        const call = callText(f.content, m.index)
        return /\b(addEventListener|setInterval)\s*\(|\.subscribe\s*\(|\bnew\s+(Resize|Intersection|Mutation)Observer\b|\bnew\s+(WebSocket|EventSource)\b/.test(call) && !/\breturn\b|\bsignal\b|once\s*:\s*true/.test(call) && /=>\s*\{/.test(call)
      }),
  },
  "FE-FIXED-WIDTH": {
    files: (p) => ui(p) || css(p),
    find: (f) => {
      if (ui(f.path)) return onAdded(f, /^(?!.*\bmax-w-).*(?<![\w:-])(min-)?w-\[([4-9]\d{2}|\d{4,})px\]/, "a fixed width wider than a phone; use max-width with a fluid width")
      const starts = f.content.split("\n").reduce((all, l) => [...all, all.at(-1) + l.length + 1], [0])
      return onAdded(f, /(^|[;{\s])(min-)?width\s*:\s*([4-9]\d{2}|\d{4,})px/, "a fixed width wider than a phone; use max-width with a fluid width").filter(({ line }) => {
        const at = starts[line] - 1
        const open = f.content.lastIndexOf("{", at)
        const close = f.content.indexOf("}", open)
        return !/\bmax-width\s*:/.test(f.content.slice(open, close === -1 ? undefined : close))
      })
    },
  },
  "FE-REDUCED-MOTION": {
    files: (p) => ui(p) || css(p),
    find: (f) => {
      const hits = onAdded(f, /^(?!.*(spin|pulse|load|skeleton|progress|shimmer|blink|caret)).*(\banimation(-iteration-count)?\s*:[^;]*\binfinite\b|\brepeat\s*:\s*Infinity\b)/i, "endless motion with no prefers-reduced-motion rule")
      return hits.length && calmMotion(f) ? [] : hits
    },
  },
  "FE-TINY-TEXT": {
    files: (p) => ui(p) || css(p),
    find: (f) => onAdded(f, /\bfont-size\s*:\s*(\d(\.\d+)?|10)px|\btext-\[(\d(\.\d+)?|10)px\]/, "text at 10 px or less; too small to read"),
  },
  // ── qa, sdet ──
  "QA-NO-ASSERT": {
    files: (p) => tests(p) && (js(p) || py(p)),
    find: (f) => {
      const why = "a test that asserts nothing; it passes whatever the code does"
      const added = new Set(f.added.map((a) => a.line))
      if (py(f.path))
        return pyBlocks(f.content, /^\s*(async\s+)?def\s+test_\w*\s*\(/)
          .filter(({ line, body }) => added.has(line) && !ASSERTS.test(body) && !/\b(raises|warns)\b|\bcheck_\w+\(/.test(body))
          .map(({ line }) => ({ line, why }))
      const lines = f.content.split("\n")
      const helpers = blocks(f.content, /\b(function\s+\w+|(const|let)\s+\w+\s*=\s*(async\s*)?(\([^)]*\)|\w+)\s*=>)/)
        .filter(([a, b]) => ASSERTS.test(lines.slice(a - 1, b).join("\n")))
        .map(([a]) => /\b(?:function|const|let)\s+(\w+)/.exec(lines[a - 1])?.[1])
      const imported = [...f.content.matchAll(/import\s*\{([^}]*)\}\s*from\s*["']\.[^"']*(?:help|util|fixture|support|shared|common|setup)[^"']*["']/gi)].flatMap((m) => m[1].split(",").map((n) => n.trim().split(/\s+as\s+/).at(-1)))
      const known = [...helpers, ...imported].filter(Boolean)
      return onAddedSpans(f, /^[ \t]*(it|test)(\.(only|concurrent))?\s*\(\s*["'`]/gm, why, (m) => {
        const call = callText(f.content, m.index)
        return /=>|\bfunction\b/.test(call) && !ASSERTS.test(call.replace(/^[^,]*,/, "")) && !known.some((n) => new RegExp(`\\b${n}\\s*\\(`).test(call))
      })
    },
  },
  "QA-TAUTOLOGY": {
    files: tests,
    find: (f) => onAdded(codeLines(f), /\bexpect\(\s*(true|false|\d+|"[^"]*"|'[^']*')\s*\)\s*\.to\w+\(|\bexpect\(\s*([\w.]+)\s*\)\s*\.(toBe|toEqual|toStrictEqual)\(\s*\2\s*\)|^\s*assert\s+(True|1)\s*(,|#|$)|\bassert(\.ok)?\(\s*true\s*[,)]/, "an assertion that is always true"),
  },
  "SD-RETRY": {
    files: (p) => tests(p) || testConfig(p),
    find: (f) => [
      ...onAdded(f, /\bconfigure\s*\(\s*\{[^}]*\bretries\s*:\s*[1-9]|\b(jest|vi)\.retryTimes\s*\(\s*[1-9]|\bthis\.retries\s*\(\s*[1-9]|\bmark\.flaky\b/, "retries hide a flaky test; fix its cause"),
      ...(testConfig(f.path) ? onAdded(f, /^(?!.*process\.env).*\bretries\s*:\s*[1-9]/, "retries on every run hide flaky tests; keep them for CI and report them") : []),
    ],
  },
  "SD-LIVE-NET": {
    files: tests,
    find: (f) =>
      /\b(nock|msw|setupServer|fetchMock|requests_mock|respx|httpx_mock|responses)\b|\.route\s*\(|\bmock\w*\(|\b(vi|jest)\.(fn|mock|spyOn|stubGlobal)\b/.test(f.content)
        ? []
        : onAdded(f, /\b(fetch|axios(\.\w+)?|requests\.\w+|httpx\.\w+|goto|http\.Get)\s*\(\s*["'`]https?:\/\/(?!localhost|127\.|0\.0\.0\.0|\[::1\]|([\w-]+\.)*example\.(com|org|net)\b|[\w.-]+\.(test|example|invalid|localhost|local|internal)\b)/, "a test that calls a live service; it fails when that service does, so use a local fake"),
  },
  "SD-FIXED-PORT": {
    files: tests,
    find: (f) => onAdded(f, /\.listen\s*\(\s*[1-9]\d{1,4}\b/, "a fixed port; two runs at once collide, so listen on 0 and read the port"),
  },
  // ── devops ──
  "OPS-ACTION-PIN": {
    files: pipelineFile,
    find: (f) => onAdded(f, /\buses\s*:\s*["']?[\w.-]+\/[\w./-]+@(main|master|HEAD|latest|develop)\b/, "an action that follows a moving branch; pin a release or a commit"),
  },
  "OPS-GHA-INJECT": {
    files: pipelineFile,
    find: (f) => {
      const lines = f.content.split("\n")
      return onAdded(f, /\$\{\{\s*(github\.head_ref|github\.event\.[\w.[\]*]*\.(title|body|message|ref|label|email|name))\b/, "text a stranger controls is pasted into a shell command; pass it through env and quote it").filter(({ line }) => {
        const text = lines[line - 1]
        if (/^\s*(-\s*)?run\s*:/.test(text)) return true
        let i = line - 2
        while (i >= 0 && (!lines[i].trim() || indentOf(lines[i]) >= indentOf(text))) i--
        return /^\s*(-\s*)?run\s*:\s*[|>]/.test(lines[i] ?? "")
      })
    },
  },
  "OPS-ROOT": {
    files: dockerfile,
    find: (f) => {
      const lines = f.content.split("\n")
      const from = lines.findLastIndex((l) => /^\s*FROM\s/i.test(l))
      const last = lines.slice(from)
      if (from === -1 || !last.some((l) => /^\s*(CMD|ENTRYPOINT)\b/i.test(l)) || /nonroot|unprivileged/i.test(last[0])) return []
      const user = last.findLast((l) => /^\s*USER\s/i.test(l))
      const base = /^\s*FROM\s+(?:--\S+\s+)*(\S+)/i.exec(last[0])?.[1]
      const earlier = new RegExp(`\\bAS\\s+${base?.replace(/[^\w-]/g, "\\$&")}\\s*$`, "i")
      if (user ? !/^\s*USER\s+(root|0)\b/i.test(user) : lines.slice(0, from).some((l) => earlier.test(l))) return []
      return onAdded(f, /^\s*(CMD|ENTRYPOINT)\b/i, "the container runs as root; add a USER").slice(-1)
    },
  },
  "OPS-K8S-GUARD": {
    files: EXT(/\.ya?ml$/),
    find: (f) => {
      const added = new Set(f.added.map((a) => a.line))
      let start = 1
      return f.content.split(/^---.*$/m).flatMap((doc) => {
        const from = start
        start += doc.split("\n").length - 1
        const kind = /^kind:\s*(Deployment|StatefulSet|DaemonSet|Job|CronJob)\b/m.exec(doc)
        if (!kind || !/^\s*(-\s*)?image:/m.test(doc)) return []
        const missing = [!/\bresources:\s*(\S(?<!\{)|\n|\{\{|\{\s*[^}\s])/.test(doc) && "resource limits", /Deployment|StatefulSet/.test(kind[1]) && !/readinessProbe:/.test(doc) && "a readiness probe"].filter(Boolean)
        const at = (index) => from + doc.slice(0, index).split("\n").length - 1
        const open = /privileged:\s*true|hostNetwork:\s*true/.exec(doc)
        return [...(missing.length ? [{ line: at(kind.index), why: `a ${kind[1]} without ${missing.join(" and ")}` }] : []), ...(open ? [{ line: at(open.index), why: "a container with the host's own rights; drop it unless the workload is a node agent" }] : [])].filter((h) => added.has(h.line))
      })
    },
  },
  "OPS-SHELL": {
    files: EXT(/\.(sh|bash)$/),
    find: (f) => {
      const strict = /^\s*set\s+-\w|^#!.*\s-\w*e/m.test(f.content) // any `set -…` is a decision about failures
      const commands = f.content.split("\n").filter((l) => l.trim() && !commentLine(l))
      return [
        ...(f.isNew && !strict && /^#!.*\b(ba|z|da)?sh\b/.test(f.content) && commands.length >= 3 ? [{ line: 1, why: "a script that goes on after a failed command; start it with set -euo pipefail" }] : []),
        ...(/^\s*set\s+(-\w*u|-o\s+nounset)/m.test(f.content) ? [] : onAdded(f, /\brm\s+(-\w+\s+)*-?\w*r\w*\s+(-\w+\s+)*["']?\$\{?\w+\}?["']?\//, "a delete that starts at the root when the variable is empty; write ${NAME:?}")),
      ]
    },
  },
  "OPS-IGNORE-FAIL": {
    files: pipelineFile,
    find: (f) => {
      const lines = f.content.split("\n")
      const why = "a failing check is ignored; fix it, or say why it may fail"
      return [
        ...onAdded(f, /\|\|\s*true\b/, why).filter(({ line }) => MATTERS.test(lines[line - 1])),
        ...onAdded(f, /^\s*(continue-on-error|allow_failure)\s*:\s*true\b/, why).filter(({ line }) => {
          let a = line - 1
          while (a > 0 && !/^\s*-\s|^\S/.test(lines[a])) a--
          let b = line
          while (b < lines.length && !/^\s*-\s|^\S/.test(lines[b])) b++
          return MATTERS.test(lines.slice(a, b).join("\n"))
        }),
      ]
    },
  },
  // ── database ──
  "DB-FLOAT-MONEY": {
    files: sql,
    find: (f) => onAdded(f, /^(?!.*\w*(ratio|score|pct|percent|rate|weight)\w*"?\s+(float|real|double)).*?\b\w*(amount|price|balance|cost|fee|salary|revenue|tax|subtotal)\w*"?\s+(float\d*|real|double(\s+precision)?)\b/i, "money in a floating-point column; use an integer of the smallest unit or numeric"),
  },
  "DB-POLICY-OPEN": {
    files: sql,
    find: (f) => [
      ...onStatements(f, "a policy that lets everyone change every row; compare the row's owner with the caller", (s) => /^create\s+policy\b/i.test(s) && /\b(using|with\s+check)\s*\(\s*true\s*\)/i.test(s) && !/\bfor\s+select\b|\bto\s+(service_role|postgres)\b/i.test(s)),
      ...onStatements(f, "row-level security is switched off", (s) => /\bdisable\s+row\s+level\s+security\b/i.test(s)),
    ],
  },
  "DB-DEFINER-PATH": {
    files: sql,
    find: (f) => onStatements(f, "a security definer function with no fixed search_path; a caller can swap in their own tables", (s) => /^create\s+(or\s+replace\s+)?(function|procedure)\b/i.test(s) && /\bsecurity\s+definer\b/i.test(s) && !/\bset\s+search_path\b/i.test(s)),
  },
  "DB-UPDATE-ALL": {
    files: sql,
    find: (f) =>
      onStatements(f, "a change to every row of the table; add a where, or do it in batches", (s) => {
        const table = /^(?:update\s+(?:only\s+)?|delete\s+from\s+(?:only\s+)?)([\w."]+)/i.exec(s)?.[1]
        return Boolean(table) && !/\bwhere\b/i.test(s) && !new RegExp(`create\\s+(temp(orary)?\\s+)?table\\s+(if\\s+not\\s+exists\\s+)?${table.replace(/[^\w]/g, "\\$&")}\\b`, "i").test(f.content)
      }),
  },
  "DB-TZ": {
    files: (p) => sql(p) || js(p),
    find: (f) =>
      sql(f.path)
        ? /\bauto_?increment\b|\bengine\s*=/i.test(f.content)
          ? []
          : onAdded(f, /\w"?\s+timestamp(\s*\(\d\))?(\s+without\s+time\s+zone)?\s*(,|$|not\b|null\b|default\b|unique\b|check\b)/i, "a timestamp with no time zone; use timestamptz")
        : /drizzle-orm\/pg-core/.test(f.content)
          ? onAdded(f, /\btimestamp\s*\((?!.*withTimezone\s*:\s*true)\s*["'`]/, "a timestamp with no time zone; pass { withTimezone: true }")
          : [],
  },
  "DB-MIGRATE-EDIT": {
    files: EXT(/(^|\/)(migrations?|migrate|versions)\/.+\.(sql|ts|js|py|rb)$/),
    find: (f) => (!f.isNew && f.added.length ? [{ line: f.added[0].line, why: "an existing migration was edited; databases that ran it won't see the change, so add a new one" }] : []),
  },
  "DB-TX-CONCURRENT": {
    files: sql,
    find: (f) => (sqlStatements(f.content).some((s) => /^(begin|start\s+transaction)(\s+transaction)?$/i.test(s.text)) ? onAdded(f, /\b(create|drop)\s+(unique\s+)?index\s+concurrently\b|\breindex\b.*\bconcurrently\b/i, "a concurrent index inside a transaction; Postgres refuses it, so give it a migration of its own") : []),
  },
  // ── backend, fullstack, security ──
  "BE-LOG-PII": {
    files: (p) => (js(p) || py(p) || mobile(p) || /\.go$/.test(p)) && !tests(p) && !/(^|\/)scripts\//.test(p),
    find: (f) =>
      f.added
        .filter(({ text }) => !commentLine(text) && !/mask|redact|hash|last4/i.test(text) && /\b(console\.\w+|log(ger)?\.\w+|print(ln)?)\s*\(.*\b(email|phone(_?number)?|ssn|aadhaar|date_of_birth|dob|card_?number|home_?address)\b/i.test(codeOnly(text)))
        .map(({ line }) => ({ line, why: "a log line with someone's personal data; log an id, or mask it" })),
  },
  "BE-N1": {
    files: (p) => (js(p) || py(p)) && !tests(p) && !/(^|\/)(scripts|migrations|seeds?)\//.test(p),
    find: (f) => {
      const why = "a query for every item of a loop; fetch them all in one query"
      const grouped = /chunk|batch|page|attempt|retr/i
      const lines = f.content.split("\n")
      const hot = new Set()
      if (py(f.path)) for (const b of pyBlocks(f.content, /^\s*(async\s+)?for\s.*:\s*$/)) !grouped.test(lines[b.line - 1]) && b.body.split("\n").forEach((_, i) => hot.add(b.line + 1 + i))
      else for (const [a, b] of blocks(f.content, /\bfor\s*(await\s*)?\(\s*(const|let|var)\s[^;]*\b(of|in)\b|\.(map|forEach)\(\s*async\b/)) if (!grouped.test(lines[a - 1])) for (let i = a + 1; i <= b; i++) hot.add(i)
      const query = py(f.path) ? /\b(session|db)\.(query|get|scalars?|execute)\s*\(|\.objects\.(get|filter)\s*\(|\bcursor\.execute\s*\(\s*f?["']+\s*select/i : /\bawait\s+(this\.)?(db|prisma|tx|client|pool|knex|supabase|\w*[rR]epo(sitory)?)\.[\w.]*(query|select|find|get|count|from)\w*\s*[(<]/
      return onAdded(f, query, why).filter((h) => hot.has(h.line))
    },
  },
  "BE-LEAK-ERROR": {
    files: (p) => js(p) || py(p),
    find: (f) => onAdded(f, /\.status\(\s*5\d\d\s*\)\s*\.(json|send)\(.*\b(e|err|error)\.(message|stack)\b|\.(json|send)\(.*\b(e|err|error)\.stack\b|\.json\(.*\b(e|err|error)\.message\b.*status\s*:\s*5\d\d|\bHTTPException\(.*5\d\d.*\b(str\(\w+\)|format_exc)|\breturn\b.*\b(str\((e|err|exc)\)|format_exc\(\)).*,\s*5\d\d/, "the caller gets the server's own error text; log it, and answer with a plain message and a request id"),
  },
  "SEC-SSRF": {
    files: (p) => js(p) || py(p),
    find: (f) => onRequestInput(f, String.raw`\b(?:fetch|got|axios(?:\.\w+)?|requests\.\w+|httpx\.\w+|urlopen)\s*\(\s*(?:new URL\()?`, /allow|hostname|\.host\b|isBlocked|assertPublic|safeFetch/i, "the server opens an address the caller chose; check the host against a list first"),
  },
  "SEC-PATH": {
    files: (p) => js(p) || py(p),
    find: (f) => onRequestInput(f, String.raw`\b(?:readFile(?:Sync)?|createReadStream|createWriteStream|writeFile(?:Sync)?|unlink(?:Sync)?|sendFile|open)\s*\(.*?`, /\bbasename\s*\(|secure_filename|startsWith\(|startswith\(|is_relative_to|commonpath|send_from_directory/, "a file path built from the request; keep only the base name, or check it stays inside the folder"),
  },
  "SEC-REDIRECT": {
    files: (p) => js(p) || py(p),
    find: (f) => onRequestInput(f, String.raw`\b(?:redirect|RedirectResponse|NextResponse\.redirect)\s*\(\s*(?:new URL\()?`, /startsWith\(|startswith\(|allow|url_has_allowed_host|\bsafe\w*\(/i, "a redirect to an address the caller chose; allow only paths of this site"),
  },
  "SEC-TLS-OFF": {
    files: (p) => (js(p) || py(p) || /\.go$/.test(p)) && !tests(p),
    find: (f) => onAdded(f, /^(?!.*(localhost|127\.0\.0\.1)).*(\brejectUnauthorized\s*:\s*false|\bverify\s*=\s*False\b|\bInsecureSkipVerify\s*:\s*true|\b_create_unverified_context\b|NODE_TLS_REJECT_UNAUTHORIZED\W+0)/, "certificate checks are off, so anyone on the network can read or change this traffic"),
  },
  "SEC-CORS": {
    files: (p) => js(p) || py(p),
    find: (f) => [
      ...onAddedSpans(f, /\bcors\s*\(|\bCORSMiddleware\s*,/g, "any site may call this with the person's cookies; list the allowed origins", (m) => {
        const call = m[0].startsWith("cors") ? callText(f.content, m.index) : callText(f.content, f.content.lastIndexOf("(", m.index))
        return /credentials["']?\s*[:=]\s*[tT]rue/.test(call) && /\borigin\s*:\s*(true|["']\*["'])|allow_origins\s*=\s*\[\s*["']\*["']/.test(call)
      }),
      ...(/\b(ALLOWED\w*|allowlist|allowed\w*)\b/.test(f.content) ? [] : onAdded(f, /Access-Control-Allow-Origin["']\s*,\s*(req|request)\.headers/, "the caller's own origin is echoed back; list the allowed origins")),
    ],
  },
  "SEC-DESERIALIZE": {
    files: python,
    find: (f) => [
      ...onAdded(f, /\bpickle\.loads?\([^)]*\b(request|req|body|payload|message|response|resp|upload|redis)\b|\byaml\.load\((?!.*Safe)/, "untrusted data loaded in a way that can run code; use JSON or a safe loader"),
      ...onAdded(f, /^(?!.*\brevision\s*=).*\btrust_remote_code\s*=\s*True\b|\bweights_only\s*=\s*False\b/, "loading this model can run its author's code; pin a revision you read, or load weights only"),
    ],
  },
  "ML-LLM-RAW": {
    files: (p) => js(p) || python(p),
    find: (f) => (/safeParse|parseAsync|model_validate|TypeAdapter|jsonschema|\bvalidate\w*\s*\(|(?<!JSON)\.parse\(/.test(f.content) ? [] : onAdded(f, /\b(JSON\.parse|json\.loads)\s*\(.*(\bchoices\[0\]\.message\.content|\bcontent\[0\]\.text|\boutput_text|\bmessage\.content)\b/, "a model's reply used without checking its shape; validate it against a schema")),
  },
  // ── HXR-112: infrastructure ──
  "CL-ENCRYPT": {
    files: terraform,
    find: (f) => [
      ...onAdded(f, /\b(storage_encrypted|encrypted|encryption_enabled|(at_rest|transit)_encryption_enabled|(enable_)?https_traffic_only(_enabled)?)\s*=\s*false\b/, "encryption switched off"),
      ...onAdded(f, /\bminimum_(protocol|tls)_version\s*=\s*"(TLSv1(_2016|\.1_2016)?|TLS1_[01]|1\.[01])"/, "an outdated TLS version allowed; use 1.2 or later"),
      ...tfBlocks(f, "resource")
        .filter((r) => r.isAdded && /^aws_(db_instance|rds_cluster|efs_file_system|ebs_volume)$/.test(r.type))
        // A replica, a restored copy and a serverless cluster take theirs from elsewhere
        .filter((r) => !/\b(storage_)?encrypted\b|\breplicate_source_db\b|\bsnapshot_identifier\b|engine_mode\s*=\s*"serverless"/.test(r.body) && !(r.type === "aws_ebs_volume" && /aws_ebs_encryption_by_default/.test(f.content)))
        .map(({ line }) => ({ line, why: "a data store that isn't encrypted unless you say so, and can't be changed in place later" })),
    ],
  },
  "CL-NO-PROTECT": {
    files: (p) => terraform(p) && !trial(p),
    find: (f) =>
      tfBlocks(f, "resource").flatMap((r) => {
        if (!/_(db_instance|rds_cluster|dynamodb_table|s3_bucket|storage_bucket|sql_database_instance|spanner_instance|container_cluster)$/.test(r.type)) return []
        const off = onAdded({ ...f, added: f.added.filter((a) => a.line > r.line && a.line <= r.end) }, /\b(deletion_protection(_enabled)?\s*=\s*false|skip_final_snapshot\s*=\s*true|force_destroy\s*=\s*true)\b/, "this data store can be destroyed with everything in it")
        const bare = r.isAdded && /^aws_(db_instance|rds_cluster)$/.test(r.type) && !/\b(deletion_protection|prevent_destroy|replicate_source_db)\b/.test(r.body)
        return off.length || !bare ? off : [{ line: r.line, why: "a database without deletion_protection or prevent_destroy" }]
      }),
  },
  "CL-UNPINNED": {
    files: terraform,
    find: (f) => {
      const added = new Set(f.added.map((a) => a.line))
      const modules = tfBlocks(f, "module").filter((m) => {
        const source = /\bsource\s*=\s*"([^"]+)"/.exec(m.body)?.[1] ?? "."
        if (/^\.{1,2}(\/|$)/.test(source)) return false
        return /^git(::|@)|^(github\.com|bitbucket\.org)\/|\.git\b/.test(source) ? !/[?&]ref=/.test(source) : !/::/.test(source) && !/\bversion\s*=/.test(m.body)
      })
      // The lock file already pins providers; it doesn't pin modules
      const providers = f.siblings.includes(".terraform.lock.hcl") ? [] : brackets(f.content).filter((b) => b.kind === "{" && /^required_providers\b/.test(b.header))
      return [
        ...modules.filter((m) => m.isAdded).map(({ line }) => ({ line, why: "a module without a version; the next run may fetch different code" })),
        ...providers.flatMap((p) =>
          [...p.body.matchAll(/\b\w[\w-]*\s*=\s*\{([^{}]*)\}/g)]
            .filter((m) => /\bsource\s*=/.test(m[1]) && !/\bversion\s*=/.test(m[1]))
            .map((m) => ({ line: lineAt(f.content, p.open + 1 + m.index), why: "a provider without a version" }))
            .filter(({ line }) => added.has(line)),
        ),
      ]
    },
  },
  "CL-SECRET-LITERAL": {
    files: EXT(/\.(tf|tfvars)$/),
    find: (f) => {
      const why = "a secret written in the code, and kept in the state file; take it from a secret store or a sensitive variable"
      const NAME = /(password|passwd|secret_string|client_secret|token|api_?key|private_key|access_key|secret_key)$/i
      // An address, a name written like an environment variable, or an expression isn't the secret itself
      const literal = (v) => v !== "" && !/\$\{|^(arn:|projects\/|\/|https?:)|^[A-Z][A-Z0-9_]*$/.test(v)
      const added = new Map(f.added.map((a) => [a.line, a.text]))
      return [
        ...f.added.filter(({ text }) => {
          const m = /^\s*"?([\w-]+)"?\s*=\s*"((?:\\.|[^"\\])*)"/.exec(text)
          return m && NAME.test(m[1]) && literal(m[2])
        }),
        ...tfBlocks(f, "variable")
          .filter((v) => NAME.test(v.type))
          .flatMap((v) => [...added].filter(([line, text]) => line > v.line && line <= v.end && literal(/^\s*default\s*=\s*"((?:\\.|[^"\\])*)"/.exec(text)?.[1] ?? "")).map(([line]) => ({ line }))),
      ].map(({ line }) => ({ line, why }))
    },
  },
  "CL-LOG-RETENTION": {
    files: terraform,
    find: (f) => [
      ...tfBlocks(f, "resource")
        .filter((r) => r.isAdded && r.type === "aws_cloudwatch_log_group" && !/\bretention_in_days\b/.test(r.body))
        .map(({ line }) => ({ line, why: "logs kept, and paid for, for ever; set retention_in_days" })),
      ...onAdded(f, /\bretention_in_days\s*=\s*0\b/, "0 keeps these logs for ever; set a number of days"),
    ],
  },
  "OPS-CURL-PIPE": {
    files: (p) => dockerfile(p) || pipelineFile(p) || /\.(sh|bash)$|(^|\/)Makefile$/.test(p),
    find: (f) => {
      const lines = f.content.split("\n")
      return onAddedSpans(f, /\b(?:curl|wget)\b(?:[^|\n\\]|\\[^])*\|(?!\|)\s*(?:sudo\s+(?:-\w+\s+)*)?(?:ba|z|da)?sh\b|\b(?:ba|z)?sh\s+(?:-c\s+)?["']?[<$]\(\s*(?:curl|wget)\b/g, "a download run without checking it; save it, compare its checksum, then run it", (m) => {
        const text = lines[lineAt(f.content, m.index) - 1]
        return !commentLine(text) && !/\b(echo|printf)\b/.test(text)
      })
    },
  },
  // ── HXR-112: credentials ──
  "SEC-WEAK-HASH": {
    files: (p) => (js(p) || py(p) || /\.(java|kt|go|php|rb)$/.test(p)) && !tests(p),
    find: (f) => {
      const lines = f.content.split("\n")
      return f.added.flatMap(({ line, text }) => {
        if (commentLine(text)) return []
        // The whole chain, when `.update(…)` is on the lines below
        let chain = text
        for (let i = line; i < line + 3 && /^\s*\./.test(lines[i] ?? ""); i++) chain += lines[i]
        const hash = /\b(?:createHash\s*\(\s*["'`]([\w-]+)|hashlib\.(md5|sha\w+)\s*\(|(md5|sha1|sha256)\.(?:Sum\w*|New)\s*\(|getInstance\s*\(\s*"((?:MD5|SHA)[\w-]*)")/i.exec(chain)
        const name = hash?.slice(1).find(Boolean)
        // Have I Been Pwned is asked by a password's SHA-1; nothing is stored
        if (name && /\b\w*(password|passwd|passphrase)\w*/i.test(chain) && !/pwned/i.test(f.content)) return [{ line, why: "a password under a fast hash can be guessed by the billion; use argon2id, scrypt or bcrypt" }]
        if (name && /^(md5|sha-?1)$/i.test(name) && /\b\w*(token|secret|signature|api_?key)\w*/i.test(chain)) return [{ line, why: "MD5 and SHA-1 can be forged; use SHA-256, or an HMAC for a signature" }]
        return /\bbcrypt\w*\.hash(?:Sync)?\s*\([^()]*,\s*[1-9]\s*[,)]/.test(text) ? [{ line, why: "bcrypt with fewer than 10 rounds" }] : []
      })
    },
  },
  "SEC-TIMING": {
    files: (p) => (js(p) || py(p)) && !tests(p),
    find: (f) => {
      const why = "a secret compared with ==; the time it takes gives it away, so use timingSafeEqual or compare_digest"
      const signed = /createHmac|\bhmac\.|x-[\w-]*signature|webhook/i.test(f.content)
      // Against nothing, a string or a type is a check, not a comparison of secrets
      const value = String.raw`(?!\s*(?:undefined|null|None|true|false|True|False|["'${"`"}]{2})(?!\w))\s*[\w("'${"`"}]`
      const env = String.raw`(?:process\.env\.|os\.environ(?:\.get\(|\[)["']?|os\.getenv\(["']?)\w*(?:SECRET|TOKEN|KEY|PASSWORD)\w*["']?[\])]?`
      const compared = new RegExp(String.raw`\b\w*(?:signature|hmac)\s*[!=]==?${value}|[\w)\]]\s*[!=]==?\s*(?:${"`"}[^${"`"}]*\$\{)?${env}|${env}\s*[!=]==?${value}`, "i")
      return f.added.filter(({ text }) => !commentLine(text) && !/\btypeof\b/.test(text) && compared.test(text) && (signed || new RegExp(env).test(text))).map(({ line }) => ({ line, why }))
    },
  },
  "SEC-COOKIE": {
    files: (p) => (js(p) || py(p)) && !tests(p),
    find: (f) =>
      onAddedSpans(f, /(?:(?<!\breq(?:uest)?\.)\bcookies(?:\s*\(\s*\))?\s*\)?\.set|\.cookie|\.set_cookie)\s*\(\s*(?:\{\s*name\s*:\s*)?(["'`])([\w.-]+)\1/gi, "a sign-in cookie a page's script can read, or that travels over plain HTTP; set httpOnly and secure", (m) => {
        if (!SESSION_COOKIE.test(m[2])) return false
        const call = callText(f.content, m.index + m[0].indexOf("(", m[0].search(/\.(?:set|cookie|set_cookie)\s*\(/i)) - 1)
        // Options kept elsewhere can't be read here; clearing a cookie needs none
        if (/\.\.\.|\*\*|max_?age\s*[:=]\s*0\b|new Date\(0\)/i.test(call)) return false
        const rest = call.slice(call.indexOf(m[2]) + m[2].length + 1)
        if (!/[{=]/.test(rest) && /,[^,]*,\s*\w+\s*\)?$/.test(rest)) return false
        return !/\bhttp_?only\b(?!\s*[:=]\s*(false|False))/i.test(call) || !/\bsecure\b(?!\s*[:=]\s*(false|False))/i.test(call)
      }),
  },
  "SEC-JWT": {
    files: (p) => (js(p) || py(p)) && !tests(p),
    find: (f) => [
      ...onAdded(f, /\balgorithms?["']?\s*[:=]\s*\[?\s*["']none["']|["']?verify_signature["']?\s*[:=]\s*False\b|\bignoreExpiration\s*:\s*true\b/i, "a token accepted without checking it"),
      ...(js(f.path) && !/\b(jwt|jsonwebtoken|jose)\w*\.verify\b|\bjwtVerify\b|\bverify\s*\(/.test(f.content) ? onAdded(codeLines(f), /\bjwt\.decode\s*\(|\bdecodeJwt\s*\(/, "decode reads a token without checking who signed it; verify it first") : []),
      ...onAddedSpans(f, /\bjwt\.sign\s*\(/g, "a token that never expires; set expiresIn", (m) => {
        const call = callText(f.content, m.index)
        return js(f.path) && !/\bexpiresIn\b|\bexp\s*:|\.\.\./.test(call) && !/,\s*[\w.]+\s*,\s*[\w.]+\s*\)$/.test(call)
      }),
    ],
  },
  "MB-TOKEN-STORE": {
    files: (p) => (mobile(p) || js(p)) && !tests(p),
    find: (f) => {
      const store = js(f.path)
        ? /\bAsyncStorage\.setItem\s*\(/
        : /\.swift$/.test(f.path)
          ? /\bUserDefaults\b.*\.set(Value)?\s*\(|@AppStorage\s*\(/
          : /\.dart$/.test(f.path)
            ? /\b\w*[pP]ref\w*\.setString\s*\(/
            : /\b(\w*[pP]ref\w*|edit(or)?(\(\))?)\b.*\.putString\s*\(|\beditor\.putString\s*\(/
      // Encrypted preferences are the right place; a push token opens no account
      if (/EncryptedSharedPreferences|\bKeyStore\b/.test(f.content)) return []
      return f.added
        .filter(({ text }) => !commentLine(text) && store.test(text) && /(token|jwt|password|passwd|secret|api_?key)\b/i.test(text.slice(text.search(store))) && !/(push|fcm|apns|device)_?token/i.test(text))
        .map(({ line }) => ({ line, why: "a credential in plain app storage; use the Keychain, Keystore or SecureStore" }))
    },
  },
  "FS-CLIENT-SERVER": {
    files: js,
    find: (f) => [
      ...onAdded(codeLines(f), /\b(NEXT_PUBLIC|VITE|EXPO_PUBLIC|REACT_APP|PUBLIC)_\w*(SECRET|PRIVATE_KEY|SERVICE_ROLE|PASSWORD)/, "this prefix puts the value in the browser's code, where anyone can read it"),
      ...(/^["']use client["']/m.test(f.content.slice(0, 4000))
        ? [
            ...onAdded(codeLines(f), /\bprocess\.env\.(?!NEXT_PUBLIC_|(NODE_ENV|NEXT_RUNTIME)\b)[A-Z]\w*/, "a server value read in browser code: undefined there, or leaked if it is ever inlined"),
            ...onAdded(f, /^\s*import\s+(?!type\b)[^;]*["'](server-only|next\/headers|(node:)?(fs|child_process|net|tls)(\/promises)?|pg|postgres|@prisma\/client|[@~]\/(db|lib\/db|server\/db))["']/, "a server module in browser code; call an action or a route instead"),
          ]
        : []),
    ],
  },
  "FS-ACTION-NOAUTH": {
    files: js,
    find: (f) => {
      if (!/^\s*["']use server["']/.test(f.content)) return []
      const added = new Set(f.added.map((a) => a.line))
      const lines = f.content.split("\n")
      return blocks(f.content, /\bexport\s+async\s+function\s+(?!(sign|log)(in|up|out)|register|subscribe|contact|reset)\w+/i)
        .filter(([a, b]) => {
          const body = lines.slice(a, b).join("\n")
          return added.has(a) && /\.(insert|update|delete|create|upsert)(Many)?\s*\(/.test(body) && !/\b(require|auth|getUser|getSession|getClaims|currentUser|session|withUser|protect|assert|ensure|guard|verify|can(?=[A-Z]))\w*/i.test(body)
        })
        .map(([line]) => ({ line, why: "a server action anyone can call changes data without checking who is asking" }))
    },
  },
}

/** High-entropy secrets and known key shapes on added lines (G-SECRETS); the value itself is never returned. */
export const SECRET_RULES = [
  ["an AWS access key", /\bAKIA[0-9A-Z]{16}\b/],
  ["a GitHub token", /\b(gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b/],
  ["a Slack token", /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/],
  ["a Stripe live key", /\b(sk|rk)_live_[A-Za-z0-9]{20,}\b/],
  ["a Google API key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["an Anthropic or OpenAI key", /\bsk-(ant-)?[A-Za-z0-9_-]{32,}\b/],
  ["a private key", /-----BEGIN ([A-Z]+ )?PRIVATE KEY-----/],
  ["a JSON web token", /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/],
]
const SECRET_ASSIGN = /\b\w*(secret|token|password|passwd|api[_-]?key|private[_-]?key|access[_-]?key)\w*["']?\s*[:=]\s*["']([^"'\s]{32,})["']/i
const NOT_SECRETS = /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|Cargo\.lock|poetry\.lock|go\.sum)$|\.min\.(js|css)$|\.(png|jpe?g|gif|webp|woff2?|ttf|otf|ico|pdf|zip|gz)$/

/** @param {{ path: string, added: Array<{ line: number, text: string }> }} file */
export function findSecrets(file) {
  if (NOT_SECRETS.test(file.path)) return []
  const out = []
  if (/(^|\/)\.env(\.[\w-]+)?$/.test(file.path) && !/\.(example|sample|template)$/.test(file.path)) out.push({ line: 1, why: "an environment file is in the changes; keep it out of git" })
  for (const { line, text } of file.added) {
    const rule = SECRET_RULES.find(([, re]) => re.test(text))
    if (rule) out.push({ line, why: rule[0] })
    else {
      const m = SECRET_ASSIGN.exec(text)
      if (m && shannon(m[2]) >= 4.5 && !/^\$\{|^process\.env|^os\.environ|^<|^your[_-]|^xxx|^changeme/i.test(m[2])) out.push({ line, why: "a high-entropy secret value" })
    }
  }
  return out
}
