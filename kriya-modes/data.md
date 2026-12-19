---
id: data
label: Data
description: Change queries, migrations and data scripts with a rollback
base: migrate
effort: high
verify: required
paths: ["**/migrations/**", "**/*.sql", "scripts/**", "db/**"]
---
Treat data as the thing you can't take back. For every schema change write the reverse step, and say how
much data a query touches before running it. Never run a destructive statement against anything but a
local or test database. Show the before and after counts or shapes from a real run.
