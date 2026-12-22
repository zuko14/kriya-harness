import { file } from "./file.js"

// Session 1B: [id, [defects], [idiomatic code that must stay quiet]]
export const DATA_ML_3D = [
  [
    "DT-APPEND",
    [file("pipelines/load.py", 'df.to_sql("sales", engine, if_exists="append")'), file("etl/load.py", 'out.write.mode("append").saveAsTable("sales")')],
    [file("pipelines/load.py", 'conn.execute(text("delete from sales where ds = :ds"), {"ds": ds})\ndf.to_sql("sales", engine, if_exists="append")'), file("src/notes.py", "items.append(row)")],
  ],
  [
    "DT-INCR-NOKEY",
    [file("models/orders.sql", "{{ config(materialized='incremental') }}\nselect * from {{ ref('stg_orders') }}")],
    [file("models/orders.sql", "{{ config(materialized='incremental', unique_key='order_id') }}\nselect 1"), file("models/events.sql", "{{ config(materialized='incremental', incremental_strategy='insert_overwrite') }}\nselect 1")],
  ],
  [
    "DT-DROP-BAD",
    [file("pipelines/read.py", 'df = pd.read_csv(path, on_bad_lines="skip")'), file("etl/clean.py", 'df["amount"] = pd.to_numeric(df["amount"], errors="coerce")')],
    [file("pipelines/read.py", 'df = pd.read_csv(path, on_bad_lines="error", dtype=SCHEMA)'), file("etl/clean.py", 'df["amount"] = pd.to_numeric(df["amount"], errors="coerce")\nbad = df["amount"].isna().sum()')],
  ],
  [
    "DT-WALLCLOCK",
    [file("dags/daily.py", "run_date = datetime.now().date()"), file("models/daily.sql", "select * from orders\nwhere order_date = current_date - 1")],
    [file("dags/daily.py", 'run_date = context["data_interval_start"].date()\nloaded_at = datetime.now(timezone.utc)'), file("pipelines/daily.py", "run_date = args.run_date or date.today()"), file("models/daily.sql", "select *, current_timestamp as loaded_at from orders")],
  ],
  ["DT-INFER-SCHEMA", [file("etl/read.py", 'df = spark.read.option("inferSchema", "true").csv(path)')], [file("etl/read.py", "df = spark.read.schema(SCHEMA).csv(path)")]],
  [
    "DT-COLLECT",
    [file("jobs/agg.py", "from pyspark.sql import SparkSession\nrows = orders.collect()")],
    [file("jobs/agg.py", "from pyspark.sql import functions as F\ntotal = orders.agg(F.sum('amount')).collect()[0][0]\nhead = orders.limit(20).toPandas()"), file("src/gc.py", "import gc\ngc.collect()")],
  ],
  [
    "ML-TUNE-TEST",
    [file("train.py", "model.fit(X_train, y_train, eval_set=[(X_test, y_test)], early_stopping_rounds=20)")],
    [file("train.py", "model.fit(X_train, y_train, eval_set=[(X_val, y_val)])\nscore = f1_score(y_test, model.predict(X_test))")],
  ],
  [
    "ML-LEAK-SPLIT",
    [file("train.py", "X = StandardScaler().fit_transform(X)\nX_train, X_test = train_test_split(X, random_state=7)")],
    [file("train.py", "from sklearn.model_selection import train_test_split\ny = label_encoder.fit_transform(y)\nX_train, X_test = train_test_split(X, random_state=7)\nX_train = scaler.fit_transform(X_train)")],
  ],
  [
    "ML-SPLIT-SEED",
    [file("train.py", "a, b = train_test_split(X, test_size=0.2)"), file("cv.py", "cv = KFold(n_splits=5, shuffle=True)")],
    [file("train.py", "a, b = train_test_split(\n    X,\n    test_size=0.2,\n    random_state=SEED,\n)"), file("cv.py", "cv = KFold(n_splits=5)"), file("train.py", "from sklearn.model_selection import train_test_split")],
  ],
  [
    "ML-EVAL-MODE",
    [file("eval.py", "import torch\n\ndef evaluate(model, loader):\n    for x, y in loader:\n        hits += (model(x).argmax(1) == y).sum()\n    return hits")],
    [file("eval.py", "import torch\n\ndef evaluate(model, loader):\n    model.eval()\n    for x, y in loader:\n        hits += (model(x).argmax(1) == y).sum()\n    return hits"), file("eval.py", "def evaluate(model, rows):\n    return [model(r) for r in rows]")],
  ],
  ["GX-PROJECTION", [file("src/s.js", "function onResize() {\n  camera.aspect = w / h\n}")], [file("src/s.js", "function onResize() {\n  camera.aspect = w / h\n  camera.updateProjectionMatrix()\n}")]],
  ["GX-FRAME-STEP", [file("src/s.js", "function animate() {\n  cube.rotation.y += 0.01\n}")], [file("src/s.js", "function animate() {\n  cube.rotation.y += 0.6 * dt\n}\ncube.rotation.y += 0.5")]],
  ["GX-READBACK", [file("src/s.js", "function animate() {\n  renderer.readRenderTargetPixels(target, 0, 0, 1, 1, buf)\n}")], [file("src/s.js", "function pick() {\n  renderer.readRenderTargetPixels(target, 0, 0, 1, 1, buf)\n}")]],
  ["GM-NONDETERMINISM", [file("src/sim.ts", "export function step(w: World) {\n  w.enemy.x = Math.random() * 10\n}")], [file("src/sim.ts", "export function step(w: World) {\n  w.enemy.x = w.rng.next() * 10\n}\nfunction render() {\n  shake = Math.random()\n}")]],
  ["GM-CATCHUP", [file("src/loop.ts", "acc += now - last\nwhile (acc >= STEP) {\n  step(STEP)\n  acc -= STEP\n}")], [file("src/loop.ts", "acc += Math.min(now - last, 250)\nwhile (acc >= STEP) {\n  step(STEP)\n  acc -= STEP\n}")]],
  ["GM-LOOKUP-TICK", [file("src/hud.ts", "function update(dt) {\n  document.getElementById('hp').textContent = hp\n}")], [file("src/hud.ts", "const el = document.getElementById('hp')\nfunction update(dt) {\n  el.textContent = hp\n}")]],
]
