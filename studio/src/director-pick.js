// The Director picker: which of the person's own models directs the cut, which does the small
// steps, and how much intelligence to spend (fast, balanced, max). It talks only to the Host's
// /director routes, which see model ids and names, never a key. A frontier model chosen here plans
// every cut, story and fix while Kriya isn't connected (or always, with "use my model").

import { api, clear, h } from "./dom.js"

const LEVEL = {
  fast: ["Fast", "The worker model answers every step. Cheapest and quickest; simpler cuts."],
  balanced: ["Balanced", "The head model plans and fixes; the worker does the small steps."],
  max: ["Max", "The head model answers every step and is asked to think harder. Frontier cuts, frontier spend."],
}

/** The line the button shows: where the Director runs now */
export function directorLabel(view) {
  const s = view?.status
  if (!s || s.mode === "kriya") return "Director: Kriya"
  if (s.mode === "none") return "Director: choose a model"
  return `Director: ${s.label.replace(/^[^·]*·\s*/, "")} · ${LEVEL[s.level ?? "balanced"][0]}`
}

/** @param {{ onChange?: (view: object) => void }} [options] */
export function createDirectorPicker({ onChange = () => {} } = {}) {
  let view = null
  const button = h("button", { type: "button", class: "btn director-pick", "aria-haspopup": "dialog", onclick: () => open() }, "Director")
  const refresh = async () => {
    try {
      view = await api("GET", "/director")
      button.textContent = directorLabel(view)
      onChange(view)
    } catch {
      button.textContent = "Director"
    }
    return view
  }

  async function open() {
    await refresh()
    if (!view) return
    const note = h("p", { class: "note", role: "status" })
    const options = (none) => [h("option", { value: "" }, none), ...view.models.map((m) => h("option", { value: m.id }, m.name)), h("option", { value: "local" }, "Local model (Ollama, LM Studio)")]
    const head = h("select", { id: "director-head", class: "field select" }, options("Head: my first model"))
    const worker = h("select", { id: "director-worker", class: "field select" }, options("Worker: my local model, else the head"))
    head.querySelector('option[value="local"]')?.remove()
    head.value = view.choice.head ?? ""
    worker.value = view.choice.worker ?? ""
    let level = view.choice.level
    const levelButtons = Object.entries(LEVEL).map(([key, [label]]) =>
      h("button", { type: "button", class: "btn", "aria-pressed": String(key === level), dataset: { level: key }, onclick: () => setLevel(key) }, label),
    )
    const levelNote = h("p", { class: "note" })
    const setLevel = (key) => {
      level = key
      for (const b of levelButtons) b.setAttribute("aria-pressed", String(b.dataset.level === key))
      levelNote.textContent = LEVEL[key][1]
    }
    setLevel(level)
    const ownBox = h("input", { type: "checkbox", id: "director-own" })
    ownBox.checked = view.choice.own
    // Add a model by its id, from a provider whose key is saved (OpenRouter lists hundreds)
    const provider = h("select", { id: "director-provider", class: "field select", "aria-label": "Provider" }, view.providers.map((p) => h("option", { value: p.id }, p.name)))
    const list = h("datalist", { id: "director-catalog" })
    const modelId = h("input", { id: "director-model", class: "field", list: "director-catalog", placeholder: "Model id, e.g. anthropic/claude-opus-5.5", autocomplete: "off", spellcheck: "false" })
    const fill = async () => {
      clear(list)
      if (!provider.value) return
      try {
        const { models } = await api("GET", `/director/catalog/${encodeURIComponent(provider.value)}`)
        list.append(...models.slice(0, 600).map((id) => h("option", { value: id })))
      } catch {
        // Suggestions only: an id can still be typed
      }
    }
    provider.addEventListener("change", fill)
    const add = h("button", {
      type: "button",
      class: "btn",
      onclick: async () => {
        if (!modelId.value.trim()) return (note.textContent = "Type a model id first.")
        try {
          const before = new Set(view.models.map((m) => m.id))
          view = await api("POST", "/director/models", { provider: provider.value, model: modelId.value.trim() })
          const added = view.models.find((m) => !before.has(m.id))
          for (const select of [head, worker]) {
            const keep = select.value
            clear(select).append(...options(select === head ? "Head: my first model" : "Worker: my local model, else the head"))
            if (select === head) select.querySelector('option[value="local"]')?.remove()
            select.value = keep
          }
          if (added) head.value = added.id
          note.textContent = added ? `Added ${added.name}. It's chosen as the head; save to use it.` : "That model is already in your list."
          modelId.value = ""
        } catch (error) {
          note.textContent = error.message
        }
      },
    }, "Add model")
    // An API key, saved on this computer the way Kriya Harness saves it; the Studio only ever sees its last four characters
    function keyForm() {
      const keys = view.keys ?? []
      const keyProvider = h("select", { id: "director-key-provider", class: "field select", "aria-label": "Key provider" }, keys.map((p) => h("option", { value: p.id }, p.saved ? `${p.name} (…${p.last4})` : p.name)))
      const secret = h("input", { id: "director-key", class: "field", type: "password", autocomplete: "off", spellcheck: "false", placeholder: "API key", "aria-label": "API key" })
      const getKey = h("a", { class: "note", target: "_blank", rel: "noopener noreferrer" }, "Get a key")
      const link = () => {
        const url = keys.find((p) => p.id === keyProvider.value)?.keysUrl
        if (url) getKey.setAttribute("href", url)
        else getKey.removeAttribute("href")
      }
      keyProvider.addEventListener("change", link)
      link()
      const save = h("button", {
        type: "button",
        class: "btn",
        onclick: async () => {
          if (!secret.value.trim()) return (note.textContent = "Paste the key first.")
          try {
            view = await api("POST", "/director/key", { provider: keyProvider.value, key: secret.value })
            secret.value = ""
            dialog.close()
            await open()
          } catch (error) {
            note.textContent = error.message
          }
        },
      }, "Save key")
      return h("details", view.providers.length ? {} : { open: "" }, h("summary", {}, "Add an API key"), h("div", { class: "row tight" }, keyProvider, secret, save), getKey)
    }
    const dialog = h(
      "dialog",
      { class: "picker director-dialog", "aria-label": "The Director's model" },
      h("h2", {}, "The Director"),
      h("p", { class: "note" }, "The model that plans your cut, chooses the story and fixes what the checks find. A stronger model makes stronger editing decisions; it also costs more on your own key."),
      h("label", { for: "director-head", class: "label-mono" }, "Head (plans and fixes)"),
      head,
      h("label", { for: "director-worker", class: "label-mono" }, "Worker (small steps)"),
      worker,
      h("div", { class: "label-mono", id: "director-level-label" }, "Intelligence"),
      h("div", { class: "row tight", role: "group", "aria-labelledby": "director-level-label" }, ...levelButtons),
      levelNote,
      h("label", { class: "inline", for: "director-own" }, ownBox, " Use my model even when Kriya is connected (my key, my spend)"),
      view.providers.length
        ? h("details", {}, h("summary", {}, "Add a model by id"), h("div", { class: "row tight" }, provider, modelId, add), list)
        : h("p", { class: "note" }, "No API key is saved yet. Add one below (OpenRouter has frontier models), or start Ollama or LM Studio."),
      keyForm(),
      note,
      h(
        "div",
        { class: "row end" },
        h("button", { type: "button", class: "btn", onclick: () => dialog.close() }, "Cancel"),
        h("button", {
          type: "button",
          class: "btn primary",
          onclick: async () => {
            try {
              view = await api("PUT", "/director", { head: head.value || null, worker: worker.value || null, level, own: ownBox.checked })
              button.textContent = directorLabel(view)
              onChange(view)
              dialog.close()
            } catch (error) {
              note.textContent = error.message
            }
          },
        }, "Save"),
      ),
    )
    dialog.addEventListener("close", () => dialog.remove())
    document.body.append(dialog)
    dialog.showModal()
    fill()
  }

  refresh()
  return { el: button, refresh, open }
}
