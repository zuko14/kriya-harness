import { defineTool } from "@deepseek-ai/dsh-tools"

import { previewOf } from "../../src/connector-media.js"
import { copyData, KINDS, renderWidget, WidgetError } from "../../src/inline-ui.js"
import { record } from "../../src/runrecord.js"

// Inline widgets, node half (Harness 3.1, switch inline-ui; Kriya-Tavi REAUDIT HXR-70). One tool,
// render_widget: code checks the spec and builds the frame's document (src/inline-ui.js). The model gets a
// one-line result; the document travels only as the result's presentation metadata, which DSH persists
// for the client and never shows the model, so a widget costs no context. Off unless KRIYA_INLINE_UI=on.

export const name = "kriya-inline-ui"
export const inject = ["tools"]
export const TOOL = "render_widget"
// Harness 4.0 H4-20: the files Kriya saved from the person's connectors (src/connector-media.js), read only
export const MEDIA_ROUTE = "/api/kriya.media"

/** One saved file by the name Kriya gave it; nothing else on this computer can be named */
export const mediaRoute = (home) => async (request) => {
  const reply = (body, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } })
  const found = previewOf(new URL(request.url, "http://local").searchParams.get("name"), home)
  return found ? reply(found) : reply({ error: "Kriya saved no file with that name." }, 404)
}

const OBJECT = { schema: { type: "object", additionalProperties: true, properties: {} } }

export function widgetTool({ note = () => {} } = {}) {
  return defineTool({
    name: TOOL,
    description:
      "Show the person a small interactive widget inline in the chat: a table, a bar or line chart, a checklist, a comparison of options, a calculator, or a mermaid diagram's source; or, when none fits, a self-contained HTML fragment (no network, no external files, no forms, at most 64 KB). Always give a title and a one-paragraph summary of what it shows: the summary is what screen readers and you read. Use it for data the person will look at or play with, not for ordinary answers.",
    parameters: {
      kind: { type: "string", required: true, enum: [...KINDS], description: "table, chart, checklist, comparison, calculator, mermaid or html." },
      title: { type: "string", required: true, description: "A short title, at most 120 characters." },
      summary: { type: "string", required: true, description: "What the widget shows, in words (at most 600 characters)." },
      data: {
        type: "object",
        additionalProperties: true,
        description:
          "table/comparison: { columns: [..], rows: [[..]], highlight?: optionColumn }. chart: { type: 'bar'|'line', labels: [..], series: [{ name, values: [..] }], unit? }. checklist: { items: [{ text, done }] }. calculator: { fields: [{ id, label, value }], outputs: [{ label, expr }] } (expr: arithmetic on field ids). mermaid: { source }.",
      },
      html: { type: "string", description: "Only for kind html: the fragment's HTML, CSS and inline script." },
    },
    output: {
      ...OBJECT,
      render: (_a, v) => [{ type: "text", text: `Showed the person a ${v.kind} widget, "${v.title}": ${v.summary}` }],
      presentationMeta: (_a, v) => ({ kriyaWidget: 1, kind: v.kind, title: v.title, summary: v.summary, srcdoc: v.srcdoc, copy: v.copy }),
    },
    async execute(args, exec) {
      const { widget, srcdoc } = renderWidget({ kind: args?.kind, title: args?.title, summary: args?.summary, ...(args?.data !== undefined && { data: args.data }), ...(args?.html !== undefined && { html: args.html }) })
      note(exec, { kind: widget.kind, bytes: srcdoc.length })
      return { kind: widget.kind, title: widget.title, summary: widget.summary, srcdoc, copy: copyData(widget) }
    },
    presentCall: (args) => ({ card: "generic", title: "Widget", kind: "read", rawInput: String(args?.title ?? "").slice(0, 120) }),
  })
}

export function apply(ctx, env = process.env) {
  if (!ctx?.tools?.register) throw new Error("kriya-inline-ui: the DSH seam ctx.tools is missing; widgets can't load.")
  const rec = env.KRIYA_RUN_RECORD === "on"
  const note = (exec, fields) => {
    const cwd = exec?.agent?.session?.header?.cwd
    if (rec && cwd) record(cwd, exec.agent.session.id, "widget", fields)
  }
  const told = new Set()
  ctx.on?.("agent/created", ({ agent }) => {
    const id = agent?.session?.id
    const cwd = agent?.session?.header?.cwd
    if (!rec || !id || !cwd || told.has(id)) return
    told.add(id)
    record(cwd, id, "engine", { engine: "inline-ui" })
  })
  ctx.tools.register(widgetTool({ note }))
  ctx.inject?.(["connection"], (web) => web.effect(() => web.connection.fetch.register({ path: MEDIA_ROUTE, methods: ["GET"], requestBody: "buffered", fetch: mediaRoute() })))
}

export { WidgetError }
