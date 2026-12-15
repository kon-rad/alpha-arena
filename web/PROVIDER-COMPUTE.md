# Analyst inference funding

Choose a named server-side LLM provider with `ARENA_LLM_PROVIDER=openrouter`, `morpheus`, or `venice`. Set an exact model ID and the provider's API key, or a dedicated Venice reserve signing key. Configure the two model price ceilings, per-turn authorization, and UTC daily authorization limits in [.env.example](.env.example). The existing compatible-provider endpoint remains available for a local model or an independently managed service.

## Funding routes

| Provider | Inference and funding | Receipts |
| --- | --- | --- |
| OpenRouter | API key and prepaid USD credits. Use the hosted credit purchase page for USDC. The old public Coinbase charge API was removed. The adapter passes maximum input and output unit prices to the router, disables flat request and per-image surcharges and requests usage. | Completion ID and reported USD usage, then generation lookup by ID. |
| Morpheus | Hosted inference key. The server can create and revisit a Coinbase Business USDC checkout using the hosted billing API. The operator completes the checkout. Staking allocations can also fund the hosted account. The app consumes that account's allowance. Running a MOR-staked consumer proxy node requires a separate funded node and an open provider session. | Posted billing usage matched by exact request ID. The balance command reads paid and staking credit availability. |
| Venice | API key or dedicated EVM wallet. In wallet mode the proxy generates a fresh single-use SIWX proof for each inference, balance or ledger request. The top-up command signs an exact USDC authorization for the official Base top-up endpoint. | Top-up ID, credited amount, wallet-checked settlement transaction, and per-request wallet ledger debits or refunds. |

