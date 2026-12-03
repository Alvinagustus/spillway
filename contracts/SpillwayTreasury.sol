// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

interface IERC20Like {
    function balanceOf(address account) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

interface IPolicyRegistryLike {
    function policyExists(uint64 policyId) external view returns (bool);
    function isAuthorized(uint64 policyId, address account) external view returns (bool);
}

interface IB20Token is IERC20Like {
    function balanceOfUI(address account) external view returns (uint256);
    function uiMultiplier() external view returns (uint256);
    function toUIAmount(uint256 rawAmount) external view returns (uint256);
    function fromUIAmount(uint256 uiAmount) external view returns (uint256);
    function isPaused(uint8 feature) external view returns (bool);
    function pausedFeatures() external view returns (uint8[] memory);
    function transferWithMemo(address to, uint256 rawAmount, bytes32 memo) external returns (bool);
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
    uint8 private constant TRANSFER_FEATURE = 0;

    IERC20Like public immutable usdc;
    IB20Token public immutable b20;
    IPolicyRegistryLike public immutable policyRegistry;
    uint64 public immutable policyId;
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
    uint256 public priceAnchorMultiplier;

    uint256 private _locked = 1;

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
        bool priceStale;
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
    event DebtRepaid(uint256 usdcRepaid, uint256 remainingDebtUsdc, bytes32 indexed memo);
    event CollateralDeleveraged(
        uint256 b20RawSold,
        uint256 usdcProceeds,
        uint256 debtRepaid,
        bytes32 indexed memo
    );
    event OperatingCostPaid(address indexed to, uint256 usdcAmount, bytes32 indexed memo);
    event ReferencePriceUpdated(
        uint256 oldPriceUsdc,
        uint256 newPriceUsdc,
        uint256 anchorMultiplier
    );

    error OnlyAgent();
    error OnlyOwner();
    error Reentrancy();
    error ZeroAddress();
    error InvalidConfig();
    error ZeroAmount();
    error ZeroOutputAmount();
    error InvalidRecipient();
    error ReserveFloorProtected(uint256 requested, uint256 availableSurplus);
    error InsufficientReserve(uint256 requested, uint256 availableReserve);
    error InsufficientSurplus(uint256 requested, uint256 availableSurplus);
    error InsufficientCollateral(uint256 requested, uint256 availableRaw);
    error CollateralLtvExceeded(uint256 projectedLtvBps, uint256 maxLtvBps);
    error CreditFrozen();
    error StalePriceAfterMultiplierChange(uint256 anchorMultiplier, uint256 currentMultiplier);
    error B20TokenPaused();
    error B20PolicyMissing(uint64 policyId);
    error B20PolicyBlocked(address account);

    modifier onlyAgent() {
        if (msg.sender != agent) revert OnlyAgent();
        _;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert OnlyOwner();
        _;
    }

    modifier nonReentrant() {
        if (_locked != 1) revert Reentrancy();
        _locked = 2;
        _;
        _locked = 1;
    }

    constructor(
        address usdc_,
        address b20_,
        address policyRegistry_,
        uint64 policyId_,
        address agent_,
        address liquidityDesk_,
        uint256 operatingReserveFloor_,
        uint256 maxLtvBps_,
        uint256 repaymentBps_,
        uint256 initialPriceUsdc_
    ) {
        if (
            usdc_ == address(0) ||
            b20_ == address(0) ||
            policyRegistry_ == address(0) ||
            agent_ == address(0) ||
            liquidityDesk_ == address(0)
        ) revert ZeroAddress();
        if (initialPriceUsdc_ == 0 || maxLtvBps_ == 0 || maxLtvBps_ >= BPS || repaymentBps_ > BPS) {
            revert InvalidConfig();
        }

        usdc = IERC20Like(usdc_);
        b20 = IB20Token(b20_);
        policyRegistry = IPolicyRegistryLike(policyRegistry_);
        policyId = policyId_;
        owner = msg.sender;
        agent = agent_;
        liquidityDesk = liquidityDesk_;
        operatingReserveFloor = operatingReserveFloor_;
        maxLtvBps = maxLtvBps_;
        repaymentBps = repaymentBps_;
        referencePriceUsdc = initialPriceUsdc_;
        priceAnchorMultiplier = IB20Token(b20_).uiMultiplier();
    }

    /**
     * @notice Pulls USDC revenue and routes it: reserve floor -> debt repayment -> investable surplus.
     */
    function depositRevenue(uint256 amount, bytes32 memo) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        uint256 beforeBal = usdc.balanceOf(address(this));
        require(usdc.transferFrom(msg.sender, address(this), amount), "USDC pull failed");
        uint256 received = usdc.balanceOf(address(this)) - beforeBal;
        _routeRevenue(received, memo);
    }

