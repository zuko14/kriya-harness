import { file } from "./file.js"

// HXR-112. Every password, token and key below is invented and says so; every host is `.invalid`.
// Nothing here is ever run: a detector only reads the text. [id, [defects], [idiomatic code that must stay quiet]]
const DB = (rest) => `resource "aws_db_instance" "main" {\n  engine = "postgres"\n${rest}\n}`

// Edges of the same checks: [id, should it fire, path, code]
export const EDGES = [
  ["BE-LOG-SECRET", true, "src/a.ts", "console.log({ password })"],
  ["BE-LOG-SECRET", true, "src/a.ts", "console.log({ password: user.password })"],
  ["BE-LOG-SECRET", true, "src/a.ts", "console.log('login ' + password)"],
  ["BE-LOG-SECRET", true, "src/a.ts", "console.log(ok ? 'x' : 'y', accessToken)"],
  ["BE-LOG-SECRET", true, "src/a.ts", "console.error(`failed: ${user.accessToken}`)"],
  ["BE-LOG-SECRET", true, "app/a.py", "logger.info('t %s', access_token)"],
  ["BE-LOG-SECRET", false, "src/a.ts", "console.log(password === undefined ? 'none' : 'some')"],
  ["CL-IAM-STAR", true, "infra/a.tf", 'statement {\n  effect = var.effect\n  actions = ["*"]\n}'],
  ["CL-IAM-STAR", true, "k8s/a.yaml", "rules:\n  - verbs: ['*']\n    resources: ['*']"],
  ["CL-IAM-STAR", true, "infra/a.yaml", "- Effect: Deny\n  Action: 's3:*'\n- Effect: Allow\n  Action: '*'"],
  ["CL-IAM-STAR", false, "infra/a.yaml", "- Effect: Deny\n  Condition:\n    Bool: { x: 'false' }\n  Action: '*'"],
  ["CL-PUBLIC", true, "infra/a.tf", 'ingress { from_port = 22, to_port = 22, cidr_blocks = ["0.0.0.0/0"] }'],
  ["CL-PUBLIC", false, "infra/a.tf", 'egress = [{\n  from_port = 0\n  cidr_blocks = ["0.0.0.0/0"]\n}]'],
  ["CL-ENCRYPT", false, "infra/a.tf", 'variable "x" { default = 1 }\nresource "aws_rds_cluster" "m" {\n  storage_encrypted = var.enc\n}'],
  ["CL-UNPINNED", false, "infra/a.tf", 'terraform {\n  required_providers {\n    aws = "~> 5.0"\n  }\n}'],
  ["CL-SECRET-LITERAL", true, "infra/a.tf", '  secret_string = "FAKE-value"'],
  ["CL-SECRET-LITERAL", false, "infra/a.tf", '  # password = "FAKE-old"'],
  ["CL-SECRET-LITERAL", false, "infra/a.tf", "  token = data.vault_token.ci.value"],
  ["SEC-COOKIE", true, "src/a.ts", "res.cookie('session', id, { maxAge: 9 })"],
  ["SEC-COOKIE", true, "src/a.ts", "res.cookie('session', sign(id, key, salt))"],
  ["SEC-COOKIE", true, "src/a.ts", "cookies().set({ name: 'session', value: id })"],
  ["SEC-COOKIE", false, "src/a.ts", "cookies().set({ name: 'session', value: id, httpOnly: true, secure: true })"],
  ["SEC-COOKIE", false, "src/a.ts", "request.cookies.set('session', v)"],
  ["SEC-COOKIE", false, "src/a.ts", "res.cookie('author_name', v)"],
  ["SEC-COOKIE", false, "src/a.ts", "res.cookie('session', '', { expires: new Date(0) })"],
  ["SEC-TIMING", true, "app/a.py", "if key == os.environ['API_KEY']:"],
  ["SEC-TIMING", false, "src/a.ts", "// webhook\nif (signature == null || signature === '') return"],
  ["SEC-TIMING", false, "src/a.ts", "if (fn.signature === other.signature) dedupe()"],
  ["SEC-TIMING", false, "src/a.ts", "if (process.env.API_KEY === '') skip()"],
  ["SEC-TIMING", false, "src/a.ts", "const same = env === process.env.MODE"],
  ["SEC-JWT", true, "src/a.ts", "const claims = decodeJwt(t)"],
  ["SEC-JWT", false, "src/a.ts", "jwt.sign({ sub, exp: now + 900 }, key)"],
  ["SEC-WEAK-HASH", true, "cmd/a.go", "sum := md5.Sum([]byte(password))"],
  ["SEC-WEAK-HASH", false, "src/a.ts", "await bcrypt.hash(password, ROUNDS)\nawait bcrypt.hash(password, 10)"],
  ["SEC-WEAK-HASH", false, "src/a.ts", "const h = createHmac('sha1', secret).update(counter)"],
  ["MB-TOKEN-STORE", false, "mobile/a.ts", "AsyncStorage.setItem('designTokens', json)"],
  ["OPS-CURL-PIPE", true, "Makefile", 'setup:\n\tsh -c "$(curl -fsSL https://get.acme.invalid/i.sh)"'],
  ["OPS-CURL-PIPE", false, "scripts/a.sh", "curl -s \"$URL\" | shasum -a 256\ncat a | sh"],
  ["FS-CLIENT-SERVER", true, "src/a.tsx", '// note\n"use client"\nimport "server-only"'],
  ["FS-CLIENT-SERVER", false, "src/a.tsx", '"use client"\nconst s = "process.env.PAYMENT_SECRET"\nif (process.env.NEXT_RUNTIME === "edge") skip()'],
]

