import type { TreasuryHealth } from "../types.js";

interface SpillwayHeroVisualProps {
  health?: TreasuryHealth;
  builderCode?: string;
}

export function SpillwayHeroVisual({ health, builderCode }: SpillwayHeroVisualProps) {
  const reserve = Number(health?.operatingReserve ?? 10);
  const floor = Number(health?.operatingReserveFloor ?? 10);
  const ratio = floor > 0 ? Math.min(1, Math.max(0, reserve / floor)) : 1;
  const isOverflowOpen = reserve >= floor && floor > 0;
  const b20Shares = health?.b20UiShares ?? "0.03360779";
  const collateral = health?.collateralValueUsdc ?? "5.00";
  const ltvPct = health ? (health.currentLtvBps / 100).toFixed(2) : "0.00";
  const maxLtvPct = health ? (health.maxLtvBps / 100).toFixed(0) : "30";

  // Basin geometry: inner height = 116px (from y=92 to y=208)
  const basinMaxH = 116;
  const fillH = Math.round(basinMaxH * ratio);
  const fillY = 208 - fillH;

  return (
    <figure className="hero-visual" aria-label="Spillway architectural reserve-first weir schematic">
      <svg viewBox="0 0 480 340" className="hero-svg" role="img">
        {/* Background architectural datum lines */}
        <line x1="24" y1="56" x2="456" y2="56" stroke="#1d2842" strokeWidth="1" />
        <line x1="24" y1="248" x2="456" y2="248" stroke="#1d2842" strokeWidth="1" />

        {/* Header metadata */}
        <text x="24" y="42" fill="#8b96ad" fontSize="11" fontFamily="JetBrains Mono, monospace">
          SPILLWAY WATERFALL // BASE SEPOLIA
        </text>
        <text
          x="456"
          y="42"
          fill={isOverflowOpen ? "#22c55e" : "#c49a6c"}
          fontSize="11"
          fontFamily="JetBrains Mono, monospace"
          textAnchor="end"
        >
          {isOverflowOpen ? "GATE OPEN" : "FILLING RESERVE"}
        </text>

        {/* x402 Inflow Conduit */}
        <rect x="24" y="92" width="76" height="36" fill="#0f172a" stroke="#283554" strokeWidth="1" />
        <text x="62" y="108" fill="#ffffff" fontSize="11" fontFamily="JetBrains Mono, monospace" textAnchor="middle">
          x402 IN
        </text>
        <text x="62" y="122" fill="#8b96ad" fontSize="10" fontFamily="JetBrains Mono, monospace" textAnchor="middle">
          USDC
        </text>
        <line x1="100" y1="110" x2="132" y2="110" stroke="#0052ff" strokeWidth="2" />

        {/* Stage 1: Operating Reserve Basin */}
        <rect x="132" y="92" width="144" height="116" fill="#080d1a" stroke="#314166" strokeWidth="1" />
        <rect
          x="133"
          y={fillY}
          width="142"
          height={fillH}
          fill={isOverflowOpen ? "rgba(15, 123, 75, 0.28)" : "rgba(196, 154, 108, 0.24)"}
        />
        {/* Copper Weir Crest Lock Line */}
        <line x1="126" y1="92" x2="282" y2="92" stroke="#c49a6c" strokeWidth="1.5" />
        <text x="204" y="82" fill="#c49a6c" fontSize="10" fontFamily="JetBrains Mono, monospace" textAnchor="middle">
          FLOOR LOCK · {floor.toFixed(0)} USDC
        </text>
        <text x="204" y="144" fill="#ffffff" fontSize="16" fontFamily="JetBrains Mono, monospace" fontWeight="600" textAnchor="middle">
          {reserve.toFixed(2)} USDC
        </text>
        <text x="204" y="162" fill="#8b96ad" fontSize="10" fontFamily="JetBrains Mono, monospace" textAnchor="middle">
          OPERATING RESERVE
        </text>

        {/* Overflow Spillway Weir Crest -> Vault */}
        <path
          d="M 276 98 L 318 98 L 318 148 L 340 148"
          fill="none"
          stroke={isOverflowOpen ? "#0052ff" : "#283554"}
          strokeWidth={isOverflowOpen ? "2" : "1"}
          strokeDasharray={isOverflowOpen ? undefined : "4 4"}
        />
        <text x="309" y="88" fill="#8b96ad" fontSize="10" fontFamily="JetBrains Mono, monospace" textAnchor="middle">
          OVERFLOW
        </text>

        {/* Stage 2: B20 Stock Vault */}
        <rect x="340" y="92" width="116" height="116" fill="#0f172a" stroke={isOverflowOpen ? "#0052ff" : "#314166"} strokeWidth="1" />
        <text x="398" y="136" fill="#ffffff" fontSize="15" fontFamily="JetBrains Mono, monospace" fontWeight="600" textAnchor="middle">
          {Number(b20Shares).toFixed(4)}
        </text>
        <text x="398" y="154" fill="#93c5fd" fontSize="11" fontFamily="JetBrains Mono, monospace" textAnchor="middle">
          NVDAc SHARES
        </text>
        <text x="398" y="176" fill="#8b96ad" fontSize="10" fontFamily="JetBrains Mono, monospace" textAnchor="middle">
          ${collateral} COLLATERAL
        </text>

        {/* Bottom Architectural Footer Bar */}
        <text x="24" y="274" fill="#8b96ad" fontSize="11" fontFamily="JetBrains Mono, monospace">
          CREDIT LTV: {ltvPct}% / {maxLtvPct}% MAX
        </text>
        <text x="456" y="274" fill="#8b96ad" fontSize="11" fontFamily="JetBrains Mono, monospace" textAnchor="end">
          ERC-8021: {builderCode || "bc_p16u0hwo"}
        </text>
        <text x="24" y="302" fill="#5b6680" fontSize="10" fontFamily="JetBrains Mono, monospace">
          ReserveFloorProtected() · CollateralLtvExceeded() · StalePriceAfterMultiplierChange()
        </text>
      </svg>
    </figure>
  );
}
