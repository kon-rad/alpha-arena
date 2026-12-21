#!/usr/bin/env bash
# Deploy DataMarketplaceVault.sol to Base Sepolia (chain 84532) using Foundry.
# Defaults to dry-run simulation; pass --broadcast to submit on-chain.
#
# Required env vars:
#   BASE_SEPOLIA_RPC_URL          (e.g. https://sepolia.base.org)
#   ARENA_BASE_TREASURY_ADDRESS   (treasury address for credits + 20% fee)
# Required when --broadcast is passed:
#   DEPLOYER_PRIVATE_KEY          (Base Sepolia funded deployer key)
set -euo pipefail

cd "$(dirname "$0")"

export ARENA_BASE_USDC_ADDRESS="${ARENA_BASE_USDC_ADDRESS:-0x036CbD53842c5426634e7929541eC2318f3dCF7e}"
RPC_URL="${BASE_SEPOLIA_RPC_URL:-https://sepolia.base.org}"

if [[ -z "${ARENA_BASE_TREASURY_ADDRESS:-}" ]]; then
  echo "error: ARENA_BASE_TREASURY_ADDRESS is required" >&2
  exit 2
fi

if ! command -v forge >/dev/null 2>&1; then
  echo "error: forge (Foundry) not found in PATH (run on M4 or install foundryup)" >&2
  exit 2
fi

ARGS=(
  script/DeployDataMarketplaceVault.s.sol:DeployDataMarketplaceVault
  --rpc-url "$RPC_URL"
  --chain-id 84532
  -vvv
)

if [[ "${1:-}" == "--broadcast" ]]; then
  if [[ -z "${DEPLOYER_PRIVATE_KEY:-}" ]]; then
    echo "error: DEPLOYER_PRIVATE_KEY is required for --broadcast" >&2
    exit 2
  fi
  ARGS+=(--broadcast --private-key "$DEPLOYER_PRIVATE_KEY")
  echo "Broadcasting DataMarketplaceVault deployment to Base Sepolia (84532)..."
else
  echo "Running dry-run simulation for Base Sepolia (pass --broadcast to deploy)..."
fi

forge script "${ARGS[@]}"
