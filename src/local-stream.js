// The relay's care for this computer's model (src/gateway-proxy.js, owner 2026-12-03):
//   - thinking: a builder's first attempt from a precise step (mechanical work) runs without the
//     model's thinking; the lead, and a builder retrying after a failed check, think. Ollama's
//     OpenAI-compatible API takes reasoning_effort "none" for that (checked on Ollama 0.40.19: its
//     `think: false` is ignored there). KRIYA_LOCAL_THINK=on always thinks, off never does;
//   - tool calls: a small model's slightly broken arguments (code fences, trailing commas, bare
//     keys, Python literals; a provider's markup between fields) are repaired before DSH sees them; anything still unparseable passes
//     on unchanged, so DSH reports it to the model as before;
//   - one request at a time (localQueue): two local calls on a 16 GB machine fight for memory.

// Our own builder prompt's words (src/loop.js builderPrompt): a builder, and a builder retrying
const BUILDER = "Do only this step, then stop."
const RETRY = "The previous attempt failed the project's check"

const textOf = (content) => (typeof content === "string" ? content : Array.isArray(content) ? content.map((p) => (typeof p?.text === "string" ? p.text : "")).join("\n") : "")

/** Whether this local request runs without thinking (the request's own first user message decides) */
export function quietThinking(value, env = process.env) {
  const mode = env.KRIYA_LOCAL_THINK
  if (mode === "on") return false
  if (mode === "off") return true
  const first = textOf((value?.messages ?? []).find((m) => m?.role === "user")?.content)
  return first.includes(BUILDER) && !first.includes(RETRY)
}

/** The local request's body, with thinking off where quietThinking says so; the same buffer otherwise */
export function withThinking(body, env = process.env) {
  let value
  try {
    value = JSON.parse(body.toString("utf8"))
  } catch {
    return body
  }
  if (!quietThinking(value, env) || value.reasoning_effort !== undefined) return body
  return Buffer.from(JSON.stringify({ ...value, reasoning_effort: "none" }))
}

const LITERALS = { True: "true", False: "false", None: "null" }
const CONTROL = { "\n": "\\n", "\r": "\\r", "\t": "\\t" }

/**
 * Almost-JSON as JSON, in one pass that knows where strings are: outside them trailing commas go, bare keys get
 * quotes, Python's literals become JSON's and single-quoted strings double-quoted ones; inside them only raw
 * control characters are escaped (a multi-line file sent as is) and `\'` loses its backslash. Text in a string is
 * never read as syntax, and nothing missing is made up: a cut-off object stays unparseable.
 */
export function tidyJson(text) {
  let out = ""
  // The last character outside strings that isn't a space
  let last = ""
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '"' || (c === "'" && /[{[,:]/.test(last))) {
      out += '"'
      for (i++; i < text.length && text[i] !== c; i++) {
        const x = text[i]
        if (x === "\\") {
          const next = text[++i] ?? ""
          out += next === "'" ? "'" : `\\${next}`
        } else out += x === '"' ? '\\"' : x < " " ? (CONTROL[x] ?? `\\u${x.charCodeAt(0).toString(16).padStart(4, "0")}`) : x
      }
      if (i < text.length) out += '"'
      last = '"'
      continue
    }
    const word = /[A-Za-z_]/.test(c) ? /^[A-Za-z_][\w-]*/.exec(text.slice(i, i + 200))[0] : ""
    if (word) {
      const key = /[{,]/.test(last) && /^\s*:/.test(text.slice(i + word.length, i + word.length + 50))
      out += key ? `"${word}"` : Object.hasOwn(LITERALS, word) ? LITERALS[word] : word
      i += word.length - 1
      last = "w"
      continue
    }
    if (c === "," && /^\s*[}\]]/.test(text.slice(i + 1, i + 200))) continue
    out += c
    if (c.trim()) last = c
  }
  return out
}

const isObjectJson = (s) => {
  try {
    const v = JSON.parse(s)
    return Boolean(v) && typeof v === "object" && !Array.isArray(v)
  } catch {
    return false
  }
}