    /**
     * @notice Accounts for direct USDC transfers (e.g., standard x402 facilitator payTo settlements).
     */
    function syncUnallocatedRevenue(bytes32 memo) external nonReentrant {
        uint256 accounted = operatingReserve + investableSurplus;
        uint256 bal = usdc.balanceOf(address(this));
        if (bal <= accounted) revert ZeroAmount();
        _routeRevenue(bal - accounted, memo);
    }

    /**
     * @notice Invests strictly from investableSurplus into B20 stock tokens.
     *         Computes exact effectiveUsdc from actual rawAmount received to prevent dust bleed.
     */
    function investOverflow(
        uint256 usdcAmount,
        uint256 minRawAmount,
        bytes32 memo
    ) external onlyAgent nonReentrant {
        if (usdcAmount == 0) revert ZeroAmount();
        if (operatingReserve < operatingReserveFloor || usdcAmount > investableSurplus) {
            revert ReserveFloorProtected(usdcAmount, investableSurplus);
        }
        _requirePriceFresh();
        _requireB20Transferable();
        if (_isCreditFrozen()) revert CreditFrozen();

        uint256 uiShares = (usdcAmount * SHARE_UNIT) / referencePriceUsdc;
        uint256 rawAmount = b20.fromUIAmount(uiShares);
        if (rawAmount == 0 || rawAmount < minRawAmount) revert ZeroOutputAmount();

        uint256 effectiveUiShares = b20.toUIAmount(rawAmount);
        uint256 effectiveUsdc = (effectiveUiShares * referencePriceUsdc + SHARE_UNIT - 1) / SHARE_UNIT;
        if (effectiveUsdc > usdcAmount) effectiveUsdc = usdcAmount;
        if (effectiveUsdc == 0) revert ZeroOutputAmount();

        investableSurplus -= effectiveUsdc;
        require(usdc.transfer(liquidityDesk, effectiveUsdc), "USDC desk transfer failed");

        uint256 b20Before = b20.balanceOf(address(this));
        require(
            b20.transferFromWithMemo(liquidityDesk, address(this), rawAmount, memo),
            "B20 memo transfer failed"
        );
        uint256 b20Received = b20.balanceOf(address(this)) - b20Before;
        if (b20Received < rawAmount) revert ZeroOutputAmount();

        emit OverflowInvested(effectiveUsdc, b20Received, effectiveUiShares, memo);
    }

    /**
     * @notice Draws working capital against B20 collateral into operatingReserve,
     *         strictly below maxLtvBps using ceiling division.
     */
    function drawWorkingCapital(uint256 usdcAmount, bytes32 memo) external onlyAgent nonReentrant {
        if (usdcAmount == 0) revert ZeroAmount();
        _requirePriceFresh();
        _requireB20Transferable();

        uint256 collateralValue = _collateralValueUsdc();
        uint256 projectedDebt = debtUsdc + usdcAmount;
        uint256 projectedLtv = collateralValue == 0
            ? BPS
            : _ceilDiv(projectedDebt * BPS, collateralValue);

        if (projectedLtv >= maxLtvBps) {
            revert CollateralLtvExceeded(projectedLtv, maxLtvBps);
        }

        debtUsdc = projectedDebt;
        operatingReserve += usdcAmount;
        require(usdc.transferFrom(liquidityDesk, address(this), usdcAmount), "Credit pull failed");

        emit WorkingCapitalDrawn(usdcAmount, projectedDebt, projectedLtv, memo);
    }

    /**
     * @notice Allows agent to proactively repay debt from investableSurplus.
     */
    function repayDebt(uint256 usdcAmount, bytes32 memo) external onlyAgent nonReentrant {
        if (usdcAmount == 0 || debtUsdc == 0) revert ZeroAmount();
        uint256 repaid = usdcAmount > debtUsdc ? debtUsdc : usdcAmount;
        if (repaid > investableSurplus) {
            revert InsufficientSurplus(repaid, investableSurplus);
        }
        investableSurplus -= repaid;
        debtUsdc -= repaid;
        require(usdc.transfer(liquidityDesk, repaid), "Debt repayment failed");
        emit DebtRepaid(repaid, debtUsdc, memo);
    }

