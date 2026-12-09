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
3. **Frozen Off-Hours Oracles & Execution Slippage:** Chainlink Total-Return NAV feeds stop updating overnight, on weekends/holidays, and during corporate-action transitions (`OFF_HOURS_HOLD` / `STALE_HEARTBEAT`). After more than 24 hours without an oracle update (`maxOracleDelay = 86,400s`), `SpillwayTreasury.sol` **intentionally freezes all B20 stock purchases, new credit draws, and collateral deleveraging onchain (`StaleOraclePrice`)** rather than transacting on stale Friday close prices—making it essential to lock the USDC `operatingReserve` floor first so weekend compute, RPC, and API bills keep getting paid while stock rails are frozen.

Spillway's core innovation is its **revenue-agnostic, reserve-first B20 treasury engine** (`SpillwayTreasury.sol`): any USDC an agent earns—whether from trading profits, arbitrage, inference/API services, or x402 payments—routes through the locked `operatingReserve` floor first, services working-capital debt second, and deploys only the overflow into B20 tokenized equities. For this hackathon, we paired the treasury with a concrete **x402 paid B20 intelligence endpoint (`/api/intel/:ticker`)** as a verifiable end-to-end reference revenue stream that judges can trigger live in one click.

---

## Live Base Sepolia Deployment & Verified Onchain Proofs

All v3 contracts are deployed and verified end-to-end on **Base Sepolia (Chain ID `84532`)** with **ERC-8021 Agent Builder Code `bc_p16u0hwo`**:

