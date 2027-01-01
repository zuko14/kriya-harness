// Video, browser half (Harness 4.x, H4-42; Kriya-Tavi docs/kriya-harness/upgrade_4.0/VIDEO_SPACE_SPEC.md §3): one page,
// two tools that share nothing. Video Agent is paper: a project opens as its own footage, each clip as wide as it is
// long, then a brief to write and a button. The Editing Studio is a dark room in both themes; its button calls the
// Studio's own route, as its own page does. Every write is the person's click. Shared page styles: plugins/brand
// (`.kh-page`).
window.__ModuleLoader__.load({
  id: "@kriya-ai/harness-video",
  factory: (require) => {
    const React = require("react")
    const { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } = React
    const h = React.createElement

    const PLUGIN = "@kriya-ai/harness-video"
    const PANEL_ID = "kriya-video"
    const LABEL = "Video"
    const API = "api/kriya.video"
    // The Studio's own route (plugins/edit): called the way its own page calls it, and nothing else of it is known here
    const STUDIO = "api/kriya.edit.launch"
    const STUDIO_LEFT = "kriya-edit-left"
    const STUDIO_ROW = "kriya-edit"
    const BEAT_MS = 3000
    const SLOW = 6
    const FRAMES = 24

    const CSS = `
/* With .kh-page in front where a shared page style sets the same thing: which plugin's styles come last isn't fixed */
.kh-vd { container-type: inline-size; }
.kh-vd .kh-page-seg > button { min-height: 44px; }
.kh-page .kh-vd-mono { font-family: var(--ds-font-family-code, ui-monospace, monospace); font-size: 13px; line-height: 18px; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.kh-page .kh-page-ctl.kh-vd-mono { font-size: 14px; }
.kh-page .kh-vd-name { font-family: var(--dsw-font-family-brand); font-size: 24px; line-height: 30px; font-weight: 420; font-variation-settings: "opsz" 48; letter-spacing: -0.016em; overflow-wrap: anywhere; margin: 0; }

.kh-page .kh-vd-name.lead { font-size: 30px; line-height: 36px; font-weight: 400; font-variation-settings: "opsz" 60; letter-spacing: -0.02em; }

/* The two halves */
.kh-vd-halves { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(120px, 100%), 1fr)); gap: 4px; padding: 4px; border-radius: 20px; background: var(--kh-well, var(--dsw-alias-bg-layer-1)); }
.kh-vd-half { box-sizing: border-box; display: grid; grid-template-columns: 56px minmax(0, 1fr); gap: 2px 16px; align-items: center; min-height: 84px; padding: 14px 18px; border: 0; border-radius: 16px; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 13px; line-height: 18px; text-align: left; cursor: pointer; transition: background-color .2s var(--kh-ease, ease), color .2s var(--kh-ease, ease); }
.kh-vd-half > svg { grid-row: 1 / 3; width: 56px; height: 40px; }
.kh-vd-half > b { align-self: end; font-family: var(--dsw-font-family-brand); font-size: 20px; line-height: 26px; font-weight: 460; font-variation-settings: "opsz" 36; letter-spacing: -0.012em; color: var(--dsw-alias-label-primary); }
.kh-vd-half > span { align-self: start; text-wrap: pretty; }
.kh-vd-half:hover { background: var(--dsw-alias-interactive-bg-hover); }
.kh-vd-half[aria-selected="true"] { background: var(--kh-chip, var(--dsw-alias-bg-layer-2)); box-shadow: var(--kh-rim, inset 0 0 0 1px var(--dsw-alias-border-l3)), 0 1px 2px var(--kh-shade, transparent), 0 8px 20px -14px var(--kh-shade, transparent); }
.kh-vd-half.studio[aria-selected="true"] { background: #122427; color: #c5beb1; box-shadow: inset 0 0 0 1px rgb(242 234 223 / .14); }
.kh-vd-half.studio[aria-selected="true"] > b { color: #f2eadf; }

/* Tools, one line */
.kh-vd-tools { display: flex; flex-wrap: wrap; gap: 0 4px; align-items: center; margin: 0; padding: 0; list-style: none; }
.kh-vd-tool { all: unset; box-sizing: border-box; display: inline-flex; align-items: center; gap: 8px; min-height: 44px; padding: 0 10px; border-radius: 10px; font-family: var(--ds-font-family-code, ui-monospace, monospace); font-size: 13px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
button.kh-vd-tool { cursor: pointer; text-decoration: underline; text-decoration-color: var(--dsw-alias-border-l4, currentColor); text-underline-offset: 4px; }
.kh-vd-link { font-family: inherit; color: var(--dsw-alias-link); }
button.kh-vd-tool:hover, .kh-vd-tool[aria-expanded="true"] { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.kh-vd-tool i { flex: none; box-sizing: border-box; width: 8px; height: 8px; border-radius: 50%; border: 1.5px solid var(--dsw-alias-label-secondary); }
.kh-vd-tool i.ready { border: 0; background: var(--dsw-alias-state-success-primary); }
.kh-vd-tool i.needed { border-color: var(--dsw-alias-state-warn-primary); }
.kh-vd-hint { display: flex; flex-wrap: wrap; gap: 8px 14px; align-items: center; padding: 8px 8px 8px 16px; border-radius: 12px; background: var(--kh-well, var(--dsw-alias-bg-layer-1)); }
.kh-vd-hint > span { flex: 1 1 260px; min-width: 0; }

/* The strip: each clip as wide as it is long */
.kh-vd-strip { display: flex; gap: 3px; min-width: 0; margin: 0; padding: 4px 4px 8px; list-style: none; border-radius: 16px; background: var(--kh-well, var(--dsw-alias-bg-layer-1)); overflow-x: auto; overscroll-behavior-x: contain; scrollbar-width: thin; }
.kh-vd-strip > li { flex: none; min-width: 0; }
.kh-vd-clip { all: unset; box-sizing: border-box; display: block; width: 100%; cursor: pointer; }
.kh-page button.kh-vd-clip:focus-visible { outline: none; }
.kh-page .kh-vd-clip:focus-visible .kh-vd-face { outline: 2px solid var(--dsw-alias-link); outline-offset: -2px; }
.kh-vd-tape { height: 9px; margin: 0 2px 3px; color: var(--dsw-alias-label-secondary); background: repeating-linear-gradient(90deg, currentColor 0 1px, transparent 1px var(--tick)); opacity: .6; }
.kh-vd-face { position: relative; display: flex; gap: 1px; height: 104px; border-radius: 8px; overflow: hidden; background: #1a2d30; color: #f2eadf; box-shadow: inset 0 0 0 1px rgb(242 234 223 / .1); }
.kh-vd-face > :is(video, img) { flex: 1 1 0; min-width: 0; width: 0; height: 100%; object-fit: cover; pointer-events: none; }
.kh-vd-face > svg { position: absolute; left: 10px; top: 10px; width: 18px; height: 18px; }
.kh-vd-face.audio { background: repeating-linear-gradient(90deg, #e7a46d 0 7px, transparent 7px 12px) 0 50% / 100% 2px no-repeat, #1a2d30; }
.kh-vd-clip[aria-pressed="true"] .kh-vd-face::after { content: ""; position: absolute; inset: 0; border-radius: inherit; box-shadow: inset 0 0 0 3px var(--dsw-alias-link), inset 0 0 0 4px #f2eadf; }
.kh-vd-clip > span { display: block; margin-top: 6px; padding: 0 2px; overflow: hidden; text-overflow: clip; white-space: nowrap; font-family: var(--ds-font-family-code, ui-monospace, monospace); font-size: 12px; line-height: 16px; font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-secondary); }
.kh-vd-clip:hover > span, .kh-vd-clip[aria-pressed="true"] > span { color: var(--dsw-alias-label-primary); }
.kh-vd-mini { display: flex; gap: 2px; height: 34px; border-radius: 8px; overflow: hidden; }
.kh-vd-mini i { flex: 1 1 0; min-width: 2px; background: color-mix(in srgb, var(--dsw-alias-link) 52%, var(--dsw-alias-bg-layer-1)); }
.kh-vd-mini i:nth-child(even) { background: color-mix(in srgb, var(--dsw-alias-link) 34%, var(--dsw-alias-bg-layer-1)); }
.kh-vd-mini i.audio { background: repeating-linear-gradient(90deg, var(--dsw-alias-state-warn-primary) 0 5px, transparent 5px 9px) 0 50% / 100% 2px no-repeat, var(--kh-well, var(--dsw-alias-bg-layer-2)); }
.kh-vd-mini.none { box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l3); }

.kh-vd-open { all: unset; cursor: pointer; }
.kh-vd-open::after { content: ""; position: absolute; inset: 0; border-radius: 16px; }
.kh-page button.kh-vd-open:focus-visible { outline: none; }
.kh-page .kh-vd-open:focus-visible::after { outline: 2px solid var(--dsw-alias-link); outline-offset: 2px; }
.kh-page .kh-vd-bin { position: relative; display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.3fr); gap: 10px 28px; align-items: center; padding: 18px 20px; transition: background-color .18s var(--kh-ease, ease); }
.kh-page .kh-vd-bin:hover { background: var(--kh-chip-hover, var(--dsw-alias-bg-layer-2)); }
.kh-vd-bin > div { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.kh-page .kh-vd-path { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; direction: rtl; text-align: left; }
.kh-page .kh-vd-back { align-self: flex-start; margin: -8px 0 -14px -12px; }

/* A clip's details */
.kh-vd-look { display: grid; grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); gap: 20px 28px; align-items: start; padding: 16px; border-radius: 20px; background: var(--kh-glass-thick, var(--dsw-alias-bg-layer-1)); box-shadow: var(--kh-rim, inset 0 0 0 1px var(--dsw-alias-border-l2)); }
.kh-vd-look :is(video, img) { display: block; width: 100%; max-height: 420px; border-radius: 12px; background: #0b1517; object-fit: contain; }
.kh-vd-look audio { width: 100%; }
.kh-vd-none { display: grid; place-items: center; min-height: 160px; padding: 20px; border-radius: 12px; background: #122427; color: #d8d1c4; text-align: center; text-wrap: balance; }
.kh-vd-facts { margin: 0; display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 8px 18px; }
.kh-vd-facts dt { color: var(--dsw-alias-label-secondary); font-size: 13px; line-height: 20px; }
.kh-vd-facts dd { margin: 0; font-family: var(--ds-font-family-code, ui-monospace, monospace); font-size: 13px; line-height: 20px; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }

/* The brief */
.kh-vd-brief { display: flex; flex-direction: column; gap: 14px; padding: 20px; border-radius: 22px; background: var(--kh-glass-thick, var(--dsw-alias-bg-layer-1)); box-shadow: var(--kh-rim, inset 0 0 0 1px var(--dsw-alias-border-l2)), 0 1px 2px var(--kh-shade, transparent), 0 18px 40px -32px var(--kh-shade, transparent); }
.kh-vd-brief textarea.kh-page-ctl { min-height: 124px; font-size: 15px; line-height: 23px; }
.kh-vd-foot { display: flex; flex-wrap: wrap; gap: 10px 12px; align-items: center; justify-content: space-between; }
.kh-vd-pick { display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-width: 48px; min-height: 44px; max-width: 100%; box-sizing: border-box; padding: 0 14px; border: 0; border-radius: 999px; background: transparent; box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l3); color: var(--dsw-alias-label-secondary); font: inherit; font-size: 13px; font-weight: 500; cursor: pointer; }
.kh-vd-pick:hover { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-interactive-bg-hover); }
.kh-vd-pick[aria-pressed="true"] { background: color-mix(in srgb, var(--dsw-alias-link) 14%, transparent); box-shadow: inset 0 0 0 1.5px var(--dsw-alias-link); color: var(--dsw-alias-label-primary); }
.kh-vd-pick:disabled { opacity: .55; cursor: default; }
.kh-vd-two { display: grid; grid-template-columns: minmax(0, 1fr); gap: 28px 32px; align-items: start; }

/* What was made */
.kh-vd-made { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(190px, 100%), 1fr)); gap: 14px; margin: 0; padding: 0; list-style: none; }
.kh-vd-made .kh-vd-face { height: auto; aspect-ratio: 16 / 10; border-radius: 12px; }
.kh-vd-made .kh-vd-face > :is(video, img) { object-fit: contain; background: #0b1517; }
.kh-vd-made .kh-vd-clip > span { white-space: normal; overflow-wrap: anywhere; }

/* A style, as a specimen */
.kh-vd-spec { display: grid; grid-template-columns: 112px minmax(0, 1fr); gap: 14px 20px; padding: 20px; border-radius: 20px; background: var(--kh-glass-thick, var(--dsw-alias-bg-layer-1)); box-shadow: var(--kh-rim, inset 0 0 0 1px var(--dsw-alias-border-l2)), 0 1px 2px var(--kh-shade, transparent); min-width: 0; }
.kh-vd-spec.wait { box-shadow: inset 0 0 0 1.5px var(--kh-warn-edge, var(--dsw-alias-state-warn-primary)); }
.kh-vd-spec > div:not(.kh-vd-wide) { min-width: 0; display: flex; flex-direction: column; gap: 8px; }
.kh-vd-spec > .kh-vd-wide { grid-column: 1 / -1; }
.kh-vd-frame { --side: 84px; display: flex; align-items: center; justify-content: center; height: 112px; border-radius: 12px; background: var(--kh-well, var(--dsw-alias-bg-layer-2)); }
.kh-vd-frame i { position: relative; box-sizing: border-box; border: 1.5px solid var(--dsw-alias-label-secondary); border-radius: 3px; }
.kh-vd-frame i::after { content: ""; position: absolute; left: 22%; right: 22%; bottom: 16%; height: 4px; border-radius: 2px; background: var(--dsw-alias-state-warn-primary); }
.kh-vd-cuts { height: 14px; border-radius: 4px; background: repeating-linear-gradient(90deg, var(--dsw-alias-link) 0 calc(var(--shot) - 2px), transparent calc(var(--shot) - 2px) var(--shot)); }
.kh-vd-styles { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(430px, 100%), 1fr)); gap: 14px; margin: 0; padding: 0; list-style: none; align-items: start; }
.kh-vd-read { margin: 0; display: grid; gap: 6px; font-size: 14px; line-height: 21px; }
.kh-vd-read b { font-weight: 560; }
.kh-vd-acts { display: flex; flex-wrap: wrap; gap: 4px; margin: 0 0 -6px; }
.kh-vd-acts:has(> .quiet:first-child) { margin-left: -12px; }
.kh-vd-warn { padding: 10px 14px; border-radius: 12px; background: var(--dsw-alias-state-warn-tertiary); font-size: 13px; line-height: 19px; }

.kh-vd-drawer input[type="file"], .kh-vd-drawer input::file-selector-button { min-height: 44px; max-width: 100%; }
.kh-vd-drawer label:has(input[type="checkbox"]) { display: flex; align-items: center; min-height: 44px; gap: 8px; }
.kh-vd-drawer input[type="checkbox"] { width: 18px; height: 18px; margin: 0; accent-color: var(--dsw-alias-link); }
/* The drawer */
.kh-vd-drawer { box-sizing: border-box; position: fixed; inset: 0 0 0 auto; width: min(600px, 100vw); height: auto; max-width: none; max-height: none; margin: 10px; padding: 0; border: 0; border-radius: 24px; overflow: hidden; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l3), 0 30px 80px -30px rgb(0 0 0 / .5); font-size: 14px; line-height: 1.5; }
.kh-vd-drawer[open] { display: flex; flex-direction: column; }
.kh-vd-drawer::backdrop { background: rgb(7 16 17 / .42); }
.kh-vd-drawer > header { display: flex; gap: 12px; align-items: flex-start; justify-content: space-between; padding: 20px 12px 12px 24px; }
.kh-vd-drawer > header > div { min-width: 0; padding-top: 6px; }
.kh-vd-body { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; display: flex; flex-direction: column; gap: 18px; padding: 4px 24px 24px; }
.kh-vd-drawer > footer { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: flex-end; padding: 14px 24px 18px; box-shadow: inset 0 1px 0 var(--dsw-alias-border-l2); }
.kh-vd-drawer > footer > .kh-page-err, .kh-vd-drawer > footer > .kh-page-dim { flex: 1 1 200px; }
.kh-page .kh-page-btn.kh-vd-x { flex: none; padding: 0; display: grid; place-items: center; }
.kh-vd-set { border: 0; margin: 0; padding: 0; min-width: 0; display: flex; flex-direction: column; gap: 10px; }
.kh-vd-set > legend { padding: 0; margin-bottom: 8px; font-weight: 500; font-size: 13px; }

/* The index of connectors: a socket, a name, a line, who stands behind it, how it is */
.kh-vd-ix { margin: 0; padding: 0; list-style: none; border-radius: 20px; overflow: clip; background: var(--kh-glass-thick, var(--dsw-alias-bg-layer-1)); box-shadow: var(--kh-rim, inset 0 0 0 1px var(--dsw-alias-border-l2)), 0 1px 2px var(--kh-shade, transparent); }
.kh-vd-ix > li { position: relative; display: grid; grid-template-columns: 14px minmax(0, 210px) minmax(0, 1fr) auto; gap: 2px 16px; align-items: center; min-height: 60px; box-sizing: border-box; padding: 10px 20px; transition: background-color .18s var(--kh-ease, ease); }
.kh-vd-ix > li + li::before { content: ""; position: absolute; inset: 0 20px auto 50px; height: 1px; background: var(--dsw-alias-border-l2); }
.kh-vd-ix > li:hover { background: var(--dsw-alias-interactive-bg-hover); }
.kh-page .kh-vd-ix .kh-vd-open:focus-visible::after { outline-offset: -4px; }
.kh-page .kh-vd-ix h3 { font-size: 15px; line-height: 21px; }
.kh-vd-ix p { font-size: 13px; line-height: 19px; color: var(--dsw-alias-label-secondary); text-wrap: pretty; }
.kh-vd-ends { display: flex; flex-wrap: wrap; gap: 4px 12px; align-items: center; justify-content: flex-end; }
.kh-vd-sock { flex: none; box-sizing: border-box; width: 14px; height: 14px; border-radius: 50%; border: 1.5px solid var(--dsw-alias-label-secondary); }
.kh-vd-sock.ok { border-color: var(--dsw-alias-state-success-primary); background: radial-gradient(circle, var(--dsw-alias-state-success-primary) 0 3.5px, transparent 4px); }
.kh-vd-sock.wait { border: 2.5px solid var(--dsw-alias-state-warn-primary); }
.kh-vd-sock.run { border-color: var(--dsw-alias-link); background: radial-gradient(circle, var(--dsw-alias-link) 0 2px, transparent 2.5px); }
.kh-vd-sock.bad { border-color: var(--dsw-alias-state-error-primary); background: linear-gradient(45deg, transparent 43%, var(--dsw-alias-state-error-primary) 43% 57%, transparent 57%); }
.kh-vd-by { display: inline-flex; align-items: center; gap: 6px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; white-space: nowrap; }
.kh-vd-by svg { flex: none; width: 15px; height: 15px; }
.kh-vd-by.official { color: var(--dsw-alias-label-primary); }
.kh-vd-by.official svg { color: var(--dsw-alias-link); }
.kh-vd-state { min-width: 140px; text-align: right; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
.kh-vd-state.on { color: var(--dsw-alias-label-primary); font-weight: 500; }
.kh-vd-find { display: flex; flex-wrap: wrap; gap: 10px 14px; align-items: center; }
.kh-vd-find > .kh-page-ctl { flex: 1 1 220px; max-width: 320px; }

/* Checklists: as many pieces as there are steps, the ones that are there filled */
.kh-vd-lists { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(178px, 100%), 1fr)); gap: 8px; }
.kh-vd-list { all: unset; box-sizing: border-box; display: flex; flex-direction: column; gap: 6px; min-height: 124px; padding: 14px 16px; border-radius: 16px; cursor: pointer; background: var(--kh-well, var(--dsw-alias-bg-layer-1)); transition: background-color .18s var(--kh-ease, ease); }
.kh-vd-list:hover { background: var(--kh-chip-hover, var(--dsw-alias-bg-layer-2)); }
.kh-vd-list[aria-expanded="true"] { background: var(--kh-chip, var(--dsw-alias-bg-layer-2)); box-shadow: inset 0 0 0 1.5px var(--dsw-alias-link); }
.kh-vd-list > b { font-family: var(--dsw-font-family-brand); font-size: 17px; line-height: 22px; font-weight: 460; font-variation-settings: "opsz" 28; letter-spacing: -0.01em; }
.kh-vd-list > span { font-size: 13px; line-height: 18px; color: var(--dsw-alias-label-secondary); text-wrap: pretty; }
.kh-vd-bits { display: flex; gap: 3px; margin-top: auto; padding-top: 4px; }
.kh-vd-bits i { flex: 1; height: 6px; border-radius: 2px; box-sizing: border-box; border: 1.5px solid var(--dsw-alias-label-secondary); }
.kh-vd-bits i.may { border-style: dashed; border-width: 1px; }
.kh-vd-bits i.there { border: 0; background: var(--dsw-alias-state-success-primary); }
.kh-vd-steps { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; }
.kh-vd-steps > li { display: grid; grid-template-columns: 14px minmax(0, 1fr); gap: 4px 14px; align-items: center; padding: 12px 0; }
.kh-vd-steps > li + li { box-shadow: inset 0 1px 0 var(--dsw-alias-border-l2); }
.kh-vd-steps > li > .kh-page-row { grid-column: 2; }
.kh-vd-how { margin: 0; padding: 0; list-style: none; counter-reset: step; display: flex; flex-direction: column; gap: 10px; }
.kh-vd-how > li { counter-increment: step; display: grid; grid-template-columns: 22px minmax(0, 1fr); gap: 8px; }
.kh-vd-how > li::before { content: counter(step); font-family: var(--ds-font-family-code, ui-monospace, monospace); font-size: 13px; line-height: 21px; color: var(--dsw-alias-label-secondary); }
.kh-vd-line { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 6px 6px 6px 14px; border-radius: 12px; background: var(--kh-well, var(--dsw-alias-bg-layer-2)); }
.kh-vd-line > code { flex: 1 1 200px; min-width: 0; font-family: var(--ds-font-family-code, ui-monospace, monospace); font-size: 13px; line-height: 19px; overflow-wrap: anywhere; }
.kh-vd-offers { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 10px; }
.kh-vd-offers > li { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 2px 12px; }
.kh-vd-offers > li > .kh-vd-wide { grid-column: 1 / -1; }
.kh-vd-drawer h3 { margin: 0; font-size: 14px; line-height: 20px; font-weight: 560; }
.kh-vd-src { display: inline-flex; align-items: center; min-height: 44px; color: var(--dsw-alias-link); text-underline-offset: 3px; overflow-wrap: anywhere; }

/* A new session: three dials under the brief, each opens in place */
.kh-vd-dials { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 4px; padding: 4px; border-radius: 18px; background: var(--kh-well, var(--dsw-alias-bg-layer-1)); }
.kh-vd-dial { all: unset; box-sizing: border-box; position: relative; display: flex; flex-direction: column; gap: 1px; min-width: 0; min-height: 60px; padding: 10px 34px 10px 14px; border-radius: 14px; cursor: pointer; transition: background-color .18s var(--kh-ease, ease); }
.kh-vd-dial:hover { background: var(--dsw-alias-interactive-bg-hover); }
.kh-vd-dial[aria-expanded="true"] { background: var(--kh-chip, var(--dsw-alias-bg-layer-2)); box-shadow: var(--kh-rim, inset 0 0 0 1px var(--dsw-alias-border-l3)), 0 1px 2px var(--kh-shade, transparent); }
.kh-vd-dial > span { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
.kh-vd-dial > b { font-size: 15px; line-height: 21px; font-weight: 560; overflow-wrap: anywhere; }
.kh-vd-dial > svg { position: absolute; right: 12px; top: 50%; width: 16px; height: 16px; margin-top: -8px; color: var(--dsw-alias-label-secondary); transition: transform .18s var(--kh-ease, ease); }
.kh-vd-dial[aria-expanded="true"] > svg { transform: rotate(180deg); }
.kh-vd-tray { display: flex; flex-direction: column; gap: 16px; padding: 4px 2px 6px; }
.kh-vd-cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(232px, 100%), 1fr)); gap: 8px; }
.kh-vd-card { position: relative; box-sizing: border-box; display: flex; flex-direction: column; gap: 3px; min-height: 64px; padding: 11px 14px 11px 42px; border-radius: 14px; cursor: pointer; box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l3); transition: background-color .18s var(--kh-ease, ease); }
.kh-vd-card:hover { background: var(--dsw-alias-interactive-bg-hover); }
.kh-vd-card > input { position: absolute; left: 14px; top: 13px; width: 17px; height: 17px; margin: 0; accent-color: var(--dsw-alias-link); }
.kh-vd-card:has(> input:checked) { background: color-mix(in srgb, var(--dsw-alias-link) 10%, transparent); box-shadow: inset 0 0 0 1.5px var(--dsw-alias-link); }
.kh-vd-card:has(> input:focus-visible) { outline: 2px solid var(--dsw-alias-link); outline-offset: 2px; }
.kh-page .kh-vd-card > input:focus-visible { outline: none; }
.kh-vd-card:has(> input:disabled) { cursor: default; opacity: .7; }
.kh-vd-card > b { font-size: 14px; line-height: 20px; font-weight: 560; overflow-wrap: anywhere; }
.kh-vd-card > span { font-size: 13px; line-height: 18px; color: var(--dsw-alias-label-secondary); text-wrap: pretty; }
.kh-vd-ran { display: flex; flex-wrap: wrap; gap: 2px 14px; }

/* The Studio: a dark room in both themes */
.kh-vd-room { --dsw-alias-link: #6cc0b8; position: relative; overflow: hidden; border-radius: 24px; padding: 40px; background: #0c1719; color: #f2eadf; box-shadow: inset 0 0 0 1px rgb(242 234 223 / .1); display: flex; flex-direction: column; gap: 28px; }
.kh-page .kh-vd-room h2 { font-size: 34px; line-height: 40px; font-weight: 400; font-variation-settings: "opsz" 72; letter-spacing: -0.022em; }
.kh-vd-room p { max-width: 60ch; color: #c5beb1; font-size: 15px; line-height: 23px; text-wrap: pretty; }
.kh-vd-room .kh-page-btn { background: #f2eadf; color: #13292b; box-shadow: none; font-weight: 560; padding: 0 22px; }
.kh-vd-room .kh-page-btn:hover:not(:disabled) { background: #fff; }
.kh-vd-room .kh-page-err { color: #f5a99f; }
.kh-vd-tracks { display: block; width: 100%; height: auto; }
.kh-vd-vs { width: 100%; border-collapse: collapse; table-layout: fixed; }
.kh-vd-vs :is(th, td) { padding: 12px 16px 12px 0; text-align: left; vertical-align: top; font-weight: 400; overflow-wrap: anywhere; box-shadow: inset 0 1px 0 var(--dsw-alias-border-l2); }
.kh-vd-vs thead :is(th, td) { box-shadow: none; padding-top: 0; }
.kh-vd-vs thead th { font-weight: 560; }
.kh-vd-vs tbody th { width: 24%; color: var(--dsw-alias-label-secondary); }

.kh-vd-drop { position: relative; display: flex; flex-direction: column; gap: 24px; min-width: 0; }
.kh-vd-over { position: absolute; inset: -8px; z-index: 2; display: grid; place-items: center; border-radius: 22px; background: color-mix(in srgb, var(--dsw-alias-bg-base, var(--dsw-alias-bg-layer-1)) 88%, transparent); box-shadow: inset 0 0 0 2px var(--dsw-alias-link); pointer-events: none; }
.kh-vd-meter { height: 6px; border-radius: 3px; background: var(--kh-well, var(--dsw-alias-bg-layer-2)); overflow: hidden; }
.kh-vd-meter i { display: block; height: 100%; background: var(--dsw-alias-link); }

@container (min-width: 900px) { .kh-vd-two { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); } }
@container (max-width: 760px) {
  .kh-page .kh-vd-bin, .kh-vd-look { grid-template-columns: minmax(0, 1fr); }
  .kh-vd-look { padding: 12px; }
  .kh-vd-room { padding: 24px 20px; border-radius: 20px; }
  .kh-page .kh-vd-room h2 { font-size: 28px; line-height: 34px; }
  .kh-vd-brief { padding: 16px; border-radius: 20px; }
}
@container (max-width: 860px) {
  .kh-vd-ix > li { grid-template-columns: 14px minmax(0, 1fr) auto; }
  .kh-vd-ix > li > p { grid-column: 2 / -1; grid-row: 2; }
}
@container (max-width: 560px) {
  .kh-vd-ix > li { padding: 14px 16px; grid-template-columns: 14px minmax(0, 1fr); gap: 4px 12px; }
  .kh-vd-ix > li + li::before { inset: 0 16px auto 42px; }
  .kh-vd-ends { grid-column: 2; flex-flow: row-reverse wrap-reverse; justify-content: flex-end; }
  .kh-vd-state { min-width: 0; text-align: left; }
  .kh-vd-find > .kh-page-ctl { max-width: none; }
  .kh-vd-list { min-height: 0; }
  .kh-vd-dials { grid-template-columns: minmax(0, 1fr); }
  .kh-vd-half { grid-template-columns: minmax(0, 1fr); min-height: 56px; padding: 8px 12px; text-align: center; }
  .kh-vd-half > svg, .kh-vd-half > span { display: none; }
  .kh-vd-half > b { align-self: center; font-size: 18px; line-height: 24px; }
  .kh-vd-spec { grid-template-columns: 72px minmax(0, 1fr); padding: 16px; gap: 12px 14px; }
  .kh-vd-frame { --side: 56px; height: 80px; }
  .kh-vd-vs, .kh-vd-vs tbody, .kh-vd-vs tr { display: block; }
  .kh-vd-vs thead { position: absolute; clip-path: inset(50%); width: 1px; height: 1px; overflow: hidden; }
  .kh-vd-vs tr { padding: 14px 0; box-shadow: inset 0 1px 0 var(--dsw-alias-border-l2); }
  .kh-vd-vs :is(tbody th, td) { display: block; width: auto; padding: 0 0 4px; box-shadow: none; }
  .kh-vd-vs td::before { content: attr(data-of) ": "; font-weight: 560; }
  .kh-vd-foot > .kh-page-row, .kh-vd-foot > .kh-page-row > .kh-page-btn { flex: 1 1 auto; }
}
@media (max-width: 640px) {
  .kh-vd-drawer { inset: 0; width: 100vw; height: 100dvh; margin: 0; border-radius: 0; }
  .kh-vd-drawer > header { padding: 12px 8px 8px 16px; }
  .kh-vd-body { padding: 4px 16px 20px; }
  .kh-vd-drawer > footer { padding: 12px 16px 16px; }
}
@media (prefers-reduced-motion: no-preference) {
  .kh-vd-strip.fresh > li { animation: kh-vd-unroll .5s var(--kh-ease, ease) backwards; }
  @keyframes kh-vd-unroll { from { clip-path: inset(0 100% 0 0); } to { clip-path: inset(0); } }
  .kh-vd-drawer[open] { animation: kh-vd-in .26s var(--kh-ease, ease); }
  @keyframes kh-vd-in { from { transform: translateX(28px); opacity: 0; } to { transform: none; opacity: 1; } }
}
`
    function installStyles() {
      const tag = document.createElement("style")
      tag.dataset.plugin = PLUGIN
      tag.textContent = CSS
      document.head.appendChild(tag)
      return () => tag.remove()
    }

    /* ─────────────────────────────── the server ─────────────────────────────── */

    let host = null
    async function call(body, query = "") {
      const response = await fetch(`${API}${query}`, body ? { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : { credentials: "same-origin" }).catch((e) => {
        throw e instanceof TypeError ? new Error("Kriya Harness isn't answering; is it still running?") : e
      })
      const value = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(value.error || `Kriya answered ${response.status}.`)
      return value
    }

    const store = { half: "agent", view: "projects", data: null, error: "", project: null, one: null, oneError: "", wish: null, open: 0 }
    const listeners = new Set()
    let version = 0
    const tell = () => (version++, listeners.forEach((fn) => fn()))
    const set = (change) => (Object.assign(store, change), tell())
    let timer = null
    let beats = 0
    let asked = 0
    async function poll() {
      const mine = ++asked
      const id = store.project
      const [page, one] = await Promise.allSettled([call(), id ? call(undefined, `?project=${encodeURIComponent(id)}`) : null])
      // An answer to an older question never replaces a newer one
      if (mine !== asked) return
      if (page.status === "fulfilled") Object.assign(store, { data: page.value, error: "" })
      else store.error = page.reason.message
      if (id && store.project === id) Object.assign(store, one.status === "fulfilled" ? { one: one.value, oneError: "" } : { oneError: one.reason.message })
      tell()
    }
    const busy = () => {
      const { data, one } = store
      return one?.reading || one?.jobs?.some((j) => j.running) || data?.projects.some((p) => p.strip?.reading) || data?.sessions.some((s) => s.state !== "idle" && WORD[s.state]?.[1] !== "ok") || data?.connectors.servers.some((s) => ["connecting", "waiting"].includes(s.status.state))
    }
    function subscribe(fn) {
      listeners.add(fn)
      timer ??= setInterval(() => store.open && !document.hidden && (busy() || ++beats % SLOW === 0) && poll(), BEAT_MS)
      return () => {
        listeners.delete(fn)
        if (!listeners.size) timer = void clearInterval(timer)
      }
    }
    const useStore = () => (useSyncExternalStore(subscribe, () => version), store)
    /** Does something for the person, then looks again; an error is thrown to whoever asked */
    const act = async (body) => {
      const out = await call(body)
      await poll()
      return out
    }
    const openProject = (id) => (set({ half: "agent", view: "projects", project: id, one: null, oneError: "" }), poll())

    /** A button's work: busy while it runs, its error in words */
    function useWork() {
      const [state, setState] = useState({ busy: false, error: "" })
      const alive = useRef(true)
      useEffect(() => () => void (alive.current = false), [])
      const run = useCallback(async (work) => {
        setState({ busy: true, error: "" })
        try {
          const out = await work()
          if (alive.current) setState({ busy: false, error: "" })
          return out
        } catch (error) {
          if (alive.current) setState({ busy: false, error: error.message })
          return undefined
        }
      }, [])
      return [state, run]
    }

    /* ─────────────────────────────── a session ─────────────────────────────── */

    /** DSH's workspace for a folder; it appears a moment after it is made */
    async function workspaceFor(path) {
      await host.workspaces.create({ path })
      const find = () => host.workspaces.list.getSnapshot().items.find((w) => w.path === path)
      for (let i = 0; i < 100; i++) {
        const found = find()
        if (found) return found
        await new Promise((r) => setTimeout(r, 100))
      }
      throw new Error("The folder didn't open; try again.")
    }

    /** The brief's first sentence as a title, or what of it fits */
    const short = (text, n = 48) => {
      const first = text.replace(/\s+/g, " ").trim().split(/(?<=[.!?]) /)[0].replace(/\.$/, "")
      return first.length <= n ? first : `${first.slice(0, n).replace(/ \S*$/, "")}…`
    }

    /** Written down as Video's first, made second: no moment in which it is a coding session. What breaks off is taken back */
    async function startSession({ project, styles, brief, choice }) {
      const { session, folder } = await call({ action: "session.start", project: project.id, styles, title: brief, ...choice })
      try {
        const workspace = await workspaceFor(folder)
        const made = await host.remote.session.create({ workspaceId: workspace.workspaceId, sessionId: session })
        if (!made.ok) throw new Error(made.error.message)
        if (made.value.sessionId !== session) throw new Error("The session couldn't be set up for Video. Nothing was sent; try again.")
        const sent = await host.remote.session.prompt({ requestId: crypto.randomUUID(), sessionId: session, mode: "queue", content: [{ type: "text", text: brief }] })
        if (!sent.ok) throw new Error(sent.error.message)
      } catch (error) {
        await call({ action: "session.drop", session }).catch(() => {})
        throw error
      }
      host.remote.session.rename?.({ sessionId: session, title: `${project.name}: ${short(brief)}` })?.catch?.(() => {})
      return session
    }
    const showSession = (id) => host?.uiWorkspace?.openSession(id)
    const titleOf = (s) => host?.sessions?.list?.getSnapshot()?.byId?.[s.session]?.displayTitle ?? (s.title || s.name || "Video session")

    /** A file into footage/, with how far it is; the original on this computer stays where it is */
    const upload = (project, file, onProgress) =>
      new Promise((done, fail) => {
        const x = new XMLHttpRequest()
        x.open("POST", `${API}.footage?project=${encodeURIComponent(project)}&name=${encodeURIComponent(file.name)}`)
        x.setRequestHeader("content-type", "application/octet-stream")
        x.setRequestHeader("x-file-size", String(file.size))
        x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total)
        x.onerror = () => fail(new Error("It didn't get through; is Kriya Harness still running?"))
        x.onload = () => {
          let value = {}
          try {
            value = JSON.parse(x.responseText)
          } catch {
            // Said by its status
          }
          if (x.status === 200) done(value)
          else fail(new Error(value.error ?? `Kriya answered ${x.status}.`))
        }
        x.send(file)
      })

    async function openStudio(fetchImpl = fetch, go = (url) => window.location.assign(url)) {
      const response = await fetchImpl(STUDIO, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).catch(() => null)
      if (!response) throw new Error("Kriya Harness couldn't reach the Editing Studio.")
      const value = await response.json().catch(() => ({}))
      if (!response.ok || typeof value.url !== "string") throw new Error(value.error ?? "The Editing Studio couldn't start.")
      try {
        // Its own page looks for this on the way back, so it doesn't open again by itself
        sessionStorage.setItem(STUDIO_LEFT, "1")
      } catch {
        // Without storage, coming back simply opens it again
      }
      go(value.url)
    }

    /* ─────────────────────────────── words ─────────────────────────────── */

    const plural = (n, one, many = `${one}s`) => `${n.toLocaleString("en")} ${n === 1 ? one : many}`
    const two = (n) => String(n).padStart(2, "0")
    /** 41:12, 1:02:05 */
    const clock = (s) => (s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor((s % 3600) / 60))}:${two(Math.floor(s % 60))}` : `${Math.floor(s / 60)}:${two(Math.floor(s % 60))}`)
    const sizeOf = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`)
    const dayOf = (t) => new Date(t).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
    const lastPart = (path) => String(path).split(/[\\/]/).filter(Boolean).at(-1) ?? path
    const WORD = { running: ["Working", "run"], "waiting for approval": ["Needs your approval", "wait"], "waiting for you": ["Needs your answer", "wait"], failed: ["Stopped by an error", "bad"], stopped: ["Stopped", ""], verified: ["Check passed", "ok"], idle: ["Idle", ""] }

    /* ─────────────────────────────── pieces ─────────────────────────────── */

    const svg = (props, ...paths) => h("svg", { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true, ...props }, ...paths.map((d, i) => h("path", { key: i, d })))
    const Btn = ({ kind = "", children, ...props }) => h("button", { type: "button", className: `kh-page-btn ${kind}`.trim(), ...props }, children)
    const Tag = ({ tone = "", children }) => h("span", { className: `kh-page-tag ${tone}`.trim() }, children)
    const Alert = ({ bad, action, children }) => h("div", { className: `kh-page-alert${bad ? " bad" : ""}`, role: "alert" }, h("span", null, children), action)
    const Field = ({ label, hint, wide, children }) => h("label", { className: `kh-page-field${wide ? " kh-page-wide" : ""}` }, label, children, hint ? h("span", { className: "kh-page-dim" }, hint) : null)
    const mediaUrl = (project, file) => `${API}.media?project=${encodeURIComponent(project)}&file=${encodeURIComponent(file)}`

    function Copy({ text }) {
      const [did, setDid] = useState(false)
      const copy = () =>
        navigator.clipboard?.writeText(text).then(() => {
          setDid(true)
          setTimeout(() => setDid(false), 1600)
        }, () => {})
      return h(Btn, { onClick: copy, "aria-label": `Copy: ${text}` }, did ? "Copied" : "Copy command")
    }

    /** Native dialog: Esc, focus and the page behind it are the browser's; a click beside it closes it */
    function Drawer({ title, about, onClose, footer, children }) {
      const ref = useRef(null)
      useEffect(() => {
        const d = ref.current
        const from = document.activeElement
        if (d && !d.open) d.showModal()
        // It would start on Close, the first thing in it
        d?.querySelector("[data-first]")?.focus()
        // Taken out of the page, a dialog no longer gives the focus back by itself
        return () => {
          if (d?.open) d.close()
          from?.focus?.()
        }
      }, [])
      return h(
        "dialog",
        { ref, className: "kh-vd-drawer", "aria-labelledby": "kh-vd-t", onCancel: (e) => (e.preventDefault(), onClose()), onClick: (e) => e.target === ref.current && onClose() },
        h("header", null, h("div", null, h("h2", { id: "kh-vd-t" }, title), about ? h("p", { className: "kh-page-dim" }, about) : null), h(Btn, { kind: "quiet kh-vd-x", onClick: onClose, "aria-label": "Close" }, svg({ width: 20, height: 20 }, "M6 6l12 12", "M18 6L6 18"))),
        h("div", { className: "kh-vd-body" }, children),
        footer ? h("footer", null, footer) : null,
      )
    }

    function Tools({ tools, folder }) {
      const [open, setOpen] = useState(null)
      const [work, run] = useWork()
      const shown = tools.find((t) => t.id === open)
      return h(
        "div",
        { className: "kh-page-sec", "aria-label": "Tools on this computer", role: "group" },
        h(
          "ul",
          { className: "kh-vd-tools" },
          tools.map((t) =>
            h(
              "li",
              { key: t.id },
              t.state === "ready"
                ? h("span", { className: "kh-vd-tool", title: `${t.name} ${t.what}` }, h("i", { className: "ready", "aria-hidden": true }), `${t.name}${t.version ? ` ${t.version}` : ""}`, h("span", { className: "kh-page-sr" }, "ready"))
                : h("button", { type: "button", className: "kh-vd-tool", "aria-expanded": open === t.id, onClick: () => setOpen(open === t.id ? null : t.id) }, h("i", { className: t.needed ? "needed" : "", "aria-hidden": true }), `${t.name} ${t.state === "broken" ? "doesn't answer" : "not found"}`),
            ),
          ),
        ),
        shown
          ? h(
              "div",
              { className: "kh-vd-hint" },
              h("span", null, `${shown.name} ${shown.what}. ${shown.needed ? "Video Agent works better with it." : "Only needed for that."} Kriya installs nothing; `, shown.hint ? h(React.Fragment, null, "run ", h("code", null, shown.hint), " in your terminal.") : h(React.Fragment, null, "get it from ", h("code", null, shown.get), ".")),
              h("span", { className: "kh-page-row", style: { flex: "none" } }, shown.hint ? h(Copy, { text: shown.hint }) : null, h(Btn, { disabled: work.busy, onClick: () => run(() => act({ action: "tools.look", ...(folder && { project: folder }) })) }, work.busy ? "Looking…" : "Look again")),
            )
          : null,
      )
    }

    const HALVES = [
      ["agent", "Video Agent", "Say what you want. An agent cuts, renders and checks it with your tools.", (props) => h("svg", { viewBox: "0 0 56 40", fill: "none", "aria-hidden": true, ...props }, h("path", { d: "M4 8h14v24H4zM21 8h9v24h-9zM33 8h19v24H33z", stroke: "currentColor", strokeWidth: 1.5, strokeLinejoin: "round" }), h("path", { d: "M4 36h48", stroke: "var(--dsw-alias-state-warn-primary)", strokeWidth: 2, strokeDasharray: "6 4", strokeLinecap: "round" }))],
      ["studio", "Editing Studio", "Cut on a timeline, step by step, through fixed checks. No code.", (props) => h("svg", { viewBox: "0 0 56 40", fill: "none", "aria-hidden": true, ...props }, h("path", { d: "M4 10h22M30 10h22M4 20h12M20 20h24M10 30h34", stroke: "currentColor", strokeWidth: 5, strokeLinecap: "round" }), h("path", { d: "M37 3v34", stroke: "#6cc0b8", strokeWidth: 2, strokeLinecap: "round" }))],
    ]
    const Halves = ({ half }) =>
      h(
        "div",
        { className: "kh-vd-halves", role: "tablist", "aria-label": "Two ways to edit", onKeyDown: (e) => ["ArrowLeft", "ArrowRight"].includes(e.key) && (set({ half: half === "agent" ? "studio" : "agent" }), requestAnimationFrame(() => document.querySelector('.kh-vd-half[aria-selected="true"]')?.focus())) },
        HALVES.map(([id, name, about, Glyph]) => h("button", { key: id, type: "button", role: "tab", id: `kh-vd-tab-${id}`, "aria-selected": half === id, "aria-controls": "kh-vd-panel", tabIndex: half === id ? 0 : -1, className: `kh-vd-half ${id}`, onClick: () => set({ half: id }) }, h(Glyph), h("b", null, name), h("span", null, about))),
      )

    /* ─────────────────────────────── the strip ─────────────────────────────── */

    const TICKS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600]
    /** How wide each clip is: as long as it lasts where that can be seen and pressed, at least 44 px */
    function widths(clips, room) {
      const known = clips.reduce((n, c) => n + (c.seconds ?? 0), 0)
      const free = Math.max(room - Math.max(0, clips.length - 1) * 3, 200)
      const scale = known ? free / known : 0
      const wide = clips.map((c) => Math.max(44, (c.seconds ?? 0) * scale))
      const over = wide.reduce((a, b) => a + b, 0) - free
      // What the short ones were given is taken from the long ones, so the strip still fits where it can
      const long = wide.reduce((n, w) => n + (w > 88 ? w - 88 : 0), 0)
      const cut = over > 0 && long > 0 ? Math.min(1, over / long) : 0
      return { scale, wide: wide.map((w) => (w > 88 ? w - (w - 88) * cut : w)) }
    }

    const Glyph = ({ kind }) => (kind === "audio" ? svg({}, "M4 10v4h4l5 4V6L8 10z", "M17 9a4 4 0 0 1 0 6") : kind === "image" ? svg({}, "M4 5h16v14H4z", "M4 16l5-5 4 4 3-3 4 4") : svg({}, "M4 6h16v12H4z", "M8 6v12", "M16 6v12"))

    /** The clip's own picture; a kind the browser can't draw keeps the plain face */
    function Face({ project, clip, frames }) {
      const [bad, setBad] = useState(false)
      const src = mediaUrl(project, clip.file)
      const n = bad || clip.kind === "audio" ? 0 : frames
      return h(
        "div",
        { className: `kh-vd-face ${clip.kind}` },
        clip.kind === "image" && n ? h("img", { src, alt: "", loading: "lazy", onError: () => setBad(true) }) : null,
        clip.kind === "video" ? Array.from({ length: n }, (_, i) => h("video", { key: i, src: `${src}#t=${((clip.seconds ?? 0) * (i + 0.5)) / n || 0.1}`, preload: "metadata", muted: true, playsInline: true, tabIndex: -1, onError: () => setBad(true) })) : null,
        n ? null : h(Glyph, { kind: clip.kind }),
      )
    }

    function Strip({ project, clips, picked, onPick }) {
      const ref = useRef(null)
      const [room, setRoom] = useState(900)
      useEffect(() => {
        const el = ref.current
        if (!el || typeof ResizeObserver === "undefined") return
        const seen = new ResizeObserver(([e]) => setRoom(Math.round(e.contentRect.width)))
        seen.observe(el)
        return () => seen.disconnect()
      }, [])
      const { scale, wide } = useMemo(() => widths(clips, room), [clips, room])
      const tick = TICKS.find((t) => t * scale >= 9) ?? 3600
      let left = FRAMES
      return h(
        "ul",
        { ref, className: "kh-vd-strip fresh", "aria-label": "Footage, each clip as wide as it is long" },
        clips.map((c, i) => {
          const frames = Math.min(left, c.kind === "video" ? Math.max(1, Math.min(6, Math.round(wide[i] / 185))) : 1)
          left -= c.kind === "video" ? frames : 0
          return h(
            "li",
            { key: c.file, style: { width: `${wide[i]}px` } },
            h(
              "button",
              { type: "button", className: "kh-vd-clip", "aria-pressed": picked === c.file, "aria-label": `${lastPart(c.file)}, ${c.seconds ? clock(c.seconds) : c.kind === "image" ? "a picture" : "length not known"}`, title: lastPart(c.file), onClick: () => onPick(picked === c.file ? null : c.file) },
              h("div", { className: "kh-vd-tape", style: { "--tick": `${Math.max(4, tick * scale)}px`, ...(!c.seconds && { visibility: "hidden" }) } }),
              h(Face, { project, clip: c, frames }),
              h("span", null, c.seconds ? clock(c.seconds) : c.kind === "image" ? "still" : "–"),
            ),
          )
        }),
      )
    }

    const SHAPES = { "16:9": 16 / 9, "9:16": 9 / 16, "1:1": 1, "4:5": 4 / 5, "21:9": 21 / 9 }
    const shapeOf = (w, x) => Object.keys(SHAPES).find((k) => Math.abs(SHAPES[k] - w / x) < 0.02)
    const CHANNELS = { 1: "mono", 2: "stereo", 6: "5.1" }

    function Look({ project, clip, onClose }) {
      const [bad, setBad] = useState(false)
      const src = mediaUrl(project, clip.file)
      const facts = [
        ["Length", clip.seconds && clock(clip.seconds)],
        ["Frame", clip.width && `${clip.width} × ${clip.height}${shapeOf(clip.width, clip.height) ? ` (${shapeOf(clip.width, clip.height)})` : ""}`],
        ["Rate", clip.fps && `${clip.fps} fps`],
        ["Picture", clip.codec && `${clip.codec}${clip.colour && clip.colour !== "bt709" && clip.colour !== "unknown" ? `, ${clip.colour}` : ""}`],
        ["Sound", clip.audio ? `${clip.audio}${clip.channels ? `, ${CHANNELS[clip.channels] ?? `${clip.channels} channels`}` : ""}${clip.hz ? `, ${clip.hz / 1000} kHz` : ""}` : clip.seconds && "none"],
        ["Size", sizeOf(clip.size)],
        ["Changed", dayOf(clip.at)],
        ["Made with", clip.tool],
      ].filter(([, v]) => v)
      const player = clip.kind === "video" ? h("video", { key: src, src, controls: true, preload: "metadata", playsInline: true, onError: () => setBad(true) }) : clip.kind === "audio" ? h("audio", { key: src, src, controls: true, preload: "metadata", onError: () => setBad(true) }) : h("img", { key: src, src, alt: lastPart(clip.file), onError: () => setBad(true) })
      return h(
        "div",
        { className: "kh-vd-look", role: "region", "aria-label": lastPart(clip.file) },
        bad ? h("div", { className: "kh-vd-none" }, "Your browser can't play this kind of file. The agent can still read it with FFmpeg.") : player,
        h(
          "div",
          { className: "kh-page-sec" },
          h("div", { className: "kh-page-bar", style: { flexWrap: "nowrap", alignItems: "flex-start" } }, h("h3", { style: { paddingTop: 12 } }, clip.file), h(Btn, { kind: "quiet kh-vd-x", onClick: onClose, "aria-label": "Close the clip" }, svg({ width: 20, height: 20 }, "M6 6l12 12", "M18 6L6 18"))),
          h("dl", { className: "kh-vd-facts" }, facts.map(([k, v]) => h(React.Fragment, { key: k }, h("dt", null, k), h("dd", null, v)))),
          clip.unread ? h("p", { className: "kh-page-dim" }, clip.unread === "none" ? "Length, frame and sound need ffprobe, which isn't on this computer." : "ffprobe couldn't say what this file is. It may be damaged, or still being copied.") : null,
        ),
      )
    }

    /* ─────────────────────────────── projects ─────────────────────────────── */

    function Mini({ strip }) {
      if (!strip?.clips?.length) return h("div", { className: "kh-vd-mini none", "aria-hidden": true })
      const total = strip.clips.reduce((n, c) => n + (c.seconds ?? 0), 0) || 1
      return h("div", { className: "kh-vd-mini", "aria-hidden": true }, strip.clips.map((c, i) => h("i", { key: i, className: c.kind, style: { flexGrow: Math.max(((c.seconds ?? 0) / total) * 100, 1) } })))
    }
    const lengthOf = (clips) => clips.reduce((n, c) => n + (c.seconds ?? 0), 0)

    /** A new project: a folder that is there, or one made for it */
    function NewProject({ data, make, onClose }) {
      const [folder, setFolder] = useState("")
      const [name, setName] = useState("")
      const [format, setFormat] = useState(null)
      const [work, run] = useWork()
      const save = () =>
        run(async () => {
          const at = make ? `${folder.replace(/[\\/]+$/, "")}/${name.trim().replace(/[\\/:*?"<>|]/g, " ").trim()}` : folder
          const { project } = await act({ action: "project.add", folder: at, name, format, create: make })
          onClose()
          openProject(project.id)
        })
      const pick = () =>
        run(async () => {
          const path = await host.uiWorkspace.pickDirectory()
          if (path) setFolder(path)
        })
      return h(
        Drawer,
        {
          title: make ? "Make a folder" : "Open a folder",
          about: make ? "Kriya makes the folder with footage/ in it. You add your files after that." : "Kriya looks at the media in it. It moves, renames and changes nothing.",
          onClose,
          footer: h(React.Fragment, null, work.error ? h("p", { className: "kh-page-err", role: "alert" }, work.error) : null, h(Btn, { kind: "quiet", onClick: onClose }, "Cancel"), h(Btn, { kind: "primary", disabled: work.busy || !folder.trim() || (make && !name.trim()), onClick: save }, work.busy ? "One moment…" : make ? "Make the folder" : "Open the folder")),
        },
        make ? h(Field, { label: "Name" }, h("input", { className: "kh-page-ctl", value: name, maxLength: 80, "data-first": true, placeholder: "Kyoto travel film", onChange: (e) => setName(e.target.value) })) : null,
        h(Field, { label: make ? "Where" : "Folder", hint: make ? "The folder it is made in." : "The whole path, for example /Users/you/Movies/kyoto." }, h("input", { className: "kh-page-ctl kh-page-mono", value: folder, "data-first": make ? undefined : true, spellCheck: false, autoCapitalize: "off", onChange: (e) => setFolder(e.target.value) })),
        host?.uiWorkspace?.pickDirectory ? h(Btn, { onClick: pick, disabled: work.busy, style: { alignSelf: "flex-start" } }, "Choose on this computer") : null,
        make ? null : h(Field, { label: "Name", hint: "Left empty, it is the folder's own name." }, h("input", { className: "kh-page-ctl", value: name, maxLength: 80, onChange: (e) => setName(e.target.value) })),
        h(Formats, { data, value: format, onChange: setFormat, legend: "What is it for?" }),
      )
    }

    const Formats = ({ data, value, onChange, legend }) =>
      h(
        "fieldset",
        { className: "kh-vd-set" },
        h("legend", null, legend),
        h("div", { className: "kh-page-row" }, Object.entries(data.words.formats).map(([id, f]) => h("button", { key: id, type: "button", className: "kh-vd-pick", "aria-pressed": value === id, title: f.about, onClick: () => onChange(value === id ? null : id) }, f.label))),
        value ? h("p", { className: "kh-page-dim" }, data.words.formats[value].about) : null,
      )

    function Projects({ data }) {
      const [adding, setAdding] = useState(null)
      const { projects, errors } = data
      const running = (id) => data.sessions.filter((s) => s.project === id && ["run", "wait"].includes(WORD[s.state]?.[1]))
      return h(
        React.Fragment,
        null,
        errors.projects ? h(Alert, { bad: true }, errors.projects) : null,
        projects.length
          ? h(
              "section",
              { className: "kh-page-sec", "aria-label": "Projects" },
              h("div", { className: "kh-page-bar" }, h("h2", null, "Projects"), h("div", { className: "kh-page-row" }, h(Btn, { onClick: () => setAdding("make") }, "Make a folder"), h(Btn, { kind: "primary", onClick: () => setAdding("open") }, "Open a folder"))),
              h(
                "ul",
                { className: "kh-page-list" },
                projects.map((p) => {
                  const now = running(p.id)
                  const long = lengthOf(p.strip?.clips ?? [])
                  return h(
                    "li",
                    { key: p.id, className: "kh-page-card kh-vd-bin" },
                    h("div", null, h("h3", { className: "kh-vd-name" }, h("button", { type: "button", className: "kh-vd-open", onClick: () => openProject(p.id) }, p.name)), h("span", { className: "kh-page-dim kh-vd-mono kh-vd-path", title: p.folder }, h("bdi", null, p.folder))),
                    h("div", null, h(Mini, { strip: p.strip }), h("span", { className: "kh-page-row", style: { justifyContent: "space-between" } }, h("span", { className: "kh-page-dim kh-vd-mono" }, p.strip?.count === undefined ? "Reading…" : p.strip.count ? `${plural(p.strip.count, "file")}${long ? `, ${clock(long)}` : ""}` : "No footage yet"), now.length ? h(Tag, { tone: WORD[now[0].state][1] }, now.length === 1 ? WORD[now[0].state][0] : `${now.length} sessions working`) : null)),
                  )
                }),
              ),
            )
          : errors.projects
            ? null
            : h(
                "div",
                { className: "kh-page-empty" },
                h("b", null, "Start with your footage"),
                h("p", { className: "kh-page-sub" }, "Open the folder it is in. Kriya shows it as one strip, you write what the video should be, and an agent makes it with the tools on this computer. Sessions may read your originals, not change them."),
                h("div", { className: "kh-page-row" }, h(Btn, { kind: "primary", onClick: () => setAdding("open") }, "Open a folder"), h(Btn, { onClick: () => setAdding("make") }, "Make a folder")),
              ),
        h("section", { className: "kh-page-sec", "aria-label": "Tools" }, h("h2", null, "On this computer"), h(Tools, { tools: data.tools })),
        adding ? h(NewProject, { data, make: adding === "make", onClose: () => setAdding(null) }) : null,
      )
    }

    /* ─────────────────────────────── one project ─────────────────────────────── */

    /* ─────────────────────────────── a new session ─────────────────────────────── */

    const SEES = (m) => (m.pictures === null ? "pictures: not known" : m.pictures ? "sees pictures" : "no pictures")
    const windowOf = (n) => (n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : `${Math.round(n / 1000)}K`)
    const and = (list) => (list.length < 2 ? (list[0] ?? "") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`)

    /** What the last session of this project, else of its first style, was started with; what isn't there any more is left out */
    function lastChoice(data, project, styles, wish) {
      const { models, modes, first } = data.start
      const before = { ...data.styles.find((s) => s.id === styles[0])?.last, ...project.last, ...wish }
      const on = data.connectors.servers.filter((s) => s.enabled).map((s) => s.id)
      return {
        model: models.some((m) => m.id === before.model) ? before.model : first,
        mode: modes.some((m) => m.id === before.mode) ? before.mode : (modes[0]?.id ?? null),
        // null: all of Video's, those that join later too
        connectors: before.connectors ? before.connectors.filter((id) => on.includes(id)) : null,
        calls: before.limit?.calls ?? "",
        gone: Boolean(before.model && models.length && !models.some((m) => m.id === before.model)),
      }
    }

    const Dial = ({ id, open, onOpen, label, value }) => h("button", { type: "button", className: "kh-vd-dial", "aria-expanded": open === id, "aria-controls": open === id ? "kh-vd-tray" : undefined, onClick: () => onOpen(open === id ? null : id) }, h("span", null, label), h("b", null, value), svg({}, "M6 9l6 6 6-6"))
    const Card = ({ type = "radio", name, title, children, ...input }) => h("label", { className: "kh-vd-card" }, h("input", { type, name, ...input }), h("b", null, title), children)

    function ModelTray({ start, homes, pick, onPick }) {
      const { models, cap } = start
      const now = models.find((m) => m.id === pick)
      if (!models.length) return h("p", null, "Kriya offers no model right now. Sign in, add your own key in Settings, or start one on this computer.")
      return h(
        React.Fragment,
        null,
        Object.entries(homes).map(([home, [label, about]]) => {
          const list = models.filter((m) => m.home === home)
          return list.length
            ? h(
                "fieldset",
                { key: home, className: "kh-vd-set" },
                h("legend", null, label, h("span", { className: "kh-page-dim", style: { fontWeight: 400 } }, `  ${about}`)),
                h("div", { className: "kh-vd-cards" }, list.map((m) => h(Card, { key: m.id, name: "kh-vd-model", title: m.name, checked: pick === m.id, onChange: () => onPick(m.id) }, h("span", { className: "kh-vd-mono" }, [SEES(m), m.window && `${windowOf(m.window)} window`, m.thinks && "adjustable effort"].filter(Boolean).join(", "))))),
                home === "own" && cap ? h("p", { className: cap.used ? "kh-vd-warn" : "kh-page-dim" }, cap.text) : null,
              )
            : null
        }),
        now?.advice ? h("p", { className: "kh-vd-warn", role: "status" }, `${now.name}: ${now.advice}`) : null,
      )
    }

    function ModeTray({ modes, pick, onPick, campaigns }) {
      if (!modes.length) return h("p", null, "Ways of working are off here. Start Kriya Harness with kriya --work-modes to choose one. The session works as any other does.")
      const cards = (list) => h("div", { className: "kh-vd-cards" }, list.map((m) => h(Card, { key: m.id, name: "kh-vd-mode", title: m.label, checked: pick === m.id, onChange: () => onPick(m.id) }, h("span", null, m.about))))
      const rest = modes.filter((m) => !m.video)
      return h(
        "fieldset",
        { className: "kh-vd-set" },
        h("legend", null, "How should it work?"),
        cards(modes.filter((m) => m.video)),
        rest.length ? h("details", { className: "kh-page-more", open: rest.some((m) => m.id === pick) || undefined }, h("summary", null, plural(rest.length, "more way")), cards(rest)) : null,
        campaigns ? h("p", { className: "kh-page-dim" }, "For a film that takes days, plan it as a campaign below: phases that prepare the edit one after the other.") : null,
      )
    }

    function ConnectorTray({ data, choice, put }) {
      const { servers } = data.connectors
      if (data.connectors.damage) return h("p", null, "Kriya can't read your connectors, so this session gets none of them.")
      if (!servers.length) return h("p", null, "Video has no connector. The session works with this computer's tools. ", h("button", { type: "button", className: "kh-vd-tool kh-vd-link", onClick: () => set({ project: null, view: "connectors" }) }, "Look at the connectors"))
      const on = servers.filter((s) => s.enabled).map((s) => s.id)
      const picked = choice.connectors ?? on
      const flip = (id) => {
        const next = picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id]
        put({ connectors: next.length === on.length ? null : next })
      }
      return h(
        React.Fragment,
        null,
        h(
          "fieldset",
          { className: "kh-vd-set" },
          h("legend", null, "Which connectors may it use?"),
          h("div", { className: "kh-vd-cards" }, servers.map((s) => h(Card, { key: s.id, type: "checkbox", title: s.name, checked: s.enabled && picked.includes(s.id), disabled: !s.enabled, onChange: () => flip(s.id) }, h("span", null, [data.words.states[s.state][0], s.spends ? `can spend ${s.spends}` : s.trust === "allow" ? "acts without asking" : "asks first"].join(", "))))),
        ),
        servers.some((s) => s.spends && s.enabled && picked.includes(s.id))
          ? h(Field, { label: "Paid calls to each of them, at most", hint: "For this session. A connector's own limit still holds; the lower one counts." }, h("input", { className: "kh-page-ctl kh-vd-mono", style: { maxWidth: 200 }, inputMode: "numeric", placeholder: "No limit", value: choice.calls, onChange: (e) => put({ calls: e.target.value.replace(/\D/g, "").slice(0, 6) }) }))
          : null,
      )
    }

    /** The brief, and what the session is started on. `wish`: what a checklist proposes */
    function Compose({ data, project, wish }) {
      const [brief, setBrief] = useState("")
      const [work, run] = useWork()
      const [handed, setHanded] = useState(false)
      const [open, setOpen] = useState(null)
      const ready = data.styles.filter((s) => s.confirmed)
      const chosen = project.styles.filter((id) => ready.some((s) => s.id === id))
      const [choice, setChoice] = useState(() => lastChoice(data, project, chosen, wish))
      const put = (more) => setChoice({ ...choice, ...more })
      const change = (more) => run(() => act({ action: "project.edit", id: project.id, ...more }))
      const text = brief.trim()
      const { models, modes } = data.start
      const model = models.find((m) => m.id === choice.model)
      const mode = modes.find((m) => m.id === choice.mode)
      const on = data.connectors.servers.filter((s) => s.enabled)
      const mine = choice.connectors ? on.filter((s) => choice.connectors.includes(s.id)) : on
      const pays = mine.some((s) => s.spends)
      const start = () =>
        text &&
        run(async () => {
          const session = await startSession({ project, styles: chosen, brief: text, choice: { ...(model && { model: model.id }), ...(mode && { mode: mode.id }), ...(choice.connectors && { connectors: mine.map((s) => s.id) }), ...(pays && choice.calls !== "" && { limit: { calls: Number(choice.calls) } }) } })
          setBrief("")
          poll()
          showSession(session)
        })
      const plan = () =>
        run(async () => {
          await act({ action: "campaign.draft", project: project.id, goal: text })
          setHanded(true)
        })
      const free = mine.filter((s) => s.trust === "allow" && !s.spends)
      const full = chosen.length >= data.words.maxStyles
      // A limit reached was another session's; one that is still connecting is there by the first message
      const [there, not] = [true, false].map((yes) => mine.filter((s) => ["ready", "over", "connecting"].includes(s.state) === yes).map((s) => s.name))
      const says = [`It starts on ${model?.name ?? "your usual model"}${mode ? (mode.id === "auto" ? " and picks its way of working for each message" : `, in ${mode.label}`) : ""}.`, there.length ? `It can use ${and(there)}${pays && choice.calls !== "" ? `, with at most ${plural(Number(choice.calls), "paid call")} to each` : ""}.` : "It uses this computer's tools only.", not.length ? `Not ready yet: ${and(not)}.` : "", free.length ? `${and(free.map((s) => s.name))} ${free.length === 1 ? "acts" : "act"} without asking you first.` : ""].filter(Boolean).join(" ")
      return h(
        "section",
        { className: "kh-vd-brief", "aria-label": "New session" },
        h("h2", null, h("label", { htmlFor: "kh-vd-brief" }, "What should this video be?")),
        h("textarea", { id: "kh-vd-brief", className: "kh-page-ctl", value: brief, maxLength: 20000, placeholder: "A 40 second reel about the morning market. Open on the steam, end on the hands. Captions in English.", onChange: (e) => (setBrief(e.target.value), setHanded(false)), onKeyDown: (e) => e.key === "Enter" && (e.metaKey || e.ctrlKey) && (e.preventDefault(), start()) }),
        h(Formats, { data, value: project.format, onChange: (format) => change({ format }), legend: "What is it for?" }),
        h(
          "fieldset",
          { className: "kh-vd-set" },
          h("legend", null, "Styles that go with it"),
          ready.length
            ? h("div", { className: "kh-page-row" }, ready.map((s) => h("button", { key: s.id, type: "button", className: "kh-vd-pick", "aria-pressed": chosen.includes(s.id), disabled: full && !chosen.includes(s.id), onClick: () => change({ styles: chosen.includes(s.id) ? chosen.filter((x) => x !== s.id) : [...chosen, s.id] }) }, s.name)))
            : data.errors.styles ? h(Alert, { bad: true }, data.errors.styles) : h("p", { className: "kh-page-dim" }, "No confirmed style yet. ", h("button", { type: "button", className: "kh-vd-tool kh-vd-link", onClick: () => set({ project: null, view: "library" }) }, "Make one")),
        ),
        h(
          "div",
          { className: "kh-page-sec" },
          h(
            "div",
            { className: "kh-vd-dials", role: "group", "aria-label": "What the session starts with" },
            h(Dial, { id: "model", open, onOpen: setOpen, label: "Model", value: model?.name ?? "Your usual model" }),
            h(Dial, { id: "mode", open, onOpen: setOpen, label: "Way of working", value: mode?.label ?? "As usual" }),
            h(Dial, { id: "connectors", open, onOpen: setOpen, label: "Connectors", value: data.connectors.damage ? "Can't be read" : !data.connectors.servers.length ? "None yet" : !mine.length ? "None" : choice.connectors ? `${mine.length} of ${on.length}` : `All ${on.length}` }),
          ),
          open ? h("div", { className: "kh-vd-tray", id: "kh-vd-tray" }, open === "model" ? h(ModelTray, { start: data.start, homes: data.words.homes, pick: choice.model, onPick: (id) => put({ model: id, gone: false }) }) : open === "mode" ? h(ModeTray, { modes, pick: choice.mode, onPick: (id) => put({ mode: id }), campaigns: data.campaigns === "on" }) : h(ConnectorTray, { data, choice, put })) : null,
        ),
        choice.gone ? h("p", { className: "kh-vd-warn" }, "The model this was last started on isn't offered here now, so another one is picked.") : null,
        open !== "model" && model?.advice ? h("p", { className: "kh-vd-warn" }, `${model.name}: ${model.advice}`) : null,
        data.errors.notes ? h(Alert, { bad: true }, data.errors.notes) : null,
        data.connectors.damage ? h(Alert, { bad: true }, data.connectors.damage) : null,
        work.error ? h("p", { className: "kh-page-err", role: "alert" }, work.error) : null,
        handed ? h("p", { role: "status" }, "The plan is a draft in Campaigns. Nothing runs until you start it there. ", h(Btn, { onClick: () => host.layout.selectPanel("kriya-campaigns") }, "Open Campaigns")) : null,
        h(
          "div",
          { className: "kh-vd-foot" },
          h("span", { className: "kh-page-dim", style: { flex: "1 1 300px" } }, says),
          h("span", { className: "kh-page-row" }, data.campaigns === "on" ? h(Btn, { disabled: work.busy || !text, onClick: plan, title: "For a long video: phases that prepare the edit one after the other" }, "Plan as a campaign") : null, h(Btn, { kind: "primary", disabled: work.busy || !text, onClick: start }, work.busy ? "One moment…" : "Start session")),
        ),
      )
    }

    /** The same composer, from anywhere in Video: the project is picked first */
    function NewSession({ data, wish }) {
      const [id, setId] = useState(data.projects[0]?.id ?? "")
      const project = data.projects.find((p) => p.id === id)
      return h(
        React.Fragment,
        null,
        h("h2", { className: "kh-vd-name lead" }, "New session"),
        data.errors.projects ? h(Alert, { bad: true }, data.errors.projects) : null,
        project
          ? h(
              React.Fragment,
              null,
              h(
                "div",
                { className: "kh-page-row" },
                h("select", { className: "kh-page-ctl", style: { width: "auto", minWidth: 220, maxWidth: "100%" }, "aria-label": "Project", value: id, onChange: (e) => setId(e.target.value) }, data.projects.map((p) => h("option", { key: p.id, value: p.id }, p.name))),
                h("span", { className: "kh-page-dim kh-vd-mono" }, project.strip?.count ? plural(project.strip.count, "file") : "No footage yet"),
                h(Btn, { kind: "quiet", onClick: () => openProject(id) }, "Open the project"),
              ),
              h(Compose, { key: `${id} ${wish?.at ?? ""}`, data, project, wish }),
            )
          : data.errors.projects ? null : h("div", { className: "kh-page-empty" }, h("b", null, "A session works in a project"), h("p", { className: "kh-page-sub" }, "Open the folder your footage is in. After that you start a session here in a few seconds, on the model you like."), h(Btn, { kind: "primary", onClick: () => set({ view: "projects" }) }, "Go to projects")),
      )
    }

    function Sessions({ list, projects }) {
      return h(
        "ul",
        { className: "kh-page-list" },
        list.map((s) => {
          const [word, tone] = WORD[s.state] ?? [s.state, ""]
          return h(
            "li",
            { key: s.session, className: `kh-page-card${tone === "wait" ? " wait" : ""}`, style: { position: "relative" } },
            s.damaged
              ? h(React.Fragment, null, h("h3", null, "A session Kriya can't read"), h("p", { className: "kh-page-err" }, s.damaged))
              : h(
                  React.Fragment,
                  null,
                  h("div", { className: "kh-page-bar", style: { flexWrap: "nowrap", alignItems: "flex-start" } }, h("h3", null, h("button", { type: "button", className: "kh-vd-open", onClick: () => showSession(s.session) }, titleOf(s))), h("span", { style: { flex: "none" } }, h(Tag, { tone }, word))),
                  s.changed?.length ? h("p", { className: "kh-vd-warn" }, `Look at your footage: ${s.changed.slice(0, 3).join(", ")} changed or went missing while this session worked.`) : null,
                  s.error ? h("p", { className: "kh-page-err" }, s.error) : null,
                  h("p", { className: "kh-page-dim" }, [projects && s.name, s.styles.length ? `${projects ? "with" : "With"} ${s.styles.map((x) => x.name).join(", ")}` : projects ? "no style" : "No style", s.campaign && "part of a campaign", dayOf(s.at)].filter(Boolean).join(", ")),
                  h("p", { className: "kh-page-dim kh-vd-ran" }, h("span", { className: "kh-vd-mono" }, s.use?.models?.length ? s.use.models.join(", ") : (s.model?.name ?? "Model not known yet")), h("span", null, s.mode?.name ?? "No way of working chosen"), s.connectors ? h("span", null, s.connectors.length ? `Only ${s.connectors.join(", ")}` : "No connector") : null, s.limit ? h("span", null, `At most ${plural(s.limit.calls, "paid call")} each`) : null),
                  s.use?.requests ? h("p", { className: "kh-page-dim kh-vd-mono" }, s.use.tokens === "0" ? `${plural(s.use.requests, "request")}. The model reported no tokens` : `${s.use.tokens} tokens. ${s.use.cost}`) : null,
                ),
          )
        }),
      )
    }

    function Made({ project, files }) {
      const [picked, setPicked] = useState(null)
      const now = files.find((f) => f.file === picked)
      return h(
        React.Fragment,
        null,
        h("ul", { className: "kh-vd-made" }, files.slice(0, 60).map((f) => h("li", { key: f.file }, h("button", { type: "button", className: "kh-vd-clip", "aria-pressed": picked === f.file, onClick: () => setPicked(picked === f.file ? null : f.file) }, h(Face, { project, clip: f, frames: 1 }), h("span", null, `${lastPart(f.file)}${f.seconds ? `, ${clock(f.seconds)}` : ""}`))))),
        now ? h(Look, { key: now.file, project, clip: now, onClose: () => setPicked(null) }) : null,
      )
    }

    function FootageIndex({ project, onClose }) {
      const [work, run] = useWork()
      const [file, pick] = useState(project.footage[0]?.file ?? "")
      const [query, search] = useState("")
      const [cues, setCues] = useState([])
      const [every, sample] = useState(30)
      const [info, report] = useState({})
      const [frames, show] = useState([])
      const [plan, preview] = useState(null)
      const ask = (action, fields) => call({ action: "index." + action, project: project.id, file, ...fields })
      const update = async () => report(await ask("inspect"))
      useEffect(() => {
        run(update)
      }, [file])
      const options = { every, cues, authorized: true, resume: true }
      const prepare = (action) =>
        run(async () => {
          preview(null)
          const result = await ask(action === "delete" ? "inspect" : "preview", options)
          preview({ ...result, action })
        })
      const apply = () =>
        run(async () => {
          preview(null)
          show([])
          const result = await ask(plan.action, { ...options, preview: plan.preview })
          report({ ...(await ask("inspect")), ...result })
        })
      return h(
        Drawer,
        {
          title: "Search footage locally",
          onClose,
          about: "Sampled frames only. Verify names and quotes against the original. No media is sent to a model.",
          footer: work.busy
            ? h(Btn, { onClick: () => ask("cancel").catch(() => {}) }, "Cancel indexing")
            : plan
              ? h(Btn, { onClick: apply, kind: "primary" }, plan.action === "delete" ? "Delete derived files" : "Build or resume")
              : null,
        },
        h(
          Field,
          { label: "Original" },
          h(
            "select",
            {
              className: "kh-page-ctl",
              value: file,
              disabled: work.busy,
              onChange: (e) => {
                pick(e.target.value)
                preview(null)
                show([])
                setCues([])
                report({})
              },
            },
            project.footage.map((c) => h("option", { key: c.file, value: c.file }, c.file)),
          ),
        ),
        h(
          "p",
          { role: "status" },
          `${info.state ?? "Reading"} · ${((info.used ?? 0) / 1048576).toFixed(2)} of ${(info.quota ?? 0) / 1048576} MiB for this project · Transcript ${info.transcript ?? "absent"}`,
        ),
        work.error ? h(Alert, { bad: true }, work.error) : null,
        h(
          Field,
          { label: "Sample every N frames, including first and last" },
          h("input", {
            className: "kh-page-ctl",
            type: "number",
            min: 1,
            value: every,
            disabled: work.busy,
            onChange: (e) => {
              sample(Number(e.target.value))
              preview(null)
            },
          }),
        ),
        h(
          Field,
          { label: "Optional · I authorize this timed text (JSON array of startMs, endMs and text in source time)" },
          h("input", {
            key: file,
            type: "file",
            accept: ".json",
            disabled: work.busy,
            onChange: (e) => {
              const upload = e.target.files[0]
              preview(null)
              setCues([])
              if (upload)
                run(async () => {
                  if (upload.size > 2000000) throw Error("Choose up to 2 MB of timed text.")
                  setCues(JSON.parse(await upload.text()))
                })
            },
          }),
        ),
        h(
          "div",
          { className: "kh-page-row" },
          h(Btn, { disabled: work.busy, onClick: () => prepare("build") }, "Preview writes"),
          h(Btn, { disabled: work.busy || !info.dependents?.length, onClick: () => prepare("delete") }, "Review deletion"),
        ),
        plan
          ? h(
              "p",
              null,
              plan.action === "delete"
                ? `Delete the local manifest and ${plan.dependents.length / 3} sets of postings, proxies and sheets for ${file}? Saved frame handles will stop working. The original stays.`
                : `Write ${plan.writes.join(", ")} locally. Reuse verified shards only. Stop at the project quota.`,
            )
          : null,
        h(Field, { label: "Words or tags" }, h("input", { className: "kh-page-ctl", value: query, onChange: (e) => search(e.target.value) })),
        h(
          Btn,
          {
            disabled: work.busy,
            onClick: () =>
              run(async () => {
                show([])
                preview(null)
                report({ ...info, ...(await ask("search", { query })) })
              }),
          },
          "Search",
        ),
        frames.map((f) => h("img", { key: f.sourcePts, src: "data:image/jpeg;base64," + f.jpeg, alt: "Original at PTS " + f.sourcePts })),
        info.hits?.map((hit) =>
          h(
            "div",
            { key: hit.handle, className: "kh-page-row" },
            h("span", null, `[${hit.ptsIn}, ${hit.ptsOut}) × ${hit.timeBase.join("/")} s · ${hit.coverage} · ${hit.snippet}`),
            h(
              Btn,
              {
                disabled: work.busy,
                onClick: () =>
                  run(async () => {
                    const result = await ask("expand", { handles: [hit.handle], adjacent: 1, images: 3, bytes: 500000, text: 0 })
                    show(result.frames ?? [])
                    if (!result.frames?.length) throw Error("Original unavailable or changed. Check the source.")
                  }),
              },
              "Check ±1 frame · 500 KB",
            ),
          ),
        ),
      )
    }

    function Motion({ project, onClose }) {
      const [work, run] = useWork()
      const [source, edit] = useState("")
      const [review, show] = useState(null)
      const [result, report] = useState(null)
      const [master, choose] = useState("")
      const inspect = () => run(async () => {
        report(null)
        show(await call({ action: "motion.inspect", project: project.id, job: JSON.parse(source) }))
      })
      const preview = (verify) => run(async () => {
        const baseline = verify ? { reviewHash: review.reviewHash, baselineHash: result.baselineHash } : undefined
        report(await call({ action: "motion.preview", project: project.id, job: JSON.parse(source), reviewed: true,
          approval: review.reviewHash, baseline, master: verify ? master : undefined }))
      })
      return h(Drawer, {
        title: "Motion preview", onClose,
        about: "Review every layer, input and licence before running original components. Use public display text only.",
        footer: work.error ? h(Alert, { bad: true }, work.error) : null,
      },
        h(Field, { label: "Component JSON" }, h("textarea", { className: "kh-page-ctl", rows: 12, value: source, disabled: work.busy,
          onChange: e => { edit(e.target.value); show(null); report(null) } })),
        h(Btn, { disabled: work.busy || !source, onClick: inspect }, "Inspect without running"),
        review ? h("p", { style: { overflowWrap: "anywhere" } }, review.environment.join(" · "), " · ", review.reviewHash) : null,
        review ? h(Btn, { disabled: work.busy, onClick: () => preview(false) }, "I reviewed this original component · Preview") : null,
        result?.poster ? h("img", { src: "data:image/png;base64," + result.poster, alt: "First captured frame", style: { maxWidth: "100%" } }) : null,
        result ? h("p", { role: "status" }, result.recovery || [result.state, ...(result.issues || []).slice(0,10)].join(" · ")) : null,
        result?.baselineHash && !result.fullFrame ? h(React.Fragment, null,
          h("p", { style: { overflowWrap: "anywhere" } }, result.hashes.length + " frames · " + result.baselineHash),
          h(Field, { label: "Encoded project file" }, h("select", { className: "kh-page-ctl", value: master, onChange: e => choose(e.target.value) },
            h("option", { value: "" }, "Choose a file"), project.made.map(m => h("option", { key: m.file, value: m.file }, m.file)))),
          h(Btn, { disabled: work.busy || !master, onClick: () => preview(true) }, "Approve baseline and check timing")
        ) : null,
      )
    }

    function Sources({ project, onClose }) {
      const [work, run] = useWork()
      const [items, show] = useState([])
      const [batch, preview] = useState([])
      const [originals, select] = useState({})
      const [query, filter] = useState({})
      const [scope, change] = useState({ realEvent: true, use: "editorial" })
      const [reviewer, sign] = useState("")
      const [ids, pick] = useState([])
      const [result, report] = useState(null)
      const send = (action, fields = {}) => call({ action: "rights." + action, project: project.id, ...fields })
      const search = async () => show((await send("search", { query })).items)
      useEffect(() => {
        run(search)
      }, [])
      const fields = (object, setter, labels) =>
        Object.entries(labels).map(([key, label]) =>
          h(
            Field,
            { key, label },
            h("input", {
              className: "kh-page-ctl",
              type: ["from", "to"].includes(key) ? "date" : "text",
              value: object[key] ?? "",
              onChange: (e) => {
                setter({ ...object, [key]: e.target.value })
                report(null)
              },
            }),
          ),
        )
      const button = (label, fn, disabled = false) =>
        h(
          Btn,
          {
            disabled: disabled || work.busy,
            onClick: () =>
              run(async () => {
                report(null)
                await fn()
              }),
          },
          label,
        )
      const load = (file) =>
        run(async () => {
          preview([])
          select({})
          if (!file || file.size > 524288) throw new Error("Choose a JSON catalogue up to 512 KiB.")
          const rows = JSON.parse(await file.text())
          if (!Array.isArray(rows) || !rows.length || rows.length > 100 || rows.some((a) => typeof a?.sourceId !== "string"))
            throw new Error("Choose an array of 1–100 entries with source IDs.")
          preview(rows)
        })
      const review = (a, action) => async () => {
        const out = await send(action, { ids: [a.sourceId], scope, reviewer, confirm: true, review: a.review })
        report(out)
        pick([])
        await search()
      }
      return h(
        Drawer,
        {
          title: "Sources and rights",
          about: "Review local photographs for one variant. Page links are leads only.",
          onClose,
          footer: h(
            React.Fragment,
            null,
            work.error
              ? h(Alert, { bad: true }, work.error)
              : result
                ? h(
                    Alert,
                    { bad: result.state && result.state !== "pass" },
                    result.deleted ? "Record removed" : result.state + " · " + result.reason,
                    result.credits?.length
                      ? h(
                          "ul",
                          null,
                          result.credits.map((c, i) => h("li", { key: i }, c)),
                        )
                      : null,
                  )
                : null,
            button("Check variant and list credits", async () => report(await send("pack", { scope, ids })), !ids.length),
          ),
        },
        h("h3", null, "Import or renew"),
        h(
          "p",
          null,
          "Choose a licensed local catalogue or agency export. Add originals with Add footage first. Import replaces matching IDs and clears their approvals. Leave the selection blank to keep the previous original.",
        ),
        h(
          "details",
          null,
          h("summary", null, "JSON example"),
          h(
            "pre",
            { style: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" } },
            JSON.stringify(
              [
                {
                  sourceId: "A",
                  originKind: "agency",
                  canonicalPage: "https://example.org/photo",
                  creator: "Lee",
                  event: "Final",
                  place: "Rome",
                  captureWindow: ["2020-01-01", "2020-01-02"],
                  publicationDate: "2020-01-03",
                  licenseRef: "L",
                  termsDigest: "SHA-256 of private terms in lowercase hex",
                  permittedUses: ["editorial"],
                  territories: ["IT"],
                  expires: "2028-12-31",
                  credit: "Photo by Lee",
                  releaseState: "cleared",
                },
              ],
              null,
              2,
            ),
          ),
        ),
        h("input", { type: "file", accept: ".json", disabled: work.busy, onChange: (e) => load(e.target.files[0]) }),
        batch.map((a, i) =>
          h(
            Field,
            { key: i, label: a.sourceId + " · " + String(a.event ?? "") },
            h(
              "select",
              {
                className: "kh-page-ctl",
                value: originals[a.sourceId] ?? "",
                onChange: (e) => select({ ...originals, [a.sourceId]: e.target.value || undefined }),
              },
              h("option", { value: "" }, "Keep previous or lead only"),
              project.footage.filter((c) => /\.(png|jpe?g|webp|gif)$/i.test(c.file)).map((c) => h("option", { key: c.file, value: c.file }, c.file)),
            ),
          ),
        ),
        batch.length
          ? button("Import " + batch.length + " records", async () => {
              show((await send("import", { items: batch, originals })).items)
              preview([])
              filter({})
              pick([])
            })
          : null,
        h("h3", null, "Search catalogue"),
        fields(query, filter, { event: "Event", from: "Captured from", to: "Captured through", place: "Place", creator: "Creator", sourceId: "Source ID" }),
        button("Search", async () => {
          pick([])
          await search()
        }),
        h("h3", null, "Variant scope"),
        fields(scope, change, { variant: "Variant", event: "Required event", channel: "Channel", territory: "Territory" }),
        h(
          Field,
          { label: "Use" },
          h(
            "select",
            {
              className: "kh-page-ctl",
              value: scope.use,
              onChange: (e) => {
                change({ ...scope, use: e.target.value })
                report(null)
              },
            },
            ["editorial", "commercial"].map((x) => h("option", { key: x }, x)),
          ),
        ),
        h(
          "label",
          null,
          h("input", {
            type: "checkbox",
            checked: scope.realEvent,
            onChange: (e) => {
              change({ ...scope, realEvent: e.target.checked })
              report(null)
            },
          }),
          " Requires a real event",
        ),
        h(Field, { label: "Reviewer" }, h("input", { className: "kh-page-ctl", value: reviewer, onChange: (e) => sign(e.target.value) })),
        items.map((a) =>
          h(
            "section",
            { key: a.sourceId, style: { overflowWrap: "anywhere" } },
            h("h3", null, a.sourceId + " · " + a.event + " · " + a.originKind),
            h("p", null, a.creator + " · " + a.place + " · Captured " + a.captureWindow.join(" – ") + " · Published " + (a.publicationDate || "unknown")),
            a.canonicalPage ? h("a", { href: a.canonicalPage, target: "_blank", rel: "noopener noreferrer" }, "Source page") : null,
            h(
              "p",
              null,
              [a.file, a.licenseRef, a.credit, a.permittedUses.join(", "), a.territories.join(", "), "Expires " + a.expires, "Release " + a.releaseState].join(
                " · ",
              ),
            ),
            h("p", { className: "kh-page-dim" }, "Terms digest " + a.termsDigest),
            a.duplicate.length ? h("p", null, "Same bytes as " + a.duplicate.join(", ")) : null,
            a.issues.length ? h(Alert, { bad: true }, a.issues.join(". ")) : null,
            h("p", null, "Recorded reviews affected by removal or renewal — " + (a.approvals.map((x) => x.variant + " (" + x.reviewer + ")").join(", ") || "none")),
            h(
              "label",
              null,
              h("input", {
                type: "checkbox",
                checked: ids.includes(a.sourceId),
                onChange: (e) => {
                  pick(e.target.checked ? [...ids, a.sourceId] : ids.filter((id) => id !== a.sourceId))
                  report(null)
                },
              }),
              " Include in variant",
            ),
            button("Confirm original, terms and scope", review(a, "approve"), !reviewer || !!a.issues.length),
            h("details", null, h("summary", null, "Remove source record"), button("Delete record and reviews, keep original", review(a, "delete"))),
          ),
        ),
      )
    }

    function Project({ data, one, error }) {
      const [indexing, setIndexing] = useState(false)
      const [motion, setMotion] = useState(false)
      const [sources, setSources] = useState(false)
      const [picked, setPicked] = useState(null)
      const [over, setOver] = useState(false)
      const [going, setGoing] = useState(null)
      const [work, run] = useWork()
      const [leaving, setLeaving] = useState(false)
      const files = useRef(null)
      const back = h(Btn, { kind: "quiet kh-vd-back", onClick: () => set({ project: null, one: null, oneError: "" }) }, svg({ width: 16, height: 16, style: { marginRight: 6 } }, "M15 6l-6 6 6 6"), "All projects")
      if (!one) return h(React.Fragment, null, back, error ? h(Alert, { bad: true, action: h(Btn, { onClick: poll }, "Try again") }, error) : h("div", { className: "kh-page-skel", role: "status", "aria-label": "Reading the footage", style: { minHeight: 180 } }))
      const add = (list) =>
        run(async () => {
          const all = [...list]
          const not = []
          for (const [i, file] of all.entries())
            try {
              await call({ action: "footage.may", project: one.id, name: file.name, size: file.size })
              await upload(one.id, file, (part) => setGoing({ name: file.name, at: (i + part) / all.length }))
            } catch (e) {
              not.push(`${file.name}: ${e.message}`)
            }
          if (not.length) throw new Error(`${not.slice(0, 3).join(" ")}${not.length > 3 ? ` And ${not.length - 3} more.` : ""}`)
        }).finally(() => (setGoing(null), poll()))
      const clip = one.footage.find((c) => c.file === picked)
      const long = lengthOf(one.footage)
      const mine = data.sessions.filter((s) => s.project === one.id)
      const carries = (e) => [...(e.dataTransfer?.types ?? [])].includes("Files")
      return h(
        "div",
        {
          className: "kh-vd-drop",
          onDragOver: (e) => carries(e) && (e.preventDefault(), setOver(true)),
          onDragLeave: (e) => !e.currentTarget.contains(e.relatedTarget) && setOver(false),
          onDrop: (e) => carries(e) && (e.preventDefault(), setOver(false), add(e.dataTransfer.files)),
        },
        over ? h("div", { className: "kh-vd-over" }, h("b", { className: "kh-vd-name" }, "Drop to copy into footage")) : null,
        back,
        indexing ? h(FootageIndex, { key: one.id, project: one, onClose: () => setIndexing(false) }) : null,
        motion ? h(Motion, { key: one.id, project: one, onClose: () => setMotion(false) }) : null,
        sources ? h(Sources, { key: one.id, project: one, onClose: () => setSources(false) }) : null,
        h(
          "div",
          { className: "kh-page-head" },
          h("div", null, h("h2", { className: "kh-vd-name lead" }, one.name), h("span", { className: "kh-page-dim kh-vd-mono" }, one.folder)),
          h("div", { className: "kh-page-row" }, h("input", { ref: files, type: "file", multiple: true, hidden: true, accept: "video/*,audio/*,image/*,.mkv,.mxf,.braw,.r3d", onChange: (e) => (add([...e.target.files]), (e.target.value = "")) }), h(Btn, { disabled: work.busy, onClick: () => files.current.click() }, "Add footage"), h(Btn, { onClick: () => setSources(true) }, "Sources"), h(Btn, { onClick: () => setMotion(true) }, "Motion preview"), h(Btn, { disabled: !one.footage.length, onClick: () => setIndexing(true) }, "Search footage"), h(Btn, { kind: "quiet", onClick: () => setLeaving(!leaving), "aria-expanded": leaving }, "Remove")),
        ),
        error ? h(Alert, { bad: true, action: h(Btn, { onClick: poll }, "Try again") }, error) : null,
        leaving ? h(Alert, { action: h("span", { className: "kh-page-row" }, h(Btn, { kind: "quiet", onClick: () => setLeaving(false) }, "Keep"), h(Btn, { onClick: () => run(async () => (await call({ action: "project.remove", id: one.id }), set({ project: null, one: null }), poll())) }, "Remove from Video")) }, "It leaves this list. The folder and everything in it stay as they are.") : null,
        going ? h("div", { className: "kh-page-sec", role: "status" }, h("span", { className: "kh-page-dim" }, `Copying ${going.name}. The original stays where it is.`), h("div", { className: "kh-vd-meter" }, h("i", { style: { width: `${Math.round(going.at * 100)}%` } }))) : null,
        work.error ? h("p", { className: "kh-page-err", role: "alert" }, work.error) : null,
        h(
          "section",
          { className: "kh-page-sec", "aria-label": "Footage" },
          one.footage.length
            ? h(
                React.Fragment,
                null,
                h(Strip, { project: one.id, clips: one.footage, picked, onPick: setPicked }),
                h("p", { className: "kh-page-dim" }, h("span", { className: "kh-vd-mono" }, `${plural(one.footage.length, "file")}${long ? `, ${clock(long)}` : ""}.`), ` ${one.reading ? `Still reading ${plural(one.reading, "file")}. ` : one.more ? "There is more in this folder than is shown. " : ""}Sessions may only read these. Keep a copy of what can't be shot again: ${data.unwalled} a command that hides a file's name isn't caught.`),
                clip ? h(Look, { key: clip.file, project: one.id, clip, onClose: () => setPicked(null) }) : null,
              )
            : h("div", { className: "kh-page-empty" }, h("b", null, "No footage here yet"), h("p", { className: "kh-page-sub" }, "Drop files anywhere on this page, or add them. They are copied into footage/; the originals stay where they are."), h(Btn, { onClick: () => files.current.click() }, "Add footage")),
        ),
        h(Compose, { key: one.id, data, project: { ...one, ...data.projects.find((p) => p.id === one.id) } }),
        h(
          "div",
          { className: "kh-vd-two" },
          h("section", { className: "kh-page-sec", "aria-label": "Sessions" }, h("h2", null, "Sessions"), mine.length ? h(Sessions, { list: mine }) : h("p", { className: "kh-page-dim" }, "None yet. The first one starts from the brief above.")),
          h(
            "section",
            { className: "kh-page-sec", "aria-label": "Made here" },
            h("h2", null, "Made here"),
            one.jobs.length ? h("ul", { className: "kh-page-list" }, one.jobs.map((j) => h("li", { key: j.id, className: "kh-page-card" }, h("div", { className: "kh-page-row" }, h(Tag, { tone: j.running ? "run" : "" }, j.running ? "Rendering" : "Ended"), h("span", { className: "kh-page-dim kh-vd-mono" }, j.line))))) : null,
            one.made.length ? h(Made, { project: one.id, files: one.made }) : h("p", { className: "kh-page-dim" }, "Nothing yet. What a session makes in renders/, work/ or kriya-media/ is shown here."),
          ),
        ),
        h("section", { className: "kh-page-sec", "aria-label": "Tools" }, h("h2", null, "On this computer"), h(Tools, { tools: one.tools, folder: one.id })),
      )
    }

    /* ─────────────────────────────── styles and notes ─────────────────────────────── */

    const Frame = ({ aspect }) => {
      const r = SHAPES[aspect] ?? 16 / 9
      return h("div", { className: "kh-vd-frame", "aria-hidden": true }, h("i", { style: { aspectRatio: String(r), [r >= 1 ? "width" : "height"]: "var(--side)" } }))
    }
    const styleFacts = (s, words) => [s.format && words.formats[s.format].label, s.aspect, s.shot !== null && `${s.shot} s a shot`, s.loudness !== null && `${s.loudness} LUFS`].filter(Boolean)
    const UNREAD = "The session that wrote this had read the web or a connector, so some of it could be someone else's words. Read it all before you confirm it."

    /** Two steps for what can't be taken back, and for what has to be read first */
    function Sure({ ask, yes, kind = "", onYes, children, disabled }) {
      const [open, setOpen] = useState(false)
      if (!open) return h(Btn, { kind, disabled, onClick: () => setOpen(true) }, children)
      return h("span", { className: "kh-page-row", role: "group", "aria-label": ask }, h("span", { className: "kh-page-dim", style: kind.includes("quiet") ? { paddingLeft: 12 } : undefined }, ask), h(Btn, { kind: kind.includes("danger") ? "danger" : "", autoFocus: true, onClick: () => (setOpen(false), onYes()) }, yes), h(Btn, { kind: "quiet", onClick: () => setOpen(false) }, "Cancel"))
    }

    function Style({ s, data, onEdit, onError }) {
      const { words } = data
      const go = (body) => act(body).catch((e) => onError(e.message))
      const told = [...Object.entries(words.texts).filter(([k]) => s[k]).map(([k, label]) => [k, label, s[k]]), ...Object.entries(words.lists).filter(([k]) => s[k].length).map(([k, label]) => [k, label, s[k].join("; ")])]
      const shown = s.confirmed ? told.slice(0, 3) : told
      return h(
        "li",
        { className: `kh-vd-spec${s.confirmed ? "" : " wait"}` },
        h(Frame, { aspect: s.aspect }),
        h(
          "div",
          null,
          h("h3", { className: "kh-vd-name" }, s.name),
          h("p", { className: "kh-page-dim kh-vd-mono" }, styleFacts(s, words).join(", ") || "Words only"),
          s.shot !== null ? h("div", { className: "kh-vd-cuts", style: { "--shot": `${Math.min(100, (s.shot / 30) * 100)}%` }, role: "img", "aria-label": `About ${Math.max(1, Math.round(30 / s.shot))} shots in half a minute`, title: "Half a minute at this pace" }) : null,
          h("div", { className: "kh-page-row" }, s.pinned ? h(Tag, { tone: "ok" }, "Goes with new projects") : null, s.confirmed ? null : h(Tag, { tone: "wait" }, "Not confirmed"), s.from === "agent" ? h(Tag, null, "Written by an agent") : null),
        ),
        s.untrusted ? h("p", { className: "kh-vd-warn kh-vd-wide" }, UNREAD) : null,
        shown.length ? h("div", { className: "kh-vd-read kh-vd-wide" }, shown.map(([k, label, text]) => h("span", { key: k }, h("b", null, `${label}: `), text)), told.length > shown.length ? h("span", { className: "kh-page-dim" }, `and ${plural(told.length - shown.length, "more thing")}`) : null) : null,
        h(
          "div",
          { className: "kh-vd-acts kh-vd-wide", role: "group", "aria-label": s.name },
          s.confirmed ? h(Btn, { kind: "quiet", "aria-pressed": Boolean(s.pinned), onClick: () => go({ action: "item.pin", kind: "styles", id: s.id, pinned: !s.pinned }) }, s.pinned ? "Unpin" : "Pin") : s.untrusted ? h(Sure, { ask: "Read it word for word?", yes: "Yes, confirm it", onYes: () => go({ action: "item.confirm", kind: "styles", id: s.id, read: true }) }, "Confirm") : h(Btn, { onClick: () => go({ action: "item.confirm", kind: "styles", id: s.id }) }, "Confirm"),
          h(Btn, { kind: "quiet", onClick: () => onEdit(s) }, "Edit"),
          h(Btn, { kind: "quiet", onClick: () => go({ action: "style.copy", id: s.id }) }, "Duplicate"),
          h(Sure, { kind: "quiet danger", ask: "Forget this style?", yes: "Forget it", onYes: () => go({ action: "item.forget", kind: "styles", id: s.id }) }, "Forget"),
        ),
      )
    }

    const HOW = { pacing: "When does a shot end? What stays, what goes?", cuts: "Hard cuts, dissolves, punch-ins", captions: "How many words, where, how they look", typography: "Typeface, sizes, what is never done", colour: "Warm, flat, a look you know by numbers", broll: "When it covers, how long it stays", hook: "What the first seconds do", outro: "How it ends", dos: "One a line", donts: "One a line", references: "What you measured in a video you like, in numbers and words. One a line" }

    function StyleDrawer({ data, style, onClose }) {
      const { words } = data
      const [v, setV] = useState(() => ({ ...style, shot: style.shot ?? "", loudness: style.loudness ?? "", ...Object.fromEntries(Object.keys(words.lists).map((k) => [k, (style[k] ?? []).join("\n")])) }))
      const [work, run] = useWork()
      const put = (k) => (e) => setV({ ...v, [k]: e?.target ? e.target.value : e })
      const save = () =>
        run(async () => {
          const fields = Object.fromEntries(["name", "format", "aspect", "shot", "loudness", ...Object.keys(words.texts), ...Object.keys(words.lists)].map((k) => [k, v[k] ?? ""]))
          await act(style.id ? { action: "style.edit", id: style.id, style: fields } : { action: "style.add", style: fields })
          onClose()
        })
      return h(
        Drawer,
        { title: style.id ? "Edit style" : "New style", about: "Words and numbers an agent can follow. Leave out what doesn't matter to you.", onClose, footer: h(React.Fragment, null, work.error ? h("p", { className: "kh-page-err", role: "alert" }, work.error) : null, h(Btn, { kind: "quiet", onClick: onClose }, "Cancel"), h(Btn, { kind: "primary", disabled: work.busy || !String(v.name ?? "").trim(), onClick: save }, work.busy ? "Saving…" : "Save style")) },
        h(Field, { label: "Name" }, h("input", { className: "kh-page-ctl", value: v.name ?? "", maxLength: 80, "data-first": true, onChange: put("name") })),
        h(Formats, { data, value: v.format || null, onChange: put("format"), legend: "What is it for?" }),
        h("fieldset", { className: "kh-vd-set" }, h("legend", null, "Frame"), h("div", { className: "kh-page-row" }, words.aspects.map((a) => h("button", { key: a, type: "button", className: "kh-vd-pick kh-vd-mono", "aria-pressed": v.aspect === a, onClick: () => setV({ ...v, aspect: v.aspect === a ? null : a }) }, a)))),
        h("div", { className: "kh-page-grid" }, h(Field, { label: "A shot lasts, in seconds" }, h("input", { className: "kh-page-ctl kh-vd-mono", inputMode: "decimal", value: v.shot, onChange: put("shot") })), h(Field, { label: "Loudness, in LUFS" }, h("input", { className: "kh-page-ctl kh-vd-mono", value: v.loudness, placeholder: "-14", onChange: put("loudness") }))),
        Object.entries(words.texts).map(([k, label]) => h(Field, { key: k, label }, h("textarea", { className: "kh-page-ctl", style: { minHeight: 72 }, value: v[k] ?? "", maxLength: 400, placeholder: HOW[k], onChange: put(k) }))),
        Object.entries(words.lists).map(([k, label]) => h(Field, { key: k, label }, h("textarea", { className: "kh-page-ctl", value: v[k], placeholder: HOW[k], onChange: put(k) }))),
      )
    }

    function Note({ n, project, onError }) {
      const [edit, setEdit] = useState(null)
      const go = (body) => act(body).catch((e) => onError(e.message))
      return h(
        "li",
        { className: `kh-page-card${n.confirmed ? "" : " wait"}` },
        edit === null ? h("p", { style: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" } }, n.text) : h(Field, { label: "Note" }, h("textarea", { className: "kh-page-ctl", value: edit, maxLength: 600, autoFocus: true, onChange: (e) => setEdit(e.target.value) })),
        n.untrusted ? h("p", { className: "kh-vd-warn" }, UNREAD) : null,
        h("div", { className: "kh-page-row" }, n.confirmed ? null : h(Tag, { tone: "wait" }, "Not confirmed"), n.pinned ? h(Tag, { tone: "ok" }, "Goes first") : null, n.from === "agent" ? h(Tag, null, "Written by an agent") : null, h(Tag, null, n.project ? `Only ${project ?? "a project that was removed"}` : "Every project")),
        h(
          "div",
          { className: "kh-vd-acts", role: "group", "aria-label": n.text.slice(0, 60) },
          edit === null
            ? h(React.Fragment, null, n.confirmed ? h(Btn, { kind: "quiet", "aria-pressed": Boolean(n.pinned), onClick: () => go({ action: "item.pin", kind: "notes", id: n.id, pinned: !n.pinned }) }, n.pinned ? "Unpin" : "Pin") : n.untrusted ? h(Sure, { ask: "Read it word for word?", yes: "Yes, confirm it", onYes: () => go({ action: "item.confirm", kind: "notes", id: n.id, read: true }) }, "Confirm") : h(Btn, { onClick: () => go({ action: "item.confirm", kind: "notes", id: n.id }) }, "Confirm"), h(Btn, { kind: "quiet", onClick: () => setEdit(n.text) }, "Edit"), h(Sure, { kind: "quiet danger", ask: "Forget this note?", yes: "Forget it", onYes: () => go({ action: "item.forget", kind: "notes", id: n.id }) }, "Forget"))
            : h(React.Fragment, null, h(Btn, { onClick: () => go({ action: "note.edit", id: n.id, text: edit }).then((ok) => ok && setEdit(null)) }, "Save note"), h(Btn, { kind: "quiet", onClick: () => setEdit(null) }, "Cancel")),
        ),
      )
    }

    function Library({ data }) {
      const [drawer, setDrawer] = useState(null)
      const [error, setError] = useState("")
      const [text, setText] = useState("")
      const [where, setWhere] = useState("")
      const [work, run] = useWork()
      const { styles, notes, errors, projects } = data
      const order = (list) => [...list].sort((a, b) => Number(a.confirmed) - Number(b.confirmed) || Number(b.pinned ?? false) - Number(a.pinned ?? false))
      const waiting = [...styles, ...notes].filter((x) => !x.confirmed).length
      const nameOf = (id) => projects.find((p) => p.id === id)?.name
      return h(
        React.Fragment,
        null,
        h("p", { className: "kh-page-sub" }, "What Video Agent knows about how you like your videos. Only what you confirmed goes with a session, and none of it is ever seen by your coding sessions."),
        waiting ? h(Alert, null, `${plural(waiting, "thing")} an agent wrote ${waiting === 1 ? "waits" : "wait"} for you. Nothing uses ${waiting === 1 ? "it" : "them"} until you confirm.`) : null,
        error ? h(Alert, { bad: true, action: h(Btn, { onClick: () => setError("") }, "Dismiss") }, error) : null,
        h(
          "section",
          { className: "kh-page-sec", "aria-label": "Styles" },
          h("div", { className: "kh-page-bar" }, h("h2", null, "Styles"), h(Btn, { kind: "primary", onClick: () => setDrawer({}) }, "New style")),
          errors.styles ? h(Alert, { bad: true }, errors.styles) : null,
          h("div", { className: "kh-page-row" }, h("span", { className: "kh-page-dim" }, "Start from"), Object.entries(data.words.presets).map(([id, p]) => h("button", { key: id, type: "button", className: "kh-vd-pick", onClick: () => setDrawer({ ...p }) }, p.name))),
          styles.length ? h("ul", { className: "kh-vd-styles" }, order(styles).map((s) => h(Style, { key: s.id, s, data, onEdit: setDrawer, onError: setError }))) : errors.styles ? null : h("div", { className: "kh-page-empty" }, h("b", null, "No style yet"), h("p", { className: "kh-page-sub" }, "A style is your look in words and numbers: the frame, how long a shot lasts, how captions sit, how loud it is. Start from one above and change what isn't you.")),
        ),
        h(
          "section",
          { className: "kh-page-sec", "aria-label": "Notes" },
          h("h2", null, "Notes"),
          errors.notes ? h(Alert, { bad: true }, errors.notes) : null,
          h(
            "form",
            { className: "kh-page-card", onSubmit: (e) => (e.preventDefault(), run(async () => (await act({ action: "note.add", text, project: where || null }), setText("")))) },
            h(Field, { label: "Something to remember" }, h("textarea", { className: "kh-page-ctl", style: { minHeight: 72 }, value: text, maxLength: 600, placeholder: "Leave half a second of room tone after the last word.", onChange: (e) => setText(e.target.value) })),
            h("div", { className: "kh-vd-foot" }, h("select", { className: "kh-page-ctl", style: { width: "auto", maxWidth: "100%" }, "aria-label": "Where it holds", value: where, onChange: (e) => setWhere(e.target.value) }, h("option", { value: "" }, "Every project"), projects.map((p) => h("option", { key: p.id, value: p.id }, `Only ${p.name}`))), h(Btn, { type: "submit", disabled: work.busy || !text.trim() }, "Keep note")),
            work.error ? h("p", { className: "kh-page-err", role: "alert" }, work.error) : null,
          ),
          notes.length ? h("ul", { className: "kh-page-cards" }, order(notes).map((n) => h(Note, { key: n.id, n, project: nameOf(n.project), onError: setError }))) : null,
        ),
        drawer ? h(StyleDrawer, { data, style: drawer, onClose: () => setDrawer(null) }) : null,
      )
    }

    /* ─────────────────────────────── connectors ─────────────────────────────── */

    const unitsOf = (micros) => (micros / 1e6).toLocaleString("en", { maximumFractionDigits: 2 })
    const limitText = (l) => (l ? [l.calls !== undefined && plural(l.calls, "paid call"), l.micros !== undefined && `${unitsOf(l.micros)} in its own unit`].filter(Boolean).join(" and ") : null)
    const runs = (s) => (s.transport === "http" ? s.url : [s.command, ...s.args].join(" "))

    const SEAL = "M12 3l2.4 1.8 3-.2.9 2.9 2.4 1.7-1 2.8 1 2.8-2.4 1.7-.9 2.9-3-.2L12 21l-2.4-1.8-3 .2-.9-2.9-2.4-1.7 1-2.8-1-2.8 2.4-1.7.9-2.9 3 .2z"
    const MARKS = {
      official: [SEAL, "M8.8 12.2l2.2 2.2 4.2-4.6"],
      hand: [SEAL],
      community: ["M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "M3.5 19a5.5 5.5 0 0 1 11 0", "M16 6a2.6 2.6 0 0 1 0 5", "M17.5 14.5a5 5 0 0 1 3 4.5"],
      cli: ["M4 6h16v12H4z", "M7.5 10l2.5 2-2.5 2", "M12.5 14.5h4"],
      custom: ["M12 5v14", "M5 12h14"],
    }
    const By = ({ tier, words }) => h("span", { className: `kh-vd-by ${tier}` }, svg({}, ...MARKS[tier]), words.tiers[tier][0])
    const wordOf = (s, words) => words.states[s.state] ?? [s.state, ""]
    /** How a line of the index ends: what the person's own connector is, else what they could do with it */
    function lineOf(b, servers, words) {
      const mine = b.added && servers.find((s) => s.id === b.added)
      if (mine) return { word: wordOf(mine, words)[0], tone: wordOf(mine, words)[1], on: true }
      if (b.tier === "cli") return b.tool?.state === "ready" ? { word: "Ready", tone: "ok", on: true } : { word: b.tool?.state === "broken" ? "Doesn't answer" : "Not installed", tone: "" }
      return { word: b.program && !b.app?.there ? "Not found here" : "Not added", tone: "" }
    }
    const Line = ({ name, about, tier, end, words, onOpen }) =>
      h("li", null, h("i", { className: `kh-vd-sock ${end.tone}`, "aria-hidden": true }), h("h3", null, h("button", { type: "button", className: "kh-vd-open", onClick: onOpen }, name)), h("p", null, about), h("div", { className: "kh-vd-ends" }, h(By, { tier, words }), h("span", { className: `kh-vd-state${end.on ? " on" : ""}` }, end.word)))

    const Steps = ({ steps }) => h("ol", { className: "kh-vd-how" }, steps.map((s) => h("li", { key: s }, h("span", null, s))))
    const Source = ({ url }) => h("a", { className: "kh-vd-src kh-vd-mono", href: url, target: "_blank", rel: "noreferrer" }, url.replace(/^https:\/\//, ""))

    /** One that isn't in Video yet: what it is, who says so, how it is set up. Nothing here runs or installs anything */
    function BridgeDrawer({ b, data, onForm, onAdded, onClose }) {
      const [work, run] = useWork()
      const { words, connectors } = data
      const why = connectors.damage ? "Video's connectors can't be changed while their file is damaged." : b.tier === "official" && !connectors.catalogue ? "Checked connectors are added when Kriya Harness is started with kriya --mcp-oauth." : b.program && !b.app?.there ? `Kriya doesn't find ${b.app?.name ?? "it"} on this computer.` : ""
      const add = () => run(async () => onAdded((await act(b.tier === "official" ? { action: "connector.add", preset: b.id } : { action: "connector.add", bridge: b.id })).added))
      return h(
        Drawer,
        {
          title: b.name,
          about: b.about,
          onClose,
          footer: h(React.Fragment, null, work.error || why ? h("p", { className: work.error ? "kh-page-err" : "kh-page-dim", role: work.error ? "alert" : undefined }, work.error || why) : null, b.tier === "cli" ? h(Btn, { kind: "primary", disabled: work.busy, onClick: () => run(() => act({ action: "tools.look" })) }, work.busy ? "Looking…" : "Look again") : b.form ? h(Btn, { kind: "primary", disabled: Boolean(connectors.damage), onClick: () => onForm(b) }, "Set it up") : h(Btn, { kind: "primary", disabled: work.busy || Boolean(why), onClick: add }, work.busy ? "Adding…" : "Add to Video")),
        },
        h("div", { className: "kh-page-sec", style: { gap: 4 } }, h(By, { tier: b.tier, words }), h("p", { className: "kh-page-dim" }, words.tiers[b.tier][1])),
        b.spends ? h("p", { className: "kh-vd-warn" }, `It can spend ${b.spends}. It always asks you before it acts, and you can give it a limit.`) : null,
        b.steps.length ? h("section", { className: "kh-page-sec", "aria-label": "Set it up" }, h("h3", null, "Set it up"), h(Steps, { steps: b.steps })) : null,
        b.app ? h("div", { className: "kh-page-row" }, h("i", { className: `kh-vd-sock ${b.app.there ? "ok" : ""}`, "aria-hidden": true }), h("span", null, `${b.app.name} is ${b.app.there ? "on this computer" : "not where it is usually installed"}.${b.app.missing.length ? ` Also needed: ${b.app.missing.map((x) => (x === "uvx" ? "uv" : x)).join(" and ")}.` : ""}`)) : null,
        b.tool ? h("div", { className: "kh-page-row" }, h("i", { className: `kh-vd-sock ${b.tool.state === "ready" ? "ok" : ""}`, "aria-hidden": true }), h("span", null, b.tool.state === "ready" ? h(React.Fragment, null, "On this computer", b.tool.version ? h("span", { className: "kh-vd-mono" }, ` ${b.tool.version}`) : null, ". Nothing to add.") : "Not on this computer. Kriya installs nothing by itself.")) : null,
        b.tool && b.tool.state !== "ready" && b.tool.hint ? h("div", { className: "kh-vd-line" }, h("code", null, b.tool.hint), h(Copy, { text: b.tool.hint })) : null,
        b.form?.line ? h("div", { className: "kh-page-sec" }, h("h3", null, "What it runs"), h("div", { className: "kh-vd-line" }, h("code", null, b.form.line), h(Copy, { text: b.form.line }))) : null,
        h(
          "dl",
          { className: "kh-vd-facts" },
          [["Runs", !b.form && b.runs], ["Needs", b.needs], ["Sign-in", b.signIn && { none: "None", key: "A key you paste", oauth: "In your browser" }[b.signIn]], ["Licence", b.licence], ["Left out", b.leftOut && `${b.leftOut.join(", ")}: not for an agent`], ["Checked", b.checked]].filter(([, v]) => v).map(([k, v]) => h(React.Fragment, { key: k }, h("dt", null, k), h("dd", null, v))),
        ),
        h(Source, { url: b.source }),
      )
    }

    function ConnectorDrawer({ s, bridge, data, onClose }) {
      const [work, run] = useWork()
      const [testing, test] = useWork()
      const [limit, setLimit] = useState({ calls: s.limit?.calls ?? "", amount: s.limit?.micros !== undefined ? String(s.limit.micros / 1e6) : "" })
      const [keys, setKeys] = useState({})
      const go = (body) => run(() => act({ ...body, id: s.id }))
      const { words } = data
      const [word, tone] = wordOf(s, words)
      const shared = s.scope === "both"
      const { pinged } = s.status
      const reads = s.offers.filter((t) => t.reads).length
      const fault = s.state === "sign-in" && s.keys.some((k) => !k.set) ? "It can't connect without what it signs in with. Save it below." : (s.status.oauthError ?? (s.state === "sign-in" && s.oauth ? null : (pinged?.error ?? s.status.error)))
      return h(
        Drawer,
        {
          title: s.name,
          about: shared ? "Your coding sessions use it too." : "For Video only. Your coding sessions can't see it.",
          onClose,
          footer: h(React.Fragment, null, work.error ? h("p", { className: "kh-page-err", role: "alert" }, work.error) : null, h(Sure, { kind: "quiet danger", ask: shared ? "Stop using it in Video?" : "Remove it, with its key?", yes: shared ? "Stop using it" : "Remove it", onYes: () => run(async () => (await act({ action: "connector.remove", id: s.id }), onClose())) }, shared ? "Stop using in Video" : "Remove"), h(Btn, { disabled: work.busy, onClick: () => go({ action: "connector.update", enabled: !s.enabled }) }, s.enabled ? "Turn off" : "Turn on")),
        },
        h("div", { className: "kh-page-row", style: { justifyContent: "space-between" } }, h("span", { className: "kh-page-row" }, h("i", { className: `kh-vd-sock ${tone}`, "aria-hidden": true }), h("b", { style: { fontWeight: 560 } }, word)), h(By, { tier: s.bridge.tier, words })),
        fault ? h("p", { className: "kh-page-err" }, fault) : null,
        s.state === "no-app" ? h("p", null, `${bridge?.app?.name ?? "The program it needs"} isn't found or isn't open on this computer.`) : null,
        s.state === "over" ? h("p", null, "The session that used it last has no paid call left. Other sessions count from zero; you can also raise the limit below.") : null,
        ["no-app", "error", "unreachable"].includes(s.state) && bridge?.steps.length ? h("details", { className: "kh-page-more" }, h("summary", null, "How it is set up"), h(Steps, { steps: bridge.steps })) : null,
        s.enabled
          ? h("div", { className: "kh-vd-line" }, h("span", { style: { flex: "1 1 200px" }, role: "status" }, testing.busy ? "Asking it for its tools…" : testing.error ? testing.error : pinged ? (pinged.error ? `Not connected. Tried ${dayOf(pinged.at)}.` : h(React.Fragment, null, "Answered in ", h("span", { className: "kh-vd-mono" }, `${pinged.ms ? pinged.ms.toLocaleString("en") : "under 1"} ms`), `, ${dayOf(pinged.at)}. Nothing was called or spent.`)) : "Ask whether it is there. No tool is called and nothing is spent."), h(Btn, { disabled: testing.busy, onClick: () => test(() => act({ action: "connector.test", id: s.id })) }, "Test it"))
          : null,
        h("dl", { className: "kh-vd-facts" }, h("dt", null, s.transport === "http" ? "Address" : "Program"), h("dd", null, runs(s)), s.exclude?.length ? h(React.Fragment, null, h("dt", null, "Left out"), h("dd", null, s.exclude.join(", "))) : null),
        s.oauth ? h("div", { className: "kh-page-row" }, h(Btn, { kind: s.state === "sign-in" ? "primary" : "", disabled: work.busy, onClick: () => go({ action: "connector.login" }) }, s.status.state === "connected" ? "Sign in again" : "Sign in in your browser"), s.status.state === "connected" ? h(Btn, { kind: "quiet", onClick: () => go({ action: "connector.logout" }) }, "Sign out") : null) : null,
        s.keys.map((k) =>
          h("form", { key: k.name, className: "kh-page-row", onSubmit: (e) => (e.preventDefault(), go({ action: "connector.key", name: k.name, value: keys[k.name] ?? "" }).then(() => setKeys({}))) }, h("div", { style: { flex: "1 1 240px" } }, h(Field, { label: k.name === "token" ? "Key" : k.name, hint: k.set ? `Saved on this computer, ends in ${k.last4}` : "Kept on this computer, sent only to this connector." }, h("input", { className: "kh-page-ctl kh-page-mono", type: "password", autoComplete: "off", value: keys[k.name] ?? "", onChange: (e) => setKeys({ ...keys, [k.name]: e.target.value }) }))), h(Btn, { type: "submit", disabled: work.busy || !keys[k.name] }, "Save key")),
        ),
        h(
          "fieldset",
          { className: "kh-vd-set" },
          h("legend", null, "Before it acts"),
          h("div", { className: "kh-page-row" }, h("button", { type: "button", className: "kh-vd-pick", "aria-pressed": s.trust === "ask", onClick: () => go({ action: "connector.update", trust: "ask" }) }, "It asks you"), h("button", { type: "button", className: "kh-vd-pick", "aria-pressed": s.trust === "allow", disabled: Boolean(s.spends), onClick: () => go({ action: "connector.update", trust: "allow" }) }, "It doesn't ask")),
          h("p", { className: "kh-page-dim" }, s.spends ? `It can spend ${s.spends}, so it always asks.` : "What only reads never asks. In Read only mode nothing acts."),
        ),
        h(
          "fieldset",
          { className: "kh-vd-set" },
          h("legend", null, "Limit for each session"),
          h("div", { className: "kh-page-grid" }, h(Field, { label: "Paid calls, at most" }, h("input", { className: "kh-page-ctl kh-vd-mono", inputMode: "numeric", value: limit.calls, placeholder: "No limit", onChange: (e) => setLimit({ ...limit, calls: e.target.value }) })), h(Field, { label: "Spent, at most, in its own unit" }, h("input", { className: "kh-page-ctl kh-vd-mono", inputMode: "decimal", value: limit.amount, placeholder: "No limit", onChange: (e) => setLimit({ ...limit, amount: e.target.value }) }))),
          h("div", { className: "kh-page-row" }, h(Btn, { disabled: work.busy || (limit.calls === "" && limit.amount === "" && !s.limit), onClick: () => go({ action: "connector.update", limit: limit.calls === "" && limit.amount === "" ? null : { ...(limit.calls !== "" && { calls: limit.calls }), ...(limit.amount !== "" && { amount: limit.amount }) } }) }, "Save limit"), s.limit ? h("span", { className: "kh-page-dim" }, `Now: ${limitText(s.limit)}`) : null),
          h("p", { className: "kh-page-dim" }, "Past the limit Kriya refuses the call. A limit also says that it costs money, so it always asks."),
        ),
        s.status.changed?.length ? h(Alert, { action: h(Btn, { onClick: () => go({ action: "connector.accept" }) }, "Accept as they are now") }, `${plural(s.status.changed.length, "tool")} changed since you added it: ${s.status.changed.slice(0, 5).join(", ")}. ${s.status.changed.length === 1 ? "It asks" : "They ask"} first until you accept.`) : null,
        s.offers.length
          ? h("details", { className: "kh-page-more" }, h("summary", null, h("span", null, h("span", { className: "kh-vd-mono" }, s.offers.length), ` ${s.offers.length === 1 ? "tool" : "tools"}, ${reads ? `${reads} only read` : "none marked as only reading"}`)), h("ul", { className: "kh-vd-offers" }, s.offers.map((t) => h("li", { key: t.name }, h("span", { className: "kh-vd-mono" }, t.name), h("span", { className: "kh-page-dim" }, t.reads ? "only reads" : "acts"), t.about ? h("span", { className: "kh-page-dim kh-vd-wide" }, t.about) : null))))
          : null,
        s.spent
          ? h(
              "section",
              { className: "kh-page-sec", "aria-label": "What was sent" },
              h("h3", null, "What was sent"),
              s.spent.error ? h("p", { className: "kh-page-err" }, s.spent.error) : s.spent.sessions.length
                ? h(React.Fragment, null, h("ul", { className: "kh-vd-offers" }, s.spent.sessions.map((x) => h("li", { key: x.session }, h("span", null, x.title ?? "A session that isn't here any more"), h("span", { className: "kh-vd-mono" }, `${plural(x.calls, "call")}${x.micros ? `, ${unitsOf(x.micros)}` : ""}`)))), h("p", { className: "kh-page-dim" }, "Calls are Kriya's count. An amount is only what the service itself reported."))
                : h("p", { className: "kh-page-dim" }, "No paid call yet."),
            )
          : null,
      )
    }

    function AddConnector({ from, onAdded, onClose }) {
      const [v, setV] = useState({ kind: from ? "stdio" : "http", id: from?.form.id ?? "", url: "", bearer: true, line: from?.form.line ?? "", env: from?.form.env ?? "", calls: "" })
      const blank = /<[^<>]*>/.exec(v.kind === "stdio" ? v.line : v.url)?.[0]
      const [work, run] = useWork()
      const put = (k) => (e) => setV({ ...v, [k]: e.target.value })
      const save = () =>
        run(async () => {
          // One line as typed in a terminal; quotes keep a word together. It is never given to a shell
          const [command, ...args] = [...v.line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3])
          const env = v.env.split(/[\s,]+/).filter(Boolean)
          const both = { id: v.id.trim(), name: from?.name ?? v.id.trim(), ...(v.calls !== "" && { limit: { calls: Number(v.calls) } }) }
          onAdded((await act({ action: "connector.add", ...(from && { bridge: from.id }), server: v.kind === "http" ? { ...both, transport: "http", url: v.url.trim(), bearer: v.bearer } : { ...both, transport: "stdio", command, args, ...(env.length && { env }) } })).added)
        })
      return h(
        Drawer,
        { title: from ? `Set up ${from.name}` : "Your own connector", about: `An MCP server you trust. It is marked ${from?.tier === "hand" ? "as official, set up by hand," : "custom / unofficial,"} is for Video only, and asks before each action.`, onClose, footer: h(React.Fragment, null, work.error ? h("p", { className: "kh-page-err", role: "alert" }, work.error) : blank ? h("p", { className: "kh-page-dim" }, `Put your own folder where it says ${blank}.`) : null, h(Btn, { kind: "quiet", onClick: onClose }, "Cancel"), h(Btn, { kind: "primary", disabled: work.busy || Boolean(blank) || !v.id.trim() || !(v.kind === "http" ? v.url : v.line).trim(), onClick: save }, work.busy ? "Adding…" : "Add connector")) },
        h(Field, { label: "Name", hint: "Lowercase letters, digits, - and _." }, h("input", { className: "kh-page-ctl kh-page-mono", value: v.id, maxLength: 32, "data-first": true, autoCapitalize: "off", spellCheck: false, onChange: put("id") })),
        from ? h(Steps, { steps: from.steps }) : h("fieldset", { className: "kh-vd-set" }, h("legend", null, "What is it?"), h("div", { className: "kh-page-row" }, h("button", { type: "button", className: "kh-vd-pick", "aria-pressed": v.kind === "http", onClick: () => setV({ ...v, kind: "http" }) }, "A service at an address"), h("button", { type: "button", className: "kh-vd-pick", "aria-pressed": v.kind === "stdio", onClick: () => setV({ ...v, kind: "stdio" }) }, "A program on this computer"))),
        v.kind === "http"
          ? h(React.Fragment, null, h(Field, { label: "Address" }, h("input", { className: "kh-page-ctl kh-page-mono", value: v.url, inputMode: "url", placeholder: "https://", spellCheck: false, onChange: put("url") })), h("label", { className: "kh-page-row", style: { minHeight: 44, cursor: "pointer" } }, h("input", { type: "checkbox", checked: v.bearer, style: { width: 18, height: 18 }, onChange: (e) => setV({ ...v, bearer: e.target.checked }) }), "It needs a key. You add it after this."))
          : h(React.Fragment, null, h("p", { className: "kh-vd-warn" }, "This runs on your computer as you, outside the agent's sandbox. Add only a program you know."), h(Field, { label: "Command", hint: "As you would type it, for example npx -y some-mcp-server." }, h("input", { className: "kh-page-ctl kh-page-mono", value: v.line, spellCheck: false, onChange: put("line") })), h(Field, { label: "Names of the keys it needs", hint: "Like MY_API_KEY. Values come after this, never here." }, h("input", { className: "kh-page-ctl kh-page-mono", value: v.env, spellCheck: false, onChange: put("env") }))),
        h(Field, { label: "Paid calls in a session, at most", hint: "Fill this in when it costs money. Then it always asks, too." }, h("input", { className: "kh-page-ctl kh-vd-mono", style: { maxWidth: 200 }, inputMode: "numeric", placeholder: "It costs nothing", value: v.calls, onChange: (e) => setV({ ...v, calls: e.target.value.replace(/\D/g, "").slice(0, 6) }) })),
      )
    }

    function AddGuides({ onClose }) {
      const [folder, setFolder] = useState("")
      const [seen, setSeen] = useState(null)
      const [left, setLeft] = useState(null)
      const [work, run] = useWork()
      const look = () => run(async () => setSeen((await call({ action: "guides.preview", folder })).preview))
      const add = () => run(async () => setLeft((await act({ action: "guides.add", folder: seen.folder, seen: seen.seen })).left))
      return h(
        Drawer,
        {
          title: "Guides from a folder",
          about: "A Claude Code plugin or a folder of skills that is already on this computer. You look first; nothing in it is run.",
          onClose,
          footer: h(React.Fragment, null, work.error ? h("p", { className: "kh-page-err", role: "alert" }, work.error) : null, left ? h(Btn, { kind: "primary", onClick: onClose }, "Done") : h(React.Fragment, null, h(Btn, { kind: "quiet", onClick: onClose }, "Cancel"), seen ? h(Btn, { kind: "primary", disabled: work.busy, onClick: add }, "Add to Video") : h(Btn, { kind: "primary", disabled: work.busy || !folder.trim(), onClick: look }, work.busy ? "Looking…" : "Look inside"))),
        },
        left ? h("p", { role: "status" }, `${seen.name} is in Video now.`) : null,
        seen ? null : h(Field, { label: "Folder", hint: "The whole path. Kriya never downloads one." }, h("input", { className: "kh-page-ctl kh-page-mono", value: folder, "data-first": true, spellCheck: false, onChange: (e) => setFolder(e.target.value) })),
        !seen && host?.uiWorkspace?.pickDirectory ? h(Btn, { style: { alignSelf: "flex-start" }, onClick: () => run(async () => setFolder((await host.uiWorkspace.pickDirectory()) ?? folder)) }, "Choose on this computer") : null,
        seen && !left
          ? h(
              React.Fragment,
              null,
              h("div", null, h("h3", null, seen.name), h("p", { className: "kh-page-dim kh-vd-mono" }, seen.folder)),
              seen.guides.length ? h("section", { className: "kh-page-sec", "aria-label": "Guides" }, h("h3", null, `${plural(seen.guides.length, "guide")} Video Agent can read`), h("ul", { className: "kh-page-list" }, seen.guides.map((g) => h("li", { key: g.name, className: "kh-page-card" }, h("b", { className: "kh-vd-mono" }, g.name), h("span", { className: "kh-page-dim" }, g.about || "It doesn't say what it is for."))))) : null,
              seen.servers.length ? h("section", { className: "kh-page-sec", "aria-label": "Connectors" }, h("h3", null, `${plural(seen.servers.length, "connector")}, for Video only, asking first`), h("ul", { className: "kh-page-list" }, seen.servers.map((s) => h("li", { key: s.id, className: "kh-page-card" }, h("b", { className: "kh-vd-mono" }, s.id), h("span", { className: "kh-page-dim kh-vd-mono" }, s.runs), s.transport === "stdio" ? h("span", { className: "kh-vd-warn" }, "Starts a program on your computer, outside the agent's sandbox.") : null)))) : null,
            )
          : null,
        (left ?? seen?.left)?.length ? h("section", { className: "kh-page-sec", "aria-label": "Left out" }, h("h3", null, "Left out"), h("ul", { className: "kh-page-list" }, (left ?? seen.left).map((x, i) => h("li", { key: i, className: "kh-page-dim" }, h("span", { className: "kh-vd-mono" }, x.part), `: ${x.why}`)))) : null,
      )
    }

    /** What goes together for one kind of video, and what of it is there. It adds nothing by itself */
    function Checklists({ data, onOpen }) {
      const [open, setOpen] = useState(null)
      const { words } = data
      const { bridges, servers } = data.connectors
      const byId = (id) => bridges.find((b) => b.id === id)
      const there = (b) => lineOf(b, servers, words).tone === "ok"
      const now = words.recipes.find((r) => r.id === open)
      const ready = (r) => r.steps.flatMap((s) => s.any).map(byId).filter((b) => b?.added && there(b)).map((b) => b.added)
      const start = (r) => {
        const has = ready(r)
        const mode = data.start.modes.some((m) => m.id === r.mode) ? r.mode : undefined
        set({ view: "new", project: null, wish: { at: Date.now(), ...(mode && { mode }), ...(has.length && { connectors: has }) } })
      }
      return h(
        "section",
        { className: "kh-page-sec", "aria-label": "Checklists" },
        h("div", null, h("h2", null, "What goes well together"), h("p", { className: "kh-page-dim" }, "Pick the kind of video. Each list says what helps, what you have, and what to set up. Nothing is added until you add it.")),
        h(
          "div",
          { className: "kh-vd-lists" },
          words.recipes.map((r) => {
            const must = r.steps.filter((s) => !s.optional)
            const has = (s) => s.any.some((id) => byId(id) && there(byId(id)))
            return h("button", { key: r.id, type: "button", className: "kh-vd-list", "aria-expanded": open === r.id, onClick: () => setOpen(open === r.id ? null : r.id) }, h("b", null, r.name), h("span", null, r.about), h("span", { className: "kh-page-sr" }, `${must.filter(has).length} of ${must.length} needed things are there.`), h("div", { className: "kh-vd-bits", "aria-hidden": true }, r.steps.map((s, i) => h("i", { key: i, className: has(s) ? "there" : s.optional ? "may" : "" }))))
          }),
        ),
        now
          ? h(
              "div",
              { className: "kh-vd-brief", role: "region", "aria-label": now.name },
              h("div", { className: "kh-page-bar" }, h("h3", { className: "kh-vd-name" }, now.name), h(Btn, { kind: "primary", onClick: () => start(now) }, "Start a session with it")),
              h("ul", { className: "kh-vd-steps" }, now.steps.map((s) => {
                const got = s.any.map(byId).filter((b) => b && there(b))
                return h("li", { key: s.why }, h("i", { className: `kh-vd-sock ${got.length ? "ok" : ""}`, "aria-hidden": true }), h("span", null, s.why, h("span", { className: "kh-page-dim" }, got.length ? ` You have ${and(got.map((b) => b.name))}.` : s.optional ? " Optional." : ` ${s.any.length > 1 ? "One of these is needed." : "Needed."}`)), h("span", { className: "kh-page-row" }, s.any.map(byId).filter(Boolean).map((b) => h("button", { key: b.id, type: "button", className: "kh-vd-pick", onClick: () => onOpen(b) }, b.name))))
              })),
              h("p", { className: "kh-page-dim" }, [now.format && `Made for ${words.formats[now.format].label}.`, data.start.modes.some((m) => m.id === now.mode) && `It starts in ${data.start.modes.find((m) => m.id === now.mode).label}${ready(now).length ? ", with the connectors of this list that are ready" : ""}. You can change that before you start.`].filter(Boolean).join(" ")),
            )
          : null,
      )
    }

    function Connectors({ data }) {
      const [drawer, setDrawer] = useState(null)
      const [find, setFind] = useState("")
      const [only, setOnly] = useState(null)
      const [work, run] = useWork()
      const { words, connectors } = data
      const { servers, coding, bridges, damage } = connectors
      const mine = drawer?.id && servers.find((s) => s.id === drawer.id)
      const bridge = drawer?.bridge && bridges.find((b) => b.id === drawer.bridge)
      const close = () => setDrawer(null)
      const open = (b) => setDrawer(b.added ? { id: b.added } : { bridge: b.id })
      const wanted = find.trim().toLowerCase()
      const shown = bridges.filter((b) => (!only || b.category === only) && (!wanted || `${b.name} ${b.about} ${words.categories[b.category]} ${words.tiers[b.tier][0]}`.toLowerCase().includes(wanted)))
      const GUIDE = { changed: "changed since you looked, not used", gone: "its file is gone" }
      return h(
        React.Fragment,
        null,
        h("p", { className: "kh-page-sub" }, "What Video sessions can reach outside their folder. They see these and none of your coding connectors; your coding sessions see none of these."),
        damage ? h(Alert, { bad: true }, damage) : null,
        work.error ? h(Alert, { bad: true }, work.error) : null,
        servers.length
          ? h(
              "section",
              { className: "kh-page-sec", "aria-label": "In Video" },
              h("h2", null, "In Video"),
              h("ul", { className: "kh-vd-ix" }, servers.map((s) => h(Line, { key: s.id, name: s.name, about: [s.trust === "ask" || s.spends ? "Asks before it acts" : "Acts without asking", s.offers.length && plural(s.offers.length, "tool"), s.limit && `at most ${limitText(s.limit)} a session`, s.scope === "both" && "coding sessions use it too"].filter(Boolean).join(", "), tier: s.bridge.tier, end: { word: wordOf(s, words)[0], tone: wordOf(s, words)[1], on: true }, words, onOpen: () => setDrawer({ id: s.id }) }))),
            )
          : null,
        h(Checklists, { data, onOpen: open }),
        h(
          "section",
          { className: "kh-page-sec", "aria-label": "All connectors", style: { gap: 20 } },
          h(
            "div",
            { className: "kh-page-sec" },
            h("h2", null, "All connectors"),
            connectors.catalogue ? null : h("p", { className: "kh-vd-warn" }, "You can look at everything here. The checked ones are added when Kriya Harness is started with kriya --mcp-oauth."),
            h(
              "div",
              { className: "kh-vd-find" },
              h("input", { type: "search", className: "kh-page-ctl", "aria-label": "Search connectors", placeholder: "Search: captions, 3D, stock…", value: find, onChange: (e) => setFind(e.target.value) }),
              h("div", { className: "kh-page-seg", role: "group", "aria-label": "Kind" }, h("button", { type: "button", "aria-pressed": !only, onClick: () => setOnly(null) }, "All"), Object.entries(words.categories).map(([id, label]) => h("button", { key: id, type: "button", "aria-pressed": only === id, onClick: () => setOnly(only === id ? null : id) }, label))),
            ),
            h("p", { className: "kh-page-sr", role: "status" }, wanted || only ? `${plural(shown.length, "connector")} found` : ""),
          ),
          words.groups.map((g) => {
            const list = shown.filter((b) => g.categories.includes(b.category))
            return list.length ? h("div", { key: g.id, className: "kh-page-sec", role: "group", "aria-label": g.label }, h("div", null, h("h3", { style: { fontSize: 15 } }, g.label), h("p", { className: "kh-page-dim" }, g.about)), h("ul", { className: "kh-vd-ix" }, list.map((b) => h(Line, { key: b.id, name: b.name, about: b.about, tier: b.tier, end: lineOf(b, servers, words), words, onOpen: () => open(b) })))) : null
          }),
          shown.length ? null : h("div", { className: "kh-page-empty" }, h("b", null, "Nothing here goes by that"), h("p", { className: "kh-page-sub" }, "If you know a server that does it, add it as your own."), h(Btn, { onClick: () => setDrawer("add") }, "Add your own")),
        ),
        h(
          "section",
          { className: "kh-page-sec", "aria-label": "Your own" },
          h("h2", null, "Your own"),
          h(
            "ul",
            { className: "kh-page-cards" },
            h("li", { className: "kh-page-card" }, h("h3", null, "A connector"), h("p", { className: "kh-page-dim" }, "Any MCP server: a service at an address, or a program on this computer. Your studio's own, too."), h("div", { style: { marginTop: "auto" } }, h(Btn, { disabled: Boolean(damage), onClick: () => setDrawer("add") }, "Add your own"))),
            h("li", { className: "kh-page-card" }, h("h3", null, "A plugin or a folder of skills"), h("p", { className: "kh-page-dim" }, "Already on this computer. You see what is in it first; Kriya downloads none, and uses a file only as long as it stays as you saw it. Remotion and GSAP aren't part of Kriya: if you hold a licence, bring your own folder this way."), h("div", { style: { marginTop: "auto" } }, h(Btn, { onClick: () => setDrawer("guides") }, "Look at a folder"))),
          ),
          data.errors.guides ? h(Alert, { bad: true }, data.errors.guides) : null,
          data.guides.length ? h("ul", { className: "kh-page-list" }, data.guides.map((g) => h("li", { key: g.id, className: "kh-page-card line", "aria-label": g.name }, h("div", null, h("h3", null, g.name), h("span", { className: "kh-page-dim" }, g.guides.map((x) => `${x.name}${GUIDE[x.state] ? ` (${GUIDE[x.state]})` : ""}`).join(", ") || "Connectors only"), h("span", { className: "kh-page-dim kh-vd-mono" }, g.folder)), h(Sure, { kind: "quiet danger", ask: "Take it out of Video?", yes: "Take it out", onYes: () => run(() => act({ action: "guides.remove", id: g.id })) }, "Remove")))) : null,
          coding.length ? h("div", { className: "kh-page-sec" }, h("p", { className: "kh-page-dim" }, "Your coding connectors. Video doesn't use these; let it use one, and both do."), h("div", { className: "kh-page-row" }, coding.map((s) => h("button", { key: s.id, type: "button", className: "kh-vd-pick", disabled: work.busy, onClick: () => run(() => act({ action: "connector.share", id: s.id })) }, `Use ${s.name} here too`)))) : null,
        ),
        drawer === "add" || drawer?.form
          ? h(AddConnector, { key: drawer.form?.id ?? "own", from: drawer.form, onAdded: (id) => setDrawer({ id }), onClose: close })
          : drawer === "guides" ? h(AddGuides, { onClose: close })
          : mine ? h(ConnectorDrawer, { key: mine.id, s: mine, bridge: bridges.find((b) => b.id === mine.bridge.id), data, onClose: close })
          : bridge ? h(BridgeDrawer, { key: bridge.id, b: bridge, data, onForm: (b) => setDrawer({ form: b }), onAdded: (id) => setDrawer({ id }), onClose: close }) : null,
      )
    }

    /* ─────────────────────────────── the Studio ─────────────────────────────── */

    /** Its track and its gates, drawn; colours of its own, since the room is dark in both themes */
    const Tracks = () =>
      h(
        "svg",
        { className: "kh-vd-tracks", viewBox: "0 0 900 150", fill: "none", "aria-hidden": true },
        [[0, 210, "#23484a"], [216, 150, "#2b5a5b"], [372, 262, "#23484a"], [640, 260, "#2b5a5b"]].map(([x, w, fill], i) => h("rect", { key: i, x, y: 18, width: w, height: 46, rx: 7, fill })),
        [[60, 130], [250, 90], [430, 170], [690, 150]].map(([x, w], i) => h("rect", { key: i, x, y: 72, width: w, height: 18, rx: 5, fill: "#f2eadf", opacity: 0.22 })),
        h("path", { d: "M0 112h900", stroke: "#e7a46d", strokeWidth: 2.5, strokeDasharray: "11 7", strokeLinecap: "round" }),
        [213, 369, 637].map((x) => h("g", { key: x }, h("path", { d: `M${x} 6v124`, stroke: "#6cc0b8", strokeWidth: 2 }), h("circle", { cx: x, cy: 138, r: 8, fill: "#0c1719", stroke: "#6cc0b8", strokeWidth: 2 }), h("path", { d: `M${x - 3.6} 138l2.6 2.8 4.8-5.2`, stroke: "#6cc0b8", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round" }))),
      )
    const VERSUS = [
      ["You work", "by writing what you want, in a session", "on a timeline, one step at a time"],
      ["The cut is made", "by an agent that writes and runs commands", "by fixed code. No commands, no scripts"],
      ["It counts as done", "when you say so; the agent tells you what it checked", "when every gate has passed, or says which didn't"],
      ["It knows", "your styles, notes and connectors in Video", "its own projects and taste. Nothing from here"],
      ["Best for", "anything you can describe, also graphics and generated clips", "reels, talks, tutorials and podcasts that follow a known shape"],
    ]
    const STUDIO_STATES = {
      off: "The Editing Studio is turned off on this computer. To use it, start Kriya Harness with kriya --edit.",
      untried: "The Editing Studio isn't offered on Intel Macs yet: nobody has tested it on one. You can try it with kriya --edit. Video Agent works here in full.",
      none: "The Editing Studio doesn't run on this kind of computer. It needs a Mac with Apple silicon or a Windows PC with an Intel or AMD processor. Video Agent works here in full.",
    }

    function Studio({ data }) {
      const [work, run] = useWork()
      // Not known when the page itself failed: the Studio's own route then answers
      const state = data?.studio ?? "ready"
      return h(
        React.Fragment,
        null,
        h(
          "section",
          { className: "kh-vd-room", "aria-label": "Editing Studio" },
          h(Tracks),
          h("div", { className: "kh-page-sec" }, h("h2", null, "Cut on a timeline"), h("p", null, "The Editing Studio is an app of its own. You bring the footage and make each decision; it makes the cut the same way every time and checks the result before it calls it ready. It opens in this tab, and its Kriya Harness link brings you back.")),
          state === "ready" ? h("div", { className: "kh-page-row" }, h(Btn, { disabled: work.busy, onClick: () => run(() => openStudio()) }, work.busy ? "Opening…" : "Open the Editing Studio")) : h("p", { role: "status" }, STUDIO_STATES[state]),
          work.error ? h("p", { className: "kh-page-err", role: "alert" }, work.error) : null,
        ),
        h(
          "section",
          { className: "kh-page-sec", "aria-label": "How the two differ" },
          h("h2", null, "How the two differ"),
          h("table", { className: "kh-vd-vs" }, h("thead", null, h("tr", null, h("td", null), h("th", { scope: "col" }, "Video Agent"), h("th", { scope: "col" }, "Editing Studio"))), h("tbody", null, VERSUS.map(([what, agent, studio]) => h("tr", { key: what }, h("th", { scope: "row" }, what), h("td", { "data-of": "Video Agent" }, agent), h("td", { "data-of": "Editing Studio" }, studio))))),
          h("p", { className: "kh-page-dim" }, "They share nothing: no projects, no memory, no connectors, no sessions. Your footage folder can be used by both, since both only read it."),
        ),
      )
    }

    /* ─────────────────────────────── the page ─────────────────────────────── */

    const VIEWS = [["projects", "Projects"], ["new", "New session"], ["library", "Styles and notes"], ["connectors", "Connectors"], ["sessions", "Sessions"]]

    // On a phone the four views are wider than the screen; the one shown is never out of sight
    const reveal = (el) => el?.scrollIntoView?.({ block: "nearest", inline: "nearest" })

    function AllSessions({ data }) {
      const { sessions, errors } = data
      return h(
        React.Fragment,
        null,
        h("p", { className: "kh-page-sub" }, "Every session started from Video. Your coding sessions aren't here."),
        errors.sessions ? h(Alert, { bad: true }, errors.sessions) : null,
        sessions.length ? h(Sessions, { list: sessions, projects: true }) : errors.sessions ? null : h("div", { className: "kh-page-empty" }, h("b", null, "No session yet"), h("p", { className: "kh-page-sub" }, "Write what the video should be and pick the model it starts on. The session shows up here with its state and what it cost."), h(Btn, { onClick: () => set({ view: "new" }) }, "New session")),
      )
    }

    function Agent({ data, view, project, one, oneError, wish }) {
      const waiting = [...data.styles, ...data.notes].filter((x) => !x.confirmed).length
      if (project) return h(Project, { key: project, data, one, error: oneError })
      const View = { projects: Projects, library: Library, connectors: Connectors, sessions: AllSessions, new: NewSession }[view]
      return h(
        React.Fragment,
        null,
        h("div", { className: "kh-page-seg", role: "group", "aria-label": "Video Agent", style: { alignSelf: "flex-start" } }, VIEWS.map(([id, label]) => h("button", { key: id, type: "button", "aria-pressed": view === id, ref: view === id ? reveal : null, onClick: () => set({ view: id, wish: null }) }, label, id === "library" && waiting ? ` (${waiting})` : ""))),
        h(View, { data, ...(view === "new" && { wish }) }),
      )
    }

    function VideoPage() {
      const { half, view, data, error, project, one, oneError, wish } = useStore()
      useEffect(() => {
        store.open++
        poll()
        return () => void store.open--
      }, [])
      return h(
        "section",
        { className: "kh-page kh-vd", "aria-label": LABEL },
        h(
          "div",
          { className: "kh-page-in" },
          h("div", { className: "kh-page-head" }, h("div", null, h("h1", null, LABEL), h("p", { className: "kh-page-sub" }, "Two ways to edit on this computer. They are separate tools: pick the one that suits the job."))),
          h(Halves, { half }),
          error ? h(Alert, { bad: true, action: h(Btn, { onClick: poll }, "Try again") }, data ? `This page may be out of date: ${error}` : `Video couldn't be loaded: ${error}`) : null,
          h(
            "div",
            { id: "kh-vd-panel", role: "tabpanel", "aria-labelledby": `kh-vd-tab-${half}`, className: "kh-page-sec", style: { gap: 24 } },
            half === "studio" ? (data || error ? h(Studio, { data }) : h("div", { className: "kh-page-skel", role: "status", "aria-label": "Loading" })) : data ? h(Agent, { data, view, project, one, oneError, wish }) : error ? null : h("div", { className: "kh-page-list", role: "status", "aria-label": "Loading" }, h("div", { className: "kh-page-skel" }), h("div", { className: "kh-page-skel" })),
          ),
        ),
      )
    }

    const VideoIcon = ({ size = 20 }) => svg({ width: size, height: size }, "M6.5 5h11A2.5 2.5 0 0 1 20 7.5v9a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 16.5v-9A2.5 2.5 0 0 1 6.5 5z", "M10.3 9.2v5.6l4.6-2.8z")

    const inject = ["slots", "remote", "remote.session", "sessions", "workspaces", "uiWorkspace", "layout"]

    function apply(ctx) {
      host = ctx
      if (typeof document !== "undefined") ctx.effect(installStyles, "kriya-video: styles")
      ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: PANEL_ID }, VideoPage))
      ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({ name: "sidebar.panellist", id: PANEL_ID, order: 4.9, label: LABEL }, VideoIcon))
      // One row for both halves (H4-43 D1): the Studio's own is folded away with the sidebar's own callback, which DSH hands
      // to other registrations, and comes back when Video goes. Its page and its route are untouched
      const row = (there) => ctx.slots.entriesOfSlot("sidebar")[0]?.inject?.()?.setPinned?.(STUDIO_ROW, there)
      ctx.effect(() => {
        const off = ["sidebar", "sidebar.panellist"].map((slot) => ctx.slots.subscribe(slot, () => row(false)))
        row(false)
        return () => (off.forEach((stop) => stop()), row(true))
      }, "kriya-video: one row")
    }

    return { apply, inject, VideoPage, VideoIcon, store, widths, clock, openStudio, startSession, setHost: (x) => (host = x), API, STUDIO, PANEL_ID, LABEL }
  },
})
