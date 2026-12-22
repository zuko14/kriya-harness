import { file } from "./file.js"

// Session 1B: [id, [defects], [idiomatic code that must stay quiet]]
export const SYSTEMS_MOBILE_UI_QA = [
  // systems
  [
    "SY-UNWRAP",
    [file("src/cfg.rs", "let text = std::fs::read_to_string(path).unwrap();"), file("src/net.rs", "let port: u16 = raw.parse().unwrap();")],
    [file("src/cfg.rs", 'let text = std::fs::read_to_string(path)?;\nlet g = state.lock().unwrap();\n\n#[cfg(test)]\nmod tests {\n    fn reads() {\n        let t = std::fs::read_to_string("a").unwrap();\n    }\n}'), file("tests/cfg.rs", "let text = std::fs::read_to_string(path).unwrap();")],
  ],
  ["SY-C-BOUNDS", [file("src/a.c", "strcpy(dst, src);"), file("src/a.c", 'sprintf(buf, "%s", name);'), file("src/a.c", 'scanf("%s", name);')], [file("src/a.c", 'snprintf(buf, sizeof buf, "%s", name);\nscanf("%31s", name);\nmemcpy(dst, src, n);')]],
  ["SY-ALLOC", [file("src/a.c", "p = realloc(p, n);"), file("src/a.c", "char *p = malloc(n);\np[0] = 1;")], [file("src/a.c", "char *q = realloc(p, n);\nif (!q) { free(p); return -1; }\np = q;\nnode_t *m = malloc(sizeof *m);\nif (m == NULL) return NULL;")]],
  ["SY-IGNORE-ERR", [file("cmd/a.go", "data, _ := os.ReadFile(path)"), file("src/w.rs", "let _ = file.write_all(&buf);")], [file("cmd/a.go", "data, err := os.ReadFile(path)\n_ = os.Remove(tmp)\nv, _ := cache[id]\ndefer f.Close()"), file("src/w.rs", "file.write_all(&buf)?;\nlet _ = tx.send(Done);")]],
  ["SY-DETACH", [file("cmd/a.go", "go func() {\n\tfor {\n\t\tpoll()\n\t}\n}()"), file("src/a.cpp", "#include <thread>\nstd::thread t(run);\nt.detach();")], [file("cmd/a.go", "go func() {\n\tfor {\n\t\tselect {\n\t\tcase <-ctx.Done():\n\t\t\treturn\n\t\tcase j := <-jobs:\n\t\t\trun(j)\n\t\t}\n\t}\n}()"), file("src/a.cpp", "#include <thread>\nstd::jthread t(run);")]],
  [
    "SY-LOCK-AWAIT",
    [file("src/a.rs", "use std::sync::Mutex;\nasync fn add(&self) {\n    let mut g = self.state.lock().unwrap();\n    g.n += 1;\n    self.store.save(g.n).await;\n}")],
    [
      file("src/a.rs", "use std::sync::Mutex;\nasync fn add(&self) {\n    let n = {\n        let mut g = self.state.lock().unwrap();\n        g.n += 1;\n        g.n\n    };\n    self.store.save(n).await;\n}\nasync fn sub(&self) {\n    let mut g = self.state.lock().unwrap();\n    g.n -= 1;\n    drop(g);\n    self.store.save(0).await;\n}"),
      file("src/b.rs", "use tokio::sync::Mutex;\nasync fn add(&self) {\n    let mut g = self.state.lock().await;\n    self.store.save(g.n).await;\n}"),
    ],
  ],
  // mobile
  [
    "MB-CLEARTEXT",
    [file("android/app/src/main/AndroidManifest.xml", '<application android:usesCleartextTraffic="true">'), file("ios/App/Info.plist", "<key>NSAllowsArbitraryLoads</key>\n<true/>"), file("lib/api.dart", "final base = 'http://api.acme.dev';")],
    [file("android/app/src/debug/AndroidManifest.xml", '<application android:usesCleartextTraffic="true">'), file("android/app/src/main/AndroidManifest.xml", '<manifest xmlns:android="http://schemas.android.com/apk/res/android">'), file("lib/api.dart", "final base = kDebugMode ? 'http://10.0.2.2:3000' : 'https://api.acme.dev';")],
  ],
  [
    "MB-PERMISSION",
    [file("android/app/src/main/AndroidManifest.xml", '<uses-permission android:name="android.permission.ACCESS_BACKGROUND_LOCATION" />'), file("ios/App/Info.plist", "<key>NSCameraUsageDescription</key>\n<string></string>")],
    [file("android/app/src/main/AndroidManifest.xml", '<uses-permission android:name="android.permission.INTERNET" />'), file("ios/App/Info.plist", "<key>NSCameraUsageDescription</key>\n<string>Scan a receipt to add an expense.</string>")],
  ],
  [
    "MB-LIFECYCLE",
    [file("android/A.kt", "GlobalScope.launch { sync() }"), file("lib/form.dart", "class _FormState extends State<OrderForm> {\n  final name = TextEditingController();\n}"), file("mobile/use.ts", "import { AppState } from 'react-native'\nAppState.addEventListener('change', onChange)")],
    [file("android/A.kt", "viewModelScope.launch { sync() }"), file("lib/form.dart", "class _FormState extends State<OrderForm> {\n  final name = TextEditingController();\n  void dispose() {\n    name.dispose();\n    super.dispose();\n  }\n}"), file("mobile/use.ts", "import { AppState } from 'react-native'\nconst sub = AppState.addEventListener('change', onChange)\nreturn () => sub.remove()")],
  ],
  ["MB-NOTCH", [file("mobile/Home.tsx", "import { SafeAreaView, View } from 'react-native'"), file("android/Home.kt", "Scaffold(topBar = { Bar() }) { _ ->\n  List()\n}")], [file("mobile/Home.tsx", "import { View } from 'react-native'\nimport { SafeAreaView } from 'react-native-safe-area-context'"), file("android/Home.kt", "Scaffold(topBar = { Bar() }) { padding ->\n  List(Modifier.padding(padding))\n}")]],
  ["MB-FONT-LOCK", [file("mobile/T.tsx", "<Text allowFontScaling={false}>Total</Text>"), file("lib/t.dart", "d.copyWith(textScaler: TextScaler.noScaling)")], [file("mobile/T.tsx", "<Text maxFontSizeMultiplier={1.6}>Total</Text>"), file("ios/T.swift", "Text(total).font(.headline)")]],
  // frontend, designer
  ["FE-FOCUS", [file("src/a.css", "button {\n  outline: none;\n}"), file("src/A.tsx", '<button className="rounded px-3 outline-none">Save</button>')], [file("src/a.css", "button {\n  outline: none;\n}\nbutton:focus-visible {\n  box-shadow: var(--ring);\n}"), file("src/A.tsx", '<button className="outline-none focus-visible:ring-2">Save</button>\n<div className="popover p-4 outline-none">…</div>')]],
  [
    "FE-LABEL",
    [file("src/A.tsx", "<button onClick={() => close()}>\n  <XIcon />\n</button>"), file("src/A.tsx", '<button type="button">×</button>'), file("src/A.tsx", '<input type="text" placeholder="Name" value={name} onChange={set} />')],
    [
      file("src/A.tsx", '<button aria-label="Close" onClick={() => close()}>\n  <XIcon />\n</button>\n<button><XIcon /> Close</button>\n<button><XIcon /><span className="sr-only">Close</span></button>\n<button {...props}><XIcon /></button>'),
      file("src/B.tsx", '<label>\n  Name\n  <input value={name} onChange={(e) => set(e.target.value)} />\n</label>\n<input id="mail" type="email" />\n<input type="hidden" name="id" value={id} />\n<input {...field} />'),
    ],
  ],
  ["FE-KEY", [file("src/A.tsx", "const [todos, setTodos] = useState([])\n{todos.map((t, i) => (\n  <Row key={i} todo={t} />\n))}")], [file("src/A.tsx", "{todos.map((t) => (\n  <Row key={t.id} todo={t} />\n))}\n{Array.from({ length: 3 }).map((_, i) => (\n  <Skeleton key={i} />\n))}\n{STEPS.map((s, i) => <li key={i}>{s}</li>)}")]],
  [
    "FE-EFFECT-CLEANUP",
    [file("src/A.tsx", "useEffect(() => {\n  window.addEventListener('resize', onResize)\n}, [])"), file("src/use.ts", "useEffect(() => {\n  const t = setInterval(tick, 1000)\n}, [])")],
    [file("src/A.tsx", "useEffect(() => {\n  window.addEventListener('resize', onResize)\n  return () => window.removeEventListener('resize', onResize)\n}, [])\nuseEffect(() => {\n  document.title = title\n}, [title])\nuseEffect(() => store.subscribe(render), [])")],
  ],
  ["FE-FIXED-WIDTH", [file("src/a.css", ".page {\n  width: 1200px;\n}"), file("src/A.tsx", '<div className="w-[900px] p-4">')], [file("src/a.css", ".page {\n  width: 1200px;\n  max-width: 100%;\n}\n.icon { width: 24px; }\n@media (min-width: 768px) { .b { max-width: 720px; } }"), file("src/A.tsx", '<div className="w-[900px] max-w-full p-4">\n<div className="w-full md:w-[640px]">')]],
  [
    "FE-REDUCED-MOTION",
    [file("src/a.css", ".hero { animation: float 4s infinite; }"), file("src/A.tsx", "<motion.div animate={{ y: 8 }} transition={{ repeat: Infinity }} />")],
    [
      file("src/a.css", ".hero { animation: float 4s infinite; }\n@media (prefers-reduced-motion: reduce) {\n  .hero { animation: none; }\n}"),
      file("src/a.css", ".hero { animation: float 4s infinite; }", { project: ["prefers-reduced-motion"] }),
      file("src/spin.css", ".spinner { animation: spin 1s linear infinite; }"),
      file("src/A.tsx", "const reduce = useReducedMotion()\n<motion.div animate={reduce ? {} : { y: 8 }} transition={{ repeat: Infinity }} />"),
    ],
  ],
  ["FE-TINY-TEXT", [file("src/a.css", ".meta { font-size: 9px; }"), file("src/A.tsx", '<p className="text-[10px]">Paid</p>')], [file("src/a.css", ".meta { font-size: 12px; }\n.big { font-size: 1.5rem; }"), file("src/A.tsx", '<p className="text-[11px]">Paid</p>')]],
  // qa, sdet
  [
    "QA-NO-ASSERT",
    [file("tests/a.test.ts", "it('saves', async () => {\n  await save(order)\n})"), file("tests/test_a.py", "def test_saves():\n    save(order)\n")],
    [
      file("tests/a.test.ts", "it('saves', async () => {\n  await save(order)\n  expect(await load(order.id)).toEqual(order)\n})\nit('one line', () => assert.equal(1, one()))\nfunction checkSaved(o) {\n  expect(o.saved).toBe(true)\n}\nit('via a helper', () => {\n  checkSaved(save(order))\n})\nit.todo('later')"),
      file("tests/test_a.py", "def test_saves():\n    save(order)\n    assert load(order.id) == order\n\n\ndef test_raises():\n    with pytest.raises(ValueError):\n        save(None)\n"),
      file("tests/b.test.ts", 'import { runMatrix } from "./helpers"\nit("matrix", async () => {\n  await runMatrix(cases)\n})'),
    ],
  ],
  ["QA-TAUTOLOGY", [file("tests/a.test.ts", "expect(true).toBe(true)"), file("tests/a.test.ts", "expect(total).toBe(total)"), file("tests/test_a.py", "    assert True")], [file("tests/a.test.ts", "expect(isOpen).toBe(true)\nexpect(total).toBe(expected.total)\nexpect(first.id).toBe(second.id)"), file("tests/test_a.py", "    assert result is True")]],
  ["SD-RETRY", [file("tests/a.spec.ts", "test.describe.configure({ retries: 3 })"), file("tests/a.test.js", "jest.retryTimes(2)"), file("tests/test_a.py", "@pytest.mark.flaky(reruns=3)")], [file("playwright.config.ts", "export default defineConfig({\n  retries: process.env.CI ? 2 : 0,\n})"), file("tests/a.test.js", "const client = createClient({ retries: 0 })")]],
  [
    "SD-LIVE-NET",
    [file("tests/a.test.ts", "const r = await fetch('https://api.acme.dev/orders')"), file("tests/test_a.py", 'r = requests.get("https://api.acme.dev/orders")')],
    [file("tests/a.test.ts", "const r = await fetch('http://localhost:3000/orders')\nconst x = await fetch('https://example.com/a')"), file("tests/b.test.ts", "server = setupServer(http.get('https://api.acme.dev/orders', ok))\nconst r = await fetch('https://api.acme.dev/orders')")],
  ],
  ["SD-FIXED-PORT", [file("tests/a.test.ts", "server.listen(3000)")], [file("tests/a.test.ts", "server.listen(0, '127.0.0.1')")]],
]