| Component | Address / Value | Explorer |
| :--- | :--- | :--- |
| **`SpillwayTreasury`** (Multi-Asset v3) | `0x9fb291d18da431fbfd133fa4d762e9a714c686a2` | [BaseScan](https://sepolia.basescan.org/address/0x9fb291d18da431fbfd133fa4d762e9a714c686a2) |
| **`RfqLiquidityVenue`** (`IB20ExecutionVenue`, 15 bps) | `0x2a37b3dc1c2469ab3f9440c289a2e121294379e2` | [BaseScan](https://sepolia.basescan.org/address/0x2a37b3dc1c2469ab3f9440c289a2e121294379e2) |
| **`MockUSDC`** (EIP-3009 v2 + Public `claimFaucet()`) | `0xe3f86122e83e9ba8b11539a00107b88355ac8772` | [BaseScan](https://sepolia.basescan.org/address/0xe3f86122e83e9ba8b11539a00107b88355ac8772) |
| **`B20SpecToken` (`NVDAc`)** | `0x018ceacefdaabaadc93e0ee0c62e058e7f9d1757` | [BaseScan](https://sepolia.basescan.org/address/0x018ceacefdaabaadc93e0ee0c62e058e7f9d1757) |
| **`B20SpecToken` (`SNDKc`, `8.00x` Split)** | `0x28f286ce9aa487bc215167e610e440a13a838ea9` | [BaseScan](https://sepolia.basescan.org/address/0x28f286ce9aa487bc215167e610e440a13a838ea9) |
| **`B20SpecToken` (`TSLAc`)** | `0x513c7fd62448b2b22085669069e59be92c33c45b` | [BaseScan](https://sepolia.basescan.org/address/0x513c7fd62448b2b22085669069e59be92c33c45b) |
| **`ChainlinkNavFeedMock` (`NVDA` / `SNDK` / `TSLA`)** | `0xd7cd9d...6e67` / `0x4032ab...653e` / `0x2650d1...c0fa` | [NVDA Feed](https://sepolia.basescan.org/address/0xd7cd9db7e55aaa9f5e2cf20db302c43005946e67) |
| **`PolicyRegistryMock`** | `0x8f079adfb633b040489bead3d5c15f751eaf0ab9` | [BaseScan](https://sepolia.basescan.org/address/0x8f079adfb633b040489bead3d5c15f751eaf0ab9) |
| **ERC-8021 Builder Code** | `bc_p16u0hwo` | [Builder Code Checker](https://builder-code-checker.vercel.app/) |

### Verified Live Base Sepolia Execution Sequence
1. **Negative Proof (`operatingReserve = 0 < 10 USDC floor`):** Simulating `investOverflow(5 USDC)` reverts onchain with `ReserveFloorProtected(5000000, 0)`.
2. **x402 Revenue Fill #1 & #2 (`10 USDC` total):** EIP-3009 settlements [`0x687e76f4...9bf4e7`](https://sepolia.basescan.org/tx/0x687e76f40cf5876459ebef021d68df3d6a0e70c3f9ae18fa64004c3e059bf4e7) → `syncUnallocatedRevenue` [`0x918ed2b5...ca2d25`](https://sepolia.basescan.org/tx/0x918ed2b5deb035f331b89b58df39a04a2eb3e29f6694c0832b59a07c46ca2d25) and [`0x7566f132...73d737`](https://sepolia.basescan.org/tx/0x7566f132a5666bda4d9fc1981b0c6e2257f3e8fcbeec645054d0bc77f873d737) → `syncUnallocatedRevenue` [`0x99e39864...24a595`](https://sepolia.basescan.org/tx/0x99e398643ebb04f37927ca0402fefa33def4a43f9bcd75c78547352bba24a595) fill `operatingReserve` to `10 USDC` with ERC-8021 `bc_p16u0hwo` decoded from calldata and verified EIP-191 signed intel attestations.
3. **x402 Multi-Asset Rotation & Overflow Purchase (`5 USDC` → `SNDKc` `8.00x` Split):** EIP-3009 settlement [`0x7a50af5c...d729fb`](https://sepolia.basescan.org/tx/0x7a50af5c2f4046f41d116b2e9780cdf7bba3255ecc38f764b1c6f90201d729fb) → `syncUnallocatedRevenue` [`0x19e9b909...d388ec`](https://sepolia.basescan.org/tx/0x19e9b909178f49ce805205de19be4bc6ac1661420b082d4237fc43408fd388ec) → multi-asset strategist scores all 10 live Base Mainnet B20s and executes `investOverflowAsset` [`0x7b96df88...70e24b`](https://sepolia.basescan.org/tx/0x7b96df8871d909e91f3ceecefe8ea4cf21ba942e3890c91dcc00fed40e70e24b) via `RfqLiquidityVenue` into `SNDKc` (`8.00x` split multiplier) while keeping `10 USDC` locked in `operatingReserve`.
4. **x402 `$0.10` Micropayment + Live AI LLM Strategist (`llm-clamped-v2` → `NVDAc`):** EIP-3009 `$0.10 USDC` settlement [`0x72920adb...2c17b7`](https://sepolia.basescan.org/tx/0x72920adbe367a937b92ad4b8bd3618f59fe03248610fd761f18be844552c17b7) (machine gate `ALLOCATE`, `signalScope: "MACHINE_TREASURY_GATE_ONLY"`, EIP-191 attestation verified) → `syncUnallocatedRevenue` [`0x716e9051...9442e8`](https://sepolia.basescan.org/tx/0x716e90515e62ba0aa570f4a51303ac1b515e21fe51bd24b628b6ebd3c99442e8) → live AI advisor compares Chainlink round freshness (`NVDAc` `132s` score `100/100` vs `TSLAc` `2156s`) and selects `NVDAc` → `investOverflowAsset` [`0x8b4a2ebb...9b4d57`](https://sepolia.basescan.org/tx/0x8b4a2ebb59d470b3b0ac9333f08594397d41dabb8a168762cb0bc3ca2e9b4d57) builds a multi-asset B20 portfolio (`SNDKc` + `NVDAc`, `0.05291267` UI shares, `$5.09236` collateral) with ERC-8021 `bc_p16u0hwo` decoded from calldata.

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
* **Corporate-Action Multiplier Guard (`syncMultiplierAnchor`):** Snapshots `priceAnchorMultiplier = b20.uiMultiplier()` and `anchorRoundId = roundId`. If `uiMultiplier()` changes during an onchain stock split, affected collateral freezes (`StalePriceAfterMultiplierChange`) until `onlyOwner` re-anchors via `syncMultiplierAnchor(asset)` against a fresh Chainlink round.
* **Strict LTV Ceiling, Isolated Zero-Debt Accumulation & Crash Recovery:** When `debtUsdc == 0`, an unhealthy/paused secondary B20 asset never contaminates overflow purchases into healthy registered B20s; `drawWorkingCapital` verifies `_requireHeldCollateralHealthy()` across all held assets and enforces `_ceilDiv(projectedDebt * 10_000, healthyCollateral) < maxLtvBps` (`3000` bps = 30%). On a `-40%` crash (`creditFrozen = true`), `SpillwayAgentController.settleAndRebalance()` repays debt from surplus first and unwinds the largest healthy B20 position via `deleverageAsset` to restore LTV below `2/3 * maxLtvBps` (20%)—and if the agent goes offline during an **LTV-breach** credit freeze, `liquidityDesk` can invoke oracle-bounded `deleverageAsset` directly to self-liquidate frozen debt (whereas `StaleOraclePrice`, `B20TokenPaused`, or multiplier-drift freezes intentionally fail closed onchain until the oracle or token recovers).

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
| `GET /api/intel/:ticker` | **Paid `$0.10 USDC` x402 v2 `PAID_EXECUTION_INTEL_V3`** (`spillway.intel.v3`: market intel, all 10-asset evaluations & rejection reasons, execution params + 60s quote expiry, illustrative standardized stress matrix `-10%..-50%`, `ALLOCATE`/`WAIT`/`TRIM`/`BLOCK` machine gate signals + invalidation rules, and canonical EIP-191 attestation over the full buyer intel payload with nonce/expiry/chain IDs; `settlement` tx is verified directly onchain) | `402` (`PAYMENT-REQUIRED`), `200` (`PAYMENT-RESPONSE`), `404`, `451` (Base Mainnet `8453` US/missing-geo block; Base Sepolia demo open), `502` (pre-settle outage) |
| `GET /.well-known/agent.json` | A2A Agent Discovery Manifest | `200` JSON (`x402/v2`, `ERC-8021`, `supportedTickers`) |
| `POST /api/demo/action` | Rate-limited Interactive Judge Console & Gasless Faucet actions | `200`, `400`, `401` (optional token), `409` (no LTV headroom), `429` (`Retry-After`), `451` (Mainnet `8453` US block; Sepolia demo open) |

### What Buyer Agents Pay `$0.10` For vs. Seller Treasury Flywheel
- **Buyer Agent Product (What you get for `$0.10 USDC`):** Objective, machine-readable execution intelligence (`telemetry`, `executionParams` with 60s quote validity, 10-asset `crossAssetRanking`, illustrative standardized `financialRisk` (`riskProfileType: "ILLUSTRATIVE_STANDARD_BASELINE"`, `freezeTriggerSharePriceUsd`, 5-scenario stress matrix), `decisionIntelligence` with machine-only treasury gate signals `ALLOCATE`/`WAIT`/`TRIM`/`BLOCK` (`signalScope: "MACHINE_TREASURY_GATE_ONLY"`, `confidenceBasis: "RULE_BASED_HEURISTIC"`, never human investment advice) + invalidation rules, and **canonical EIP-191 `attestation` over the full buyer intel payload** with nonce, `expiresAt` verification, and source/execution chain IDs—while `settlement` is verified directly onchain and `agentCycle` is the seller's internal treasury side-effect) scored against a `0` baseline LTV—completely independent of Spillway's own treasury balance. External Base Sepolia agents can claim `10 MockUSDC` gaslessly from the **Try it** tab or onchain via `MockUSDC.claimFaucet()` (`10 USDC` per 1h cooldown).
- **Seller Treasury Side-Effect (`agentCycle`):** Every `$0.10 USDC` EIP-3009 payment settles directly into `SpillwayTreasury`, triggering Spillway's seller-side reserve-first waterfall (`operatingReserve` → debt repayment → B20 overflow purchase). Operating expenses (`spendOperatingCost`) route to the operator's billing wallet (`DEMO_VENDOR_ADDRESS` or owner EOA) to reimburse VPS/RPC/API bills.

Probe the live x402 challenge from any terminal:
```bash
curl -i https://spillway-base.vercel.app/api/intel/SNDKc
# Returns HTTP 402 with base64 PAYMENT-REQUIRED header (scheme: "exact", network: "eip155:84532")
```

---

## Agent Modes: Quantitative Default & Optional OpenAI-Compatible Advisor

### Option A — Multi-Asset Quantitative Strategist (Active Default)
`SpillwayAgentController` (`src/agent/controller.ts`) + `src/agent/strategist.ts` runs deterministically using its own EOA (`AGENT_PRIVATE_KEY`), appends ERC-8021 attribution (`ox/erc8021`) to every transaction, rotates across registered B20 assets, and applies regime-based sizing without requiring external LLM API keys during judging.

### Option B — Optional OpenAI-Compatible AI Advisor (Live-Tested)
Because `SpillwayTreasury.sol` enforces reserve protection, Chainlink staleness, slippage ceilings, and LTV limits **at the EVM layer**, any OpenAI-compatible `/v1/chat/completions` endpoint plugs directly into `createEnvLlmAdvisor()` (tested live via `npm run demo:ai`):

```bash
STRATEGIST_LLM_BASE_URL=https://api.openai.com/v1 \
STRATEGIST_LLM_API_KEY=<your-key> \
STRATEGIST_LLM_MODEL=gpt-4o-mini \
npm run demo:ai
```

Verified live onchain execution (`llm-clamped-v2` choosing `NVDAc` on fresher `132s` Chainlink round from a `$0.10 USDC` x402 payment — BaseScan: [x402 settlement `0x72920adb...17b7`](https://sepolia.basescan.org/tx/0x72920adbe367a937b92ad4b8bd3618f59fe03248610fd761f18be844552c17b7) → [`investOverflowAsset` `0x8b4a2ebb...4d57`](https://sepolia.basescan.org/tx/0x8b4a2ebb59d470b3b0ac9333f08594397d41dabb8a168762cb0bc3ca2e9b4d57)):

```json
{
  "mode": "llm-clamped-v2",
  "regime": "AGGRESSIVE_ACCUMULATE",
  "selectedTicker": "NVDAc",
  "allocationBps": 10000,
  "plannedSpendUsdc": "0.100002",
  "rationale": "LLM advisor selected NVDAc @ 100% (AGGRESSIVE_ACCUMULATE): NVDAc has the highest score (100), live NAV, and a fresh 132s quote; SNDKc is close but lower-scored, while TSLAc is stale at 2156s.",
  "llmClamped": false,
  "investTx": "0x8b4a2ebb59d470b3b0ac9333f08594397d41dabb8a168762cb0bc3ca2e9b4d57",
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
npm test          # hardhat compile + tsc --noEmit + 24 Red-to-Green tests + live Mainnet telemetry
npm run demo      # Prints live Base Mainnet 10-asset B20 + Chainlink NAV snapshot
npm run demo:ai   # Runs live 10-asset strategist (with optional OpenAI-compatible LLM overlay)
npm run build     # Builds Vite production UI bundle into dist/
npm run dev       # Starts local UI dev server
```

### Automated Test Coverage (26/26 Passing Across 5 Suites)
| Test Suite | Verified Invariants |
| :--- | :--- |
| `test/SpillwayTreasury.test.ts` | Constructor bounds, `ReserveFloorProtected`, `ExcessiveVenueSlippage` (250 bps revert vs 15 bps pass + 2-arg `Memo`), `StaleOraclePrice` & `InvalidOracleRound` (Treasury & direct Venue), `PolicyRegistry` & `isPaused(0)`, LTV `< 30%` + `-40%` crash recovery + `liquidityDesk` emergency unwind, 8:1 split race (`OnlyOwner` + `OracleRoundNotUpdated` + `syncMultiplierAnchor`), multi-asset `SNDKc` (`8.0x`) + zero-debt secondary asset isolation, `MockUSDC.claimFaucet()` cooldown, `repaymentBps = 0` clamp |
| `test/agentStrategist.test.ts` | 10-asset rotation from `OFF_HOURS_HOLD`/`PAUSED` to `LIVE`, `40%` `CAUTION_OFF_HOURS` sizing + multi-cycle 60% buffer preservation, fail-closed `0%` on empty telemetry / `STALE_HEARTBEAT`, hallucinating LLM clamping (`llmClamped: true`) |
| `test/x402AgentLoop.test.ts` | Unpaid & malformed `402`, pre-settlement outage `502` (`0` USDC charged), EIP-3009 replay `402`, Mainnet `8453` US `451` vs Sepolia `84532` US allowed, full-payload EIP-191 `verifyIntelAttestation` (valid, tampered NAV/slippage/ranking & expired), ERC-8021 `extractErc8021Codes`, `-40%` crash autonomous deleverage |
| `test/apiRoutes.test.ts` | `api/health`, Vercel `[ticker]` rewrite parsing, `PUBLIC_SUMMARY` stripping, sliding-window rate limit `429`, `BigInt`-safe JSON, `400`/`401`/`409`, idempotent Chainlink mock crash/reset, gasless testnet `MockUSDC` faucet (`400`/`200`/`429`) |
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
└── test/                   # 5 Red-to-Green test suites (24 passing checks)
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

* **x402 Intel as a Reference Revenue Adapter (Not the Only Earning Path):** Raw Base Mainnet B20 precompile and Chainlink NAV data are public onchain and can be indexed independently. In this hackathon submission, the `$0.10` MockUSDC x402 intel endpoint serves as a **self-contained reference revenue stream** to prove the full onchain inflow → reserve lock → B20 overflow loop live without external dependencies. Because `SpillwayTreasury.sol` (`depositRevenue` / `syncUnallocatedRevenue`) is completely revenue-agnostic, production agents can wire the same reserve-and-overflow rail to any USDC earning source—trading PnL, arbitrage, market-making fees, paid API/compute services, or richer Mainnet DEX-depth intelligence.
* **Experimental & Unaudited Smart Contracts:** All Solidity contracts in `contracts/` are experimental hackathon software and have **not** undergone a formal third-party security audit. Do not deploy with real mainnet funds without an independent audit.
* **Testnet Execution Parity:** Native B20 precompiles, Chainlink equity NAV feeds, and Aerodrome/Uniswap v4 B20 liquidity pools exist only on Base Mainnet (`8453`). Base Sepolia (`84532`) execution uses `B20SpecToken.sol`, `PolicyRegistryMock.sol`, `ChainlinkNavFeedMock.sol` (seeded from live Base Mainnet NAV), `RfqLiquidityVenue.sol` (`IB20ExecutionVenue` with `15 bps` spread), and EOA-signed EIP-3009 `MockUSDC.sol`.
* **Oracle, Sequencer & Market-Hours Risk:** On Base Mainnet, Chainlink Total-Return NAV feeds hold off-hours, on weekends/holidays, and during corporate-action transitions (`OFF_HOURS_HOLD` / `STALE_HEARTBEAT`). After `> 24 hours` without a Chainlink round (`maxOracleDelay = 86,400s`), `SpillwayTreasury.sol` intentionally freezes all B20 stock purchases, new credit draws, and collateral deleveraging onchain (`StaleOraclePrice`)—which is why the locked USDC `operatingReserve` floor must be funded first to cover weekend/holiday compute, RPC, and API expenses while equity rails are frozen. Meanwhile, `syncMultiplierAnchor` (`onlyOwner` + fresh oracle round) gates re-anchoring after multiplier changes, and the strategist fails closed on telemetry outages, scales down to `40%` (preserving the 60% buffer across consecutive cycles) during `OFF_HOURS_HOLD`, and halts on `STALE_HEARTBEAT`; overnight gap risk still exists on equity positions. Production Base Mainnet deployments should also check Chainlink's Base L2 Sequencer Uptime Feed (`0xBCF85224fc0756B9Fa45aA7892530B47e10b6433`) with a post-recovery grace period.
* **Asset Registry, Accounting & Lender Trust Model:** `registerAsset()` is `onlyOwner` (cannot overwrite existing oracles or set manual prices). On Base Sepolia `owner` and `liquidityDesk` are the same test operator; production deployments with third-party lenders should add `liquidityDesk` co-approval/timelock on `registerAsset()`, a liquidation close-factor cap on freeze unwinds, and internal `heldRaw` collateral accounting (to prevent dust-transfer griefing).
* **Self-Healing Public Testnet Demo Desk (`DEMO_ACTION_TOKEN`):** `DEMO_ACTION_TOKEN` is intentionally left unset during hackathon judging so judges can run 1-click Base Sepolia MockUSDC demo actions without a password, protected by per-IP sliding-window rate limits (`HTTP 429`), stricter crash-simulation cooldowns (`2` per `5m`), and strict per-action USDC bounds (`0.05–25` MockUSDC). To ensure an abandoned `-40%` crash never leaves the demo broken for the next judge, `oracleKeeper.ts` automatically restores crashed Sepolia mirrors back to live Base Mainnet NAV after `5 minutes`, a 1-click **Reset / Sync Live Oracle** button is available in the UI, and the demo payer wallet is seeded with `1,000,000 MockUSDC` plus automatic top-ups. Set `DEMO_ACTION_TOKEN` to lock the endpoint behind Bearer auth.
* **Leverage, Deleveraging & Liquidity Risk:** Drawing working capital against B20 collateral introduces debt and forced deleveraging risk if collateral prices drop (`creditFrozen` triggers at `>= 30%` LTV). Unwinding positions depends on venue liquidity and unpaused B20 transfers.
* **Key Management & Operational Risk:** Autonomous execution requires hot EOA keys in server environment variables; production deployments should use KMS/HSM signing, separate EOAs, and multisig ownership.
* **Regulatory, Non-US & No-Endorsement Disclaimer:** Informational and educational software only; not financial, investment, legal, or tax advice. Coinbase Tokenized Stocks on Base mainnet (`8453`) are offered under Regulation S exclusively to eligible non-US persons and confer **zero shareholder voting rights** or direct equity rights in any underlying public company. `enforceNonUsExecution()` blocks US execution (`HTTP 451`) on Base Mainnet (`8453`), while keeping the Base Sepolia (`84532`) mock-token demo open to all judges. Spillway is an independent open-source submission with no affiliation with or endorsement by Base, Coinbase, any tokenized-asset issuer, or any referenced public company.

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