    /**
     * @notice Allows agent to unwind B20 collateral back into USDC to deleverage debt or restore reserve.
     */
    function deleverageB20(uint256 rawAmount, bytes32 memo) external onlyAgent nonReentrant {
        if (rawAmount == 0) revert ZeroAmount();
        _requirePriceFresh();
        _requireB20Transferable();

        uint256 rawBal = b20.balanceOf(address(this));
        if (rawAmount > rawBal) revert InsufficientCollateral(rawAmount, rawBal);

        uint256 uiShares = b20.toUIAmount(rawAmount);
        uint256 usdcProceeds = (uiShares * referencePriceUsdc) / SHARE_UNIT;
        if (usdcProceeds == 0) revert ZeroOutputAmount();

        require(b20.transferWithMemo(liquidityDesk, rawAmount, memo), "B20 unwind failed");

        uint256 debtRepaid = debtUsdc > 0
            ? (usdcProceeds > debtUsdc ? debtUsdc : usdcProceeds)
            : 0;
        uint256 netToTreasury = usdcProceeds - debtRepaid;
        if (debtRepaid > 0) {
            debtUsdc -= debtRepaid;
        }
        if (netToTreasury > 0) {
            uint256 beforeBal = usdc.balanceOf(address(this));
            require(
                usdc.transferFrom(liquidityDesk, address(this), netToTreasury),
                "USDC unwind pull failed"
            );
            uint256 received = usdc.balanceOf(address(this)) - beforeBal;
            _routeRevenue(received, memo);
        }

        emit CollateralDeleveraged(rawAmount, usdcProceeds, debtRepaid, memo);
    }

    /**
     * @notice Pays agent operating expenses strictly from operatingReserve.
     */
    function spendOperatingCost(
        address to,
        uint256 usdcAmount,
        bytes32 memo
    ) external onlyAgent nonReentrant {
        if (to == address(0) || to == address(this)) revert InvalidRecipient();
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
        priceAnchorMultiplier = b20.uiMultiplier();
        emit ReferencePriceUpdated(oldPrice, newPriceUsdc, priceAnchorMultiplier);
    }

    function getHealth() external view returns (HealthSnapshot memory) {
        uint256 rawBal = b20.balanceOf(address(this));
        uint256 uiShares = b20.balanceOfUI(address(this));
        uint256 colVal = (uiShares * referencePriceUsdc) / SHARE_UNIT;
        uint256 ltv = colVal == 0
            ? (debtUsdc > 0 ? BPS : 0)
            : _ceilDiv(debtUsdc * BPS, colVal);
        bool stale = b20.uiMultiplier() != priceAnchorMultiplier;
        bool frozen = b20.isPaused(TRANSFER_FEATURE) ||
            !policyRegistry.policyExists(policyId) ||
            !policyRegistry.isAuthorized(policyId, address(this)) ||
            !policyRegistry.isAuthorized(policyId, liquidityDesk) ||
            stale ||
            ltv >= maxLtvBps;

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
            priceStale: stale,
            creditFrozen: frozen
        });
    }

    function _routeRevenue(uint256 amount, bytes32 memo) internal {
        uint256 remaining = amount;
        uint256 toReserve = 0;
        if (operatingReserve < operatingReserveFloor) {
            uint256 deficit = operatingReserveFloor - operatingReserve;
            toReserve = remaining < deficit ? remaining : deficit;
            operatingReserve += toReserve;
            remaining -= toReserve;
        }

        uint256 toDebtRepayment = 0;
        if (debtUsdc > 0 && remaining > 0 && repaymentBps > 0) {
            uint256 targetRepay = (remaining * repaymentBps) / BPS;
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

    function _collateralValueUsdc() internal view returns (uint256) {
        return (b20.balanceOfUI(address(this)) * referencePriceUsdc) / SHARE_UNIT;
    }

    function _isCreditFrozen() internal view returns (bool) {
        uint256 colVal = _collateralValueUsdc();
        uint256 ltv = colVal == 0
            ? (debtUsdc > 0 ? BPS : 0)
            : _ceilDiv(debtUsdc * BPS, colVal);
        return ltv >= maxLtvBps;
    }

    function _requirePriceFresh() internal view {
        uint256 currentMult = b20.uiMultiplier();
        if (currentMult != priceAnchorMultiplier) {
            revert StalePriceAfterMultiplierChange(priceAnchorMultiplier, currentMult);
        }
    }

    function _requireB20Transferable() internal view {
        if (b20.isPaused(TRANSFER_FEATURE)) revert B20TokenPaused();
        if (!policyRegistry.policyExists(policyId)) revert B20PolicyMissing(policyId);
        if (!policyRegistry.isAuthorized(policyId, address(this))) {
            revert B20PolicyBlocked(address(this));
        }
        if (!policyRegistry.isAuthorized(policyId, liquidityDesk)) {
            revert B20PolicyBlocked(liquidityDesk);
        }
    }

    function _ceilDiv(uint256 a, uint256 b) internal pure returns (uint256) {
        return a == 0 ? 0 : (a + b - 1) / b;
    }
}
