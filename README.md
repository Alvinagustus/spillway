# Spillway

**x402 revenue fills the operating reserve first. Only the overflow buys B20 tokenized stocks on Base.**

- **Live Web App:** https://spillway-base.vercel.app
- **A2A Agent Card:** https://spillway-base.vercel.app/.well-known/agent.json

Spillway is an onchain multi-asset treasury, working-capital rail, and paid signed B20 intelligence service built for **Base Builder Quest — Stocks Maxxing Season** (**Track: Agentic Stock Finance**).

---

## Why Spillway Exists

Autonomous agents earning USDC via x402 and holding tokenized equities on Base break under naive ERC-20 assumptions:

1. **Unfunded Compute Death Spiral:** If an agent sweeps 100% of revenue into equities, operating costs (RPC, hosting, APIs) fail when revenue dips.
2. **B20 Decimal & Corporate-Action Traps:** Live Base Mainnet Coinbase B20 precompiles (ERC-8056) use **`decimals = 8`** (vs. USDC `6`), active **`uiMultiplier()`** factors (`SNDKc` at `8.00000000x` from an 8:1 split; `NVDAc`, `METAc`, `AAPLc`, `GOOGLc` at `1.0003x–1.0005x`), `uint8[] pausedFeatures()`, and `uint64` policy checks on Base's `PolicyRegistry` singleton (`0x8453000000000000000000000000000000000002`).
3. **Frozen Off-Hours Oracles & Execution Slippage:** Chainlink Total-Return NAV feeds freeze nights, weekends, and during corporate-action transitions (`OFF_HOURS_HOLD` / `STALE_HEARTBEAT`). Without onchain staleness checks and oracle-anchored slippage ceilings, agents overpay or borrow against stale collateral.

Spillway solves both sides: it **monetizes signed, execution-grade Base Mainnet B20 + Chainlink NAV intelligence via HTTP 402 (x402)** and routes every earned USDC through an **onchain reserve-first multi-asset treasury, Chainlink `AggregatorV3` valuation layer, pluggable `IB20ExecutionVenue`, and LTV-capped credit line** on Base.

---

## Live Base Sepolia Deployment & Verified Onchain Proofs

All v2 contracts are deployed and verified end-to-end on **Base Sepolia (Chain ID `84532`)** with **ERC-8021 Agent Builder Code `bc_p16u0hwo`**:

