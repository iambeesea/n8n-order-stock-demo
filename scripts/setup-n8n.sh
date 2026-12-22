#!/bin/zsh
# Imports the local database credential and the three workflows into n8n, then publishes them.
# Run with n8n stopped: ./scripts/setup-n8n.sh, then: source .env.demo && npx n8n start
set -e
cd "$(dirname "$0")/.."
source .env.demo
node scripts/build-workflows.mjs
mkdir -p "$N8N_USER_FOLDER"
cred="$N8N_USER_FOLDER/demo-credentials.json"
# Local demo database only: PGlite on 127.0.0.1:5433 accepts any password.
cat > "$cred" <<'JSON'
[{"id":"demoPostgres0001","name":"Demo Postgres (local)","type":"postgres","data":{"host":"127.0.0.1","port":5433,"database":"postgres","user":"postgres","password":"postgres","ssl":"disable","allowUnauthorizedCerts":false,"sshTunnel":false}}]
JSON
npx n8n import:credentials --input="$cred"
rm "$cred"
for f in order-workflow-errors order-stock-check daily-data-check; do
  npx n8n import:workflow --input="workflows/$f.json"
done
for id in orderErrorLog001 orderStockCheck1 dailyDataCheck01; do
  npx n8n publish:workflow --id=$id
done
