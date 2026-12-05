// The relay's care for this computer's model (src/gateway-proxy.js, owner 2026-12-03):
//   - thinking: a builder's first attempt from a precise step (mechanical work) runs without the
//     model's thinking; the lead, and a builder retrying after a failed check, think. Ollama's
//     OpenAI-compatible API takes reasoning_effort "none" for that (checked on Ollama 0.40.19: its
//     `think: false` is ignored there). KRIYA_LOCAL_THINK=on always thinks, off never does;
//   - tool calls: a small model's slightly broken arguments (code fences, trailing commas, bare
//     keys, Python literals) are repaired before DSH sees them; anything still unparseable passes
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

/** A tool call's arguments as JSON text: unchanged when they parse, else repaired when that's possible */
export function repairArguments(text) {
  const raw = String(text ?? "").trim()
  if (!raw) return "{}"
  const parses = (s) => {
    try {
      const v = JSON.parse(s)
      return v && typeof v === "object" && !Array.isArray(v)
    } catch {
      return false
    }
  }
  if (parses(raw)) return text
  let s = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "")
  const start = s.indexOf("{")
  const end = s.lastIndexOf("}")
  if (start >= 0 && end > start) s = s.slice(start, end + 1)
  const steps = [
    (x) => x,
    (x) => x.replace(/,\s*([}\]])/g, "$1"),
    (x) => x.replace(/([{,]\s*)([A-Za-z_][\w-]*)\s*:/g, '$1"$2":'),
    (x) => x.replace(/:\s*True\b/g, ": true").replace(/:\s*False\b/g, ": false").replace(/:\s*None\b/g, ": null"),
  ]
  let candidate = s
  for (const step of steps) {
    candidate = step(candidate)
    if (parses(candidate)) return candidate
  }
  return text
}

/**
 * An SSE stream's tool-call fragments held back and sent once, repaired, just before the chunk that
 * finishes the answer; every other event passes through as it came. A model that called a tool but
 * said "stop" finishes with "tool_calls", which is what it did.
 * @returns {TransformStream<Uint8Array, Uint8Array>}
 */
export function repairingStream() {
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  let buffer = ""
  const calls = []
  let flushed = false
  const emitCalls = (controller, template) => {
    if (flushed || !calls.length) return
    flushed = true
    const tool_calls = calls.map((c, index) => ({ index, ...(c.id && { id: c.id }), type: "function", function: { name: c.name, arguments: repairArguments(c.arguments) } }))
    const chunk = { ...template, choices: [{ index: 0, delta: { tool_calls }, finish_reason: null }] }
    controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`))
  }
  let template = { object: "chat.completion.chunk" }
  const handle = (event, controller) => {
    const data = event.split("\n").find((l) => l.startsWith("data:"))?.slice(5).trim()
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
        const i = Number.isInteger(f?.index) ? f.index : calls.length
        calls[i] ??= { id: undefined, name: "", arguments: "" }
        if (f.id) calls[i].id = f.id
        if (f.function?.name) calls[i].name += f.function.name
        if (typeof f.function?.arguments === "string") calls[i].arguments += f.function.arguments
      }
      const { tool_calls: _held, ...delta } = choice.delta
      const rest = Object.keys(delta).some((k) => delta[k] !== undefined && delta[k] !== null && delta[k] !== "")
      if (!rest && !choice.finish_reason && !value.usage) return
      value = { ...value, choices: [{ ...choice, delta }] }
    }
    if (choice?.finish_reason) {
      emitCalls(controller, template)
      if (calls.length && choice.finish_reason === "stop") value = { ...value, choices: [{ ...value.choices[0], finish_reason: "tool_calls" }] }
    }
    controller.enqueue(encoder.encode(`data: ${JSON.stringify(value)}\n\n`))
  }
  return new TransformStream({
    transform(chunk, controller) {
      buffer += decoder.decode(chunk, { stream: true })
      let at
      while ((at = buffer.indexOf("\n\n")) >= 0) {
        const event = buffer.slice(0, at)
        buffer = buffer.slice(at + 2)
        if (event.trim()) handle(event, controller)
      }
    },
    flush(controller) {
      buffer += decoder.decode()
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
