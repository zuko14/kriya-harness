import { file } from "./file.js"

const K8S = (rest) => `apiVersion: apps/v1\nkind: Deployment\nspec:\n  template:\n    spec:\n      containers:\n        - name: api\n          image: acme/api:1.4.2\n${rest}`

// Session 1B: [id, [defects], [idiomatic code that must stay quiet]]
export const OPS_DB_BACKEND = [
  // devops
  ["OPS-ACTION-PIN", [file(".github/workflows/ci.yml", "      - uses: acme/deploy-action@main")], [file(".github/workflows/ci.yml", "      - uses: actions/checkout@v4\n      - uses: acme/deploy-action@3f1c2ab9d0e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8 # v2.1.0\n      - uses: ./.github/actions/setup")]],
  [
    "OPS-GHA-INJECT",
    [file(".github/workflows/pr.yml", '      - run: echo "${{ github.event.pull_request.title }}"'), file(".github/workflows/pr.yml", "      - run: |\n          npm ci\n          git checkout ${{ github.head_ref }}")],
    [file(".github/workflows/pr.yml", '      - env:\n          TITLE: ${{ github.event.pull_request.title }}\n        run: echo "$TITLE"\n      - run: echo "${{ github.sha }}"'), file(".github/workflows/pr.yml", "      - run: npm ci\n      - uses: actions/checkout@v4\n        with:\n          ref: ${{ github.head_ref }}")],
  ],
  [
    "OPS-ROOT",
    [file("Dockerfile", 'FROM node:24.9-slim\nCOPY . .\nCMD ["node", "server.js"]'), file("Dockerfile", 'FROM node:24.9-slim\nUSER node\nUSER root\nCMD ["node", "server.js"]')],
    [file("Dockerfile", 'FROM node:24.9-slim AS build\nRUN npm ci\nFROM node:24.9-slim\nUSER node\nCMD ["node", "server.js"]'), file("Dockerfile", 'FROM gcr.io/distroless/nodejs24-debian12:nonroot\nCMD ["server.js"]'), file("Dockerfile", "FROM node:24.9-slim\nRUN npm ci")],
  ],
  [
    "OPS-K8S-GUARD",
    [file("k8s/api.yaml", K8S("")), file("k8s/api.yaml", K8S("          readinessProbe: {}\n          resources: {}\n          securityContext:\n            privileged: true"))],
    [file("k8s/api.yaml", K8S("          readinessProbe:\n            httpGet: { path: /ready, port: 8080 }\n          resources:\n            limits: { memory: 256Mi }\n---\napiVersion: v1\nkind: Service")), file("k8s/patch.yaml", "apiVersion: apps/v1\nkind: Deployment\nspec:\n  replicas: 3"), file("docker-compose.yml", "services:\n  api:\n    image: acme/api:1.4.2")],
  ],
  [
    "OPS-SHELL",
    [file("scripts/deploy.sh", "#!/usr/bin/env bash\nnpm run build\nnpm run pack\nnpm run upload"), file("scripts/clean.sh", '#!/bin/bash\nset -e\nrm -r "$BUILD_DIR"/*')],
    [file("scripts/deploy.sh", '#!/usr/bin/env bash\nset -euo pipefail\nnpm run build\nrm -r "$BUILD_DIR"/*'), file("scripts/clean.sh", '#!/bin/sh\nset -e\nrm -r "${BUILD_DIR:?}"/*\nrm -r "$TMP"'), file("scripts/lib.sh", 'log() {\n  echo "$1"\n}\nwarn() {\n  echo "$1" >&2\n}')],
  ],
  [
    "OPS-IGNORE-FAIL",
    [file(".github/workflows/ci.yml", "      - run: npm test || true"), file(".github/workflows/ci.yml", "      - name: Lint\n        run: npm run lint\n        continue-on-error: true")],
    [file(".github/workflows/ci.yml", "      - run: npm test\n      - name: Upload coverage\n        uses: codecov/codecov-action@v5\n        continue-on-error: true\n      - run: docker rm -f old || true")],
  ],
  // database
  ["DB-FLOAT-MONEY", [file("db/1.sql", "create table orders (\n  id uuid primary key,\n  amount float not null\n);"), file("db/2.sql", "alter table orders add column unit_price double precision;")], [file("db/1.sql", "create table orders (\n  amount_paise bigint not null,\n  tax numeric(12, 2) not null,\n  weight real,\n  cost_ratio real\n);")]],
  [
    "DB-POLICY-OPEN",
    [file("db/1.sql", "create policy orders_all on orders for all using (true);"), file("db/1.sql", "create policy orders_ins on orders\n  for insert to authenticated\n  with check (true);"), file("db/1.sql", "alter table orders disable row level security;")],
    [file("db/1.sql", "create policy posts_read on posts for select using (true);\ncreate policy own on orders for all using (user_id = auth.uid()) with check (user_id = auth.uid());\ncreate policy svc on orders to service_role using (true);")],
  ],
  [
    "DB-DEFINER-PATH",
    [file("db/1.sql", "create function is_admin() returns boolean\nlanguage sql security definer as $$\n  select exists (select 1 from admins);\n$$;")],
    [file("db/1.sql", "create or replace function is_admin() returns boolean\nlanguage sql security definer set search_path = '' as $$\n  select exists (select 1 from public.admins);\n$$;\ncreate function f() returns int language sql as $$ select 1; $$;")],
  ],
  [
    "DB-UPDATE-ALL",
    [file("db/4.sql", "update orders set status = 'open';"), file("db/4.sql", "delete from visits;")],
    [file("db/4.sql", "update orders set status = 'open' where status is null;\ndelete from visits where seen_at < now();\ncreate table tmp_ids (id int);\nupdate tmp_ids set id = id + 1;"), file("db/5.sql", "create function wipe() returns void language plpgsql as $$\nbegin\n  delete from cache;\nend;\n$$;\ninsert into orders (id) values (1) on conflict (id) do update set seen = true;")],
  ],
  [
    "DB-TZ",
    [file("db/1.sql", "create table a (\n  created_at timestamp not null default now()\n);"), file("db/schema.ts", 'import { timestamp } from "drizzle-orm/pg-core"\nconst c = timestamp("created_at").notNull()')],
    [file("db/1.sql", "create table a (\n  created_at timestamptz not null default now(),\n  updated_at timestamp with time zone,\n  day date\n);"), file("db/schema.ts", 'import { timestamp } from "drizzle-orm/pg-core"\nconst c = timestamp("created_at", { withTimezone: true }).notNull()'), file("db/my.sql", "create table a (\n  id int auto_increment primary key,\n  created_at timestamp default current_timestamp\n) engine=InnoDB;")],
  ],
  ["DB-MIGRATE-EDIT", [file("supabase/migrations/0003_orders.sql", "create table orders (id int);\nalter table orders add column note text;", { isNew: false, added: [2] })], [file("supabase/migrations/0004_note.sql", "alter table orders add column note text;"), file("db/schema.sql", "create table a (id int);\n-- b", { isNew: false, added: [2] })]],
  ["DB-TX-CONCURRENT", [file("db/6.sql", "begin;\ncreate index concurrently orders_day on orders (day);\ncommit;")], [file("db/6.sql", "create index concurrently orders_day on orders (day);"), file("db/7.sql", "begin;\nalter table orders add column day date;\ncommit;")]],
  // backend, fullstack, security
  ["BE-LOG-PII", [file("src/a.ts", "logger.info('signed up', { email: user.email })"), file("app/a.py", 'logger.info(f"call {phone_number}")')], [file("src/a.ts", "logger.info('email sent', { userId: user.id })\nlogger.info('signed up', { email: mask(user.email) })"), file("app/a.py", 'logger.info("no phone_number on file for user %s", user_id)')]],
  [
    "BE-N1",
    [file("src/list.ts", "for (const o of orders) {\n  o.items = await db.query('select * from items where order_id = $1', [o.id])\n}"), file("src/list.ts", "const out = await Promise.all(orders.map(async (o) => {\n  return await prisma.item.findMany({ where: { orderId: o.id } })\n}))"), file("app/list.py", "for order in orders:\n    items = session.query(Item).filter_by(order_id=order.id).all()")],
    [file("src/list.ts", "const items = await db.query('select * from items where order_id = any($1)', [ids])\nfor (const i of items) {\n  byOrder.get(i.order_id).push(i)\n}"), file("src/import.ts", "for (const batch of chunks(rows, 500)) {\n  await db.query('select f($1)', [batch])\n}\nfor (let attempt = 0; attempt < 3; attempt++) {\n  await db.query('select 1')\n}"), file("app/list.py", "items = session.query(Item).filter(Item.order_id.in_(ids)).all()\nfor item in items:\n    grouped[item.order_id].append(item)")],
  ],
  [
    "BE-LEAK-ERROR",
    [file("src/a.ts", "res.status(500).json({ error: err.message })"), file("src/a.ts", "return Response.json({ stack: e.stack }, { status: 500 })"), file("app/a.py", "raise HTTPException(status_code=500, detail=str(e))")],
    [file("src/a.ts", "log.error('checkout failed', { err: err.message })\nres.status(500).json({ error: 'Something went wrong', requestId })\nreturn Response.json({ error: err.message }, { status: 400 })"), file("app/a.py", 'raise HTTPException(status_code=404, detail="order not found")')],
  ],
  [
    "SEC-SSRF",
    [file("src/proxy.ts", "const { url } = req.body\nconst r = await fetch(url, { signal })"), file("src/proxy.ts", "const r = await fetch(req.query.target)"), file("app/proxy.py", 'url = request.args.get("url")\nr = requests.get(url, timeout=5)')],
    [file("src/proxy.ts", "const { url } = req.body\nif (!ALLOWED_HOSTS.has(new URL(url).hostname)) throw new Error('host not allowed')\nconst r = await fetch(url, { signal })"), file("src/a.ts", "const { id } = req.body\nconst r = await fetch(`${API}/orders/${encodeURIComponent(id)}`, { signal })"), file("app/proxy.py", 'q = request.args.get("q")\nr = requests.get(SEARCH_URL, params={"q": q}, timeout=5)')],
  ],
  [
    "SEC-PATH",
    [file("src/dl.ts", "const name = req.query.file\nreturn createReadStream(join(ROOT, name))"), file("app/dl.py", 'name = request.args["file"]\nreturn open(os.path.join(ROOT, name)).read()')],
    [file("src/dl.ts", "const name = basename(req.query.file)\nreturn createReadStream(join(ROOT, name))"), file("src/dl.ts", "const name = req.query.file\nconst abs = resolve(ROOT, name)\nif (!abs.startsWith(ROOT + sep)) return notFound()\nreturn createReadStream(abs)"), file("app/dl.py", 'name = secure_filename(request.args["file"])\nreturn open(os.path.join(ROOT, name)).read()')],
  ],
  [
    "SEC-REDIRECT",
    [file("src/cb.ts", 'const next = searchParams.get("next")\nredirect(next)'), file("app/cb.py", 'return redirect(request.args.get("next"))')],
    [file("src/cb.ts", 'const next = searchParams.get("next")\nredirect(next?.startsWith("/") && !next.startsWith("//") ? next : "/")'), file("src/cb.ts", 'redirect("/login")\nredirect(`/orders/${order.id}`)'), file("app/cb.py", 'return redirect(url_for("home"))')],
  ],
  ["SEC-TLS-OFF", [file("src/a.ts", "const agent = new Agent({ rejectUnauthorized: false })"), file("app/a.py", "requests.get(url, verify=False, timeout=5)"), file("main.go", "tls.Config{InsecureSkipVerify: true}")], [file("src/a.ts", "const agent = new Agent({ ca, rejectUnauthorized: true })"), file("app/a.py", 'requests.get(url, verify="/etc/ssl/ca.pem", timeout=5)')]],
  [
    "SEC-CORS",
    [file("src/a.ts", "app.use(cors({ origin: true, credentials: true }))"), file("app/a.py", 'app.add_middleware(\n    CORSMiddleware,\n    allow_origins=["*"],\n    allow_credentials=True,\n)'), file("src/a.ts", "res.setHeader('Access-Control-Allow-Origin', req.headers.origin)")],
    [file("src/a.ts", "app.use(cors({ origin: ALLOWED, credentials: true }))\nres.setHeader('Access-Control-Allow-Origin', '*')"), file("app/a.py", 'app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["GET"])'), file("src/b.ts", "if (ALLOWED.has(req.headers.origin)) res.setHeader('Access-Control-Allow-Origin', req.headers.origin)")],
  ],
  [
    "SEC-DESERIALIZE",
    [file("app/a.py", "job = pickle.loads(request.data)"), file("app/b.py", "cfg = yaml.load(text)"), file("app/c.py", "m = AutoModel.from_pretrained(name, trust_remote_code=True)")],
    [file("app/a.py", "job = json.loads(request.data)\nindex = pickle.load(f)"), file("app/b.py", "cfg = yaml.safe_load(text)\nother = yaml.load(text, Loader=yaml.SafeLoader)"), file("app/c.py", "m = AutoModel.from_pretrained(name, revision='3f1c2ab')")],
  ],
  [
    "ML-LLM-RAW",
    [file("src/extract.ts", "const out = JSON.parse(res.choices[0].message.content)"), file("app/extract.py", "data = json.loads(response.choices[0].message.content)")],
    [file("src/extract.ts", "const out = Invoice.safeParse(JSON.parse(res.choices[0].message.content))"), file("app/extract.py", "data = Invoice.model_validate(json.loads(response.choices[0].message.content))"), file("src/a.ts", "const out = JSON.parse(readFileSync(path, 'utf8'))")],
  ],
  [
    "FS-ACTION-NOAUTH",
    [file("actions/orders.ts", '"use server"\n\nexport async function deleteOrder(id: string) {\n  await db.delete(orders).where(eq(orders.id, id))\n}')],
    [
      file("actions/orders.ts", '"use server"\n\nexport async function deleteOrder(id: string) {\n  const user = await requireUser()\n  await withUser(user.id, (tx) => tx.delete(orders).where(eq(orders.id, id)))\n}\n\nexport async function getRates() {\n  return rates\n}'),
      file("actions/join.ts", '"use server"\n\nexport async function signUp(form: FormData) {\n  await db.insert(people).values(parse(form))\n}'),
      file("lib/orders.ts", "export async function deleteOrder(id: string) {\n  await db.delete(orders).where(eq(orders.id, id))\n}"),
    ],
  ],
]
