# Spillway

**x402 revenue fills the operating reserve first. Only the overflow buys B20 tokenized stocks on Base.**

- **Live Web App:** https://spillway-base.vercel.app
- **A2A Agent Card:** https://spillway-base.vercel.app/.well-known/agent.json

Spillway is an onchain treasury, working-capital rail, and paid B20 intelligence service built for **Base Builder Quest — Stocks Maxxing Season** (**Track: Agentic Stock Finance**).

---

## Why Spillway Exists

Autonomous agents earning USDC via x402 and holding tokenized equities on Base break under naive ERC-20 assumptions:

1. **Unfunded Compute Death Spiral:** If an agent sweeps 100% of revenue into equities, operating costs (RPC, hosting, APIs) fail when revenue dips.
2. **B20 Decimal & Corporate-Action Traps:** Live Base Mainnet Coinbase B20 precompiles use **`decimals = 8`** (vs. USDC `6`), active **`uiMultiplier()`** factors (`SNDKc` at `8.00000000x` from an 8:1 split; `NVDAc`, `METAc`, `AAPLc`, `GOOGLc` at `1.0003x–1.0005x`), `uint8[] pausedFeatures()`, and `uint64` policy checks on Base's `PolicyRegistry` singleton (`0x8453000000000000000000000000000000000002`).
3. **Frozen Off-Hours Oracles:** Chainlink Total-Return NAV feeds freeze nights, weekends, and during corporate-action transitions (`OFF_HOURS_HOLD` / `STALE_HEARTBEAT`).

Spillway solves both sides: it **monetizes live Base Mainnet B20 + Chainlink NAV telemetry via HTTP 402 (x402)** and routes every earned USDC through an **onchain reserve-first treasury & LTV-capped credit line** on Base.

---

## Live Base Sepolia Deployment & Verified Onchain Proofs

All contracts are deployed and verified end-to-end on **Base Sepolia (Chain ID `84532`)** with **ERC-8021 Agent Builder Code `bc_p16u0hwo`**:

