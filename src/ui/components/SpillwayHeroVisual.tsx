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
  const b20Shares = Number(health?.b20UiShares ?? 0.03360779).toFixed(4);
  const collateralFormatted = Number(health?.collateralValueUsdc ?? 5).toFixed(2);
  const ltvPct = health ? (health.currentLtvBps / 100).toFixed(2) : "0.00";
  const maxLtvPct = health ? (health.maxLtvBps / 100).toFixed(0) : "30";

  // Basin geometry: inner height = 116px (from y=92 to y=208)
  const basinMaxH = 116;
  const fillH = Math.round(basinMaxH * ratio);
  const fillY = 208 - fillH;

  return (
    <figure className="hero-visual" aria-label="Spillway architectural reserve-first weir schematic">
      <svg viewBox="0 0 520 340" className="hero-svg" role="img">
        {/* Background architectural datum lines */}
        <line x1="24" y1="56" x2="496" y2="56" stroke="#242b36" strokeWidth="1" />
        <line x1="24" y1="248" x2="496" y2="248" stroke="#242b36" strokeWidth="1" />

        {/* Header metadata */}
        <text x="24" y="42" fill="#8b96ad" fontSize="11" fontFamily="IBM Plex Mono, monospace">
          SPILLWAY WATERFALL // BASE SEPOLIA
        </text>
        <text
          x="496"
          y="42"
          fill={isOverflowOpen ? "#22c55e" : "#c49a6c"}
          fontSize="11"
          fontFamily="IBM Plex Mono, monospace"
          textAnchor="end"
        >
          {isOverflowOpen ? "GATE OPEN" : "FILLING RESERVE"}
        </text>

        {/* x402 Inflow Conduit */}
        <rect x="24" y="96" width="78" height="44" fill="#141920" stroke="#242b36" strokeWidth="1" />
        <text x="63" y="114" fill="#ffffff" fontSize="11" fontFamily="IBM Plex Mono, monospace" textAnchor="middle">
          x402 IN
        </text>
        <text x="63" y="130" fill="#8b96ad" fontSize="10" fontFamily="IBM Plex Mono, monospace" textAnchor="middle">
          USDC
        </text>
        <line x1="102" y1="118" x2="130" y2="118" stroke="#0052ff" strokeWidth="2" />

        {/* Stage 1: Operating Reserve Basin */}
        <rect x="130" y="92" width="156" height="116" fill="#0d1014" stroke="#384252" strokeWidth="1" />
        <rect
          x="131"
          y={fillY}
          width="154"
          height={fillH}
          fill={isOverflowOpen ? "rgba(15, 123, 75, 0.28)" : "rgba(196, 154, 108, 0.24)"}
        />
        {/* Weir Crest Lock Line */}
        <line x1="124" y1="92" x2="292" y2="92" stroke="#0052ff" strokeWidth="1.5" />
        <text x="208" y="82" fill="#93c5fd" fontSize="10" fontFamily="IBM Plex Mono, monospace" textAnchor="middle">
          FLOOR LOCK · {floor.toFixed(0)} USDC
        </text>
        <text x="208" y="144" fill="#ffffff" fontSize="16" fontFamily="IBM Plex Mono, monospace" fontWeight="600" textAnchor="middle">
          {reserve.toFixed(2)} USDC
        </text>
        <text x="208" y="162" fill="#8b96ad" fontSize="10" fontFamily="IBM Plex Mono, monospace" textAnchor="middle">
          OPERATING RESERVE
        </text>

        {/* Overflow Spillway Weir Crest -> Vault */}
        <path
          d="M 286 98 L 328 98 L 328 148 L 352 148"
          fill="none"
          stroke={isOverflowOpen ? "#0052ff" : "#242b36"}
          strokeWidth={isOverflowOpen ? "2" : "1"}
          strokeDasharray={isOverflowOpen ? undefined : "4 4"}
        />
        <text x="319" y="86" fill="#8b96ad" fontSize="10" fontFamily="IBM Plex Mono, monospace" textAnchor="middle">
          OVERFLOW
        </text>

        {/* Stage 2: B20 Stock Vault */}
        <rect x="352" y="92" width="144" height="116" fill="#141920" stroke={isOverflowOpen ? "#0052ff" : "#384252"} strokeWidth="1" />
        <text x="424" y="132" fill="#ffffff" fontSize="16" fontFamily="IBM Plex Mono, monospace" fontWeight="600" textAnchor="middle">
          {b20Shares}
        </text>
        <text x="424" y="152" fill="#93c5fd" fontSize="11" fontFamily="IBM Plex Mono, monospace" textAnchor="middle">
          NVDAc SHARES
        </text>
        <text x="424" y="176" fill="#8b96ad" fontSize="10" fontFamily="IBM Plex Mono, monospace" textAnchor="middle">
          ${collateralFormatted} COLLATERAL
        </text>

        {/* Bottom Architectural Footer Bar */}
        <text x="24" y="274" fill="#8b96ad" fontSize="11" fontFamily="IBM Plex Mono, monospace">
          CREDIT LTV: {ltvPct}% / {maxLtvPct}% MAX
        </text>
        <text x="496" y="274" fill="#8b96ad" fontSize="11" fontFamily="IBM Plex Mono, monospace" textAnchor="end">
          ERC-8021: {builderCode || "bc_p16u0hwo"}
        </text>
        <text x="24" y="302" fill="#687387" fontSize="9.5" fontFamily="IBM Plex Mono, monospace">
          GUARDS: ReserveFloorProtected · CollateralLtvExceeded · StaleMultiplier
        </text>
      </svg>
    </figure>
  );
}
