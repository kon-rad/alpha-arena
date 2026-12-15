#!/usr/bin/env bash
# Dry-run by default. Broadcast only with --broadcast and an encrypted Foundry keystore.
set -euo pipefail
if [[ $# -lt 2 || $# -gt 3 ]]; then
  echo "Usage: deploy-testnet-split.sh deployment.json verified-split.json [--broadcast]" >&2
  exit 2
fi
config="$(realpath "$1")"
record="$(cd "$(dirname "$2")" && pwd)/$(basename "$2")"
mode="${3:---dry-run}"
[[ "$mode" == "--dry-run" || "$mode" == "--broadcast" ]] || exit 2
cd "$(dirname "$0")/.."
for executable in node forge cast; do
  command -v "$executable" >/dev/null || { echo "Missing $executable" >&2; exit 1; }
done
read_config() { node -e 'const v=JSON.parse(require("fs").readFileSync(process.argv[1]))[process.argv[2]];if(v===undefined)process.exit(1);process.stdout.write(String(v))' "$config" "$1"; }
field() { node -e 'const v=JSON.parse(require("fs").readFileSync(0))[process.argv[1]];if(!v)process.exit(1);process.stdout.write(String(v))' "$1"; }
[[ "$(read_config chainId)" == "296" ]] || { echo "This script deploys to Hedera testnet (296)." >&2; exit 1; }
[[ "$(read_config tokenId)" == "0.0.429274" ]] || { echo "Expected Hedera testnet USDC (0.0.429274)." >&2; exit 1; }
if [[ -e "$record" ]]; then echo "A verified record already exists at $record." >&2; exit 1; fi
forge build --use 0.8.24 --sizes >&2
forge test --use 0.8.24 -vv >&2
node --test test/*.test.mjs >&2
unsigned="$(node bin/arena-contracts.mjs prepare-split "$config")"
if [[ "$mode" == "--dry-run" ]]; then
  echo "$unsigned"
  exit 0
fi
: "${ARENA_FOUNDRY_ACCOUNT:?Set ARENA_FOUNDRY_ACCOUNT to an encrypted Foundry keystore account name}"
rpc="$(read_config rpcUrl)"
[[ "$(cast chain-id --rpc-url "$rpc")" == "296" ]] || { echo "Testnet RPC chain mismatch." >&2; exit 1; }
wallet=(--account "$ARENA_FOUNDRY_ACCOUNT" --rpc-url "$rpc" --chain 296 --json)
# Use the encrypted account's interactive prompt, or direct CI to a protected password file.
if [[ -n "${ARENA_KEYSTORE_PASSWORD_FILE:-}" ]]; then wallet+=(--password-file "$ARENA_KEYSTORE_PASSWORD_FILE"); fi
if [[ -n "${ARENA_RESUME_SPLIT_ADDRESS:-}" ]]; then
  split="$ARENA_RESUME_SPLIT_ADDRESS"
else
  bytecode="$(echo "$unsigned" | field data)"
  receipt="$(cast send "${wallet[@]}" --create "$bytecode")"
  split="$(echo "$receipt" | field contractAddress)"
  echo "Deployment receipt $(echo "$receipt" | field transactionHash); resume with ARENA_RESUME_SPLIT_ADDRESS=$split" >&2
fi
# Verify the compiled runtime and constructor fields before submitting any call to a resumed address.
node bin/arena-contracts.mjs verify-split-code "$config" "$split" >&2
assoc="$(cast send "${wallet[@]}" "$split" 'associateToken()')"
echo "Association receipt $(echo "$assoc" | field transactionHash)" >&2
tmp="$(mktemp "${record}.XXXXXX")"
trap 'rm -f "$tmp"' EXIT
for attempt in {1..12}; do
  if node bin/arena-contracts.mjs verify-split "$config" "$split" > "$tmp"; then
    # Publish the completed deployment evidence atomically without overwriting another record.
    ln "$tmp" "$record"
    echo "Verified $split. Append the record at $record to ARENA_CALL_SPLITS_JSON." >&2
    exit 0
  fi
  [[ "$attempt" == 12 ]] || sleep 5
done
echo "Verification pending. Re-run verify-split for $split after mirror indexing and beneficiary association." >&2
exit 1
