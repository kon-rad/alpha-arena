# Character identity and call revenue

Build from this directory with Foundry and Solidity 0.8.24. The CLI uses the same Keccak dependency as the app. Install the app dependencies in `../web` first.

```sh
forge build --sizes
forge test -vv
node --test test/*.test.mjs
```

## Identity and reputation

The creator saves a private draft, signs into the web app on the configured network, opens the draft and selects **Register character**. The wallet sends `register(string)` to the ERC-8004 Identity Registry. The backend checks the successful event, token URI and owner before publishing the card. After completing a call, its caller opens the transcript in **Account** and can sign `giveFeedback` on the matching Reputation Registry. The 1–5 rating becomes visible after event and contract read-back.

With a configured public HTTPS origin, new launches sign a stable registration URL under `/api/v1/agents/<id>/registration`. It exposes published profile fields, the public web service and the confirmed identity. Call availability and x402 support reflect current service configuration. Local-only registrations retain embedded metadata. Owners of earlier embedded registrations can point their existing identity at the hosted URL using the registry’s `setAgentURI(uint256,string)` function.

Prepare a JSON file containing `chainId` and `rpcUrl`. Chain 296 defaults to the Hedera testnet pair named by the ERC-8004 maintainers. For other deployments supply both `identityRegistry` and `reputationRegistry` after independently confirming the intended addresses. The command reads both runtimes, their EIP-1967 implementation slots and the reputation contract’s identity registry. Review the resulting addresses and bytecode hashes against the release you intend to trust, then set `ARENA_REGISTRY_MANIFEST` to the compact JSON output. The application checks the pinned implementation addresses and hashes when executing registry actions. Refresh the reviewed pins after an accepted upgrade. [Upstream registry deployments](https://github.com/erc-8004/erc-8004-contracts#hedera-testnet)

```sh
node bin/arena-contracts.mjs registry-manifest deployment.json
```

## Discrete x402 calls

Each character accepting discrete call payments has one `CallRevenueSplit` receiving account. Native Hedera x402 settlement credits this account in HTS USDC. The contract fixes the character identifier, asset and three beneficiaries at deployment. Anyone can release revenue to those beneficiaries. Each completed cycle of ten token base units distributes five to compute, three to the owner and two to the treasury. The intermediate positions rotate through the three beneficiaries so release frequency cannot change the result. A beneficiary can be paid individually with `releaseFor(address)`.

Create a deployment file with the following shape. Replace the three wallet fields with the real receiving addresses. All receiving accounts must be associated with the settlement token. For a creator set `owner` to the current registry owner and include the call rate in USD micros per second.

```json
{
  "chainId": 296,
  "rpcUrl": "https://testnet.hashio.io/api",
  "personaId": "kestrel",
  "tokenId": "0.0.429274",
  "reserve": "<compute EVM address>",
  "owner": "<owner EVM address>",
  "treasury": "<platform EVM address>",
  "rateUsdMicrosPerSecond": 20000
}
```

For testnet, run `bin/deploy-testnet-split.sh deployment.json verified-split.json`. This builds and runs Solidity tests with compiler 0.8.24, runs the JavaScript tests and prints the unsigned deployment. Set `ARENA_FOUNDRY_ACCOUNT` to an encrypted Foundry keystore name, then append `--broadcast` to deploy, associate the token, and write the verified record. Set `ARENA_RESUME_SPLIT_ADDRESS` to the address from the first receipt to resume after a partial deployment. Optional `ARENA_KEYSTORE_PASSWORD_FILE` points to a protected local password file for unattended testnet runs.

The individual steps also support external wallet signers.

1. Run `node bin/arena-contracts.mjs prepare-split deployment.json`. The JSON is a contract creation transaction with ABI-encoded constructor arguments and zero value. Review it and sign it in the operator wallet on the specified network. A Foundry keystore can submit the reviewed bytecode with `cast send --account OPERATOR --rpc-url "$RPC_URL" --create "$BYTECODE"`. Record the mined receipt and contract EVM address.
2. Run `node bin/arena-contracts.mjs prepare-association deployment.json "$SPLIT_ADDRESS"` and submit the returned transaction to associate the receiver with the HTS asset. With a Foundry keystore, the equivalent transaction is `cast send --account OPERATOR --rpc-url "$RPC_URL" "$SPLIT_ADDRESS" "associateToken()"`.
3. Run `node bin/arena-contracts.mjs verify-split deployment.json "$SPLIT_ADDRESS"` after the mirror has indexed the association. This compares deployed code with the local compiler artifact, reads the immutable payees and token, resolves the canonical contract account ID, and checks beneficiary token relationships. Collect the verified JSON records into an array and set `ARENA_CALL_SPLITS_JSON`. Enable `ARENA_CALL_BILLING=x402` on the matching `ARENA_CALL_NETWORK` after a test settlement. Rerun verification after rotating or redeploying a receiver.
4. To distribute funds, run `node bin/arena-contracts.mjs prepare-release deployment.json "$SPLIT_ADDRESS"` and submit the returned transaction. Repeated releases leave earlier transfers intact. Monitor `Released` events and contract balances to reconcile gross sales with actual payouts.

The payment receiver is tied to an immutable owner. Transfer of a creator’s ERC-8004 token requires a replacement split receiver and an updated verified billing configuration. Each funded receiver continues to pay the beneficiaries it advertised when payment was accepted.

## Refundable call escrow

`CallMeterVault` is a separate prepaid integration for a single exact-transfer ERC-20. Use `prepare-vault`, `prepare-association` for an HTS asset, and `verify-vault` with the same tooling. Its constructor requires the asset and treasury. A user funds signed terms identifying the owner, reserve, operator, session signer, budget, rate and maximum duration. Cumulative EIP-712 vouchers accrue charges. An operator closes a call against the last signed duration, and any relayer can withdraw each fixed recipient’s credit. A payer can stop time and recover unused credit after the 120-second voucher claim period. This contract currently has no app funding or voucher-relay path. The discrete x402 path grants its own purchased access interval.