| Component | Address / Value | Explorer |
| :--- | :--- | :--- |
| **`SpillwayTreasury`** | `0xc21c82b606b300eeea2d94bd39cf6433cfe035a8` | [BaseScan](https://sepolia.basescan.org/address/0xc21c82b606b300eeea2d94bd39cf6433cfe035a8) |
| **`MockUSDC` (EIP-3009 v2)** | `0xc213bc03bf2c24b2aff8f55968d4bc17e2d0cd27` | [BaseScan](https://sepolia.basescan.org/address/0xc213bc03bf2c24b2aff8f55968d4bc17e2d0cd27) |
| **`B20SpecToken` (`NVDAc`)** | `0xa9d00b47103808c3a0ad2ee8543f556558184007` | [BaseScan](https://sepolia.basescan.org/address/0xa9d00b47103808c3a0ad2ee8543f556558184007) |
| **`PolicyRegistryMock`** | `0xe9923e1cfeb308bd122cc45bcaf7675126ed3282` | [BaseScan](https://sepolia.basescan.org/address/0xe9923e1cfeb308bd122cc45bcaf7675126ed3282) |
| **ERC-8021 Builder Code** | `bc_p16u0hwo` | [Builder Code Checker](https://builder-code-checker.vercel.app/) |

### Verified Live Base Sepolia Execution Sequence
1. **Negative Proof (`operatingReserve = 5 USDC < 10 USDC floor`):** Simulating `investOverflow()` reverts onchain with `ReserveFloorProtected(10000000, 0)`.
2. **x402 Revenue Fill (`SNDKc` intel, `5 USDC`):** EIP-3009 settlement [`0xd8ce6247...91bb51`](https://sepolia.basescan.org/tx/0xd8ce624774ef37baac2dbc759a17064a592cbe5bedf584ca04eba5715891bb51) → `syncUnallocatedRevenue` [`0xe790d960...3cdf85`](https://sepolia.basescan.org/tx/0xe790d9603991ba345af87fa7543f0ce1c294ce95b3b9d58c3afb2c4dc03cdf85) fills `operatingReserve` to `10 USDC` (ERC-8021 `bc_p16u0hwo` decoded from calldata).
3. **x402 Overflow Equity Purchase (`SPCXc` intel, `5 USDC`):** EIP-3009 settlement [`0x53b0f5db...25784`](https://sepolia.basescan.org/tx/0x53b0f5db13394d62791be6733a7cf3afb46b7eed96a845b1edabdf4e20525784) → `syncUnallocatedRevenue` [`0xb2a92654...dc7bcc`](https://sepolia.basescan.org/tx/0xb2a9265464dba1fbace2481838bae0174cf625cac23ccc20d8bf28afc4dc7bcc) → `investOverflow` [`0x6662890b...07115`](https://sepolia.basescan.org/tx/0x6662890b87b583923d8e856982cfc4f87961621877fb2a21ff8c25d5d2207115) purchases **`0.03360779 NVDAc`** (`$4.999998` collateral) while leaving `10 USDC` locked in `operatingReserve`.

---

## System Architecture & Onchain Mechanics

```mermaid
flowchart LR
    Buyer["External Agent / Client"] -->|"1. GET /api/intel/:ticker"| Gate["x402 HTTP 402 Gate"]
    Gate -->|"2. Read Live Telemetry (Pre-Settle)"| Mainnet["Base Mainnet B20 + Chainlink NAV"]
    Gate -->|"3. EIP-3009 USDC transferWithAuthorization"| Treasury["SpillwayTreasury.sol (Base Sepolia)"]
    Treasury -->|"Stage 1: Fill Floor"| Reserve["Operating Reserve (Locked)"]
    Treasury -->|"Stage 2: 50% Debt Service"| Debt["Working-Capital Credit (<=30% LTV)"]
    Treasury -->|"Stage 3: Overflow Only"| Stock["B20 Stock + Memo + ERC-8021"]
```

### 1. Three-Stage Revenue Waterfall (`_routeRevenue`)
Every USDC entering `SpillwayTreasury` (via `depositRevenue` or x402 direct settlement + `syncUnallocatedRevenue`) is routed deterministically:
1. **Operating Reserve Floor First:** Fills `operatingReserve` up to `operatingReserveFloor`. `investOverflow` hard-reverts with `ReserveFloorProtected` if `operatingReserve < operatingReserveFloor` or `usdcAmount > investableSurplus`.
2. **Automatic Debt Service:** If `debtUsdc > 0` and `repaymentBps > 0` (`5000` bps = 50%), routes `min(debtUsdc, (remaining * repaymentBps) / 10_000)` to `liquidityDesk`.
3. **Investable Surplus:** Only remaining overflow enters `investableSurplus` for B20 equity accumulation.

### 2. Precision, Anti-Dust, & Corporate-Action Invariants
* **Cross-Decimal Accounting:** `SHARE_UNIT = 1e8` (B20), `1e6` (USDC), `WAD = 1e18` (`uiMultiplier`).
* **Zero Dust Bleed (`investOverflow`):** Converts `usdcAmount → uiShares → rawAmount` (floor), rejects `rawAmount == 0 || rawAmount < minRawAmount`, then computes `effectiveUsdc = ceilDiv(toUIAmount(rawAmount) * referencePriceUsdc, SHARE_UNIT)` so `investableSurplus` is debited only for actual shares received.
* **Anti-Phantom Collateral (`priceAnchorMultiplier`):** Stores `b20.uiMultiplier()` whenever `referencePriceUsdc` is set. If an onchain stock split or multiplier update occurs (`uiMultiplier() != priceAnchorMultiplier`), `investOverflow`, `drawWorkingCapital`, and `deleverageB20` revert with `StalePriceAfterMultiplierChange` until the reference price is re-anchored.
* **Strict LTV Ceiling (`drawWorkingCapital`):** Enforces `_ceilDiv(projectedDebt * 10_000, collateralValue) < maxLtvBps` (`3000` bps = 30%). `SpillwayAgentController.ensureWorkingCapital()` clamps draws to `floor(collateralValue * (maxLtvBps - 1) / 10_000) - debtUsdc` so auto-draws never hit `CollateralLtvExceeded`.
* **Crash Recovery (`settleAndRebalance`):** When `currentLtvBps >= maxLtvBps` (`creditFrozen = true`), incoming revenue repays debt from surplus first (`repayDebt`) and algebraically unwinds the minimum B20 collateral (`deleverageB20`) to restore LTV below `2/3 * maxLtvBps` (20%).

### 3. Live Base Mainnet B20 + Chainlink NAV Parity (`src/b20/`)
`fetchAllB20Telemetry()` executes **1 batched `multicall`** (90 subcalls) against `https://mainnet.base.org` covering all 10 Coinbase B20 precompiles (`NVDAc`, `METAc`, `AAPLc`, `GOOGLc`, `AMZNc`, `MSFTc`, `MSTRc`, `SNDKc`, `SPCXc`, `TSLAc`) and their Chainlink Total-Return NAV feeds:
* `tokenNavUsd`: Chainlink `latestRoundData()` price.
* `impliedSharePriceUsd`: `(answer * WAD) / uiMultiplier` (e.g., `SNDKc` NAV `$736.68` / `8.00000000` = `$92.08` per underlying share).
* `navStatus`: `LIVE` (`<= 1h`), `OFF_HOURS_HOLD` (`1h–24h`), or `STALE_HEARTBEAT` (`> 24h`).
* `pausedFeatures` (`uint8[]`) and `isPaused(0)` matching `base/base-std` `IB20`.

---

## HTTP & x402 API Reference

| Method & Path | Purpose | Key Headers / Status Codes |
| :--- | :--- | :--- |
| `GET /api/health` | Runtime & network readiness | `200` JSON |
| `GET /api/telemetry` | Live Base Mainnet 10-asset B20 + Chainlink NAV | `200` JSON (`s-maxage=15`), `502` on RPC error |
| `GET /api/treasury` | Live Base Sepolia `getHealth()` + recent event hashes | `200` JSON (`no-store`), `503` if unconfigured |
| `GET /api/intel/:ticker` | **x402 v2 Paid B20 Intel Endpoint** | `402` (`PAYMENT-REQUIRED`), `200` (`PAYMENT-RESPONSE`), `404`, `451` (US blocked), `502` (pre-settle RPC outage) |
| `GET /.well-known/agent.json` | A2A Agent Discovery Manifest | `200` JSON (`x402/v2`, `ERC-8021`, `supportedTickers`) |
| `POST /api/demo/action` | Interactive Judge Console actions | `200`, `400` (bounds/JSON), `401` (optional token), `409` (no LTV headroom), `451` (US blocked) |

Probe the live x402 challenge from any terminal:
```bash
curl -i https://spillway-base.vercel.app/api/intel/NVDAc
# Returns HTTP 402 with base64 PAYMENT-REQUIRED header (scheme: "exact", network: "eip155:84532")
```

---

## Agent Modes: Option A (Submission) vs. Option B (Plug-In LLM)

### Option A — Deterministic Autonomous Agent (Active in This Submission)
`SpillwayAgentController` (`src/agent/controller.ts`) runs deterministically using its own EOA (`AGENT_PRIVATE_KEY`), appends ERC-8021 attribution (`ox/erc8021`) to every transaction, and enforces all financial bounds without relying on external LLM API keys or stochastic outputs during judging.

### Option B — Plugging In Any AI Agent Framework (Framework-Agnostic)
Because `SpillwayTreasury.sol` enforces reserve protection, LTV limits, and corporate-action freezes **at the EVM layer**, Spillway is completely framework-agnostic—you are not tied to any single AI SDK. Any strategist (**Coinbase AgentKit**, direct provider SDKs like `@google/genai` / `openai` / `@anthropic-ai/sdk`, **LangGraph**, **ElizaOS**, **CrewAI**, **Vercel AI SDK**, or a custom Node/Python agent) can be wired in front of `SpillwayAgentController` without trusting the model with reserve funds (minimal example below):

```ts
import { generateText } from "ai";
import { fetchAllB20Telemetry } from "./src/b20/telemetry.js";
import { loadSpillwayRuntime } from "./src/server/runtime.js";

const market = await fetchAllB20Telemetry();
const runtime = await loadSpillwayRuntime();

const { text: analystBrief } = await generateText({
  model: "google/gemini-2.5-flash",
  prompt: `Identify corporate-action and stale-NAV risks across these Base B20 assets: ${JSON.stringify(market)}`,
});

// Even if an LLM hallucinates an overspend, SpillwayTreasury.sol hard-reverts with ReserveFloorProtected()
const cycle = await runtime.agent.settleAndRebalance("llm-analyst:cycle");
```

---

## Local Setup & Red-to-Green Verification (< 2 Minutes)

```bash
git clone https://github.com/Alvinagustus/spillway.git
cd spillway
npm install
npm test       # hardhat compile + tsc --noEmit + 16 Red-to-Green tests + live Mainnet telemetry
npm run demo   # Prints live Base Mainnet B20 + Chainlink NAV snapshot
npm run build  # Builds Vite production UI bundle into dist/
npm run dev    # Starts local UI dev server
```

### Automated Test Coverage (16/16 Passing)
| Test Suite | Verified Invariants |
| :--- | :--- |
| `test/SpillwayTreasury.test.ts` | Constructor bounds, `ReserveFloorProtected`, `ZeroOutputAmount` dust guard, `syncUnallocatedRevenue`, `PolicyRegistry` block & `isPaused(0)`, 2-arg `Memo`, `CreditFrozen`, `deleverageB20`, `StalePriceAfterMultiplierChange` on 8:1 split, `repaymentBps = 0` edge case |
| `test/x402AgentLoop.test.ts` | Unpaid & malformed `402` (never `503`), pre-settlement telemetry outage `502` with `0` USDC charged, EIP-3009 replay rejection (`402`), US geo-block (`451`), ERC-8021 `extractErc8021Codes` verification, `-40%` crash autonomous deleverage |
| `test/apiRoutes.test.ts` | `api/health`, Vercel `[ticker]` / `%5Bticker%5D` rewrite parsing, `BigInt`-safe JSON across all demo actions, `400` bounds & malformed JSON, `401` token gate, `409` zero-headroom, idempotent crash/restore |
| `test/b20Telemetry.test.ts` | Live Base Mainnet `multicall` across all 10 B20 precompiles + 10 Chainlink NAV feeds |

---

## Deployment & Repository Layout

```text
spillway/
├── api/                    # Vercel Fluid Compute Node.js handlers (health, telemetry, treasury, intel/[ticker], agent-card, demo/action)
├── contracts/              # Solidity 0.8.28 (SpillwayTreasury, B20SpecToken, PolicyRegistryMock, MockUSDC)
├── scripts/                # deploy-sepolia.ts (Base Sepolia deployer), demo.ts (CLI snapshot)
├── src/
│   ├── agent/              # ERC-8021 builderCode.ts + SpillwayAgentController (controller.ts)
│   ├── b20/                # Base Mainnet 10-asset registry + multicall Chainlink NAV telemetry
│   ├── compliance/         # Non-US geo-gate & Reg S disclosure
│   ├── server/             # Runtime & wallet loader
│   ├── ui/                 # React 19 + Vite Swiss Financial Ledger UI
│   └── x402/               # @x402/core + @x402/evm verification, settlement & client helper
└── test/                   # 4 Red-to-Green test suites
```

To deploy fresh contracts to Base Sepolia (reads `.env.local` automatically and funds `AGENT_PRIVATE_KEY` gas):
```bash
npm run deploy:sepolia
```

### Vercel Environment Variables
* **Public / Contract Config:** `CHAIN_ID=84532`, `BASE_SEPOLIA_RPC_URL`, `TREASURY_ADDRESS`, `USDC_ADDRESS`, `B20_ADDRESS`, `BASE_REFERENCE_PRICE_USDC`, `BASE_BUILDER_CODE`, `INTEL_PRICE_USDC=5000000`
* **Server-Only Secrets:** `AGENT_PRIVATE_KEY`, `FACILITATOR_PRIVATE_KEY`, `DEPLOYER_PRIVATE_KEY`, `DEMO_PAYER_PRIVATE_KEY`, optional `DEMO_ACTION_TOKEN`

---

## Risks, Known Limitations & Disclaimers

* **Experimental & Unaudited Smart Contracts:** `SpillwayTreasury.sol`, `B20SpecToken.sol`, `PolicyRegistryMock.sol`, and `MockUSDC.sol` are experimental hackathon software and have **not** undergone a formal third-party security audit. Do not deploy with real mainnet funds without an independent security audit.
* **Testnet Execution Parity:** Native B20 precompiles exist only on Base Mainnet; Base Sepolia execution uses `B20SpecToken.sol`, `PolicyRegistryMock.sol`, and EOA-signed EIP-3009 `MockUSDC.sol` (no ERC-1271/6492 smart-wallet signatures on `MockUSDC`).
* **Oracle & Market-Hours Risk:** `SpillwayTreasury.setReferencePrice()` is `onlyOwner`-controlled for deterministic `-40%` crash simulations on Base Sepolia. On Base Mainnet, Chainlink Total-Return NAV feeds freeze off-hours, on weekends/holidays, and during corporate-action transitions (`OFF_HOURS_HOLD` / `STALE_HEARTBEAT`); settling or liquidating against a frozen feed carries overnight gap risk.
* **Leverage, Deleveraging & Liquidity Risk:** Drawing working capital against B20 collateral introduces debt and forced deleveraging risk if collateral prices drop (`creditFrozen` triggers at `>= 30%` LTV). Unwinding B20 positions depends on counterparty (`liquidityDesk` or DEX) liquidity and unpaused B20 transfers.
* **Key Management & Operational Risk:** Autonomous execution requires hot EOA keys (`AGENT_PRIVATE_KEY`, `FACILITATOR_PRIVATE_KEY`) in server environment variables; production deployments should use KMS/HSM signing, separate EOAs, and multisig ownership.
* **Regulatory, Non-US & No-Endorsement Disclaimer:** Informational and educational software only; not financial, investment, legal, or tax advice. Coinbase Tokenized Stocks on Base are offered under Regulation S exclusively to eligible non-US persons and confer **zero shareholder voting rights** or direct equity rights in any underlying public company. US-originated execution requests are blocked (`HTTP 451`). Spillway is an independent open-source submission with no affiliation with or endorsement by Base, Coinbase, any tokenized-asset issuer, or any referenced public company.


---

## License

MIT License — see [LICENSE](./LICENSE) for details.