| Component | Address / Value | Explorer |
| :--- | :--- | :--- |
| **`SpillwayTreasury`** (Multi-Asset v2) | `0x838dde3e1f707e07a151b9409bff893c225e2a89` | [BaseScan](https://sepolia.basescan.org/address/0x838dde3e1f707e07a151b9409bff893c225e2a89) |
| **`RfqLiquidityVenue`** (`IB20ExecutionVenue`, 15 bps) | `0x1066b8d1790b865e87691969e65248609720cd21` | [BaseScan](https://sepolia.basescan.org/address/0x1066b8d1790b865e87691969e65248609720cd21) |
| **`MockUSDC`** (EIP-3009 v2) | `0x32fe85f56a0fba5448054815c4bc96bb92881d8f` | [BaseScan](https://sepolia.basescan.org/address/0x32fe85f56a0fba5448054815c4bc96bb92881d8f) |
| **`B20SpecToken` (`NVDAc`)** | `0xd7075bc493bd5e39f7e6138e8849a1890a1bb3ba` | [BaseScan](https://sepolia.basescan.org/address/0xd7075bc493bd5e39f7e6138e8849a1890a1bb3ba) |
| **`B20SpecToken` (`SNDKc`, `8.00x` Split)** | `0x90f2a45517a3314929ea5ec0bfdc06bacad7415a` | [BaseScan](https://sepolia.basescan.org/address/0x90f2a45517a3314929ea5ec0bfdc06bacad7415a) |
| **`B20SpecToken` (`TSLAc`)** | `0xa4db2ae215cebe8ba536d4c2cff30d4e42f6483a` | [BaseScan](https://sepolia.basescan.org/address/0xa4db2ae215cebe8ba536d4c2cff30d4e42f6483a) |
| **`ChainlinkNavFeedMock` (`NVDA` / `SNDK` / `TSLA`)** | `0x0746fc...c155` / `0xd7efc6...9e48` / `0x3e7756...2ea4` | [NVDA Feed](https://sepolia.basescan.org/address/0x0746fc659d7fe7164255cb08a4f58cdb9deec155) |
| **`PolicyRegistryMock`** | `0xd3cf059d1951703a7adf4a22777acbd0bfdeb731` | [BaseScan](https://sepolia.basescan.org/address/0xd3cf059d1951703a7adf4a22777acbd0bfdeb731) |
| **ERC-8021 Builder Code** | `bc_p16u0hwo` | [Builder Code Checker](https://builder-code-checker.vercel.app/) |

### Verified Live Base Sepolia Execution Sequence
1. **Negative Proof (`operatingReserve = 0 < 10 USDC floor`):** Simulating `investOverflow(5 USDC)` reverts onchain with `ReserveFloorProtected(5000000, 0)`.
2. **x402 Revenue Fill #1 & #2 (`10 USDC` total):** EIP-3009 settlements [`0x6c111d23...ade070`](https://sepolia.basescan.org/tx/0x6c111d23e6f0c81d93f26662cfeac9a0e03dbe9aedfcc2549bbe855a2bade070) → `syncUnallocatedRevenue` [`0x92ea5243...f1ad55`](https://sepolia.basescan.org/tx/0x92ea524320d113238730772c1ac0ac435294770decc569ceb6c085140bf1ad55) and [`0x8679e927...b79db8`](https://sepolia.basescan.org/tx/0x8679e927bad46ec809bc533ac8efba155ca1f2332c4dcc7b6d92cd9842b79db8) → `syncUnallocatedRevenue` [`0xb829e5e3...3ca20e`](https://sepolia.basescan.org/tx/0xb829e5e307d27300f346f3a24c9bc64158de8818d0f92262e9d5bf48d33ca20e) fill `operatingReserve` to `10 USDC` with ERC-8021 `bc_p16u0hwo` decoded from calldata and verified EIP-191 signed intel attestations.
3. **x402 Multi-Asset Rotation & Overflow Purchase (`5 USDC`):** EIP-3009 settlement [`0x4f714493...574de`](https://sepolia.basescan.org/tx/0x4f714493c530bdb0658f414424e3c1a040f3fded0599f38a6af6d6c8083574de) → `syncUnallocatedRevenue` [`0xf9474027...5fdf2a`](https://sepolia.basescan.org/tx/0xf9474027b9157a42d5d0c329c2f7b7dbfbeea8d6847b5b891e67800f905fdf2a) → multi-asset strategist scores all 10 live Base Mainnet B20s, rotates away from `OFF_HOURS_HOLD` `NVDAc` (`82/100`) into `LIVE` `SNDKc` (`94/100`, `8.00x` split multiplier), and executes `investOverflowAsset` [`0x90a6bfb2...a88abf`](https://sepolia.basescan.org/tx/0x90a6bfb2865f7ef4de79c73757053a9d2d848c58d731fe588ceee62bf1a88abf) via `RfqLiquidityVenue` acquiring **`0.04723704 SNDKc` UI shares** (`0.00590463` raw, `$4.992504` collateral after 15 bps venue spread) while keeping `10 USDC` locked in `operatingReserve`.
4. **x402 `$0.10` Micropayment + Live AI LLM Strategist (`llm-clamped-v2` → `TSLAc`):** EIP-3009 `$0.10 USDC` settlement [`0xa1c2dafb...dc82d4`](https://sepolia.basescan.org/tx/0xa1c2dafbbf6088d25e33e0efda4be419f6289a7f296e1869ae2cecd20edc82d4) (EIP-191 attestation verified) → `syncUnallocatedRevenue` [`0x6a79ddbb...d9db44`](https://sepolia.basescan.org/tx/0x6a79ddbb064288cb33e20d89e09068e077607ddcaba5f42f2955cade81d9db44) → live AI advisor selects `TSLAc` (`LIVE`, score `97/100`, zero corporate-action drift) → `investOverflowAsset` [`0xf79e3127...722695`](https://sepolia.basescan.org/tx/0xf79e3127866c2417ffde4bf30c987d015496d38db691191e0058833ab1722695) acquires **`0.00023629 TSLAc` UI shares** (`$0.099850` collateral) with ERC-8021 `bc_p16u0hwo` decoded from calldata.

---

## System Architecture & Onchain Mechanics

```mermaid
flowchart LR
    Buyer["External Agent / Client"] -->|"1. GET /api/intel/:ticker"| Gate["x402 HTTP 402 Gate + EIP-191 Signer"]
    Gate -->|"2. Pre-Settle 10-Asset Multicall"| Mainnet["Base Mainnet B20 + Chainlink NAV"]
    Gate -->|"3. EIP-3009 USDC transferWithAuthorization"| Treasury["SpillwayTreasury.sol (Base Sepolia)"]
    Treasury -->|"Stage 1: Fill Floor"| Reserve["Operating Reserve (Locked)"]
    Treasury -->|"Stage 2: 50% Debt Service"| Debt["Working-Capital Credit (<=30% LTV)"]
    Treasury -->|"Stage 3: Strategist + Oracle Slippage Guard"| Venue["IB20ExecutionVenue (RfqLiquidityVenue)"]
    Oracle["Chainlink IAggregatorV3 (24h Guard)"] --> Treasury
    Venue -->|"B20 + 2-arg Memo + ERC-8021"| Treasury
```

### 1. Three-Stage Revenue Waterfall (`_routeRevenue`)
Every USDC entering `SpillwayTreasury` (via `depositRevenue` or x402 direct settlement + `syncUnallocatedRevenue`) is routed deterministically:
1. **Operating Reserve Floor First:** Fills `operatingReserve` up to `operatingReserveFloor`. `investOverflow` / `investOverflowAsset` hard-reverts with `ReserveFloorProtected` if `operatingReserve < operatingReserveFloor` or `usdcAmount > investableSurplus`.
2. **Automatic Debt Service:** If `debtUsdc > 0` and `repaymentBps > 0` (`5000` bps = 50%), routes `min(debtUsdc, (remaining * repaymentBps) / 10_000)` to `liquidityDesk`.
3. **Investable Surplus:** Only remaining overflow enters `investableSurplus` for multi-asset B20 equity accumulation.

### 2. Onchain Chainlink `IAggregatorV3`, Pluggable Venue & Split-Sync Guards
* **Zero Manual Price Override:** `SpillwayTreasury.sol` has no `setReferencePrice` function. Every registered asset (up to `MAX_ASSETS = 10`) is valued directly from its immutable `IAggregatorV3` Chainlink raw-token NAV feed (`decimals = 8` on Base Mainnet):
  * Raw collateral valuation: `(rawBalance * oracleAnswer * 1e6) / (1e8 * 10**oracleDecimals)`
  * Implied UI share price: `(oracleAnswer * 1e18 * 1e6) / (uiMultiplier * 10**oracleDecimals)`
* **Onchain Staleness & Round Guards (`_readFreshOracle`):** Reverts `InvalidOracleRound` if `answer <= 0 || updatedAt == 0 || answeredInRound < roundId || updatedAt > block.timestamp`, and reverts `StaleOraclePrice` if `block.timestamp - updatedAt > maxOracleDelay` (`86,400s` Chainlink heartbeat).
* **Pluggable `IB20ExecutionVenue` + Oracle Slippage Ceiling:** Spot B20 buys (`investOverflowAsset`) and deleverage sells (`deleverageAsset`) execute through `IB20ExecutionVenue` (`RfqLiquidityVenue.sol` with `15 bps` spread and its own `maxOracleDelay` guard on Base Sepolia; replaceable by an Aerodrome/Uniswap v4 adapter on Mainnet). `SpillwayTreasury` independently cross-checks actual venue fill balances against Chainlink NAV within `maxSlippageBps = 100` (1.00%), reverting `ExcessiveVenueSlippage` on toxic quotes or sandwich attacks.
* **Corporate-Action Split Race Protection (`syncMultiplierAnchor`):** Snapshots `priceAnchorMultiplier = b20.uiMultiplier()` and `anchorRoundId = roundId`. If `uiMultiplier()` changes during an onchain stock split, affected collateral freezes (`StalePriceAfterMultiplierChange`) until Chainlink advances `roundId > anchorRoundId` and `onlyOwner` executes `syncMultiplierAnchor(asset)`.
* **Strict LTV Ceiling & Multi-Asset Crash Recovery:** `drawWorkingCapital` verifies `_requireHeldCollateralHealthy()` and enforces `_ceilDiv(projectedDebt * 10_000, healthyCollateral) < maxLtvBps` (`3000` bps = 30%). On a `-40%` crash (`creditFrozen = true`), `SpillwayAgentController.settleAndRebalance()` repays debt from surplus first and unwinds the largest healthy B20 position via `deleverageAsset` to restore LTV below `2/3 * maxLtvBps` (20%).

### 3. Multi-Asset Quantitative Strategist + Hard-Clamped AI Advisor (`src/agent/strategist.ts`)
Before investing overflow, `SpillwayAgentController` reads all 10 live Base Mainnet B20 precompiles + Chainlink NAV feeds (`src/b20/telemetry.ts`) and scores every asset (`0–100`) across oracle freshness (`0–40`), log-scaled onchain liquidity depth (`0–30`), corporate-action/pause safety (`0–20`), and LTV headroom (`0–10`):
* **Dynamic Rotation:** Rotates overflow away from `OFF_HOURS_HOLD` / `PAUSED` tickers into the highest-scoring `LIVE` registered B20 asset.
* **Regime-Based Position Sizing:** `AGGRESSIVE_ACCUMULATE` (`100%` surplus when `LIVE <= 30m` and `LTV < 15%`), `MEASURED_ACCUMULATE` (`75%`), `CAUTION_OFF_HOURS` (`40%` invested / `60%` USDC overnight gap buffer), and `HALT_DEFENSIVE` (`0%` on `STALE_HEARTBEAT`, `PAUSED`, or `creditFrozen`).
* **Hard-Clamped LLM Overlay:** Any OpenAI-compatible AI endpoint (`STRATEGIST_LLM_BASE_URL`, `STRATEGIST_LLM_API_KEY`, `STRATEGIST_LLM_MODEL`) can advise on ticker selection and allocation, while Spillway clamps proposals to healthy registered assets and quantitative regime ceilings (`llmClamped`)—and `SpillwayTreasury.sol` enforces hard invariants at the EVM layer.

---

## HTTP & x402 API Reference (Public Summary vs. Paid Signed Intel)

| Method & Path | Tier & Purpose | Key Headers / Status Codes |
| :--- | :--- | :--- |
| `GET /api/health` | Runtime & network readiness | `200` JSON |
| `GET /api/telemetry` | **Free `PUBLIC_SUMMARY`** (10-asset display board; strips atomic execution fields) | `200` JSON (`s-maxage=15`), `502` on RPC error |
| `GET /api/treasury` | Live Base Sepolia `getHealth()`, multi-asset `getPortfolio()`, oracle/venue addresses & recent tx hashes | `200` JSON (`no-store`), `503` if unconfigured |
| `GET /api/intel/:ticker` | **Paid `$0.10 USDC` x402 v2 `PAID_EXECUTION_INTEL_V3`** (`spillway.intel.v3`: market intel, all 10-asset evaluations & rejection reasons, execution params + 60s quote expiry, financial risk + `-10%..-50%` stress matrix, `BUY`/`HOLD`/`REDUCE`/`AVOID` decision + invalidation rules, and EIP-191 attestation with nonce/expiry/chain IDs) | `402` (`PAYMENT-REQUIRED`), `200` (`PAYMENT-RESPONSE`), `404`, `451` (US blocked via `x-vercel-ip-country`), `502` (pre-settle outage) |
| `GET /.well-known/agent.json` | A2A Agent Discovery Manifest | `200` JSON (`x402/v2`, `ERC-8021`, `supportedTickers`) |
| `POST /api/demo/action` | Rate-limited Interactive Judge Console actions | `200`, `400`, `401` (optional token), `409` (no LTV headroom), `429` (`Retry-After`), `451` (US blocked) |

### What Buyer Agents Pay `$0.10` For vs. Seller Treasury Flywheel
- **Buyer Agent Product (What you get for `$0.10 USDC`):** Objective, ticker-specific execution intelligence (`telemetry`, `executionParams` with 60s quote validity, 10-asset `crossAssetRanking`, `financialRisk` + 5-scenario stress matrix, `decisionIntelligence` with explicit `BUY`/`HOLD`/`REDUCE`/`AVOID` + invalidation rules, and EIP-191 `attestation` signed with nonce, expiry, and source/execution chain IDs) scored against a `0` baseline LTV—completely independent of Spillway's own treasury balance.
- **Seller Treasury Side-Effect (`agentCycle`):** Every `$0.10 USDC` EIP-3009 payment settles directly into `SpillwayTreasury`, triggering Spillway's seller-side reserve-first waterfall (`operatingReserve` → debt repayment → B20 overflow purchase). Operating expenses (`spendOperatingCost`) route to the operator's billing wallet (`DEMO_VENDOR_ADDRESS` or owner EOA) to reimburse VPS/RPC/API bills.

Probe the live x402 challenge from any terminal:
```bash
curl -i https://spillway-base.vercel.app/api/intel/SNDKc
# Returns HTTP 402 with base64 PAYMENT-REQUIRED header (scheme: "exact", network: "eip155:84532")
```

---

## Agent Modes: Quantitative Default vs. Any AI Agent Framework

### Option A — Multi-Asset Quantitative Strategist (Active Default)
`SpillwayAgentController` (`src/agent/controller.ts`) + `src/agent/strategist.ts` runs deterministically using its own EOA (`AGENT_PRIVATE_KEY`), appends ERC-8021 attribution (`ox/erc8021`) to every transaction, rotates across registered B20 assets, and applies regime-based sizing without requiring external LLM API keys during judging.

### Option B — Plugging In Any AI Agent Framework (Framework-Agnostic & Live-Tested)
Because `SpillwayTreasury.sol` enforces reserve protection, Chainlink staleness, slippage ceilings, and LTV limits **at the EVM layer**, Spillway is completely framework-agnostic—compatible with **Coinbase AgentKit**, direct provider SDKs (`@google/genai`, `openai`, `@anthropic-ai/sdk`), **LangGraph**, **ElizaOS**, **CrewAI**, **Vercel AI SDK**, or any OpenAI-compatible `/v1` router (tested live with `npm run demo:ai`):

```bash
STRATEGIST_LLM_BASE_URL=https://api.openai.com/v1 \
STRATEGIST_LLM_API_KEY=<your-key> \
STRATEGIST_LLM_MODEL=gpt-4o-mini \
npm run demo:ai
```

Verified live onchain execution (`llm-clamped-v2` choosing `TSLAc` from a `$0.10 USDC` x402 payment — BaseScan: [x402 settlement `0xa1c2dafb...82d4`](https://sepolia.basescan.org/tx/0xa1c2dafbbf6088d25e33e0efda4be419f6289a7f296e1869ae2cecd20edc82d4) → [`investOverflowAsset` `0xf79e3127...2695`](https://sepolia.basescan.org/tx/0xf79e3127866c2417ffde4bf30c987d015496d38db691191e0058833ab1722695)):

```json
{
  "mode": "llm-clamped-v2",
  "regime": "AGGRESSIVE_ACCUMULATE",
  "selectedTicker": "TSLAc",
  "allocationBps": 10000,
  "plannedSpendUsdc": "0.100001",
  "rationale": "LLM advisor selected TSLAc @ 100% (AGGRESSIVE_ACCUMULATE): TSLAc has a near-top score (97), LIVE NAV, and no corporate action risk, making it the cleanest deployment of the small surplus despite NVDAc's marginally higher score.",
  "llmClamped": false,
  "investTx": "0xf79e3127866c2417ffde4bf30c987d015496d38db691191e0058833ab1722695",
  "erc8021BuilderCode": "bc_p16u0hwo"
}
```

If an LLM proposes a paused/stale ticker or exceeds the regime allocation cap (e.g., `100%` during `OFF_HOURS_HOLD`), `decideOverflowStrategy()` automatically clamps it (`llmClamped: true` — verified in `test/agentStrategist.test.ts`).

---

## Local Setup & Red-to-Green Verification (< 2 Minutes)

```bash
git clone https://github.com/Alvinagustus/spillway.git
cd spillway
npm install
npm test          # hardhat compile + tsc --noEmit + 23 Red-to-Green tests + live Mainnet telemetry
npm run demo      # Prints live Base Mainnet 10-asset B20 + Chainlink NAV snapshot
npm run demo:ai   # Runs live 10-asset strategist (with optional OpenAI-compatible LLM overlay)
npm run build     # Builds Vite production UI bundle into dist/
npm run dev       # Starts local UI dev server
```

### Automated Test Coverage (23/23 Passing Across 5 Suites)
| Test Suite | Verified Invariants |
| :--- | :--- |
| `test/SpillwayTreasury.test.ts` | Constructor bounds, `ReserveFloorProtected`, `ExcessiveVenueSlippage` (250 bps revert vs 15 bps pass + 2-arg `Memo`), `StaleOraclePrice` & `InvalidOracleRound` (Treasury & direct Venue), `PolicyRegistry` & `isPaused(0)`, LTV `< 30%` & `-40%` Chainlink crash recovery, 8:1 split race (`OnlyOwner` + `OracleRoundNotUpdated` + `syncMultiplierAnchor`), multi-asset `SNDKc` (`8.0x`) portfolio, `repaymentBps = 0` clamp |
| `test/agentStrategist.test.ts` | 10-asset rotation from `OFF_HOURS_HOLD`/`PAUSED` to `LIVE`, `40%` `CAUTION_OFF_HOURS` sizing (60% buffer), `0%` `HALT_DEFENSIVE`, hallucinating LLM clamping (`llmClamped: true`) |
| `test/x402AgentLoop.test.ts` | Unpaid & malformed `402`, pre-settlement outage `502` (`0` USDC charged), EIP-3009 replay `402`, US geo-block `451` + spoofable header ignored, EIP-191 `verifyIntelAttestation` (valid & tampered), ERC-8021 `extractErc8021Codes`, `-40%` crash autonomous deleverage |
| `test/apiRoutes.test.ts` | `api/health`, Vercel `[ticker]` rewrite parsing, `PUBLIC_SUMMARY` stripping, sliding-window rate limit `429`, `BigInt`-safe JSON, `400`/`401`/`409`, idempotent Chainlink mock crash/restore |
| `test/b20Telemetry.test.ts` | Live Base Mainnet `multicall` across all 10 B20 precompiles + 10 Chainlink NAV feeds |

---

## Deployment & Repository Layout

```text
spillway/
├── api/                    # Vercel Fluid Compute Node.js handlers (health, telemetry, treasury, intel/[ticker], agent-card, demo/action)
├── contracts/              # Solidity 0.8.28 (SpillwayTreasury, RfqLiquidityVenue, ChainlinkNavFeedMock, B20SpecToken, PolicyRegistryMock, MockUSDC)
├── scripts/                # deploy-sepolia.ts (multi-asset Base Sepolia deployer), demo.ts, demo-ai.ts
├── src/
│   ├── agent/              # ERC-8021 builderCode.ts, strategist.ts (10-asset quant + clamped LLM), controller.ts
│   ├── b20/                # Base Mainnet 10-asset registry + multicall Chainlink NAV telemetry
│   ├── compliance/         # Non-US geo-gate (x-vercel-ip-country) & Reg S disclosure
│   ├── server/             # Runtime & wallet loader
│   ├── ui/                 # React 19 + Vite UI
│   └── x402/               # @x402/core + @x402/evm verification, settlement, EIP-191 attestation & client helper
└── test/                   # 5 Red-to-Green test suites (23 passing checks)
```

To deploy fresh multi-asset contracts to Base Sepolia (reads `.env.local` automatically and funds `AGENT_PRIVATE_KEY` gas):
```bash
npm run deploy:sepolia
```

### Vercel Environment Variables
* **Public / Contract Config:** `CHAIN_ID=84532`, `BASE_SEPOLIA_RPC_URL`, `TREASURY_ADDRESS`, `USDC_ADDRESS`, `B20_ADDRESS`, `B20_SNDK_ADDRESS`, `B20_TSLA_ADDRESS`, `NAV_ORACLE_ADDRESS`, `VENUE_ADDRESS`, `POLICY_REGISTRY_ADDRESS`, `BASE_REFERENCE_PRICE_USDC`, `BASE_BUILDER_CODE`, `INTEL_PRICE_USDC=100000`
* **Server-Only Secrets:** `AGENT_PRIVATE_KEY`, `FACILITATOR_PRIVATE_KEY`, `DEPLOYER_PRIVATE_KEY`, `DEMO_PAYER_PRIVATE_KEY`, optional `DEMO_ACTION_TOKEN`, optional `STRATEGIST_LLM_BASE_URL` / `STRATEGIST_LLM_API_KEY` / `STRATEGIST_LLM_MODEL`

---

## Risks, Known Limitations & Disclaimers

* **Experimental & Unaudited Smart Contracts:** All Solidity contracts in `contracts/` are experimental hackathon software and have **not** undergone a formal third-party security audit. Do not deploy with real mainnet funds without an independent audit.
* **Testnet Execution Parity:** Native B20 precompiles, Chainlink equity NAV feeds, and Aerodrome/Uniswap v4 B20 liquidity pools exist only on Base Mainnet (`8453`). Base Sepolia (`84532`) execution uses `B20SpecToken.sol`, `PolicyRegistryMock.sol`, `ChainlinkNavFeedMock.sol` (seeded from live Base Mainnet NAV), `RfqLiquidityVenue.sol` (`IB20ExecutionVenue` with `15 bps` spread), and EOA-signed EIP-3009 `MockUSDC.sol`.
* **Oracle, Sequencer & Market-Hours Risk:** On Base Mainnet, Chainlink Total-Return NAV feeds hold off-hours, on weekends/holidays, and during corporate-action transitions (`OFF_HOURS_HOLD` / `STALE_HEARTBEAT`). `SpillwayTreasury` enforces `maxOracleDelay` (`86,400s`) and `syncMultiplierAnchor` (`onlyOwner` + `roundId > anchorRoundId`) onchain, while the strategist scales down to `40%` during `OFF_HOURS_HOLD` and halts on `STALE_HEARTBEAT`; overnight gap risk still exists on equity positions. Production Base Mainnet deployments should also check Chainlink's Base L2 Sequencer Uptime Feed (`0xBCF85224fc0756B9Fa45aA7892530B47e10b6433`) with a post-recovery grace period.
* **Asset Registry & Lender Trust Model:** `registerAsset()` is `onlyOwner` (cannot overwrite existing oracles or set manual prices). On Base Sepolia `owner` and `liquidityDesk` are the same test operator; in a production deployment with a third-party lender, `registerAsset()` should require `liquidityDesk` co-approval, a timelock, or a permanent registry freeze.
* **Public Testnet Demo Desk (`DEMO_ACTION_TOKEN`):** `DEMO_ACTION_TOKEN` is intentionally left unset during hackathon judging so judges can click 1-click Base Sepolia MockUSDC demo actions without a password, protected by per-IP sliding-window rate limits (`HTTP 429`), stricter oracle-simulation cooldowns (`2` per `5m`), and strict per-action USDC bounds (`0.05–25` MockUSDC). Set `DEMO_ACTION_TOKEN` to lock the endpoint behind Bearer auth.
* **Leverage, Deleveraging & Liquidity Risk:** Drawing working capital against B20 collateral introduces debt and forced deleveraging risk if collateral prices drop (`creditFrozen` triggers at `>= 30%` LTV). Unwinding positions depends on venue liquidity and unpaused B20 transfers.
* **Key Management & Operational Risk:** Autonomous execution requires hot EOA keys in server environment variables; production deployments should use KMS/HSM signing, separate EOAs, and multisig ownership.
* **Regulatory, Non-US & No-Endorsement Disclaimer:** Informational and educational software only; not financial, investment, legal, or tax advice. Coinbase Tokenized Stocks on Base are offered under Regulation S exclusively to eligible non-US persons and confer **zero shareholder voting rights** or direct equity rights in any underlying public company. US-originated execution requests are blocked (`HTTP 451`). Spillway is an independent open-source submission with no affiliation with or endorsement by Base, Coinbase, any tokenized-asset issuer, or any referenced public company.

---

## Roadmap: Moving from Hackathon Testnet to Mainnet Production

Spillway is intentionally **limited to Base Sepolia Testnet (`MockUSDC`, `B20SpecToken`, `ChainlinkNavFeedMock`, `RfqLiquidityVenue`) for the hackathon**. Moving to Base Mainnet (`8453`) requires these 5 upgrades:

1. **Native Base Mainnet Precompiles & L2 Sequencer Check:** Point `SpillwayTreasury` to native Coinbase B20 precompiles (`0xb200...`), Base's `PolicyRegistry` (`0x8453...0002`), official Chainlink NAV feeds, and Chainlink's **Base L2 Sequencer Uptime Feed** (`0xBCF85224fc0756B9Fa45aA7892530B47e10b6433`) with a 1-hour post-recovery grace period.
2. **DEX `IB20ExecutionVenue` & Pool-Depth Liquidity:** Swap `RfqLiquidityVenue` for an Aerodrome / Uniswap v4 router adapter implementing `IB20ExecutionVenue`, and replace the current onchain float/market-cap liquidity proxy (`onchain_b20_float_mcap_proxy`) with live pool-depth & bid-ask spread telemetry.
3. **Infrastructure Opex Governance (`spendOperatingCost`):** Add an onchain `vendorWhitelist` and `dailyOpexLimit` so the agent can only pay approved x402 infra providers or the operator's off-ramp billing wallet (e.g., Coinbase Business / corporate USDC card for VPS & API invoices).
4. **Multi-Party Asset Registry Governance:** Require `liquidityDesk` co-approval, a timelock, or a permanent `freezeAssetRegistry()` lock on `registerAsset()` when working with third-party credit lenders.
5. **Key Management & Security Audit:** Replace hot Vercel EOA env keys with KMS/HSM signing + Gnosis Safe multisig ownership, enable `DEMO_ACTION_TOKEN` (or disable demo simulation routes), and complete an independent smart contract security audit.

---

## License

MIT License — see [LICENSE](./LICENSE) for details.