// What a call writes, runs or says can hold this markup as its own text, and never makes a field
const PAYLOAD = new Set(["content", "new_string", "old_string", "text", "code", "patch", "body", "message", "command", "sandbox_permissions", "justification"])
const FIELD = /<\/arg_value>\s*<arg_key>(\w+)<\/arg_key>(?:\s|<\/arg_key>|<arg_value>)*/

/**
 * GLM writes a call as `<arg_key>name</arg_key><arg_value>…</arg_value>`. When one opening tag is missing, some
 * providers read everything after it as part of the field before (LIVE-33): the call parses, its later fields are
 * gone, and the model can't see why. Here they become fields again, as the model wrote them; undefined when there
 * are none, or when one of them arrived as well.
 */
function unpackFields(args) {
  let out
  for (const [field, value] of Object.entries(args)) {
    if (typeof value !== "string" || PAYLOAD.has(field) || !FIELD.test(value)) continue
    const [own, ...rest] = value.split(new RegExp(FIELD, "g"))
    out ??= { ...args }
    out[field] = own
    for (let i = 0; i < rest.length; i += 2) {
      const name = rest[i]
      if (Object.hasOwn(out, name) || PAYLOAD.has(name)) return undefined
      const text = rest[i + 1].replace(/\s*<\/arg_value>\s*$/, "").trim()
      try {
        out[name] = JSON.parse(text)
      } catch {
        out[name] = text
      }
    }
  }
  return out
}

/** A tool call's arguments as JSON text: unchanged when they parse, else repaired when that's possible */
export function repairArguments(text) {
  const raw = String(text ?? "").trim()
  if (!raw) return "{}"
  if (isObjectJson(raw)) {
    const unpacked = raw.includes("arg_key") ? unpackFields(JSON.parse(raw)) : undefined
    return unpacked ? JSON.stringify(unpacked) : text
  }
  let s = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "")
  const start = s.indexOf("{")
  const end = s.lastIndexOf("}")
  if (start >= 0 && end > start) s = s.slice(start, end + 1)
  if (isObjectJson(s)) return s
  const tidy = tidyJson(s)
  return isObjectJson(tidy) ? tidy : text
}

const SEP = /\r?\n\r?\n/
const dataOf = (event) => event.split(/\r?\n/).find((l) => l.startsWith("data:"))?.slice(5).trim()
const parsedOf = (event) => {
  const data = dataOf(event)
  if (!data || data === "[DONE]") return { done: data === "[DONE]" }
  try {
    return { value: JSON.parse(data) }
  } catch {
    return {}
  }
}

/**
 * An SSE stream's tool-call fragments held back and sent once, repaired, just before the chunk that
 * finishes the answer; every other event passes through as it came. A model that called a tool but
 * said "stop" finishes with "tool_calls", which is what it did.
 * passthrough (own models and Kriya's gateway): from the first tool-call fragment, events are held as they
 * came until the answer finishes, then forwarded byte for byte when every call's arguments parse (valid
 * streams are never altered); only a stream with broken arguments is rewritten, as above.
 * @returns {TransformStream<Uint8Array, Uint8Array>}
 */
