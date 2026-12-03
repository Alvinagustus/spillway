// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

interface IERC20Like {
    function balanceOf(address account) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

interface IB20Token is IERC20Like {
    function balanceOfUI(address account) external view returns (uint256);
    function fromUIAmount(uint256 uiAmount) external view returns (uint256);
    function isAuthorized(bytes32 policyId, address account) external view returns (bool);
    function paused() external view returns (bool);
    function transferFromWithMemo(
        address from,
        address to,
        uint256 rawAmount,
        bytes32 memo
    ) external returns (bool);
}

/**
 * @title SpillwayTreasury
 * @notice Reserve-first B20 tokenized stock treasury and bounded working-capital rail
 *         for autonomous x402-earning agents on Base.
 */
contract SpillwayTreasury {
    uint256 private constant BPS = 10_000;
    uint256 private constant SHARE_UNIT = 1e8;

    IERC20Like public immutable usdc;
    IB20Token public immutable b20;
    bytes32 public immutable policyId;
    address public immutable owner;
    address public immutable agent;
    address public immutable liquidityDesk;

    uint256 public immutable operatingReserveFloor;
    uint256 public immutable maxLtvBps;
    uint256 public immutable repaymentBps;

    uint256 public operatingReserve;
    uint256 public investableSurplus;
    uint256 public debtUsdc;
    uint256 public referencePriceUsdc;

    struct HealthSnapshot {
        uint256 operatingReserve;
        uint256 operatingReserveFloor;
        uint256 investableSurplus;
        uint256 b20RawBalance;
        uint256 b20UiShares;
        uint256 collateralValueUsdc;
        uint256 debtUsdc;
        uint256 currentLtvBps;
        uint256 maxLtvBps;
        bool creditFrozen;
    }

    event RevenueRouted(
        uint256 indexed totalAmount,
        uint256 toReserve,
        uint256 toDebtRepayment,
        uint256 toSurplus,
        bytes32 indexed memo
    );
    event OverflowInvested(
        uint256 usdcSpent,
        uint256 b20RawBought,
        uint256 b20UiSharesBought,
        bytes32 indexed memo
    );
    event WorkingCapitalDrawn(
        uint256 usdcDrawn,
        uint256 newDebtUsdc,
        uint256 projectedLtvBps,
        bytes32 indexed memo
    );
    event OperatingCostPaid(address indexed to, uint256 usdcAmount, bytes32 indexed memo);
    event ReferencePriceUpdated(uint256 oldPriceUsdc, uint256 newPriceUsdc);

    error OnlyAgent();
    error OnlyOwner();
    error ZeroAmount();
    error ReserveFloorProtected(uint256 requested, uint256 availableSurplus);
    error InsufficientReserve(uint256 requested, uint256 availableReserve);
    error CollateralLtvExceeded(uint256 projectedLtvBps, uint256 maxLtvBps);
    error B20TokenPaused();
    error B20PolicyBlocked(address account);

    modifier onlyAgent() {
        if (msg.sender != agent) revert OnlyAgent();
        _;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert OnlyOwner();
        _;
    }

    constructor(
        address usdc_,
        address b20_,
        bytes32 policyId_,
        address agent_,
        address liquidityDesk_,
        uint256 operatingReserveFloor_,
        uint256 maxLtvBps_,
        uint256 repaymentBps_,
        uint256 initialPriceUsdc_
    ) {
        usdc = IERC20Like(usdc_);
        b20 = IB20Token(b20_);
        policyId = policyId_;
        owner = msg.sender;
        agent = agent_;
        liquidityDesk = liquidityDesk_;
        operatingReserveFloor = operatingReserveFloor_;
        maxLtvBps = maxLtvBps_;
        repaymentBps = repaymentBps_;
        referencePriceUsdc = initialPriceUsdc_;
    }

    /**
     * @notice Routes incoming x402 USDC revenue:
     *         1) Fill operatingReserve up to operatingReserveFloor
     *         2) Repay active working-capital debt (repaymentBps of post-reserve remainder)
     *         3) Allocate remaining overflow into investableSurplus
     */
    function depositRevenue(uint256 amount, bytes32 memo) external {
        if (amount == 0) revert ZeroAmount();
        require(usdc.transferFrom(msg.sender, address(this), amount), "USDC pull failed");

        uint256 remaining = amount;
        uint256 toReserve = 0;
        if (operatingReserve < operatingReserveFloor) {
            uint256 deficit = operatingReserveFloor - operatingReserve;
            toReserve = remaining < deficit ? remaining : deficit;
            operatingReserve += toReserve;
            remaining -= toReserve;
        }

        uint256 toDebtRepayment = 0;
        if (debtUsdc > 0 && remaining > 0) {
            uint256 targetRepay = (remaining * repaymentBps) / BPS;
            if (targetRepay == 0) targetRepay = remaining < debtUsdc ? remaining : debtUsdc;
            toDebtRepayment = targetRepay > debtUsdc ? debtUsdc : targetRepay;
            if (toDebtRepayment > 0) {
                debtUsdc -= toDebtRepayment;
                remaining -= toDebtRepayment;
                require(usdc.transfer(liquidityDesk, toDebtRepayment), "Debt repayment failed");
            }
        }

        uint256 toSurplus = remaining;
        if (toSurplus > 0) {
            investableSurplus += toSurplus;
        }

        emit RevenueRouted(amount, toReserve, toDebtRepayment, toSurplus, memo);
    }

    /**
     * @notice Invests strictly from investableSurplus into B20 stock tokens.
     *         Hard-reverts with ReserveFloorProtected if floor is unmet or amount exceeds surplus.
     */
    function investOverflow(uint256 usdcAmount, bytes32 memo) external onlyAgent {
        if (usdcAmount == 0) revert ZeroAmount();
        if (operatingReserve < operatingReserveFloor || usdcAmount > investableSurplus) {
            revert ReserveFloorProtected(usdcAmount, investableSurplus);
        }
        _requireB20Transferable();

        investableSurplus -= usdcAmount;
        uint256 uiShares = (usdcAmount * SHARE_UNIT) / referencePriceUsdc;
        uint256 rawAmount = b20.fromUIAmount(uiShares);

        require(usdc.transfer(liquidityDesk, usdcAmount), "USDC desk transfer failed");
        require(
            b20.transferFromWithMemo(liquidityDesk, address(this), rawAmount, memo),
            "B20 memo transfer failed"
        );

        emit OverflowInvested(usdcAmount, rawAmount, uiShares, memo);
    }

    /**
     * @notice Draws working capital against B20 collateral into operatingReserve,
     *         strictly capped by maxLtvBps.
     */
    function drawWorkingCapital(uint256 usdcAmount, bytes32 memo) external onlyAgent {
        if (usdcAmount == 0) revert ZeroAmount();
        _requireB20Transferable();

        uint256 collateralValue = _collateralValueUsdc();
        uint256 projectedDebt = debtUsdc + usdcAmount;
        uint256 projectedLtv = collateralValue == 0
            ? BPS
            : (projectedDebt * BPS) / collateralValue;

        if (projectedLtv > maxLtvBps) {
            revert CollateralLtvExceeded(projectedLtv, maxLtvBps);
        }

        debtUsdc = projectedDebt;
        operatingReserve += usdcAmount;
        require(usdc.transferFrom(liquidityDesk, address(this), usdcAmount), "Credit pull failed");

        emit WorkingCapitalDrawn(usdcAmount, projectedDebt, projectedLtv, memo);
    }

    /**
     * @notice Pays agent operating expenses (compute/RPC) strictly from operatingReserve.
     */
    function spendOperatingCost(address to, uint256 usdcAmount, bytes32 memo) external onlyAgent {
        if (usdcAmount == 0) revert ZeroAmount();
        if (usdcAmount > operatingReserve) {
            revert InsufficientReserve(usdcAmount, operatingReserve);
        }
        operatingReserve -= usdcAmount;
        require(usdc.transfer(to, usdcAmount), "Operating spend failed");
        emit OperatingCostPaid(to, usdcAmount, memo);
    }

    function setReferencePrice(uint256 newPriceUsdc) external onlyOwner {
        if (newPriceUsdc == 0) revert ZeroAmount();
        uint256 oldPrice = referencePriceUsdc;
        referencePriceUsdc = newPriceUsdc;
        emit ReferencePriceUpdated(oldPrice, newPriceUsdc);
    }

    function getHealth() external view returns (HealthSnapshot memory) {
        uint256 rawBal = b20.balanceOf(address(this));
        uint256 uiShares = b20.balanceOfUI(address(this));
        uint256 colVal = (uiShares * referencePriceUsdc) / SHARE_UNIT;
        uint256 ltv = colVal == 0 ? (debtUsdc > 0 ? BPS : 0) : (debtUsdc * BPS) / colVal;
        bool frozen = b20.paused() || !b20.isAuthorized(policyId, address(this)) || ltv >= maxLtvBps;

        return HealthSnapshot({
            operatingReserve: operatingReserve,
            operatingReserveFloor: operatingReserveFloor,
            investableSurplus: investableSurplus,
            b20RawBalance: rawBal,
            b20UiShares: uiShares,
            collateralValueUsdc: colVal,
            debtUsdc: debtUsdc,
            currentLtvBps: ltv,
            maxLtvBps: maxLtvBps,
            creditFrozen: frozen
        });
    }

    function _collateralValueUsdc() internal view returns (uint256) {
        return (b20.balanceOfUI(address(this)) * referencePriceUsdc) / SHARE_UNIT;
    }

    function _requireB20Transferable() internal view {
        if (b20.paused()) revert B20TokenPaused();
        if (!b20.isAuthorized(policyId, address(this))) revert B20PolicyBlocked(address(this));
    }
}
