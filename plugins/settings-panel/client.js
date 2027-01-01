// The Settings page, browser half (Harness 3.1, switch settings-panel): a left-sidebar page with every switch
// grouped (saved here / flag only, with the exact command to copy), search and state chips, the chosen
// project's read-only settings (compaction, checks, skills, hooks and MCP trust, each person-only action
// named, never done here), and Reset to defaults behind a confirmation the person types. Off unless
// KRIYA_SETTINGS_PANEL=on (the row is disabled). Plain React and DSH's theme tokens.
window.__ModuleLoader__.load({
  id: "@kriya-ai/harness-settings-panel",
  factory: (require) => {
    const React = require("react")
    const { useCallback, useEffect, useRef, useState } = React
    const h = React.createElement

    const PLUGIN = "@kriya-ai/harness-settings-panel"
    const PANEL_ID = "kriya-settings"
    const API = "api/kriya.settings"
    const CHIPS = [
      ["", "All"],
      ["on", "On"],
      ["off", "Off"],
      ["unavailable", "Unavailable"],
      ["restart", "Needs restart"],
    ]
    const STATE = { on: ["ok", "On"], off: ["", "Off"], unavailable: ["bad", "Unavailable"] }

    const CSS = `
.kh-bd { container-type:inline-size; min-width:0; font-family:var(--dsw-font-family); color:var(--dsw-alias-label-primary); }
.kh-bd-wrap { display:grid; gap:14px; min-width:0; grid-template-columns:minmax(0,1fr); }
.kh-bd-title { display:flex; align-items:center; gap:10px; flex-wrap:wrap; justify-content:space-between }
.kh-bd .kh-page-seg { display:grid; grid-auto-flow:column; grid-auto-columns:minmax(0,1fr); overflow:visible; }
.kh-bd .kh-page-seg button { min-height:44px; max-width:none; padding:0 12px; }
.kh-bd .kh-bd-modes { width:100% }
.kh-bd-cards { display:grid; gap:14px; grid-template-columns:minmax(0,1.15fr) minmax(0,1fr); }
.kh-bd .kh-page-card { padding:18px; gap:12px; }
.kh-bd-row { display:grid; grid-template-columns:minmax(0,1fr) 94px 94px; gap:8px; align-items:center; min-height:48px }
.kh-bd-row strong { display:block; font-size:14px; font-weight:500; }
.kh-bd .kh-page-tag { padding:1px 7px; font-size:11px; }
.kh-bd .kh-page-ctl { font-family:"KH JetBrains Mono",monospace; font-variant-numeric:tabular-nums; font-size:14px; padding:8px 10px; text-align:right }
.kh-bd .kh-page-ctl:disabled,.kh-bd button:disabled { cursor:default; color:var(--dsw-alias-label-secondary); }
.kh-bd .kh-page-btn:disabled { opacity:1; background:var(--kh-well); box-shadow:none; color:var(--dsw-alias-label-secondary); }
.kh-bd .kh-page-seg button:focus-visible { outline-offset:-2px }
.kh-bd-toggle { min-height:44px; display:flex; align-items:center; gap:7px; cursor:pointer; font-size:13px; justify-content:center }
.kh-bd-toggle input { width:17px; height:17px; margin:0; accent-color:var(--dsw-alias-link) }
.kh-bd-pair { display:grid; grid-template-columns:minmax(0,1fr) minmax(86px,40%); align-items:center; gap:10px; min-height:48px }
.kh-bd-meter { appearance:none; display:block; width:100%; height:7px; border:none; border-radius:8px; background:var(--kh-well); overflow:hidden; accent-color:var(--dsw-alias-link) }
.kh-bd-meter::-webkit-progress-bar { background:var(--kh-well) }
.kh-bd-meter::-webkit-progress-value { background:var(--dsw-alias-link); border-radius:8px }
.kh-bd-money { font:500 24px/32px "KH JetBrains Mono",monospace; font-variant-numeric:tabular-nums; letter-spacing:-.04em; overflow-wrap:anywhere }
.kh-bd-msg { min-height:44px; display:flex; align-items:center; gap:8px; flex-wrap:wrap; overflow-wrap:anywhere; }
.kh-bd-msg > span:first-child { flex:1 1 120px; min-width:0; }
.kh-bd-warn { color:var(--dsw-alias-label-deep-diving); }
.kh-bd .kh-bd-desc { min-height:42px; }
.kh-bd-meta { display:flex; flex-wrap:wrap; gap:4px 10px; align-items:center; overflow-wrap:anywhere; }
.kh-bd-meta select { max-width:100%; min-width:0; min-height:44px; color:inherit; font:inherit; background:var(--dsw-alias-bg-layer-1); border-radius:10px; border:1px solid var(--dsw-alias-border-l3); padding:0 8px }
.kh-bd-chip { display:inline-flex; align-items:center; justify-content:center; gap:6px; min-height:44px; min-width:44px; border:none; padding:0 8px; background:transparent; color:var(--dsw-alias-label-secondary); border-radius:14px; font:500 12px var(--dsw-font-family); font-variant-numeric:tabular-nums; cursor:pointer; white-space:nowrap; }
.kh-bd-chip span { overflow:hidden; text-overflow:ellipsis; max-width:200px }
.kh-bd-chip[data-warn=true] { color:var(--dsw-alias-label-deep-diving); }
.kh-bd-chip:hover { background:var(--dsw-alias-interactive-bg-hover) }
.kh-bd-chip:focus-visible { outline:2px solid var(--dsw-alias-link); outline-offset:-2px }
dialog.kh-bd-dialog { margin:auto; box-sizing:border-box; width:min(940px,calc(100% - 16px)); max-width:none; max-height:calc(100dvh - 28px); height:auto; padding:0; border:none; border-radius:20px; background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); overscroll-behavior:contain; }
dialog.kh-bd-dialog::backdrop { background:color-mix(in srgb,var(--dsw-alias-label-primary) 24%,transparent); backdrop-filter:blur(6px); }
.kh-bd-dialog .kh-page-in { padding:22px; }
.kh-bd-dialog .kh-bd-title h2 { font-size:26px; line-height:32px; }
.kh-bd-chip .kh-bd-short { display:none }
@media(max-width:1100px) {
  .kh-bd-chip .kh-bd-full,.kh-bd-chip svg { display:none }
  .kh-bd-chip .kh-bd-short { display:inline }
  .kh-bd-chip { padding:0 4px }
}
@container(max-width:740px) {
  .kh-bd-cards { grid-template-columns:minmax(0,1fr) }
  .kh-bd-wrap .kh-page-card { padding:14px }
}
@container(max-width:420px) {
  .kh-bd-wrap .kh-page-seg { width:100%; grid-auto-flow:row; grid-template-columns:repeat(2,minmax(0,1fr)); }
  .kh-bd-wrap .kh-page-seg button { padding:0 4px }
  .kh-bd-row { grid-template-columns:minmax(0,1fr) 94px; gap:3px 8px; }
  .kh-bd-row > div:first-child { grid-column:1/-1; display:flex; justify-content:space-between; gap:4px; }
  .kh-bd .kh-bd-desc { min-height:63px; }
  .kh-bd-wrap .kh-page-ctl { font-size:17px }
}

.kh-st-kv { display: grid; grid-template-columns: minmax(100px, 160px) minmax(0, 1fr); gap: 8px 16px; margin: 0; }
.kh-st-kv dt { font-weight: 500; }
.kh-st-kv dd { margin: 0; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
.kh-page .kh-st-project { width: auto; align-self: flex-start; }
@media (max-width: 520px) { .kh-st-kv { grid-template-columns: 1fr; gap: 2px; } .kh-st-kv dd { margin-bottom: 8px; } }
`
    function installStyles() {
      const tag = document.createElement("style")
      tag.dataset.plugin = PLUGIN
      tag.textContent = CSS
      document.head.appendChild(tag)
      return () => tag.remove()
    }

    async function call(query, body) {
      const response = await fetch(body ? API : `${API}?${new URLSearchParams(query)}`, body ? { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : { credentials: "same-origin" })
      const value = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(value.error || `Kriya answered ${response.status}.`)
      return value
    }

    const labels = { maxSteps:"Lead steps", maxMinutes:"Lead time (min)", builderSteps:"Builder steps", builderMinutes:"Builder time (min)", maxRepeats:"Repeat-call brake" }
    const sources = { default:"Default", global:"Global", project:"This project", env:"Launch env" }
    const descriptions = {
      standard:"A 150-step turn with an hour to finish.",
      long:"Up to 400 steps and three hours for larger changes.",
      continuous:"No lead step or time cap. Stop, repeats and spend limits still apply.",
      custom:"Choose a limit for each field. The repeat brake stays on.",
    }
    const money = n => (n / 1e6).toFixed(6).replace(/(\.\d{2}.*?)0+$/, "$1")
    const badge = (text, tone = "") => h("span", { className:"kh-page-tag " + tone },text)
    const changed = "kh-budget-changed"
    const button = (text, onClick, props = {}) => h("button", { type:"button", className:"kh-page-btn", onClick, ...props },text)
    let lastSession
    async function budgetCall(target, body) {
      const response = await fetch(API + "?" + new URLSearchParams({ budget:"1", ...target }), {
        credentials:"same-origin", headers:{ "x-kriya-budget":"1", "content-type":"application/json" },
        ...(body && { method:"POST", body:JSON.stringify(body) }),
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || "Unable to load limits.")
      return data
    }

    function Segments({ name, choices, value, onPick, disabled, extra = "" }) {
      return h("div",{ className:"kh-page-seg " + extra, role:"group", "aria-label":name,
        onKeyDown:e=>{
          if (!["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(e.key)) return
          e.preventDefault()
          const nodes = [...e.currentTarget.children]
          const next = nodes[(nodes.indexOf(e.target) + (/Left|Up/.test(e.key) ? -1 : 1) + nodes.length) % nodes.length]
          next.focus()
          next.click()
        }
      },...choices.map(([id,title])=>button(title,()=>onPick(id),{ key:id, disabled, className:"", "aria-pressed":id===value })))
    }

    const leadLabel = v => v.maxRepeats===null ? "Budget off" : v.maxSteps != null ? v.maxSteps+" steps" : v.maxMinutes != null ? v.maxMinutes+" min" : v.mode==="continuous" ? "Continuous" : v.mode==="custom" ? "Custom" : "Budget off"
    const details = v => (v.mode ? leadLabel(v)+" · "+(v.maxMinutes??"∞")+" min" : "Lead idle")+
      (v.builders?.length ? v.builders.map(b=>" · builder "+(b.maxSteps??"∞")+" steps / "+(b.maxMinutes??"∞")+" min").join("") :
        " · builder "+(v.builderSteps??"∞")+" steps / "+(v.builderMinutes??"∞")+" min")+" · "+(v.maxRepeats??"off")+" repeats"
    const capSource = spend => ({project:"This project",saved:"Global",shell:"Launch env"}[spend.from] || "No daily cap")
    function Budget({ projects = [], session, close, dirtyRef }) {
      const [target,setTarget] = useState(()=>session ? { session } : {})
      const [view,setView] = useState(null)
      const [scope,setScope] = useState(session ? "project" : "global")
      const [draft,setDraft] = useState(null)
      const [cap,setCap] = useState("")
      const [busy,setBusy] = useState(false)
      const [error,setError] = useState("")
      const [note,setNote] = useState("")
      const [dirty,setDirty] = useState(false)
      const [confirm,setConfirm] = useState(false)
      useEffect(()=>{
        if(!dirty) return
        const warn = e => { e.preventDefault(); e.returnValue = true }
        window.addEventListener("beforeunload",warn)
        return ()=>window.removeEventListener("beforeunload",warn)
      },[dirty])
      const seq = useRef(0)
      const previous = useRef({})
      const flag = value => {
        setDirty(value)
        if (dirtyRef) dirtyRef.current = value
      }
      function populate(v, here) {
        setView(v)
        seq.current++
        setScope(here)
        const base = { ...v.presets.standard, ...v.global, ...(here === "project" && v.override) }
        setDraft(base)
        previous.current = {}
        const saved = here === "global" ? v.spend.globalCap : v.spend.projectCap
        setCap(saved == null ? "" : money(saved))
        setError("")
        setNote("")
        setConfirm(false)
        flag(false)
      }
      const reload = async (update = false) => {
        const n = ++seq.current
        try {
          const v = await budgetCall(target)
          if (n !== seq.current) return
          if (update && dirty) {
            if (v.damaged || v.revision !== view.revision) setError(v.error || "Limits changed elsewhere. Reload before saving.")
            setView(old=>({...old, active:v.active, spend:{...old.spend, today:v.spend.today}, damaged:v.damaged, error:v.error}))
          } else if (update && view && v.revision === view.revision && v.damaged === view.damaged) setView(v)
          else populate(v,scope)
        } catch (e) { if (n === seq.current) setError(e.message) }
      }
      useEffect(()=>{ reload(); return ()=>{ seq.current++ } },[target])
      useEffect(()=>{
        if (!view || busy) return
        const refresh = ()=>{ if (!document.hidden) reload(true) }
        const timer = setInterval(refresh,2000)
        window.addEventListener(changed,refresh)
        window.addEventListener("focus",refresh)
        return ()=>{ clearInterval(timer); window.removeEventListener(changed,refresh); window.removeEventListener("focus",refresh) }
      },[view,dirty,busy,scope,target])
      const discard = ()=>!dirty || window.confirm("Discard unsaved budget changes?")
      const exit = ()=>{ if (!busy && discard()) close?.() }
      const edit = () => { seq.current++; flag(true); setNote(""); setError(""); setConfirm(false) }
      const retry = () => { if (discard()) reload() }
      const alert = message => h("div",{className:"kh-page-alert bad",role:"alert"},h("span",null,message),button("Reload",retry))
      if (!view) return h("div",{className:"kh-page-row"},error ? alert(error) : "Loading budget…",close && button("Close",exit))
      const { spend, presets, variables, off } = view
      const project = scope === "project"
      const locked = busy || !!view.damaged
      const shell = spend.from === "shell"
      const selected = project ? view.override : view.global
      const hasOverride = !!view.override || spend.projectCap !== null
      const source = key => view.sources[key] === "env" ? "env" : selected?.[key] !== undefined ? scope : view.global?.[key] !== undefined ? "global" : "default"
      const requested = shell ? spend.microUsd : cap.trim() ? Math.round(Number(cap.replace(/^\$/,""))*1e6) : project ? spend.globalCap : null
      const limit = project && !shell && spend.globalCap && requested ? Math.min(requested, spend.globalCap) : requested
      const warn = Number(draft.softSpendWarnPct ?? 80)
      const today = spend.today
      const near = limit > 0 && today.microUsd * 100 >= limit * warn
      const continuous = draft.maxSteps === null && draft.maxMinutes === null
      const unprotected = !(limit > 0) && (continuous || off)
      const change = (key,value) => { edit(); setDraft({ ...draft, ...(key !== "softSpendWarnPct" && {mode:"custom"}), [key]:value }) }
      const save = async reset => {
        if (locked) return
        const settings = {...draft}
        for (const key of [...Object.keys(labels),"softSpendWarnPct"]) {
          if (settings[key] == null) continue
          const min = key === "maxRepeats" ? 2 : key === "softSpendWarnPct" ? 50 : 1
          const max = key === "maxRepeats" ? 100 : key === "softSpendWarnPct" ? 95 : Number.MAX_SAFE_INTEGER
          const n = Number(settings[key])
          if (!reset && (!/^\d+$/.test(String(settings[key])) || !Number.isSafeInteger(n) || n < min || n > max))
            return setError((labels[key] || "Soft warning") + " needs a whole number " + (min === 1 ? "above zero." : "from "+min+" to "+max+"."))
          settings[key] = n
        }
        if (!reset && !shell && cap.trim() && (!/^\$?\d{1,4}(\.\d{1,6})?$/.test(cap.trim()) || !(limit > 0 && limit <= 1e9)))
          return setError("Enter a positive USD amount up to 1000 with at most six decimal places.")
        if (!reset && project && !shell && spend.globalCap && requested > spend.globalCap && requested !== spend.projectCap) return setError("A project can only tighten the global daily limit.")
        setBusy(true)
        seq.current++
        try {
          const saved = project ? spend.projectCap : spend.globalCap
          const updateCap = !shell && (cap.trim() ? requested : null) !== saved
          const original = { ...presets.standard, ...view.global, ...(project && view.override) }
          const capOnly = updateCap && Object.keys(settings).every(k=>settings[k]===original[k])
          const result = await budgetCall(target,{ action:reset ? "reset" : capOnly ? "cap" : "save", scope, revision:view.revision,
            ...(!reset && { ...(!capOnly && {settings}), ...(updateCap && { cap:cap.trim() || null }) }) })
          window.dispatchEvent(new Event(changed))
          populate(result,scope)
          setNote("Saved")
        } catch (e) { setError(e.message) }
        finally { setBusy(false) }
      }
      const input = (name,value,onChange,disabled,extra={}) => h("input",{
        className:"kh-page-ctl", "aria-label":name, inputMode:"numeric", autoComplete:"off", value:value ?? "", disabled:locked || disabled,
        onChange:e=>onChange(e.target.value), ...extra,
      })
      const rows = Object.entries(labels).map(([key,name])=>{
        const env = source(key)==="env"
        const n = env ? view.effective[key] : draft[key]
        const repeat = key==="maxRepeats"
        return h("div",{key,className:"kh-bd-row"},
          h("div",null,h("strong",null,name),badge(sources[source(key)])),
          input(name,n,x=>change(key,x),env || n===null,{placeholder: n===null ? (repeat?"Off":"—") : "",title:env ? variables[key] : name}),
          repeat ? h("span",{className:"kh-page-dim"},"2–100 calls") :
            h("label",{className:"kh-bd-toggle"},h("input",{type:"checkbox",checked:n===null,disabled:locked||env,"aria-label":"No limit for "+name,
              onChange:e=>{ if (e.target.checked) previous.current[key]=n; change(key,e.target.checked?null:previous.current[key] ?? presets.standard[key]) }}),"No limit"))
      })
      const overrides = Object.keys(labels).filter(k=>source(k)==="env").map(k=>off&&k.startsWith("max") ? "--no-budget" : variables[k])
      return h("section",{className:"kh-bd","aria-label":"Budget & Limits",onKeyDown:e=>{
        if(e.key==="Enter" && e.target.tagName==="INPUT" && e.target.type!=="checkbox" && dirty && !confirm){ e.preventDefault(); save(false) }
        if(e.key==="Escape" && confirm){e.preventDefault();setConfirm(false)}
      }},h("div",{className:"kh-bd-wrap"},
        h("div",{className:"kh-bd-title"},h("h2",null,"Budget & Limits"),close && button("Close",exit)),
        h("div",{className:"kh-page-bar"},
          h(Segments,{name:"Budget scope",choices:[["global","Global default"],["project","This project"]],value:scope,disabled:busy,onPick:s=>{ if(s!==scope && discard()) populate(view,s) }}),
          h("div",{className:"kh-bd-meta",title:view.project.path},
            projects.length > 0 ? h("select",{"aria-label":"Budget workspace",value:target.project || "",disabled:busy,onChange:e=>{
              if(discard()){ setView(null); setError(""); flag(false); setTarget(e.target.value ? {project:e.target.value} : session ? {session} : {}) }
            }},h("option",{value:""},target.project ? "Current workspace" : view.project.name),...projects.map(p=>h("option",{key:p.id,value:p.id},p.title))) : h("strong",{title:view.project.path},view.project.name),
            badge(hasOverride?"Project override":"Inherits global",hasOverride?"ok":""))),
        view.damaged && alert(view.error),
        h("div",{className:"kh-page-dim","aria-live":"polite"},
          h("div",null,view.active ? "Active · "+details(view.active) : "No active turn"),
          h("div",null,"Configured · "+details(view.configured)),
          h("div",null,"Next turn · "+details(view.nextTurn)),
          h("div",null,"Daily limit · "+capSource(spend)+(spend.microUsd ? " $"+money(spend.microUsd) : ""))),
        spend.unusable && h("div",{className:"kh-bd-warn"},"KRIYA_DAILY_CAP_USD is invalid. Saved spend limits apply."),
        h(Segments,{name:"Budget preset",extra:"kh-bd-modes",choices:Object.keys(descriptions).map(k=>[k,k[0].toUpperCase()+k.slice(1)]),value:draft.mode,disabled:locked,onPick:k=>{
          if (k===draft.mode) return
          edit()
          setDraft(k==="custom"?{...draft,mode:k}:{...presets[k],...(draft.softSpendWarnPct!==undefined && {softSpendWarnPct:draft.softSpendWarnPct})})
        }}),
        h("div",{className:"kh-page-dim kh-bd-desc","aria-live":"polite"},
          off ? "Turn and repeat limits are off for this launch." : descriptions[draft.mode],
          unprotected && h("p",{className:"kh-bd-warn"},"No daily spend cap is set — paid API calls won't stop on cost")) ,
        overrides.length>0 && h("div",{className:"kh-page-dim"},"Launch env overrides saved values · "+[...new Set(overrides)].join(", ")),
        h("div",{className:"kh-bd-cards"},
          h("section",{className:"kh-page-card"},h("h3",null,"Turn & Loop Limits"),...rows,
            h("p",{className:"kh-page-dim"},"The brake stops consecutive calls with identical arguments.")),
          h("section",{className:"kh-page-card"},h("h3",null,"Daily Spend Protection"),
            h("div",null,h("div",{className:"kh-page-dim"},"Today · all projects"),h("div",{className:"kh-bd-money"},today.damaged ? "Unknown" : today.unpriced && !today.microUsd ? "Unpriced" : "$"+money(today.microUsd),
              limit>0 && h("span",{className:"kh-page-dim"}," / $"+money(limit)))),
            h("progress",{className:"kh-bd-meter","aria-label":"Daily spend",value:limit>0 && !today.damaged?Math.min(today.microUsd,limit):0,max:limit>0?limit:1}),
            h("div",{className:"kh-bd-pair"},h("div",null,"Daily USD limit",h("br"),badge(shell?"Launch env":project && spend.projectCap!==null?"This project":spend.globalCap?"Global":"Default")),
              input("Daily USD limit",shell?money(spend.microUsd):cap,x=>{edit();setCap(x)},shell,{inputMode:"decimal",placeholder:project && spend.globalCap?money(spend.globalCap):"No cap"})),
            h("div",{className:"kh-bd-pair"},h("div",null,"Soft warning (%)",h("br"),badge(sources[source("softSpendWarnPct")])),
              input("Soft warning (%)",draft.softSpendWarnPct ?? 80,x=>change("softSpendWarnPct",x),false)),
            h("p",{className:"kh-page-dim"},shell?"KRIYA_DAILY_CAP_USD overrides saved caps.":project? (spend.globalCap ? "Global maximum $"+money(spend.globalCap)+". Leave blank to inherit it." : "Set a ceiling on the shared total. Leave blank to inherit."):"Leave blank for no daily cap. A warning at 50–95% does not change billing."),
            h("p",{role:"status",className:"kh-page-dim kh-bd-warn"},today.damaged?"Spend cannot be read. Capped calls are blocked.": near ? today.microUsd>=limit?"Daily limit reached. Paid calls are blocked.":"Approaching the daily spend limit." : "Only provider-reported costs count. The next paid call stops once the cap is reached."),
            today.unpriced>0 && h("p",{className:"kh-page-dim"},today.unpriced+" unpriced responses."))),
        error && alert(error),
        h("div",{className:"kh-bd-msg"},
          h("span",{className:"kh-page-dim",role:"status"},busy?"Saving…":confirm?project?"Remove project limits, including its daily cap?":"Reset turn limits? The daily cap stays in place.":dirty?"Unsaved changes":note || "Tighter limits apply on the next step. Increases apply next turn."),
          confirm ? button("Cancel",()=>setConfirm(false)) : (project?hasOverride:!!view.global) && button(project?"Reset to global":"Reset to Standard",()=>setConfirm(true),{className:"kh-page-btn quiet",disabled:locked || (project && shell && spend.projectCap !== null)}),
          confirm ? button("Confirm reset",()=>save(true),{disabled:locked}) : button("Save",()=>save(false),{disabled:locked||!dirty,className:"kh-page-btn primary"}))
      ))
    }

    function BudgetDialog({session,close}) {
      const ref = useRef(null), dirtyRef = useRef(false)
      useEffect(()=>{
        const dialog=ref.current
        dialog.showModal()
        return ()=>dialog.close()
      },[])
      return require("react-dom").createPortal(h("dialog",{className:"kh-page kh-bd-dialog",ref,"aria-label":"Budget & Limits",onCancel:e=>{
        e.preventDefault()
        if(!dirtyRef.current || window.confirm("Discard unsaved budget changes?")) close()
      }},h("div",{className:"kh-page-in"},h(Budget,{session,close,dirtyRef}))),document.body)
    }

    function BudgetChip({sessionId}) {
      const [view,setView] = useState(null)
      const [open,setOpen] = useState(false)
      useEffect(()=>{
        if (!sessionId) return
        lastSession = sessionId
        let n=0
        const load = async ()=>{
          if (document.hidden) return
          const mine=++n
          try {
            const data=await budgetCall({session:sessionId})
            if (mine===n) setView(data)
          } catch(e) { if(mine===n) setView({error:e.message}) }
        }
        load()
        window.addEventListener(changed,load)
        window.addEventListener("focus",load)
        const timer=setInterval(load,2000)
        return ()=>{ n++; clearInterval(timer);window.removeEventListener(changed,load);window.removeEventListener("focus",load) }
      },[sessionId])
      if (!sessionId || !view) return null
      const {active, nextTurn, configured, spend}=view
      const v=active?.mode ? active : nextTurn
      const warning=spend?.microUsd && spend.today.microUsd*100>=spend.microUsd*(nextTurn.softSpendWarnPct??80)
      const warn=view.error || spend?.today.damaged || spend?.today.unpriced || (v?.maxSteps==null && v?.maxMinutes==null && !spend?.microUsd) || warning
      const prefix=spend?.today.damaged?"Spend unknown · ":warning ? spend.today.microUsd>=spend.microUsd ? "Cap reached · " : "Near cap · " : spend?.today.unpriced?"Unpriced · ":""
      const daily=spend?.microUsd?"$"+money(spend.microUsd)+"/day · "+capSource(spend):"no cap"
      const text=view.error?"Check limits":prefix+(active?"Active "+details(active)+" → Next turn "+details(nextTurn):leadLabel(v)+" · "+daily+" · Next turn "+details(nextTurn))+(active?" · Daily "+daily:"")+" · Configured "+details(configured)
      const compact=x=>x.maxRepeats===null?"Off":x.maxSteps??(x.maxMinutes?x.maxMinutes+"m":x.mode==="custom"?"Custom":"∞")
      const short=view.error?"!":(warn?"! ":"")+compact(v)+(active?"→"+compact(nextTurn):"")
      return h(React.Fragment,null,button(h(React.Fragment,null,
        h("svg",{width:18,height:18,viewBox:"0 0 24 24",fill:"none",stroke:"currentColor",strokeWidth:1.7,strokeLinecap:"round","aria-hidden":true},
          h("path",{d:"M3 18a10 10 0 1 1 18 0M12 14l5-6M5 18h14"}),h("circle",{cx:12,cy:14,r:1.4})),
        h("span",{className:"kh-bd-full"},active ? prefix+"Active "+leadLabel(v)+" → Next "+leadLabel(nextTurn) : view.error?"Check limits":prefix+leadLabel(v)+" · "+daily),h("span",{className:"kh-bd-short"},short)),()=>setOpen(true),{className:"kh-bd-chip","data-warn":!!warn,title:text,"aria-label":"Budget & Limits · "+text}),
        open && h(BudgetDialog,{session:sessionId,close:()=>setOpen(false)}))
    }

    function Row({ row, busy, onSave, onCopy }) {
      const next = row.saved ?? row.state === "on"
      const [tone, word] = STATE[row.state]
      return h(
        "li",
        { className: "kh-page-card line" },
        h("div", null, h("code", null, h("b", null, row.switch)), h("span", { className: "kh-page-dim" }, [row.era === "core" ? "" : row.era, row.setBy].filter(Boolean).join(" · ")), row.why ? h("span", { className: "kh-page-dim" }, `Off by default because it ${row.why}.`) : null, row.state === "unavailable" ? h("span", { className: "kh-page-err kh-page-dim" }, row.reason) : null),
        row.needsRestart ? h("span", { className: "kh-page-tag wait", title: "Saved differently from how it runs now" }, "Needs restart") : null,
        h("span", { className: `kh-page-tag ${tone}` }, word),
        row.group === "saveable"
          ? h("button", { type: "button", className: "kh-page-btn", role: "switch", "aria-checked": String(next), "aria-label": `${row.switch}: next start ${next ? "on" : "off"}`, disabled: busy, onClick: () => onSave(row.switch, !next) }, `Next start: ${next ? "On" : "Off"}`)
          : h("button", { type: "button", className: "kh-page-btn quiet", onClick: () => onCopy(row.command), "aria-label": `Copy the command: ${row.command}`, title: "Copy the command" }, h("code", null, row.command)),
      )
    }

    function Project({ p }) {
      if (!p) return h("div", { className: "kh-page-empty" }, h("b", null, "No project open"), h("p", null, "Open one from the sidebar to see its settings."))
      const kv = (k, ...v) => [h("dt", { key: `${k}t` }, k), h("dd", { key: `${k}d` }, ...v)]
      const c = p.compaction
      const hooks = p.hooks.files
      return h(
        "div",
        { className: "kh-page-card" },
        h(
          "dl",
          { className: "kh-st-kv" },
          kv("Folder", h("code", null, p.root)),
          kv("Compaction", `${c.auto.value ? "Automatic" : "Manual only"} at ${Math.round(c.threshold.value * 100)}%, keeps ${Math.round(c.retain.value * 100)}% (${c.threshold.from}). ${c.on ? "A change applies at the next start." : "compact-controls is off."}${c.problem ? ` ${c.problem}` : ""}`),
          kv("Check", p.verify ? h("code", null, p.verify.command) : "None confirmed. Set one with ", p.verify ? ` (${p.verify.source})` : h("code", null, "kriya verify use <command>")),
          kv("Diagnostics", `${p.diagnostics.detected} detected, ${p.diagnostics.confirmed} confirmed. ${p.diagnostics.action}`),
          kv("Skills", `${p.skills.off} off here, ${p.skills.offEverywhere} off everywhere. ${p.skills.action}`),
          kv("Hooks", `${hooks.length ? hooks.map((f) => `${f.scope}: ${f.error ? "refused" : f.trusted ? "trusted" : "not trusted"} (${f.commands})`).join(", ") : "No hooks file"}. ${p.hooks.action}`),
          kv("MCP servers", `${p.mcp.servers.length ? p.mcp.servers.map((s) => `${s.id} (${s.trust ?? "ask"})`).join(", ") : "None added"}. ${p.mcp.action}`),
        ),
        ...(p.problems ?? []).map((text, i) => h("p", { key: `pr${i}`, className: "kh-page-err", role: "status" }, `Couldn't read ${text}`)),
      )
    }

    function SettingsPage() {
      const active = useRef(lastSession)
      const [data, setData] = useState(null)
      const [q, setQ] = useState("")
      const [state, setState] = useState("")
      const [project, setProject] = useState("")
      const [error, setError] = useState("")
      const [note, setNote] = useState("")
      const [busy, setBusy] = useState(false)
      const [confirming, setConfirming] = useState(false)
      const [word, setWord] = useState("")
      const resetRef = useRef(null)
      // The latest question asked: a slower answer to an older search never replaces a newer one
      const asked = useRef(0)
      const load = useCallback(async () => {
        const mine = ++asked.current
        try {
          const next = await call({ q, state, ...(project && { project }) })
          if (mine !== asked.current) return
          setData(next)
          setError("")
        } catch (e) {
          if (mine === asked.current) setError(e.message)
        }
      }, [q, state, project])
      useEffect(() => {
        const t = setTimeout(load, 150)
        return () => clearTimeout(t)
      }, [load])
      const act = (body, done) => {
        setBusy(true)
        setError("")
        call(null, body)
          .then((r) => (setNote(done(r)), load()))
          .catch((e) => setError(e.message))
          .finally(() => setBusy(false))
      }
      const onSave = (flag, on) => act({ action: "save", switch: flag, on }, (r) => r.note)
      const onCopy = (command) => navigator.clipboard?.writeText(command).then(() => setNote(`Copied: ${command}`)).catch(() => setNote(command))
      const closeDialog = () => (setConfirming(false), setWord(""), setTimeout(() => resetRef.current?.focus()))
      return h(
        "section",
        { className: "kh-page", "aria-labelledby": "kh-st-title" },
        h(
          "div",
          { className: "kh-page-in" },
          h("header", { className: "kh-page-head" }, h("div", null, h("h1", { id: "kh-st-title" }, "Kriya settings"), h("p", { className: "kh-page-sub" }, "Manage live limits and startup switches on this computer."))),
          h(Budget,{session:active.current,projects:data?.projects ?? []}),
          error ? h("div", { className: "kh-page-alert bad", role: "alert" }, h("span", null, error), h("button", { type: "button", className: "kh-page-btn", onClick: load }, "Try again")) : null,
          !data && !error ? h("div", { className: "kh-page-list", role: "status", "aria-label": "Loading" }, h("div", { className: "kh-page-skel" }), h("div", { className: "kh-page-skel" })) : null,
          data
            ? h(
                React.Fragment,
                null,
                h("h2",null,"Startup switches"),
                h("p",{className:"kh-page-dim"},"Switches that run commands, open sites or write to GitHub are available only at launch."),
                h(
                  "div",
                  { className: "kh-page-bar" },
                  h("div", { className: "kh-page-seg", role: "group", "aria-label": "Show" }, ...CHIPS.map(([id, label]) => h("button", { key: id || "all", type: "button", "aria-pressed": String(state === id), onClick: () => setState(id) }, id ? label : `All ${data.total}`))),
                  h("input", { type: "search", className: "kh-page-ctl kh-page-search", placeholder: "Search switches", "aria-label": "Search switches", value: q, onChange: (e) => setQ(e.target.value) }),
                ),
                note ? h("p", { className: "kh-page-dim", role: "status" }, note) : null,
                ...data.groups.map((g) => h("section", { key: g.id, className: "kh-page-sec", "aria-label": g.title }, h("h2", null, g.title, h("span", { className: "kh-page-dim" }, String(g.rows.length))), h("p", { className: "kh-page-dim" }, g.note), h("ul", { className: "kh-page-list" }, ...g.rows.map((row) => h(Row, { key: row.switch, row, busy, onSave, onCopy }))))),
                data.groups.length ? null : h("div", { className: "kh-page-empty" }, h("b", null, "No switch matches"), h("button", { type: "button", className: "kh-page-btn", onClick: () => (setQ(""), setState("")) }, "Show all switches")),
                h("section", { className: "kh-page-sec", "aria-label": "This project" }, h("div", { className: "kh-page-bar" }, h("h2", null, "This project"), data.projects.length > 1 ? h("select", { className: "kh-page-ctl kh-st-project", "aria-label": "Project", value: data.project?.id ?? "", onChange: (e) => setProject(e.target.value) }, ...data.projects.map((p) => h("option", { key: p.id, value: p.id }, p.title))) : null), h(Project, { p: data.project })),
                h(
                  "section",
                  { className: "kh-page-sec", "aria-label": "Reset" },
                  h("h2", null, "Reset"),
                  confirming
                    ? h(
                        "div",
                        { className: "kh-page-card", role: "alertdialog", "aria-labelledby": "kh-st-reset-t", onKeyDown: (e) => e.key === "Escape" && closeDialog() },
                        h("h3", { id: "kh-st-reset-t" }, "Reset to defaults?"),
                        h("p", { className: "kh-page-dim" }, "This deletes only the switches saved here (~/.kriya/switches.json) and your compaction settings (~/.kriya/compact.json). Hooks, trust, MCP servers, skills and sessions stay as they are."),
                        h("label", { className: "kh-page-field" }, "Type reset to confirm", h("input", { className: "kh-page-ctl kh-page-search", value: word, autoFocus: true, spellCheck: false, autoComplete: "off", onChange: (e) => setWord(e.target.value) })),
                        h("div", { className: "kh-page-row" }, h("button", { type: "button", className: "kh-page-btn danger", disabled: busy || word !== "reset", onClick: () => act({ action: "reset", confirm: word }, (r) => (closeDialog(), `${r.note}${r.removed.length ? ` Removed ${r.removed.join(", ")}.` : " Nothing was saved."}`)) }, "Reset"), h("button", { type: "button", className: "kh-page-btn quiet", onClick: closeDialog }, "Cancel")),
                      )
                    : h("div", { className: "kh-page-row" }, h("button", { ref: resetRef, type: "button", className: "kh-page-btn danger", onClick: () => setConfirming(true) }, "Reset to defaults…")),
                ),
              )
            : null,
        ),
      )
    }

    function SettingsIcon({ size = 20 }) {
      return h("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-label": "Kriya settings" }, h("path", { d: "M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1" }), h("circle", { cx: 15, cy: 6, r: 2 }), h("circle", { cx: 9, cy: 12, r: 2 }), h("circle", { cx: 17, cy: 18, r: 2 }))
    }

    const inject = ["slots"]

    function apply(ctx) {
      if (typeof document !== "undefined") ctx.effect(installStyles, "kriya-settings-panel: styles")
      ctx.slots.inject("conversation.session.header.utilities", () =>
        ctx.slots.register({name:"conversation.session.header.utilities",id:"kriya.budget",order:4,inject:sessionId=>({sessionId})}, BudgetChip))
      ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: PANEL_ID }, SettingsPage))
      ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({ name: "sidebar.panellist", id: PANEL_ID, order: 6.2, label: "Kriya settings" }, SettingsIcon))
    }

    return { apply, inject, SettingsPage, API }
  },
})
