#!/usr/bin/env bash
# End-to-end check of the whole chain on one machine:
#   MCP client (curl) -> gateway (wrangler dev) -> link -> synthetic machine (Python)
# Usage: scripts/e2e.sh   (from the repository root; needs python/.venv and gateway/node_modules)
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
port="${E2E_PORT:-8791}"
work="$(mktemp -d)"
token="e2e-machine-$RANDOM-$RANDOM"
digest="$(printf %s "$token" | shasum -a 256 | cut -d' ' -f1)"
gateway_pid=""
machine_pid=""

cleanup() {
  [ -n "$machine_pid" ] && kill "$machine_pid" 2>/dev/null || true
  [ -n "$gateway_pid" ] && kill "$gateway_pid" 2>/dev/null || true
  wait 2>/dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT

printf 'MACHINE_TOKENS={"%s":"demo"}\nSESSION_SECRET=e2e-%s-%s\n' "$digest" "$RANDOM" "$RANDOM" > "$work/.dev.vars"

(
  cd "$root/gateway"
  WRANGLER_SEND_METRICS=false npx wrangler dev --port "$port" --ip 127.0.0.1 \
    --local-upstream "127.0.0.1:$port" --env-file "$work/.dev.vars" --var CALL_DEADLINE_MS:5000 \
    --var "PUBLIC_ORIGIN:http://127.0.0.1:$port" > "$work/gateway.log" 2>&1
) &
gateway_pid=$!

for _ in $(seq 1 60); do
  curl -fsS "http://127.0.0.1:$port/healthz" > /dev/null 2>&1 && break
  sleep 0.5
done
curl -fsS "http://127.0.0.1:$port/healthz" > /dev/null || { cat "$work/gateway.log"; exit 1; }
curl -fsS "http://127.0.0.1:$port/.well-known/oauth-authorization-server" | grep -q '"registration_endpoint"' \
  || { echo "expected OAuth metadata"; cat "$work/gateway.log"; exit 1; }

MAX_CONNECTOR_TOKEN="$token" "$root/python/.venv/bin/max-connector" synthetic-machine \
  --url "ws://127.0.0.1:$port/link" --demo-base "http://127.0.0.1:$port/demo" > "$work/machine.log" 2>&1 &
machine_pid=$!

for _ in $(seq 1 40); do
  grep -q "link connected" "$work/machine.log" && break
  sleep 0.25
done
grep -q "link connected" "$work/machine.log" || { cat "$work/machine.log" "$work/gateway.log"; exit 1; }

rpc() {
  curl -fsS "http://127.0.0.1:$port/demo/mcp" \
    -H 'Content-Type: application/json' \
    -H 'Accept: application/json, text/event-stream' \
    -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/call\",\"params\":$1}"
}

"$root/python/.venv/bin/python" - "$port" "$(rpc '{"name":"holding","arguments":{"ticker":"AMD"}}')" \
  "$(rpc '{"name":"pre_trade_check","arguments":{"ticker":"AMD","side":"buy","weight_change":0.01}}')" \
  "$(rpc '{"name":"holding","arguments":{"ticker":"TSLA"}}')" <<'PY'
import json
import sys
import urllib.request

port, holding, pre_trade, missing = sys.argv[1], *(json.loads(arg)["result"] for arg in sys.argv[2:])

pack = holding["structuredContent"]
assert not holding.get("isError"), holding
assert pack["disclosure"] == "ratios", pack["disclosure"]
assert pack["facts"][0]["text"]["en"].startswith("AMD is 6.2% of invested assets"), pack["facts"][0]
assert not any(v["unit"] in ("money", "quantity") for f in pack["facts"] for v in f["values"])

assert not pre_trade.get("isError"), pre_trade
assert any("pp" in f["text"]["en"] or "%" in f["text"]["en"] for f in pre_trade["structuredContent"]["facts"])

assert missing["isError"] and missing["structuredContent"]["error"]["code"] == "not_held", missing

fact = pack["facts"][0]
with urllib.request.urlopen(f"http://127.0.0.1:{port}/demo/e/{fact['id']}") as response:  # noqa: S310
    html = response.read().decode()
assert response.status == 200 and "6.2%" in html, html[:500]
print("e2e: holding, pre_trade_check, not_held and the evidence page work through the gateway")
PY

kill "$machine_pid"
wait "$machine_pid" 2>/dev/null || true
machine_pid=""
sleep 0.5
offline="$(rpc '{"name":"brief","arguments":{}}')"
printf '%s' "$offline" | grep -q '"machine_offline"' || { echo "expected machine_offline: $offline"; exit 1; }
echo "e2e: a stopped machine reads as machine_offline"