export function repairingStream({ passthrough = false } = {}) {
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  let buffer = ""
  // By the stream's own index (sparse or out of order), sent compacted 0, 1, 2…
  const calls = new Map()
  let flushed = false
  const emitCalls = (controller, template) => {
    if (flushed || !calls.size) return
    flushed = true
    const tool_calls = [...calls.entries()].sort((a, b) => a[0] - b[0]).map(([, c], index) => ({ index, ...(c.id && { id: c.id }), type: "function", function: { name: c.name, arguments: repairArguments(c.arguments) } }))
    const chunk = { ...template, choices: [{ index: 0, delta: { tool_calls }, finish_reason: null }] }
    controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`))
  }
  let template = { object: "chat.completion.chunk" }
  const nextIndex = () => (calls.size ? Math.max(...calls.keys()) + 1 : 0)
  const handle = (event, controller) => {
    const data = dataOf(event)
    if (!data) return controller.enqueue(encoder.encode(`${event}\n\n`))
    if (data === "[DONE]") {
      emitCalls(controller, template)
      return controller.enqueue(encoder.encode(`${event}\n\n`))
    }
    let value
    try {
      value = JSON.parse(data)
    } catch {
      return controller.enqueue(encoder.encode(`${event}\n\n`))
    }
    const choice = value?.choices?.[0]
    if (value?.id) template = { id: value.id, object: value.object ?? "chat.completion.chunk", created: value.created, model: value.model }
    const fragments = choice?.delta?.tool_calls
    if (Array.isArray(fragments)) {
      for (const f of fragments) {
        // A negative or non-integer index names no call: that fragment is dropped
        if (f?.index !== undefined && !(Number.isInteger(f.index) && f.index >= 0)) continue
        const i = f?.index ?? nextIndex()
        if (!calls.has(i)) calls.set(i, { id: undefined, name: "", arguments: "" })
        const call = calls.get(i)
        if (f.id) call.id = f.id
        if (f.function?.name) call.name += f.function.name
        if (typeof f.function?.arguments === "string") call.arguments += f.function.arguments
      }
      const { tool_calls: _held, ...delta } = choice.delta
      const rest = Object.keys(delta).some((k) => delta[k] !== undefined && delta[k] !== null && delta[k] !== "")
      if (!rest && !choice.finish_reason && !value.usage) return
      value = { ...value, choices: [{ ...choice, delta }] }
    }
    if (choice?.finish_reason) {
      emitCalls(controller, template)
      if (calls.size && choice.finish_reason === "stop") value = { ...value, choices: [{ ...value.choices[0], finish_reason: "tool_calls" }] }
    }
    controller.enqueue(encoder.encode(`data: ${JSON.stringify(value)}\n\n`))
  }
  // passthrough: the held events, as { text, raw }
  let held = null
  const ends = ({ done, value }) => Boolean(done || value?.choices?.[0]?.finish_reason)
  const broken = (events) => {
    const args = new Map()
    for (const { text } of events)
      for (const f of parsedOf(text).value?.choices?.[0]?.delta?.tool_calls ?? []) {
        const i = Number.isInteger(f?.index) ? f.index : `n${args.size}`
        if (typeof f?.function?.arguments === "string") args.set(i, (args.get(i) ?? "") + f.function.arguments)
      }
    return [...args.values()].some((a) => a.trim() !== "" && (!isObjectJson(a.trim()) || repairArguments(a) !== a))
  }
  const settle = (controller) => {
    const events = held
    held = null
    if (!broken(events)) return controller.enqueue(encoder.encode(events.map((e) => e.raw).join("")))
    for (const e of events) if (e.text.trim()) handle(e.text, controller)
    emitCalls(controller, template)
  }
  const take = (text, raw, controller) => {
    if (!passthrough) return text.trim() && handle(text, controller)
    const parsed = parsedOf(text)
    if (!held && !Array.isArray(parsed.value?.choices?.[0]?.delta?.tool_calls)) return controller.enqueue(encoder.encode(raw))
    held ??= []
    held.push({ text, raw })
    if (ends(parsed)) settle(controller)
  }
  return new TransformStream({
    transform(chunk, controller) {
      buffer += decoder.decode(chunk, { stream: true })
      for (let m = SEP.exec(buffer); m; m = SEP.exec(buffer)) {
        const end = m.index + m[0].length
        take(buffer.slice(0, m.index), buffer.slice(0, end), controller)
        buffer = buffer.slice(end)
      }
    },
    flush(controller) {
      buffer += decoder.decode()
      if (passthrough) {
        if (buffer) take(buffer, buffer, controller)
        if (held) settle(controller)
        return
      }
      if (buffer.trim()) handle(buffer.trim(), controller)
      emitCalls(controller, template)
    },
  })
}

/** One local request at a time: `run(work)` starts `work` after every earlier one settled */
export function localQueue() {
  let tail = Promise.resolve()
  let waiting = 0
  return {
    waiting: () => waiting,
    run(work) {
      waiting += 1
      const turn = tail.then(() => {
        waiting -= 1
        return work()
      })
      tail = turn.catch(() => {})
      return turn
    },
  }
}
