// Kriya Harness live step checklist & collapsible activity bar, browser half.
// Registered through DSH's documented `conversation.input.dock` seam (Option B;
// `conversation.chat.flow` is a non-wrappable single slot with unexported internals
// on @deepseek-ai/dsh@0.2.1-rc.5). Strictly off unless KRIYA_ACTIVITY_UI=on.
// Brand tokens only (--dsw-alias-*, --kh-*); no DSH names in user-facing copy.
window.__ModuleLoader__.load({
  id: "@kriya-ai/harness-activity-ui",
  factory: (require) => {
    const React = require("react")
    const { useCallback, useEffect, useId, useMemo, useRef, useState } = React
    const h = React.createElement

    const PLUGIN = "@kriya-ai/harness-activity-ui"
    const API = "api/kriya.activity"
    const POLL_RUNNING_MS = 1000
    const POLL_IDLE_MS = 4000
    const SHOW_RAW_STORAGE_KEY = "kriya.activity-ui.showRaw"
    const ACTIVE_TURN_RE = /^\d+$/
    const HIDE_ATTR = "data-kh-ac-hide-process"
    const PROTECTED_SELECTOR = [
      '[data-tool="ask_user_question"]',
      '[data-chat-group-part="response"]',
      '[data-chat-flow-kind="turn-error"]',
      '[data-chat-flow-kind="turn-max-tokens"]',
      '[data-chat-flow-kind="model-retry"]',
      '[data-chat-flow-kind="question-reply"]',
      '[data-chat-flow-kind="command-input"]',
      '[data-chat-flow-kind="workflow-run"]',
    ].join(",")
    const OBSERVED_ATTRS = [
      "data-chat-turn",
      "data-chat-flow-kind",
      "data-chat-group-part",
      "data-tool",
      "data-turn-process",
      "data-chat-running",
      "data-step-process",
    ]

    function parseShowRaw(value) {
      return value === "1" || value === "true"
    }

    function readShowRaw() {
      try {
        return typeof localStorage !== "undefined" ? parseShowRaw(localStorage.getItem(SHOW_RAW_STORAGE_KEY)) : false
      } catch {
        return false
      }
    }

    function writeShowRaw(next) {
      try {
        if (typeof localStorage !== "undefined") localStorage.setItem(SHOW_RAW_STORAGE_KEY, next ? "1" : "0")
      } catch {
        // Storage unavailable (private mode or restricted surface); in-memory state still applies
      }
    }

    function detectActiveTurn({ hasRunning, turns = [], closedTurns = new Set() } = {}) {
      if (!hasRunning) return null
      let lastTurn = null
      for (let i = turns.length - 1; i >= 0; i--) {
        const raw = turns[i]
        const value = raw === null || raw === undefined ? "" : String(raw)
        if (ACTIVE_TURN_RE.test(value)) {
          lastTurn = value
          break
        }
      }
      if (lastTurn === null) return null
      if (closedTurns instanceof Set ? closedTurns.has(lastTurn) : Array.isArray(closedTurns) && closedTurns.includes(lastTurn)) {
        return null
      }
      return lastTurn
    }

    function classifyProcessRow({ turn = null, activeTurn = null, isRunningIndicator = false, isStepProcess = false, flowKind = "", groupPart = "", hasProtected = false } = {}) {
      if (isRunningIndicator) return "hide"
      if (activeTurn === null || activeTurn === "") return "keep"
      const turnKey = turn === null || turn === undefined ? "" : String(turn)
      if (turnKey !== String(activeTurn)) return "keep"
      if (isStepProcess) return hasProtected ? "hide-inner" : "hide"
      if (flowKind === "assistant-step" && groupPart === "reasoning") return "hide"
      if (flowKind === "tool-call" && !hasProtected) return "hide"
      return "keep"
    }

    function elementHasProtected(el) {
      if (!el) return false
      if (typeof el.matches === "function" && el.matches(PROTECTED_SELECTOR)) return true
      return Boolean(typeof el.querySelector === "function" && el.querySelector(PROTECTED_SELECTOR))
    }

    function clearQuietMarks(root) {
      if (!root) return
      const marked = root.querySelectorAll?.(`[${HIDE_ATTR}]`) ?? []
      for (const el of marked) el.removeAttribute(HIDE_ATTR)
    }

    function syncQuietFlow(root) {
      if (!root) return null
      const flow = root.querySelector?.('[data-slot="conversation.chat.flow"]')
      if (!flow) {
        clearQuietMarks(root)
        return null
      }
      const hasRunning = Boolean(flow.querySelector?.(":scope > [data-chat-running]"))
      const closedTurns = new Set()
      for (const el of flow.querySelectorAll?.("[data-turn-process]") ?? []) {
        const val = el.getAttribute?.("data-turn-process")
        if (val !== null && val !== "") closedTurns.add(val)
      }
      const children = [...(flow.children ?? [])]
      const turns = children.map((el) => el.getAttribute?.("data-chat-turn"))
      const activeTurn = detectActiveTurn({ hasRunning, turns, closedTurns })

      const shouldHide = new Set()
      for (const el of children) {
        const verdict = classifyProcessRow({
          turn: el.getAttribute?.("data-chat-turn"),
          activeTurn,
          isRunningIndicator: Boolean(el.hasAttribute?.("data-chat-running")),
          isStepProcess: Boolean(el.hasAttribute?.("data-step-process")),
          flowKind: el.getAttribute?.("data-chat-flow-kind") ?? "",
          groupPart: el.getAttribute?.("data-chat-group-part") ?? "",
          hasProtected: elementHasProtected(el),
        })
        if (verdict === "hide") {
          shouldHide.add(el)
        } else if (verdict === "hide-inner") {
          const content = el.querySelector?.("[data-step-process-content]")
          for (const inner of content?.children ?? []) {
            const innerVerdict = classifyProcessRow({
              turn: activeTurn,
              activeTurn,
              isRunningIndicator: false,
              isStepProcess: false,
              flowKind: inner.getAttribute?.("data-chat-flow-kind") ?? "",
              groupPart: inner.getAttribute?.("data-chat-group-part") ?? "",
              hasProtected: elementHasProtected(inner),
            })
            if (innerVerdict === "hide") shouldHide.add(inner)
          }
        }
      }

      for (const el of root.querySelectorAll?.(`[${HIDE_ATTR}]`) ?? []) {
        if (!shouldHide.has(el)) el.removeAttribute(HIDE_ATTR)
      }
      for (const el of shouldHide) {
        if (el.getAttribute?.(HIDE_ATTR) !== "true") el.setAttribute(HIDE_ATTR, "true")
      }
      return activeTurn
    }

    function formatElapsed(ms) {
      if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "0s"
      const totalSec = Math.floor(ms / 1000)
      if (totalSec < 60) return `${totalSec}s`
      const totalMin = Math.floor(totalSec / 60)
      if (totalMin < 60) return `${totalMin}m ${String(totalSec % 60).padStart(2, "0")}s`
      return `${Math.floor(totalMin / 60)}h ${String(totalMin % 60).padStart(2, "0")}m`
    }

    function formatToolMs(ms) {
      if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return ""
      if (ms < 1000) return `${Math.round(ms)}ms`
      return formatElapsed(ms)
    }

    const CSS = `
/* The composer is the later sibling. Never raise the dock above its overlay anchor. */
[class*="_card"]:has(button[aria-label="Add files or run commands"]) [role="option"],
button[aria-label="Add files or run commands"], button[aria-label^="Work mode:"] {
  min-height: 44px;
  min-width: 44px;
}
.kh-ac-notice { padding: 6px 12px; overflow-wrap: anywhere; max-height: 15vh; overflow: auto; }
.kh-ac-dock {
  box-sizing: border-box;
  width: calc(100% - var(--dsh-composer-side-clearance, 16px) * 2 - var(--dsh-composer-dock-inset, 8px) * 2);
  max-width: calc(var(--dsh-composer-card-max-width, 780px) - var(--dsh-composer-dock-inset, 8px) * 2);
  margin: 0 auto 12px;
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 1.4;
}
.kh-ac-card {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-lg, 14px);
  background: var(--dsw-alias-bg-layer-1);
  box-shadow: var(--kh-rim, none);
  overflow: hidden;
  container-type: inline-size;
}
.kh-ac-card[data-tone="error"] { border-color: var(--dsw-alias-state-error-primary); }
.kh-ac-card[data-tone="warn"] { border-color: var(--dsw-alias-state-warn-primary); }
.kh-ac-head {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  min-height: 44px;
  padding: 6px 12px;
  display: flex;
  align-items: center;
  gap: 8px;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.kh-ac-head:hover { background: var(--dsw-alias-interactive-bg-hover); }
.kh-ac-head:focus-visible,
.kh-ac-step-btn:focus-visible,
.kh-ac-link:focus-visible,
.kh-ac-row-btn:focus-visible {
  outline: 2px solid var(--dsw-alias-link);
  outline-offset: -2px;
  box-shadow: inset 0 0 0 2px var(--dsw-alias-link);
}
.kh-ac-head:focus-visible {
  border-radius: calc(var(--dsw-radius-lg, 14px) - 1px);
}
.kh-ac-icon {
  flex: none;
  width: 18px;
  height: 18px;
  display: inline-grid;
  place-items: center;
  color: var(--dsw-alias-label-tertiary);
}
.kh-ac-icon.pass { color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 72%, var(--dsw-alias-label-primary)); }
.kh-ac-icon.done { color: var(--dsw-alias-label-secondary); }
.kh-ac-icon.running { color: var(--dsw-alias-link); }
.kh-ac-icon.fail, .kh-ac-icon.warn { color: var(--dsw-alias-state-warn-label); }
.kh-ac-icon.blocked, .kh-ac-icon.error { color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 72%, var(--dsw-alias-label-primary)); }
.kh-ac-spin { animation: kh-ac-rotate 1s linear infinite; transform-origin: center; }
@keyframes kh-ac-rotate { to { transform: rotate(360deg); } }
.kh-ac-title {
  flex: 1 1 auto;
  min-width: 0;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.kh-ac-meta {
  flex: 0 1 auto;
  min-width: 0;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--dsw-alias-label-secondary);
  font-family: var(--ds-font-family-code, ui-monospace, monospace);
  font-variant-numeric: tabular-nums;
  font-size: 12px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.kh-ac-timer {
  flex: none;
  color: var(--dsw-alias-label-secondary);
  font-family: var(--ds-font-family-code, ui-monospace, monospace);
  font-variant-numeric: tabular-nums;
  font-size: 12px;
  white-space: nowrap;
}
.kh-ac-meta + .kh-ac-timer {
  padding-left: 8px;
  border-left: 1px solid var(--dsw-alias-border-l2);
}
.kh-ac-pill {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font-size: 11px;
  font-weight: 560;
  line-height: 1.3;
  white-space: nowrap;
}
.kh-ac-pill.pass { border-color: var(--dsw-alias-state-success-primary); }
.kh-ac-pill.fail, .kh-ac-pill.warn { border-color: var(--dsw-alias-state-warn-primary); }
.kh-ac-pill.blocked, .kh-ac-pill.error { border-color: var(--dsw-alias-state-error-primary); }
.kh-ac-chev {
  flex: none;
  width: 16px;
  height: 16px;
  display: inline-grid;
  place-items: center;
  color: var(--dsw-alias-label-secondary);
  transition: transform 0.16s ease-out;
}
.kh-ac-chev[data-open="true"] { transform: rotate(90deg); }
.kh-ac-list {
  list-style: none;
  margin: 0;
  padding: 0 0 4px;
  border-top: 1px solid var(--dsw-alias-border-l1);
  max-height: 280px;
  overflow-y: auto;
}
.kh-ac-step {
  box-sizing: border-box;
  min-width: 0;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
}
.kh-ac-step:last-child { border-bottom: 0; }
.kh-ac-step-row, .kh-ac-step-btn {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  min-height: 38px;
  padding: 7px 12px;
  display: flex;
  align-items: center;
  gap: 8px;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
}
.kh-ac-step-btn { min-height: 44px; cursor: pointer; }
.kh-ac-step-btn:hover { background: var(--dsw-alias-interactive-bg-hover); }
.kh-ac-step-title {
  flex: 1 1 auto;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--dsw-alias-label-primary);
}
.kh-ac-step[data-status="skipped"] .kh-ac-step-title,
.kh-ac-step[data-status="pending"] .kh-ac-step-title {
  color: var(--dsw-alias-label-secondary);
}
.kh-ac-step-right {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--dsw-alias-label-secondary);
  font-family: var(--ds-font-family-code, ui-monospace, monospace);
  font-variant-numeric: tabular-nums;
  font-size: 11px;
  white-space: nowrap;
}
.kh-ac-fail-box {
  margin: 0 12px 8px 36px;
  padding: 8px 10px;
  border-left: 3px solid var(--dsw-alias-state-warn-primary);
  border-radius: 6px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  overflow-wrap: anywhere;
}
.kh-ac-step[data-status="blocked"] .kh-ac-fail-box {
  border-left-color: var(--dsw-alias-state-error-primary);
}
.kh-ac-link {
  align-self: flex-start;
  min-height: 44px;
  min-width: 44px;
  padding: 0 12px;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: transparent;
  color: var(--dsw-alias-link);
  font: inherit;
  font-size: 12px;
  font-weight: 560;
  cursor: pointer;
}
.kh-ac-link:hover { background: var(--dsw-alias-interactive-bg-hover); }
.kh-ac-row {
  box-sizing: border-box;
  min-width: 0;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
}
.kh-ac-row:last-child { border-bottom: 0; }
.kh-ac-row-line, .kh-ac-row-btn {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  min-height: 36px;
  padding: 6px 12px;
  display: flex;
  align-items: center;
  gap: 8px;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 13px;
  text-align: left;
}
.kh-ac-row-btn { min-height: 44px; cursor: pointer; }
.kh-ac-row-btn:hover { background: var(--dsw-alias-interactive-bg-hover); }
.kh-ac-cat {
  flex: none;
  min-width: 52px;
  text-align: center;
  padding: 1px 6px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-family: var(--ds-font-family-code, ui-monospace, monospace);
  font-size: 11px;
  font-weight: 500;
}
.kh-ac-detail {
  margin: 0 12px 8px 36px;
  padding: 6px 10px;
  border-radius: 6px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-family: var(--ds-font-family-code, ui-monospace, monospace);
  font-size: 12px;
  line-height: 1.45;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 110px;
  overflow-y: auto;
}
.kh-ac-subbar {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 4px 12px 8px;
  border-top: 1px solid var(--dsw-alias-border-l1);
}
.kh-ac-drawer-bar {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 44px;
  padding: 4px 8px 4px 12px;
  border-top: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
}
.kh-ac-drawer-label {
  min-width: 0;
  color: var(--dsw-alias-label-secondary);
  font-family: var(--ds-font-family-code, ui-monospace, monospace);
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.kh-ac-raw-btn {
  flex: none;
  min-height: 44px;
  min-width: 44px;
  padding: 0 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 10px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
}
.kh-ac-raw-btn:hover { background: var(--dsw-alias-interactive-bg-hover); }
.kh-ac-raw-btn[aria-pressed="true"] {
  border-color: var(--dsw-alias-link);
  background: var(--dsw-alias-bg-layer-2);
}
.kh-ac-raw-btn:focus-visible {
  outline: 2px solid var(--dsw-alias-link);
  outline-offset: -2px;
  box-shadow: inset 0 0 0 2px var(--dsw-alias-link);
}
/* Option 1A quiet mode: collapse duplicate active-turn process rows and running banner
   to zero-height in-flow boxes (never display: none) so ChatView's binary search stays
   strictly monotonic. Uses only semantic data-* attributes — zero hashed class names. */
[data-conversation-content][data-kh-ac-quiet="on"] [data-slot="conversation.chat.flow"] > [data-chat-running],
[data-conversation-content][data-kh-ac-quiet="on"] [data-slot="conversation.chat.flow"] [${HIDE_ATTR}="true"] {
  height: 0 !important;
  min-height: 0 !important;
  max-height: 0 !important;
  flex: none !important;
  margin: 0 !important;
  padding: 0 !important;
  border: 0 !important;
  font-size: 0 !important;
  line-height: 0 !important;
  overflow: hidden !important;
  visibility: hidden !important;
  pointer-events: none !important;
}
.kh-ac-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}
@container (max-width: 480px) {
  .kh-ac-tel-wide { display: none; }
  .kh-ac-meta + .kh-ac-timer { padding-left: 0; border-left: 0; }
}
@media (max-width: 520px) {
  .kh-ac-tel-wide { display: none; }
  .kh-ac-meta + .kh-ac-timer { padding-left: 0; border-left: 0; }
  .kh-ac-head { padding: 6px 10px; gap: 6px; }
  .kh-ac-step-row, .kh-ac-step-btn, .kh-ac-row-line, .kh-ac-row-btn { padding: 7px 10px; gap: 6px; }
  .kh-ac-fail-box, .kh-ac-detail { margin-left: 12px; margin-right: 10px; }
}
@media (prefers-reduced-motion: reduce) {
  .kh-ac-spin { animation: none; }
  .kh-ac-chev { transition: none; }
}
`

    function installStyles() {
      const tag = document.createElement("style")
      tag.dataset.plugin = PLUGIN
      tag.textContent = CSS
      document.head.appendChild(tag)
      return () => tag.remove()
    }

    // Crisp non-color-only SVG icons
    function StatusIcon({ status, size = 16 }) {
      const cls = `kh-ac-icon ${status}`
      if (status === "pass" || status === "verified") {
        return h(
          "span",
          { className: "kh-ac-icon pass", "aria-hidden": true },
          h(
            "svg",
            { width: size, height: size, viewBox: "0 0 16 16", fill: "none" },
            h("circle", { cx: 8, cy: 8, r: 7, fill: "currentColor" }),
            h("path", { d: "M5 8.2 7.1 10.3 11.2 5.9", stroke: "var(--dsw-alias-label-primary-inverted)", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round" }),
          ),
        )
      }
      if (status === "done") {
        return h(
          "span",
          { className: "kh-ac-icon done", "aria-hidden": true },
          h(
            "svg",
            { width: size, height: size, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round", strokeLinejoin: "round" },
            h("circle", { cx: 8, cy: 8, r: 6.2 }),
            h("path", { d: "M5.3 8.1 7.2 10 10.8 6.2" }),
          ),
        )
      }
      if (status === "in_progress" || status === "running") {
        return h(
          "span",
          { className: "kh-ac-icon running", "aria-hidden": true },
          h(
            "svg",
            { className: "kh-ac-spin", width: size, height: size, viewBox: "0 0 16 16", fill: "none" },
            h("circle", { cx: 8, cy: 8, r: 6, stroke: "currentColor", strokeWidth: 1.8, strokeOpacity: 0.25 }),
            h("path", { d: "M8 2a6 6 0 0 1 6 6", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round" }),
          ),
        )
      }
      if (status === "fail" || status === "warn") {
        return h(
          "span",
          { className: "kh-ac-icon fail", "aria-hidden": true },
          h(
            "svg",
            { width: size, height: size, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round" },
            h("path", { d: "M8 2.2 14 13H2Z" }),
            h("path", { d: "M8 6.2v3.3M8 11.4h.01" }),
          ),
        )
      }
      if (status === "blocked" || status === "error") {
        return h(
          "span",
          { className: "kh-ac-icon error", "aria-hidden": true },
          h(
            "svg",
            { width: size, height: size, viewBox: "0 0 16 16", fill: "none" },
            h("circle", { cx: 8, cy: 8, r: 7, fill: "currentColor" }),
            h("path", { d: "M5.5 5.5 10.5 10.5M10.5 5.5 5.5 10.5", stroke: "var(--dsw-alias-label-primary-inverted)", strokeWidth: 1.7, strokeLinecap: "round" }),
          ),
        )
      }
      if (status === "skipped") {
        return h(
          "span",
          { className: cls, "aria-hidden": true },
          h("svg", { width: size, height: size, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round" }, h("circle", { cx: 8, cy: 8, r: 6, strokeDasharray: "2.5 2.5" }), h("path", { d: "M5.4 8h5.2" })),
        )
      }
      return h(
        "span",
        { className: cls, "aria-hidden": true },
        h("svg", { width: size, height: size, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: 1.5 }, h("circle", { cx: 8, cy: 8, r: 6, strokeDasharray: status === "built" ? "2 2" : undefined })),
      )
    }

    const Chevron = ({ open }) =>
      h(
        "span",
        { className: "kh-ac-chev", "data-open": String(open), "aria-hidden": true },
        h("svg", { width: 14, height: 14, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round" }, h("path", { d: "M6 3.5 10.5 8 6 12.5" })),
      )

    const STATE_WORD = {
      pass: "Verified",
      done: "Done",
      in_progress: "Running",
      pending: "Pending",
      fail: "Failed",
      blocked: "Blocked",
      skipped: "Skipped",
      built: "Unchecked",
      error: "Failed",
    }

    function openProgressTab(ctx) {
      try {
        ctx?.get?.("sidebarRight")?.openTab("kriya-progress")
      } catch {
        // Right sidebar unavailable in this surface
      }
    }

    function useActivity(sessionId, runningHint) {
      const [data, setData] = useState(null)
      const [error, setError] = useState(null)
      // The session on screen now: an answer for one the person already left is dropped
      const current = useRef(sessionId)
      current.current = sessionId
      useEffect(() => {
        setData(null)
        setError(null)
      }, [sessionId])

      const load = useCallback(async () => {
        if (!sessionId) return
        const asked = sessionId
        try {
          const res = await fetch(`${API}?${new URLSearchParams({ session: sessionId })}`, { credentials: "same-origin" })
          if (current.current !== asked) return
          if (res.status === 404) {
            setData(null)
            setError(null)
            return
          }
          const body = await res.json().catch(() => ({}))
          if (current.current !== asked) return
          if (!res.ok) throw new Error(body.error || `Kriya answered ${res.status}.`)
          setData(body)
          setError(null)
        } catch (e) {
          if (current.current === asked) setError(e?.message ?? "Activity unavailable.")
        }
      }, [sessionId])

      useEffect(() => {
        if (!sessionId) {
          setData(null)
          setError(null)
          return
        }
        load()
        const isActive = Boolean(runningHint || data?.running)
        const interval = isActive ? POLL_RUNNING_MS : POLL_IDLE_MS
        const timer = setInterval(() => {
          if (typeof document === "undefined" || !document.hidden) load()
        }, interval)
        const onVis = () => {
          if (!document.hidden) load()
        }
        if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVis)
        return () => {
          clearInterval(timer)
          if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVis)
        }
      }, [sessionId, runningHint, data?.running, load])

      return { data, error, load }
    }

    const openTabLabel = () => (typeof globalThis !== "undefined" && globalThis.__kriyaTracks ? "Open Proof" : "Open Progress")

    function StepChecklist({ steps, stepCounts, verdict, onOpenProof }) {
      const listId = useId()
      const [open, setOpen] = useState(true)
      const [openFailures, setOpenFailures] = useState({})
      const isPlan = steps[0]?.source === "plan"
      const headerLabel = isPlan
        ? `Steps · ${stepCounts.done} of ${stepCounts.total} done`
        : `To-dos · ${stepCounts.done} of ${stepCounts.total} done`
      const tone = stepCounts.blocked > 0 ? "error" : stepCounts.failed > 0 ? "warn" : "default"

      const toggleFail = (n) => setOpenFailures((prev) => ({ ...prev, [n]: !prev[n] }))

      return h(
        "div",
        { className: "kh-ac-card", "data-tone": tone, "data-kriya-checklist": true },
        h(
          "button",
          {
            type: "button",
            className: "kh-ac-head",
            "aria-expanded": open,
            "aria-controls": listId,
            onClick: () => setOpen((v) => !v),
          },
          h(StatusIcon, {
            status:
              stepCounts.blocked > 0
                ? "blocked"
                : stepCounts.failed > 0
                  ? "fail"
                  : isPlan && stepCounts.total > 0 && stepCounts.verified === stepCounts.total
                    ? "pass"
                    : stepCounts.active > 0
                      ? "in_progress"
                      : stepCounts.done === stepCounts.total && stepCounts.total > 0
                        ? "done"
                        : "pending",
          }),
          h("span", { className: "kh-ac-title" }, headerLabel),
          isPlan && verdict?.status === "verified" && !verdict?.stale
            ? h("span", { className: "kh-ac-pill pass" }, verdict.starter ? `Starter check: ${verdict.starter}` : verdict.approved ? `Verified, ${verdict.approved} approved by you` : "Verified")
            : stepCounts.blocked > 0
              ? h("span", { className: "kh-ac-pill blocked" }, "Blocked")
              : stepCounts.failed > 0
                ? h("span", { className: "kh-ac-pill fail" }, "Failed")
                : !isPlan
                  ? h("span", { className: "kh-ac-pill" }, "Unverified")
                  : null,
          h(Chevron, { open }),
        ),
        open &&
          h(
            "ul",
            { id: listId, className: "kh-ac-list", "aria-label": isPlan ? "Verified plan steps" : "To-do items" },
            ...steps.map((step) => {
              const expandable = step.status === "fail" || step.status === "blocked"
              const expanded = Boolean(openFailures[step.n])
              const detailId = `${listId}-f-${step.n}`
              const statusWord = STATE_WORD[step.status] ?? step.status
              const inner = [
                h(StatusIcon, { key: "i", status: step.status, size: 15 }),
                h("span", { key: "t", className: "kh-ac-step-title", title: step.title }, step.title),
                h(
                  "span",
                  { key: "r", className: "kh-ac-step-right" },
                  step.attempts > 1 ? h("span", { className: "kh-ac-pill", "aria-label": `Attempt ${step.attempts} of ${step.maxAttempts}` }, `${step.attempts}/${step.maxAttempts}`) : null,
                  step.durationMs > 0 ? h("span", null, formatToolMs(step.durationMs)) : null,
                  step.status === "fail" || step.status === "blocked" || step.status === "skipped" || step.status === "built"
                    ? h("span", { className: `kh-ac-pill ${step.status === "blocked" ? "blocked" : step.status === "fail" ? "fail" : ""}` }, statusWord)
                    : h("span", { className: "kh-ac-sr" }, statusWord),
                ),
              ]
              return h(
                "li",
                { key: step.n, className: "kh-ac-step", "data-status": step.status },
                expandable
                  ? h(
                      "button",
                      {
                        type: "button",
                        className: "kh-ac-step-btn",
                        "aria-expanded": expanded,
                        "aria-controls": detailId,
                        onClick: () => toggleFail(step.n),
                      },
                      ...inner,
                      h(Chevron, { open: expanded }),
                    )
                  : h("div", { className: "kh-ac-step-row" }, ...inner),
                expandable &&
                  expanded &&
                  h(
                    "div",
                    { id: detailId, className: "kh-ac-fail-box", role: "region", "aria-label": `Step ${step.n} failure details` },
                    h(
                      "div",
                      null,
                      step.exitCode !== undefined ? `Exit ${step.exitCode}` : step.timedOut ? "Timed out" : statusWord,
                      step.failureKind && step.failureKind !== step.failureSummary ? ` · ${step.failureKind}` : "",
                    ),
                    step.failureSummary && h("div", null, step.failureSummary),
                    onOpenProof && h("button", { type: "button", className: "kh-ac-link", onClick: onOpenProof }, openTabLabel()),
                  ),
              )
            }),
          ),
      )
    }

    function subagentSummary(subagents) {
      if (!subagents?.length) return null
      const active = subagents.filter((s) => s.status === "running" || s.status === "verifying").length
      const verifying = subagents.filter((s) => s.status === "verifying").length
      const noun = subagents.every((s) => s.part) ? "part" : "subagent"
      const parts = [`${subagents.length} ${noun}${subagents.length === 1 ? "" : "s"}`]
      if (verifying > 0) parts.push(`${verifying} verifying`)
      else if (active > 0) parts.push(`${active} running`)
      const failed = subagents.filter((s) => s.status === "error").length
      if (failed > 0) parts.push(`${failed} failed`)
      return parts.join(" · ")
    }

    function ActivityBar({ data, runningHint, showRaw, onToggleRaw, onOpenProof }) {
      const drawerId = useId()
      const toggleRef = useRef(null)
      const [open, setOpen] = useState(false)
      const [openRows, setOpenRows] = useState({})
      const [tick, setTick] = useState(() => Date.now())

      const isRunning = Boolean(data?.running || runningHint)
      useEffect(() => {
        if (!isRunning) return
        setTick(Date.now())
        const id = setInterval(() => {
          if (typeof document === "undefined" || !document.hidden) setTick(Date.now())
        }, 1000)
        return () => clearInterval(id)
      }, [isRunning])

      const onKeyDown = useCallback((e) => {
        if (e.key === "Escape" && open) {
          e.stopPropagation()
          setOpen(false)
          toggleRef.current?.focus?.()
        }
      }, [open])

      const elapsedMs = isRunning && data?.startedAt ? Math.max(data.elapsedMs ?? 0, tick - data.startedAt) : (data?.elapsedMs ?? 0)
      const tone =
        data?.status === "blocked"
          ? "error"
          : data?.status === "failed" || data?.status === "needs_you"
            ? "warn"
            : "default"
      const telParts = []
      if (data?.telemetry?.tools > 0) telParts.push(`${data.telemetry.tools} tool${data.telemetry.tools === 1 ? "" : "s"}${data.telemetry.failed ? ` (${data.telemetry.failed} failed)` : ""}`)
      if (data?.telemetry?.tokensLabel) telParts.push("Lead "+data.telemetry.leadLabel+" · Total including subagents "+data.telemetry.tokensLabel)
      if (typeof data?.telemetry?.cacheHitPct === "number") telParts.push(`${data.telemetry.cacheHitPct}% cache`)
      const subText = subagentSummary(data?.subagents)

      const iconState =
        data?.status === "blocked"
          ? "blocked"
          : data?.status === "failed"
            ? "fail"
            : data?.status === "needs_you"
              ? "warn"
              : isRunning
                ? "running"
                : data?.stepCounts?.total > data?.stepCounts?.done
                  ? "pending"
                  : "done"

      const headline = data?.label || (isRunning ? "Working" : "Done")
      const toggleRow = (id) => setOpenRows((prev) => ({ ...prev, [id]: !prev[id] }))

      return h(
        "div",
        { className: "kh-ac-card", "data-tone": tone, "data-kriya-activity-bar": true, onKeyDown },
        h(
          "button",
          {
            ref: toggleRef,
            type: "button",
            className: "kh-ac-head",
            "aria-expanded": open,
            "aria-controls": drawerId,
            onClick: () => setOpen((v) => !v),
          },
          h(StatusIcon, { status: iconState }),
          h("span", { className: "kh-ac-title", title: headline }, headline),
          // "Failed · step 3" and "Blocked" already say it
          data?.status === "needs_you" && data.attention && h("span", { className: "kh-ac-pill fail" }, data.attention.text),
          subText && h("span", { className: "kh-ac-pill kh-ac-tel-wide" }, subText),
          telParts.length > 0 && h("span", { className: "kh-ac-meta kh-ac-tel-wide" }, telParts.join(" · ")),
          (elapsedMs > 0 || isRunning) && h("span", { className: "kh-ac-timer" }, isRunning ? formatElapsed(elapsedMs) : formatToolMs(elapsedMs)),
          h(Chevron, { open }),
        ),
        open &&
          h(
            "div",
            { id: drawerId, role: "region", "aria-label": "Activity timeline" },
            h(
              "div",
              { className: "kh-ac-drawer-bar" },
              h(
                "span",
                { className: "kh-ac-drawer-label" },
                showRaw
                  ? "Raw shown"
                  : data?.activities?.length > 0
                    ? `${data.activities.length} item${data.activities.length === 1 ? "" : "s"}`
                    : "Activity",
              ),
              onToggleRaw &&
                h(
                  "button",
                  {
                    type: "button",
                    className: "kh-ac-raw-btn",
                    "aria-pressed": Boolean(showRaw),
                    "data-kriya-raw-toggle": true,
                    onClick: onToggleRaw,
                  },
                  showRaw ? "Hide raw steps" : "Show raw steps",
                ),
            ),
            data?.subagents?.length > 0 &&
              h(
                "div",
                { className: "kh-ac-subbar", role: "group", "aria-label": data.subagents.every((s) => s.part) ? "Swarm parts" : "Subagents" },
                ...data.subagents.map((sub) =>
                  h(
                    "span",
                    { key: sub.id, className: `kh-ac-pill ${sub.status === "error" ? "blocked" : ""}`, title: sub.last || sub.label },
                    `${sub.label} · ${sub.word ? sub.word : sub.status === "done" ? "done" : sub.status === "verifying" ? "verifying" : sub.status === "error" ? "failed" : "running"}`,
                  ),
                ),
              ),
            data?.activities?.length > 0
              ? h(
                  "ul",
                  { className: "kh-ac-list" },
                  ...data.activities.map((item) => {
                    const extra = item.errorSummary || (item.details?.length > 1 ? item.details.join("\n") : item.detail)
                    const hasExtra = Boolean(extra && extra !== item.label)
                    const expanded = Boolean(openRows[item.id])
                    const rowDetailId = `${drawerId}-${item.id}`
                    const rowInner = [
                      h(StatusIcon, { key: "i", status: item.status === "stopped" ? "pending" : item.status === "running" ? "running" : item.status === "error" ? "error" : "done", size: 14 }),
                      h("span", { key: "c", className: "kh-ac-cat" }, item.category),
                      h("span", { key: "l", className: "kh-ac-step-title", title: item.label }, item.label),
                      h(
                        "span",
                        { key: "t", className: "kh-ac-step-right" },
                        item.durationMs !== null && item.durationMs >= 0 ? formatToolMs(item.durationMs) : item.status === "running" ? "…" : "",
                      ),
                    ]
                    return h(
                      "li",
                      { key: item.id, className: "kh-ac-row" },
                      hasExtra
                        ? h(
                            "button",
                            { type: "button", className: "kh-ac-row-btn", "aria-expanded": expanded, "aria-controls": rowDetailId, onClick: () => toggleRow(item.id) },
                            ...rowInner,
                            h(Chevron, { open: expanded }),
                          )
                        : h("div", { className: "kh-ac-row-line" }, ...rowInner),
                      hasExtra && expanded && h("div", { id: rowDetailId, className: "kh-ac-detail" }, extra),
                    )
                  }),
                )
              : h(
                  "div",
                  { className: "kh-ac-row-line", style: { borderTop: "1px solid var(--dsw-alias-border-l1)", color: "var(--dsw-alias-label-secondary)" } },
                  isRunning ? "Working — activity will appear here as steps run." : "No tool activity recorded for this session yet.",
                  data?.attention?.detail ? ` ${data.attention.detail}` : "",
                  onOpenProof && data?.stepCounts?.total > 0
                    ? h("button", { type: "button", className: "kh-ac-link", style: { marginLeft: "auto" }, onClick: onOpenProof }, openTabLabel())
                    : null,
                ),
          ),
      )
    }

    let HOST_CTX = null

    function ActivityDock({ sessionId, session, useProjection, useSessionStatus }) {
      const runningHint = Boolean(session?.running)
      const fallbackTodos = useProjection ? useProjection("todos") ?? [] : []
      const statusMap = useSessionStatus ? useSessionStatus((s) => s) : undefined
      const pending = statusMap?.get?.(sessionId)?.pendingInteraction
      const { data } = useActivity(sessionId, runningHint)
      const [announced, setAnnounced] = useState("")
      const [showRaw, setShowRaw] = useState(readShowRaw)
      const dockRef = useRef(null)
      const lastKeyRef = useRef("")

      const toggleRaw = useCallback(() => {
        setShowRaw((prev) => {
          const next = !prev
          writeShowRaw(next)
          return next
        })
      }, [])

      const effective = useMemo(() => {
        if (data?.steps?.length) return data
        if (fallbackTodos.length > 0) {
          const steps = fallbackTodos
            .filter((t) => t && typeof t.content === "string" && t.content.trim())
            .map((t, i) => ({
              n: i + 1,
              title: t.content.slice(0, 96),
              status: t.status === "completed" ? "done" : (data?.running ?? runningHint) && t.status === "in_progress" ? "in_progress" : "pending",
              verified: false,
              attempts: 0,
              maxAttempts: 4,
              source: "todos",
            }))
          const stepCounts = {
            total: steps.length,
            done: steps.filter((s) => s.status === "done").length,
            verified: 0,
            active: steps.filter((s) => s.status === "in_progress").length,
            failed: 0,
            blocked: 0,
            skipped: 0,
            pending: steps.filter((s) => s.status === "pending").length,
          }
          return {
            ...(data ?? { status: runningHint ? "running" : "done", running: runningHint, activities: [], subagents: [], telemetry: { tools: 0, tokensLabel: null, cacheHitPct: null }, elapsedMs: 0 }),
            steps,
            stepCounts,
            hasContent: true,
          }
        }
        return data
      }, [data, fallbackTodos, runningHint])

      const merged = useMemo(() => {
        if (!effective && !pending && !runningHint) return null
        const base = effective ?? {
          sessionId,
          status: runningHint ? "running" : "idle",
          running: runningHint,
          label: runningHint ? "Working" : "",
          elapsedMs: 0,
          steps: [],
          stepCounts: { total: 0, done: 0, verified: 0, active: 0, failed: 0, blocked: 0, skipped: 0, pending: 0 },
          activities: [],
          subagents: [],
          telemetry: { tools: 0, tokensLabel: null, cacheHitPct: null },
          hasContent: runningHint,
        }
        if (pending?.kind) {
          return {
            ...base,
            status: "needs_you",
            attention: { kind: String(pending.kind).toLowerCase().includes("question") ? "question" : "approval", text: "Needs you" },
            label: String(pending.kind).toLowerCase().includes("question") ? "Waiting for your answer" : "Waiting for your approval",
            hasContent: true,
          }
        }
        return base
      }, [effective, pending, runningHint, sessionId])

      useEffect(() => {
        if (!merged) return
        const key = `${merged.status}:${merged.stepCounts?.done ?? 0}/${merged.stepCounts?.total ?? 0}:${merged.attention?.kind ?? ""}`
        if (lastKeyRef.current === key) return
        lastKeyRef.current = key
        if (merged.status === "needs_you") setAnnounced("Needs your input.")
        else if (merged.status === "blocked") setAnnounced("A step is blocked.")
        else if (merged.status === "failed") setAnnounced(`${merged.label}.`)
        else if (merged.status === "running") setAnnounced("Working.")
        else if (merged.status === "done") setAnnounced(`${merged.label || "Done"}.`)
      }, [merged?.status, merged?.stepCounts?.done, merged?.stepCounts?.total, merged?.attention?.kind])

      const hasDock = Boolean(sessionId && merged?.hasContent && (merged.stopNotice || (merged.steps?.length ?? 0) > 0 || merged.running || (merged.activities?.length ?? 0) > 0 || merged.attention || (merged.subagents?.length ?? 0) > 0 || merged.status === "done"))

      // Option 1A: hide duplicate active-turn process rows and running banner inside this
      // conversation pane while quiet mode is active (default). Survives Chat <-> Trajectory
      // tab switches by observing [data-conversation-content], never mutates React nodes, and
      // clears every mark immediately when the turn finishes, showRaw turns on, or unmounting.
      useEffect(() => {
        if (!hasDock || typeof document === "undefined") return
        const root = dockRef.current?.closest?.("[data-conversation-content]")
        if (!root) return
        if (showRaw) {
          delete root.dataset.khAcQuiet
          clearQuietMarks(root)
          return
        }
        root.dataset.khAcQuiet = "on"
        let rafId = null
        const runSync = () => {
          rafId = null
          syncQuietFlow(root)
        }
        const schedule = () => {
          if (rafId !== null) return
          if (typeof requestAnimationFrame === "function") rafId = requestAnimationFrame(runSync)
          else runSync()
        }
        runSync()
        const obs = typeof MutationObserver === "function" ? new MutationObserver(schedule) : null
        obs?.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: OBSERVED_ATTRS })
        return () => {
          if (rafId !== null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId)
          obs?.disconnect()
          delete root.dataset.khAcQuiet
          clearQuietMarks(root)
        }
      }, [hasDock, sessionId, showRaw])

      if (!hasDock) return null

      const showChecklist = merged.steps?.length > 0
      const showBar = Boolean(merged.running || merged.activities?.length > 0 || merged.attention || merged.subagents?.length > 0 || merged.status === "done")

      const onOpenProof = () => openProgressTab(HOST_CTX)

      return h(
        "section",
        { ref: dockRef, className: "kh-ac-dock", "aria-label": "Execution progress" },
        h("div", { className: "kh-ac-sr", role: "status", "aria-live": "polite" }, announced),
        merged.stopNotice && h("div", { className: "kh-ac-notice", role: "status" }, merged.stopNotice),
        showChecklist && h(StepChecklist, { steps: merged.steps, stepCounts: merged.stepCounts, verdict: merged.verdict, onOpenProof }),
        showBar && h(ActivityBar, { data: merged, runningHint, showRaw, onToggleRaw: toggleRaw, onOpenProof }),
      )
    }

    const inject = ["slots"]

    function apply(ctx) {
      HOST_CTX = ctx
      if (typeof document !== "undefined") ctx.effect(installStyles, "kriya-activity-ui: styles")
      ctx.slots.inject("conversation.input.dock", () =>
        ctx.slots.register(
          { name: "conversation.input.dock", id: "todo", order: 0, priority: -10 },
          ActivityDock,
        ),
      )
    }

    return { apply, inject, ActivityDock, StepChecklist, ActivityBar, formatElapsed, API, SHOW_RAW_STORAGE_KEY, parseShowRaw, detectActiveTurn, classifyProcessRow, syncQuietFlow, clearQuietMarks }
  },
})