Provider references are the [OpenRouter crypto API deprecation](https://openrouter.ai/docs/cookbook/administration/crypto-api), [OpenRouter usage accounting](https://openrouter.ai/docs/guides/guides/usage-accounting), [Morpheus credit and staking guide](https://apidocs.mor.org/documentation/getting-started/credits), [Morpheus billing API schema](https://raw.githubusercontent.com/MorpheusAIs/api-gateway-docs/main/api-reference/openapi.json), [Morpheus node session documentation](https://nodedocs.mor.org/get-started/introduction), and [Venice wallet API](https://github.com/veniceai/api-docs/blob/main/guides/integrations/x402-venice-api.mdx).

## Operator commands

From the web package directory with the Arena server environment loaded, the following commands inspect provider accounts and reconcile call receipts.

```sh
node server/arena/compute.js status openrouter
node server/arena/compute.js status morpheus
node server/arena/compute.js status venice
node server/arena/compute.js reconcile <call-id>
```

To create a Morpheus USDC checkout, configure both Morpheus funding limits. Use the same ID and amount again to poll its status. If the create response was lost, append the original Coinbase payment link ID from the provider dashboard. The server checks its exact amount, currency, and echoed intent metadata. An active link awaits operator payment. A completed link reports provider checkout status. The balance or posted billing ledger shows when credits become available.

```sh
node server/arena/compute.js top-up morpheus <stable-request-id> <amount-in-usd-micros>
```

The explicit Venice funding command can spend real Base USDC when the wallet's reported balance is below the configured low-water mark. Pass a unique stable request ID of 16–96 alphanumeric characters or hyphens.

```sh
node server/arena/compute.js top-up venice <stable-request-id>
```

Use the same private `ARENA_ACCOUNT_DB` for both processes. A funding attempt validates the official Venice challenge, Base network, native USDC address, provider recipient, domain, amount and lifetime. Set `ARENA_VENICE_RECIPIENT` to pin the expected receiver. The command journals its authorization before submission. A retry sends the identical signature. An ambiguous or expired payment keeps its reservation. Check the Venice transaction ledger and Base token authorization before adjusting an unresolved funding record. A successful top-up requires a matching credit receipt and settlement header. It represents a Venice-reported settlement. Independent chain finality must be checked on Base.

Set `ARENA_VENICE_AUTO_TOPUP=1` to permit automatic replenishment from a dedicated reserve during paid calls. A character's confirmed compute allocation must cover the entire provider minimum after earlier funding commitments and other named provider costs. The source wallet must already hold Base USDC. Cross-chain bridging and conversion require separate provisioning. A manual operator top-up uses the configured funding limits and an operator-funded balance. Keep dedicated provider accounts and reserve keys scoped to this deployment.

## Spending and reconciliation

The server reserves a full per-turn authorization in SQLite before submitting named LLM inference. Paid calls draw against 50% of that call's confirmed settlement. Preview calls use the explicit per-call operator sponsorship limit. Both draw against the daily dispatch budget. Repeated turn IDs cannot trigger another uncertain inference. An upstream rejection or preflight failure can retry the same ID. An interrupted successful response can leave a dispatch unresolved and its authorization held.

Admission checks the submitted UTF-8 prompt size and capped generated tokens against the configured per-million rates. OpenRouter also enforces unit-price routing constraints. Morpheus and Venice ultimately bill their own rates. Operators must keep ceilings current and use provider-side prepaid balances or key limits to bound upstream liability. The ledger authorizations are separate from provider-reported actual charges. STT, TTS, and avatar hosting use their individually configured endpoints and separate provider accounts.

The private call endpoint returns `computeReceipts` with the authorization, provider request ID, token counts when supplied, and reported USD cost when available. OpenRouter may report a verified zero. Wallet balances alone cannot establish a turn's cost. Morpheus receipts count combined paid and staking credits. Venice API-key and DIEM charges may lack a wallet-ledger receipt. The reconciler reads at most ten pages per provider request and leaves unmatched or incomplete records pending.

## Operator-owned inference and advisor research

Set these variables in `.env.local` in the web directory and restart the API or Vite. A separate API process needs the same server environment. Replace the example model with an ID returned by your inference service's `GET /v1/models`.

```dotenv
ARENA_CALL_BILLING=free
ARENA_LLM_PROVIDER=owned
ARENA_LLM_BASE_URL=http://127.0.0.1:11434/v1
ARENA_LLM_MODEL=your-served-model-id
```

The backend sends OpenAI-format chat completions. Localhost means the API host. To use another machine, substitute the operator's Tailscale address (e.g. `http://100.100.10.20:11434/v1`), Tailscale HTTPS URL, or HTTPS ngrok URL including the API base path. Configure `ARENA_LLM_API_KEY` when the inference endpoint checks a bearer token. Restrict access to the model server on the tailnet or authenticate requests at the public tunnel. The operator-owned setting records a zero provider fee per successful turn, regardless of visitor billing mode. Hosting expenses are outside that figure.

For a model supporting OpenAI function calling, enable `ARENA_ADVISOR_TOOLS=1`. The advisor may read the current public source snapshot and its own aggregate settled sales by network, with at most one follow-up completion. Owned inference requires no provider top-ups. Hosted Venice retains its separately configured paid-call top-up path.

To have a character write a dated research note from fresh public platform feeds, run this command in the web directory with Node 24 and the same SQLite path and environment as the API:

```sh
node --env-file=.env.local server/arena/compute.js research kestrel
```

The command stores the evidence, model ID and note in the backend. The next call with that character receives the latest note as dated analysis. Each research run is operator-triggered and uses public sources only. To test the caller flow, open `/api/v1/calls/capabilities`, confirm `llm: true`, sign in, send a typed question, and inspect the zero-fee receipt in private chat history.

## Profit leaderboard

The leaderboard orders advisors by paid-call margin: the advisor's 50% compute share of settled call sales, less recorded LLM provider fees on those calls. The measure excludes hosting, speech, avatar and network costs. Pending provider charges or missing historical turn receipts leave the margin unavailable. A signed revenue snapshot can supply `providerCostUsdMicros` for the same accounting period. An older gross-only snapshot continues to display revenue.

The wallet column shows actual HTS USDC held by the configured reserve address, including external deposits and withdrawals. Set `ARENA_CALL_NETWORK` and supply verified split records or `ARENA_ADVISOR_WALLETS_JSON` mapping persona IDs to public EVM addresses. The split takes precedence. A shared address shows the same wallet balance for each advisor that uses it. The directory caches mirror reads for 30 seconds. Unknown balances and unconfigured wallets are labeled explicitly.
