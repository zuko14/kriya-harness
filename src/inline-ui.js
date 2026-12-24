// Inline widgets in chat (Harness 3.1, switch inline-ui; Kriya-Tavi REAUDIT HXR-70). The agent's
// render_widget call is a typed spec (table, chart, checklist, comparison, calculator, mermaid) or a
// self-contained HTML fragment; code validates it, escapes every value and builds one srcdoc that starts
// with a strict Content-Security-Policy. The browser shows it in an <iframe sandbox="allow-scripts">
// without allow-same-origin: an opaque origin that can't reach the page, its cookies, the network or
// DSH. The only message it may send is its height, which the page checks and clamps. Pure: no DSH.

export class WidgetError extends Error {}

export const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; media-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'"
export const CSP_META = `<meta http-equiv="Content-Security-Policy" content="${CSP}">`
/** The sandbox the page gives every widget frame: scripts only, never same-origin, navigation, forms, popups or modals */
export const SANDBOX = "allow-scripts"
export const MAX_BYTES = 64 * 1024
export const HEIGHT = Object.freeze({ min: 80, max: 720 })
export const KINDS = Object.freeze(["table", "chart", "checklist", "comparison", "calculator", "mermaid", "html"])
const LIMITS = Object.freeze({ title: 120, summary: 600, cell: 400, rows: 200, cols: 12, points: 60, series: 6, items: 100, fields: 12, outputs: 8, expr: 200, label: 80 })

