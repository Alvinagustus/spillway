# Spillway

**x402 revenue fills the operating reserve first. Only the overflow buys B20 tokenized stocks on Base.**

Built for **Base Builder Quest — Stocks Maxxing Season** (**Track 2: Agentic Stock Finance**, covering **2.1 Agents that earn their stock treasury** and **2.3 Stock-backed working capital for agents**).

---

## Architecture

```mermaid
flowchart LR
    Client["External Agent / Buyer"] -->|"1. GET /api/intel/:ticker"| X402["x402 HTTP 402 Gate"]
    X402 -->|"2. EIP-3009 USDC Settlement"| Treasury["SpillwayTreasury.sol (Base)"]
    X402 -->|"3. Live B20 + Chainlink NAV (Base Mainnet)"| Client
    Treasury -->|"First: Fill Floor"| Reserve["Operating Reserve (Locked)"]
    Treasury -->|"Second: Repay Debt (50%)"| Credit["Working Capital Line (<=30% LTV)"]
    Treasury -->|"Overflow Only"| B20["B20 Stock Treasury + Memo + ERC-8021"]
```

### Dual-Network Design (Live Data + Safe Testnet Execution)
* **Base Mainnet (Chain `8453`, Read-Only Live):** Batched `multicall` reads all **10 Coinbase B20 precompiles** (`NVDAc`, `SNDKc`, `SPCXc`, `TSLAc`, `AAPLc`, `METAc`, `GOOGLc`, `AMZNc`, `MSFTc`, `MSTRc`) + their **Chainlink Total-Return NAV Feeds**, detecting active corporate actions (`SNDKc` 8.0x split, `NVDAc` dividend drift) and off-hours/stale oracle holds.
* **Base Sepolia (Chain `84532`, Live Onchain Execution):** Settles x402 EIP-3009 USDC payments, enforces the hard `ReserveFloorProtected` smart contract guardrail, logs 2-arg `Memo(caller, memo)` receipts, appends **ERC-8021 Builder Codes** (`ox/erc8021`) to agent transactions, and manages capped working-capital debt & collateral-drop deleveraging.

---

## Quick Tryout (< 2 Minutes)

```bash
git clone <repo-url>
cd spillway
npm install
npm test      # Compiles Solidity, typechecks TS, runs 16 Red-to-Green tests + live Mainnet telemetry
npm run demo  # Prints live Base Mainnet B20 + Chainlink NAV snapshot
```

Run the local UI:
```bash
npm run dev
```

---

## Agent Architecture: Option A (Hackathon Submission) vs. Option B (Plug-In LLM)

### Option A — Deterministic Autonomous Agent (Active in This Submission)
* `SpillwayAgentController` (`src/agent/controller.ts`) operates deterministically with its own EOA (`AGENT_PRIVATE_KEY`), A2A discovery manifest (`/.well-known/agent.json`), and **ERC-8021 Builder Code** attribution (`src/agent/builderCode.ts`).
* **Why Option A for production financial rails:** zero LLM hallucinations on `decimals = 8` vs `6` math, zero API quota failures during judging, and strict onchain guardrails (`ReserveFloorProtected`, `CollateralLtvExceeded`, `StalePriceAfterMultiplierChange`).

### Option B — Plugging In an AI / LLM Analyst (Gemini, Claude, or OpenAI)
Because `SpillwayTreasury.sol` enforces all financial invariants **onchain**, you can plug any LLM (e.g., via Vercel AI SDK) directly in front of `SpillwayAgentController` to generate natural-language equity research or choose which B20 ticker to accumulate—without trusting the LLM with raw reserve funds:

```ts
// Example: plugging Vercel AI SDK into SpillwayAgentController
import { generateText } from "ai";
import { fetchAllB20Telemetry } from "./src/b20/telemetry.js";

const market = await fetchAllB20Telemetry();
const { text: brief } = await generateText({
  model: "google/gemini-2.5-flash",
  prompt: `Summarize corporate-action & NAV staleness risks from: ${JSON.stringify(market)}`,
});
// Treasury execution still passes through SpillwayAgentController -> SpillwayTreasury.sol
// If the LLM attempts to spend Operating Reserve, the EVM reverts with ReserveFloorProtected().
```

---

## Base Sepolia Deployment & Vercel Hosting

1. **Deploy contracts to Base Sepolia:**
   ```bash
   # Set DEPLOYER_PRIVATE_KEY (and optional AGENT_PRIVATE_KEY, DEMO_PAYER_PRIVATE_KEY)
   npm run deploy:sepolia
   ```
2. **Configure Vercel Environment Variables:**
   Copy the printed non-secret contract addresses (`CHAIN_ID`, `TREASURY_ADDRESS`, `USDC_ADDRESS`, `B20_ADDRESS`, `BASE_REFERENCE_PRICE_USDC`, `BASE_BUILDER_CODE`, `INTEL_PRICE_USDC`) plus `AGENT_PRIVATE_KEY`, `FACILITATOR_PRIVATE_KEY`, `DEPLOYER_PRIVATE_KEY`, and `DEMO_PAYER_PRIVATE_KEY` into your Vercel project settings, then deploy.
3. **Verify ERC-8021 Attribution:** Paste any agent transaction hash into the [Base Builder Code Checker](https://builder-code-checker.vercel.app/).

---

## Known Limitations & Compliance Notice

* **Testnet Mock Assets:** Coinbase B20 precompiles exist natively on Base Mainnet only; Base Sepolia execution uses `B20SpecToken.sol`, `PolicyRegistryMock.sol`, and EIP-3009 `MockUSDC.sol` matching live Base Mainnet ABIs.
* **Non-US & No Voting Rights:** Informational telemetry only; not investment, legal, or tax advice. Coinbase Tokenized Stocks on Base are offered under Regulation S exclusively to eligible non-US persons and confer zero shareholder voting rights. US-originated execution requests are blocked with HTTP `451`.