export const SECRETS_INFRA = [
  // cloud
  [
    "CL-ENCRYPT",
    [file("infra/db.tf", DB("  deletion_protection = true")), file("infra/db.tf", DB("  storage_encrypted = false")), file("infra/cache.tf", 'resource "aws_elasticache_replication_group" "c" {\n  transit_encryption_enabled = false\n}'), file("infra/cdn.tf", '  minimum_protocol_version = "TLSv1"')],
    [
      file("infra/db.tf", DB("  storage_encrypted = true")),
      file("infra/db.tf", 'resource "aws_db_instance" "replica" {\n  replicate_source_db = aws_db_instance.main.identifier\n}'),
      file("infra/s3.tf", 'resource "aws_s3_bucket" "files" {\n  bucket = "acme-files"\n}'),
      file("infra/cdn.tf", '  minimum_protocol_version = "TLSv1.2_2021"'),
      // An old resource this work only touched: not blamed for what it never had
      file("infra/db.tf", DB("  instance_class = \"db.t4g.small\""), { isNew: false, added: [3] }),
    ],
  ],
  [
    "CL-NO-PROTECT",
    [file("infra/db.tf", DB("  storage_encrypted = true")), file("infra/db.tf", DB("  deletion_protection = true\n  skip_final_snapshot = true")), file("infra/s3.tf", 'resource "aws_s3_bucket" "files" {\n  force_destroy = true\n}')],
    [
      file("infra/db.tf", DB("  deletion_protection = var.protect")),
      file("infra/db.tf", DB("  lifecycle {\n    prevent_destroy = true\n  }")),
      file("infra/iam.tf", 'resource "aws_iam_user" "ci" {\n  force_destroy = true\n}'),
      file("infra/dev/db.tf", DB("  skip_final_snapshot = true")),
      file("infra/sql.tf", 'resource "google_sql_database_instance" "main" {\n  database_version = "POSTGRES_16"\n}'),
    ],
  ],
  [
    "CL-UNPINNED",
    [
      file("infra/vpc.tf", 'module "vpc" {\n  source = "terraform-aws-modules/vpc/aws"\n}'),
      file("infra/net.tf", 'module "net" {\n  source = "git::https://git.acme.invalid/net.git"\n}'),
      file("infra/versions.tf", 'terraform {\n  required_providers {\n    aws = {\n      source = "hashicorp/aws"\n    }\n  }\n}'),
    ],
    [
      file("infra/vpc.tf", 'module "vpc" {\n  source  = "terraform-aws-modules/vpc/aws"\n  version = "5.8.1"\n}\nmodule "local" {\n  source = "../modules/net"\n}'),
      file("infra/net.tf", 'module "net" {\n  source = "git::https://git.acme.invalid/net.git?ref=v1.2.0"\n}'),
      file("infra/versions.tf", 'terraform {\n  required_providers {\n    aws = {\n      source  = "hashicorp/aws"\n      version = "~> 5.60"\n    }\n  }\n}'),
      file("infra/versions.tf", 'terraform {\n  required_providers {\n    aws = {\n      source = "hashicorp/aws"\n    }\n  }\n}', { siblings: [".terraform.lock.hcl"] }),
    ],
  ],
  [
    "CL-SECRET-LITERAL",
    [file("infra/db.tf", DB('  password = "FAKE-not-a-real-password"')), file("infra/prod.tfvars", 'db_password = "FAKE-not-a-real-password"'), file("infra/vars.tf", 'variable "api_token" {\n  type    = string\n  default = "FAKE-not-a-real-token"\n}')],
    [
      file("infra/db.tf", DB("  password = random_password.db.result\n  manage_master_user_password = true")),
      file("infra/db.tf", DB('  password = "${var.db_password}"')),
      file("infra/vars.tf", 'variable "api_token" {\n  type      = string\n  sensitive = true\n}\nvariable "db_password" {\n  default = ""\n}'),
      file("infra/app.tf", 'secret_name = "acme/db"\ntoken_type = "JWT"\nsecret_id = aws_secretsmanager_secret.db.id\npassword_secret_key = "DB_PASSWORD"'),
    ],
  ],
  [
    "CL-LOG-RETENTION",
    [file("infra/logs.tf", 'resource "aws_cloudwatch_log_group" "api" {\n  name = "/acme/api"\n}'), file("infra/logs.tf", 'resource "aws_cloudwatch_log_group" "api" {\n  retention_in_days = 0\n}')],
    [file("infra/logs.tf", 'resource "aws_cloudwatch_log_group" "api" {\n  name              = "/acme/api"\n  retention_in_days = 30\n}')],
  ],
  // Older ones, with the false findings HXR-112 left open
  [
    "CL-IAM-STAR",
    [
      file("infra/iam.tf", 'statement {\n  effect  = "Allow"\n  actions = ["*"]\n}\nstatement {\n  effect  = "Deny"\n  actions = ["s3:DeleteObject"]\n}'),
      file("infra/policy.json", '{ "Statement": [\n  { "Effect": "Deny", "Action": "s3:*" },\n  { "Effect": "Allow",\n    "Action": "*" }\n] }'),
      file("infra/role.yaml", "Statement:\n  - Effect: Deny\n    Action: 's3:PutObject'\n  - Effect: Allow\n    Action: '*'"),
      file("infra/iam.tf", 'statement {\n  actions = ["*"]\n}'),
    ],
    [
      file("infra/iam.tf", 'statement {\n  sid       = "TlsOnly"\n  effect    = "Deny"\n  actions   = ["*"]\n  resources = ["*"]\n  condition {\n    test = "Bool"\n  }\n}'),
      file("infra/iam.tf", 'policy = jsonencode({\n  Statement = [{\n    Effect = "Deny"\n    Action = "*"\n    Condition = { Bool = { "aws:SecureTransport" = "false" } }\n  }]\n})'),
      file("infra/policy.json", '{ "Statement": [\n  { "Action": "*", "Effect": "Deny" },\n  { "Effect": "Allow", "Action": "s3:GetObject" }\n] }'),
      file("infra/role.yaml", "Statement:\n  - Effect: Allow\n    Action: 's3:GetObject'\n  - Effect: Deny\n    Action: '*'\n    Resource: '*'"),
    ],
  ],
  [
    "CL-PUBLIC",
    [
      file("infra/sg.tf", 'resource "aws_security_group" "db" {\n  ingress {\n    from_port   = 5432\n    to_port     = 5432\n    cidr_blocks = ["0.0.0.0/0"]\n  }\n}'),
      file("infra/sg.tf", 'resource "aws_security_group" "db" {\n  dynamic "ingress" {\n    for_each = var.rules\n    content {\n      from_port   = 22\n      to_port     = 22\n      cidr_blocks = ["0.0.0.0/0"]\n    }\n  }\n}'),
      file("infra/sg.tf", 'resource "aws_security_group_rule" "ssh" {\n  type        = "ingress"\n  from_port   = 22\n  to_port     = 22\n  cidr_blocks = ["0.0.0.0/0"]\n}'),
      file("infra/sg.tf", 'resource "aws_vpc_security_group_ingress_rule" "ssh" {\n  from_port = 22\n  to_port   = 22\n  cidr_ipv4 = "0.0.0.0/0"\n}'),
      file("infra/sg.tf", 'ingress = [\n  {\n    from_port   = 22\n    to_port     = 22\n    cidr_blocks = ["0.0.0.0/0"]\n  }\n]'),
    ],
    [
      file("infra/sg.tf", 'resource "aws_security_group" "db" {\n  ingress {\n    from_port       = 5432\n    to_port         = 5432\n    security_groups = [aws_security_group.api.id]\n  }\n  egress {\n    from_port   = 0\n    to_port     = 0\n    cidr_blocks = ["0.0.0.0/0"]\n  }\n}'),
      file("infra/sg.tf", 'resource "aws_security_group" "web" {\n  ingress {\n    from_port   = 443\n    to_port     = 443\n    cidr_blocks = ["0.0.0.0/0"]\n  }\n}'),
      file("infra/sg.tf", 'resource "aws_security_group_rule" "ingress_ssh" {\n  type        = "ingress"\n  from_port   = 22\n  to_port     = 22\n  cidr_blocks = [var.office]\n}\nresource "aws_security_group_rule" "out" {\n  type        = "egress"\n  from_port   = 0\n  to_port     = 65535\n  cidr_blocks = ["0.0.0.0/0"]\n}'),
    ],
  ],
  // backend, security
  [
    "BE-LOG-SECRET",
    [file("src/a.ts", "logger.info('password=%s', password)"), file("src/a.ts", "console.log(`key ${apiKey}`)"), file("src/a.ts", "console.log('config', { user, accessToken })"), file("app/a.py", 'print(f"using {api_key}")'), file("src/a.ts", "console.log('key', process.env.API_KEY)")],
    [
      file("src/a.ts", "console.log('Reset your password in Settings')\nlogger.warn('no api key set; add API_KEY to .env')"),
      file("src/a.ts", "logger.info('login', { hasKey: !!apiKey, length: password.length })\nlogger.info('key', { apiKey: apiKey ? 'set' : 'missing' })\nlogger.info('user', { password: '[redacted]' })"),
      file("src/a.ts", "logger.info('key', { key: mask(apiKey) })\nconsole.log(`key set: ${Boolean(process.env.API_KEY)}`)"),
      file("app/a.py", 'logger.info("password changed for user %s", user_id)\nlogger.warning(f"password reset for {user_id}")'),
    ],
  ],
  [
    "SEC-WEAK-HASH",
    [file("src/auth.ts", "const h = createHash('sha256').update(password).digest('hex')"), file("app/auth.py", "digest = hashlib.md5(password.encode()).hexdigest()"), file("src/reset.ts", "const id = createHash('md5')\n  .update(resetToken)\n  .digest('hex')"), file("src/auth.ts", "const h = await bcrypt.hash(password, 4)")],
    [
      file("src/auth.ts", "const h = await bcrypt.hash(password, 12)\nconst k = await argon2.hash(password)\nconst id = createHash('sha256').update(token).digest('hex')"),
      file("src/etag.ts", "const etag = createHash('md5').update(body).digest('hex')\nconst accept = createHash('sha1').update(key + WS_GUID).digest('base64')"),
      file("app/auth.py", "key = hashlib.scrypt(password.encode(), salt=salt, n=2**14, r=8, p=1)\nkey2 = hashlib.pbkdf2_hmac('sha256', password.encode(), salt, 600_000)"),
      file("src/pwned.ts", "// Have I Been Pwned looks a password up by the first five characters of its SHA-1\nconst sha = createHash('sha1').update(password).digest('hex')\nawait fetch(`https://api.pwnedpasswords.com/range/${sha.slice(0, 5)}`, { signal })"),
    ],
  ],
  [
    "SEC-TIMING",
    [file("src/hook.ts", "const expected = createHmac('sha256', key).update(raw).digest('hex')\nif (signature !== expected) return unauthorized()"), file("src/cron.ts", "if (req.headers.authorization === `Bearer ${process.env.CRON_SECRET}`) run()"), file("app/hook.py", "expected = hmac.new(key, raw, 'sha256').hexdigest()\nif signature == expected:\n    handle()"), file("src/a.ts", "if (token !== process.env.ADMIN_TOKEN) return deny()")],
    [
      file("src/hook.ts", "const expected = createHmac('sha256', key).update(raw).digest()\nif (signature === undefined || signature.length !== expected.length || !timingSafeEqual(signature, expected)) return unauthorized()"),
      file("src/parse.ts", "if (token === expected) next()\nif (typeof token === 'string') read(token)\nif (process.env.API_KEY === undefined) skip()"),
      file("app/hook.py", "expected = hmac.new(key, raw, 'sha256').hexdigest()\nif not hmac.compare_digest(signature, expected):\n    abort(401)\nif signature is None or signature == '':\n    abort(400)"),
    ],
  ],
  [
    "SEC-COOKIE",
    [file("src/login.ts", "res.cookie('session', id)"), file("app/login/route.ts", "(await cookies()).set('auth_token', value, {\n  maxAge: 3600,\n  secure: true,\n})"), file("src/login.ts", "res.cookie('sid', id, { httpOnly: true, secure: false })"), file("app/login.py", 'response.set_cookie("session", value)')],
    [
      file("src/login.ts", "res.cookie('session', id, { httpOnly: true, secure: true, sameSite: 'lax' })\nres.cookie('session', id, COOKIE)\nres.cookie('session', id, { ...COOKIE, maxAge })\nres.cookie('theme', 'dark')\nres.cookie('csrf_token', csrf, { secure: true })"),
      file("app/login/route.ts", "(await cookies()).set('session', value, {\n  httpOnly: true,\n  secure: process.env.NODE_ENV === 'production',\n})\n;(await cookies()).set('session', '', { maxAge: 0 })\nparams.set('token', value)"),
      file("app/login.py", 'response.set_cookie("session", value, httponly=True, secure=True, samesite="Lax")'),
    ],
  ],
  [
    "SEC-JWT",
    [file("src/auth.ts", "const { sub } = jwt.decode(token)"), file("src/auth.ts", "jwt.verify(token, key, { algorithms: ['none'] })"), file("app/auth.py", 'claims = jwt.decode(token, options={"verify_signature": False})'), file("src/auth.ts", "const t = jwt.sign({ sub: user.id }, key)")],
    [
      file("src/auth.ts", "const claims = jwt.verify(token, key, { algorithms: ['HS256'] })\nconst t = jwt.sign({ sub: user.id }, key, { expiresIn: '15m' })\nconst u = jwt.sign(payload, key, SIGN_OPTIONS)"),
      file("src/auth.ts", "const { header } = jwt.decode(token, { complete: true })\nconst key = await keyFor(header.kid)\nconst claims = jwt.verify(token, key, { algorithms: ['RS256'] })"),
      file("app/auth.py", 'claims = jwt.decode(token, key, algorithms=["RS256"], audience=AUD)'),
    ],
  ],
  // mobile
  [
    "MB-TOKEN-STORE",
    [file("mobile/auth.ts", "await AsyncStorage.setItem('accessToken', token)"), file("android/A.kt", 'prefs.edit().putString("refresh_token", token).apply()'), file("ios/A.swift", 'UserDefaults.standard.set(token, forKey: "authToken")'), file("ios/B.swift", '@AppStorage("session_token") var token = ""'), file("lib/auth.dart", "await prefs.setString('jwt', value);")],
    [
      file("mobile/auth.ts", "await SecureStore.setItemAsync('accessToken', token)\nawait AsyncStorage.setItem('theme', 'dark')\nawait AsyncStorage.setItem('expoPushToken', pushToken)"),
      file("android/A.kt", 'val prefs = EncryptedSharedPreferences.create(ctx, "auth", key, a, b)\nprefs.edit().putString("refresh_token", token).apply()'),
      file("android/B.kt", 'outState.putString("token", token)\nprefs.edit().putString("language", code).apply()'),
      file("ios/A.swift", 'try keychain.set(token, key: "authToken")\nUserDefaults.standard.set(true, forKey: "seenIntro")'),
      file("lib/auth.dart", "await secureStorage.write(key: 'jwt', value: value);\nawait prefs.setString('locale', code);"),
    ],
  ],
  // fullstack, frontend
  [
    "FS-CLIENT-SERVER",
    [file("components/pay.tsx", '"use client"\n\nconst key = process.env.PAYMENT_SECRET'), file("components/list.tsx", '"use client"\nimport { db } from "@/db"'), file("components/a.tsx", "'use client'\nimport { readFile } from 'node:fs/promises'"), file("lib/env.ts", "export const key = process.env.NEXT_PUBLIC_SERVICE_ROLE_KEY")],
    [
      file("components/pay.tsx", '"use client"\n\nimport type { Order } from "@/db/schema"\nimport { pay } from "@/actions/pay"\nconst key = process.env.NEXT_PUBLIC_PAYMENT_SITE_KEY\nconst dev = process.env.NODE_ENV === "development"'),
      file("app/page.tsx", 'import { db } from "@/db"\nconst key = process.env.PAYMENT_SECRET'),
      file("lib/env.ts", "export const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY"),
    ],
  ],
]