// What a widget's own HTML may never contain: network, the parent page, storage, other frames, forms,
// navigation targets, external resources, code loading. CSP and the sandbox block these too; this refuses
// them before anything is drawn, so the person never sees a widget that tried.
export const FORBIDDEN = Object.freeze([
  [/\bfetch\s*\(/i, "fetch("],
  [/XMLHttpRequest/i, "XMLHttpRequest"],
  [/\bWebSocket\b/i, "WebSocket"],
  [/\bEventSource\b/i, "EventSource"],
  [/sendBeacon/i, "navigator.sendBeacon"],
  [/\bwindow\s*\.\s*(parent|top|opener|frameElement)\b|\b(parent|top|opener)\s*\.\s*(postMessage|location|document|window)/i, "the parent window"],
  [/postMessage/i, "postMessage"],
  [/document\s*\.\s*cookie/i, "document.cookie"],
  [/\b(localStorage|sessionStorage|indexedDB|caches)\b/i, "browser storage"],
  [/<\s*script[^>]*\bsrc\s*=/i, "<script src>"],
  [/<\s*(iframe|frame|object|embed|applet|base|form|portal|link|meta)\b/i, "a frame, form, base, link or meta tag"],
  [/\b(src|href|action|formaction|poster|background|srcset|xlink:href)\s*=\s*["']?\s*(https?:|\/\/|javascript:|file:|ftp:|ws:)/i, "an external or javascript: address"],
  [/url\s*\(\s*["']?\s*(https?:|\/\/|javascript:)/i, "an external url() in CSS"],
  [/@import/i, "CSS @import"],
  [/\bimport\s*\(|\bimportScripts\b|\bnew\s+(Shared)?Worker\b|serviceWorker/i, "code loading or workers"],
  [/\beval\s*\(|\bnew\s+Function\b|setTimeout\s*\(\s*["'`]|setInterval\s*\(\s*["'`]/i, "eval or code from strings"],
  [/\b(location|history)\s*\.\s*(href|assign|replace|pushState|replaceState)|\blocation\s*=|window\s*\.\s*open\s*\(/i, "navigation"],
])

const esc = (value) =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
const str = (value, max, name) => {
  if (typeof value !== "string" && typeof value !== "number") throw new WidgetError(`${name} is text.`)
  const s = String(value)
  if (s.length > max) throw new WidgetError(`${name} is at most ${max} characters.`)
  return s
}
const list = (value, max, name) => {
  if (!Array.isArray(value)) throw new WidgetError(`${name} is a list.`)
  if (value.length > max) throw new WidgetError(`${name} has at most ${max} entries.`)
  return value
}
const num = (value, name) => {
  const n = typeof value === "string" && value.trim() ? Number(value) : value
  if (typeof n !== "number" || !Number.isFinite(n)) throw new WidgetError(`${name} is a finite number.`)
  return n
}

/** The static check of a widget's own HTML: size and every forbidden pattern, with the first one named */
export function checkHtml(html) {
  if (typeof html !== "string" || !html.trim()) throw new WidgetError("An html widget has its html as text.")
  if (Buffer.byteLength(html) > MAX_BYTES) throw new WidgetError(`A widget is at most ${MAX_BYTES / 1024} KB.`)
  for (const [re, name] of FORBIDDEN) if (re.test(html)) throw new WidgetError(`A widget can't use ${name}: it runs offline, alone, with no access to the page or the network.`)
  return html
}

/**
 * A spec, checked whole: kind, title and summary (the accessible fallback, required), and the kind's data
 * within its limits. Returns a normalized copy; anything unknown is refused.
 */
export function validateWidget(spec) {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) throw new WidgetError("A widget is an object.")
  if (Buffer.byteLength(JSON.stringify(spec)) > MAX_BYTES) throw new WidgetError(`A widget is at most ${MAX_BYTES / 1024} KB.`)
  for (const key of Object.keys(spec)) if (!["kind", "title", "summary", "data", "html"].includes(key)) throw new WidgetError(`Unknown widget field ${key}.`)
  if (!KINDS.includes(spec.kind)) throw new WidgetError(`kind is one of ${KINDS.join(", ")}.`)
  const title = str(spec.title ?? "", LIMITS.title, "title").trim()
  const summary = str(spec.summary ?? "", LIMITS.summary, "summary").trim()
  if (!title) throw new WidgetError("A widget has a title.")
  if (!summary) throw new WidgetError("A widget has a summary: the text a screen reader and the model read instead of the drawing.")
  const out = { kind: spec.kind, title, summary }
  const d = spec.data ?? {}
  if (spec.kind === "html") {
    if (spec.data !== undefined) throw new WidgetError("An html widget has html, not data.")
    out.html = checkHtml(spec.html)
    return out
  }
  if (spec.html !== undefined) throw new WidgetError("Only an html widget has html.")
  if (!d || typeof d !== "object" || Array.isArray(d)) throw new WidgetError("data is an object.")
  if (spec.kind === "table" || spec.kind === "comparison") {
    const columns = list(d.columns, LIMITS.cols, "columns").map((c, i) => str(c, LIMITS.label, `columns[${i}]`))
    const rows = list(d.rows, LIMITS.rows, "rows").map((r, i) => list(r, LIMITS.cols, `rows[${i}]`).map((c, j) => str(c ?? "", LIMITS.cell, `rows[${i}][${j}]`)))
    if (!columns.length) throw new WidgetError("A table has columns.")
    for (const [i, r] of rows.entries()) if (r.length !== columns.length) throw new WidgetError(`rows[${i}] has ${r.length} cells for ${columns.length} columns.`)
    out.data = { columns, rows, ...(spec.kind === "comparison" && d.highlight !== undefined && { highlight: Math.trunc(num(d.highlight, "highlight")) }) }
    if (out.data.highlight !== undefined && (out.data.highlight < 1 || out.data.highlight >= columns.length)) throw new WidgetError("highlight is the number of an option column (1 or more).")
    return out
  }
  if (spec.kind === "chart") {
    const type = d.type ?? "bar"
    if (!["bar", "line"].includes(type)) throw new WidgetError('A chart is "bar" or "line".')
    const labels = list(d.labels, LIMITS.points, "labels").map((l, i) => str(l, LIMITS.label, `labels[${i}]`))
    const series = list(d.series, LIMITS.series, "series").map((s, i) => {
      if (!s || typeof s !== "object") throw new WidgetError(`series[${i}] is an object.`)
      const values = list(s.values, LIMITS.points, `series[${i}].values`).map((v, j) => num(v, `series[${i}].values[${j}]`))
      if (values.length !== labels.length) throw new WidgetError(`series[${i}] has ${values.length} values for ${labels.length} labels.`)
      return { name: str(s.name ?? `Series ${i + 1}`, LIMITS.label, `series[${i}].name`), values }
    })
    if (!labels.length || !series.length) throw new WidgetError("A chart has labels and at least one series.")
    out.data = { type, labels, series, ...(d.unit !== undefined && { unit: str(d.unit, 16, "unit") }) }
    return out
  }
  if (spec.kind === "checklist") {
    out.data = { items: list(d.items, LIMITS.items, "items").map((it, i) => ({ text: str(it?.text ?? "", LIMITS.cell, `items[${i}].text`), done: it?.done === true })) }
    if (!out.data.items.length) throw new WidgetError("A checklist has items.")
    return out
  }
  if (spec.kind === "calculator") {
    const fields = list(d.fields, LIMITS.fields, "fields").map((f, i) => {
      const id = str(f?.id ?? "", 24, `fields[${i}].id`)
      if (!/^[a-z][a-z0-9_]{0,23}$/.test(id)) throw new WidgetError(`fields[${i}].id is a lower-case name (letters, digits, _).`)
      return { id, label: str(f?.label ?? id, LIMITS.label, `fields[${i}].label`), value: num(f?.value ?? 0, `fields[${i}].value`) }
    })
    const ids = new Set(fields.map((f) => f.id))
    if (ids.size !== fields.length) throw new WidgetError("Each field has its own id.")
    const outputs = list(d.outputs, LIMITS.outputs, "outputs").map((o, i) => {
      const expr = str(o?.expr ?? "", LIMITS.expr, `outputs[${i}].expr`)
      checkExpr(expr, ids)
      return { label: str(o?.label ?? `Result ${i + 1}`, LIMITS.label, `outputs[${i}].label`), expr }
    })
    if (!fields.length || !outputs.length) throw new WidgetError("A calculator has fields and outputs.")
    out.data = { fields, outputs }
    return out
  }
  // mermaid: no renderer ships (no new dependency); its source is shown as text with the summary
  out.data = { source: str(d.source ?? "", 8000, "source") }
  if (!out.data.source.trim()) throw new WidgetError("A mermaid widget has its source.")
  return out
}

/** A calculator expression: numbers, field ids, + - * / % ( ) and spaces only; every name a field */
export function checkExpr(expr, ids) {
  if (!/^[a-z0-9_+\-*/%().\s]+$/i.test(expr)) throw new WidgetError("An output is arithmetic on field ids: numbers, + - * / % and ( ).")
  for (const name of expr.match(/[a-z_][a-z0-9_]*/gi) ?? []) if (!ids.has(name)) throw new WidgetError(`${name} isn't a field id.`)
  let depth = 0
  for (const c of expr) if ((depth += c === "(" ? 1 : c === ")" ? -1 : 0) < 0) throw new WidgetError("Unbalanced parentheses.")
  if (depth) throw new WidgetError("Unbalanced parentheses.")
  return expr
}

const BASE_CSS = `:root{--kw-fg:#1f2328;--kw-muted:#57606a;--kw-bg:#ffffff;--kw-border:#d0d7de;--kw-accent:#3b5bdb;--kw-accent-2:#c2410c;color-scheme:light dark}
@media (prefers-color-scheme: dark){:root{--kw-fg:#e6edf3;--kw-muted:#9da7b3;--kw-bg:#0d1117;--kw-border:#30363d;--kw-accent:#8ea2ff;--kw-accent-2:#fb923c}}
*{box-sizing:border-box}html,body{margin:0;background:var(--kw-bg);color:var(--kw-fg);font:13px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}
body{position:relative;padding:10px 12px;overflow-x:auto}h1{font-size:14px;margin:0 0 8px}
table{border-collapse:collapse;width:100%;font-size:12.5px}th,td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--kw-border);vertical-align:top;overflow-wrap:anywhere}th{color:var(--kw-muted);font-weight:600}
.hl{background:color-mix(in srgb,var(--kw-accent) 12%,transparent)}.muted{color:var(--kw-muted)}
ul.cl{list-style:none;margin:0;padding:0}ul.cl li{display:flex;gap:10px;align-items:flex-start;min-height:44px;padding:6px 0;border-bottom:1px solid var(--kw-border)}
ul.cl input{width:20px;height:20px;margin:2px 0 0;flex:none;accent-color:var(--kw-accent)}ul.cl label{flex:1;cursor:pointer}
.calc{display:grid;gap:8px;grid-template-columns:repeat(auto-fill,minmax(160px,1fr))}.calc label{display:flex;flex-direction:column;gap:4px;color:var(--kw-muted)}
.calc input{min-height:44px;padding:6px 8px;border:1px solid var(--kw-border);border-radius:8px;background:transparent;color:var(--kw-fg);font:inherit}
.out{margin-top:10px;display:flex;flex-wrap:wrap;gap:8px}.out div{border:1px solid var(--kw-border);border-radius:8px;padding:6px 10px}.out b{display:block;font-size:15px;color:var(--kw-fg)}
pre{white-space:pre-wrap;overflow-wrap:anywhere;font:12px/1.5 ui-monospace,Menlo,monospace;margin:0}svg{min-width:480px}svg text{fill:var(--kw-muted);font-size:14px}
:focus-visible{outline:2px solid var(--kw-accent);outline-offset:2px}`

// Tells the page its height, and nothing else (the page checks the frame and clamps the number). What the document
// holds: its scrollHeight is never less than the frame's own height, so a frame could grow and never
// shrink. The body is `position:relative`, so what a widget places itself counts too
const RESIZE = `(()=>{const send=()=>{try{window.parent.postMessage({kriyaWidget:"height",height:Math.ceil(Math.max(document.documentElement.getBoundingClientRect().height,document.body?.scrollHeight??0))},"*")}catch{}};new ResizeObserver(send).observe(document.documentElement);addEventListener("load",send);send()})()`

// A calculator's own evaluator (CSP has no 'unsafe-eval'): numbers, fields, + - * / % and parentheses
const CALC = `(()=>{const F=JSON.parse(document.getElementById("kw-calc").textContent);const ev=(s,v)=>{let i=0;const ws=()=>{while(i<s.length&&/\\s/.test(s[i]))i++};const atom=()=>{ws();if(s[i]==="("){i++;const x=add();ws();i++;return x}if(s[i]==="-"){i++;return -atom()}const m=/^[0-9.]+|^[a-z_][a-z0-9_]*/i.exec(s.slice(i));if(!m)return NaN;i+=m[0].length;return /^[0-9.]/.test(m[0])?Number(m[0]):Number(v[m[0]])};const mul=()=>{let x=atom();for(;;){ws();const o=s[i];if(o!=="*"&&o!=="/"&&o!=="%")return x;i++;const y=atom();x=o==="*"?x*y:o==="/"?x/y:x%y}};const add=()=>{let x=mul();for(;;){ws();const o=s[i];if(o!=="+"&&o!=="-")return x;i++;const y=mul();x=o==="+"?x+y:x-y}};const r=add();ws();return i<s.length?NaN:r};const run=()=>{const v={};for(const f of F.fields)v[f.id]=Number(document.getElementById("f-"+f.id).value);F.outputs.forEach((o,k)=>{const r=ev(o.expr,v);document.getElementById("o-"+k).textContent=Number.isFinite(r)?(Math.round(r*1e6)/1e6).toLocaleString():"—"})};document.addEventListener("input",run);run()})()`

const PALETTE = ["var(--kw-accent)", "var(--kw-accent-2)", "#0f9d58", "#a855f7", "#0891b2", "#be123c"]

function chartSvg({ type, labels, series, unit }) {
  const W = 640
  const H = 260
  const pad = { l: 44, r: 12, t: 12, b: 48 }
  const all = series.flatMap((s) => s.values)
  const max = Math.max(0, ...all)
  const min = Math.min(0, ...all)
  const span = max - min || 1
  const x = (i, n) => pad.l + ((W - pad.l - pad.r) * (i + 0.5)) / n
  const y = (v) => pad.t + ((H - pad.t - pad.b) * (max - v)) / span
  const n = labels.length
  const band = (W - pad.l - pad.r) / n
  const marks = series
    .map((s, si) =>
      type === "line"
        ? `<polyline fill="none" stroke="${PALETTE[si]}" stroke-width="2" points="${s.values.map((v, i) => `${x(i, n).toFixed(1)},${y(v).toFixed(1)}`).join(" ")}"/>${s.values.map((v, i) => `<circle cx="${x(i, n).toFixed(1)}" cy="${y(v).toFixed(1)}" r="3" fill="${PALETTE[si]}"><title>${esc(s.name)} · ${esc(labels[i])}: ${v}${esc(unit ?? "")}</title></circle>`).join("")}`
        : s.values.map((v, i) => {
            const w = (band * 0.8) / series.length
            const left = pad.l + band * i + band * 0.1 + w * si
            return `<rect x="${left.toFixed(1)}" y="${Math.min(y(v), y(0)).toFixed(1)}" width="${w.toFixed(1)}" height="${Math.abs(y(v) - y(0)).toFixed(1)}" fill="${PALETTE[si]}"><title>${esc(s.name)} · ${esc(labels[i])}: ${v}${esc(unit ?? "")}</title></rect>`
          }).join("")
    )
    .join("")
  const ticks = [max, (max + min) / 2, min].map((v) => `<text x="${pad.l - 6}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end">${Math.round(v * 100) / 100}${esc(unit ?? "")}</text>`).join("")
  const names = labels.map((l, i) => `<text x="${x(i, n).toFixed(1)}" y="${H - pad.b + 16}" text-anchor="middle">${esc(l.length > 12 ? `${l.slice(0, 11)}…` : l)}</text>`).join("")
  const legend = series.map((s, si) => `<span style="display:inline-flex;align-items:center;gap:6px;margin-right:12px"><span style="width:10px;height:10px;border-radius:2px;background:${PALETTE[si]}"></span>${esc(s.name)}</span>`).join("")
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-hidden="true"><line x1="${pad.l}" x2="${W - pad.r}" y1="${y(0).toFixed(1)}" y2="${y(0).toFixed(1)}" stroke="var(--kw-border)"/>${ticks}${marks}${names}</svg><div class="muted">${legend}</div>`
}

function body(w) {
  if (w.kind === "html") return w.html
  const d = w.data
  if (w.kind === "table" || w.kind === "comparison") {
    const hl = (j) => (w.kind === "comparison" && d.highlight === j ? ' class="hl"' : "")
    return `<table><thead><tr>${d.columns.map((c, j) => `<th scope="col"${hl(j)}>${esc(c)}</th>`).join("")}</tr></thead><tbody>${d.rows.map((r) => `<tr>${r.map((c, j) => (j === 0 && w.kind === "comparison" ? `<th scope="row">${esc(c)}</th>` : `<td${hl(j)}>${esc(c)}</td>`)).join("")}</tr>`).join("")}</tbody></table>`
  }
  if (w.kind === "chart") return chartSvg(d)
  if (w.kind === "checklist") return `<ul class="cl">${d.items.map((it, i) => `<li><input type="checkbox" id="c${i}"${it.done ? " checked" : ""}><label for="c${i}">${esc(it.text)}</label></li>`).join("")}</ul>`
  if (w.kind === "calculator")
    return `<div class="calc">${d.fields.map((f) => `<label>${esc(f.label)}<input id="f-${f.id}" type="number" inputmode="decimal" value="${esc(f.value)}"></label>`).join("")}</div><div class="out">${d.outputs.map((o, k) => `<div>${esc(o.label)}<b id="o-${k}">—</b></div>`).join("")}</div><script type="application/json" id="kw-calc">${JSON.stringify({ fields: d.fields.map((f) => ({ id: f.id })), outputs: d.outputs.map((o) => ({ expr: o.expr })) }).replace(/</g, "\\u003c")}</script><script>${CALC}</script>`
  return `<p class="muted">Diagram source (Kriya draws no Mermaid diagrams; the summary above says what it shows):</p><pre>${esc(d.source)}</pre>`
}

/** The frame's whole document: the CSP meta first, then the theme, the widget, and the height script */
export function renderWidget(spec) {
  const w = validateWidget(spec)
  const doc = `<!DOCTYPE html><html><head>${CSP_META}<meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${BASE_CSS}</style></head><body><h1>${esc(w.title)}</h1>${body(w)}<script>${RESIZE}</script></body></html>`
  if (Buffer.byteLength(doc) > MAX_BYTES * 2) throw new WidgetError("This widget is too large to draw.")
  return { widget: w, srcdoc: doc }
}

/** The height a frame may take: a finite number, clamped; anything else is ignored (null) */
export const clampHeight = (value) => (typeof value === "number" && Number.isFinite(value) ? Math.min(HEIGHT.max, Math.max(HEIGHT.min, Math.round(value))) : null)

/** The data the person may copy: the spec's data (or the html widget's summary) as JSON */
export const copyData = (w) => JSON.stringify(w.kind === "html" ? { title: w.title, summary: w.summary } : { title: w.title, summary: w.summary, ...w.data }, null, 2)
