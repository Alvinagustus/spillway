// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import { IB20ExecutionVenue } from "./RfqLiquidityVenue.sol";

interface IERC20Like {
    function balanceOf(address account) external view returns (uint256);
    function approve(address spender, uint256 amount) external returns (bool);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

interface IPolicyRegistryLike {
    function policyExists(uint64 policyId) external view returns (bool);
    function isAuthorized(uint64 policyId, address account) external view returns (bool);
}

interface IAggregatorV3 {
    function decimals() external view returns (uint8);
    function latestRoundData()
        external
        view
        returns (
            uint80 roundId,
            int256 answer,
            uint256 startedAt,
            uint256 updatedAt,
            uint80 answeredInRound
        );
}

interface IB20Token is IERC20Like {
    function symbol() external view returns (string memory);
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
 * @notice Reserve-first multi-asset B20 tokenized stock treasury and bounded working-capital
 *         rail for autonomous x402-earning agents on Base.
 *         Values collateral directly from onchain Chainlink AggregatorV3 NAV feeds, enforces
 *         oracle staleness and corporate-action multiplier sync guards, and executes spot B20
 *         trades through a pluggable IB20ExecutionVenue bounded by maxSlippageBps.
 */
contract SpillwayTreasury {
    uint256 private constant BPS = 10_000;
    uint256 private constant SHARE_UNIT = 1e8;
    uint256 private constant USDC_UNIT = 1e6;
    uint256 private constant WAD = 1e18;
    uint256 private constant MAX_ASSETS = 10;
    uint256 private constant MAX_SLIPPAGE_CAP_BPS = 500; // 5%
    uint8 private constant TRANSFER_FEATURE = 0;

    IERC20Like public immutable usdc;
    IB20Token public immutable b20;
    IAggregatorV3 public immutable navOracle;
    IB20ExecutionVenue public immutable executionVenue;
    IPolicyRegistryLike public immutable policyRegistry;
    uint64 public immutable policyId;
    address public immutable owner;
    address public immutable agent;
    address public immutable liquidityDesk;

    uint256 public immutable operatingReserveFloor;
    uint256 public immutable maxLtvBps;
    uint256 public immutable repaymentBps;
    uint256 public immutable maxOracleDelay;
    uint256 public immutable maxSlippageBps;

    uint256 public operatingReserve;
    uint256 public investableSurplus;
    uint256 public debtUsdc;

    struct AssetConfig {
        IB20Token b20;
        IAggregatorV3 navOracle;
        uint8 oracleDecimals;
        uint256 priceAnchorMultiplier;
        uint80 anchorRoundId;
        bool registered;
    }

    struct AssetPosition {
        address asset;
        address oracle;
        string symbol;
        uint256 rawBalance;
        uint256 uiShares;
        uint256 collateralValueUsdc;
        uint256 impliedSharePriceUsdc;
        uint256 oracleUpdatedAt;
        bool oracleStale;
        bool multiplierStale;
        bool paused;
    }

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
        uint256 referencePriceUsdc;
        uint256 oracleUpdatedAt;
        bool oracleStale;
        bool priceStale;
        bool creditFrozen;
    }

    address[] public assetList;
    mapping(address => AssetConfig) public assetConfigs;

    uint256 private _locked = 1;

    event AssetRegistered(
        address indexed b20Asset,
        address indexed navOracle,
        uint256 anchorMultiplier,
        uint80 anchorRoundId
    );
    event MultiplierAnchorSynced(
        address indexed b20Asset,
        uint256 newMultiplier,
        uint80 oracleRoundId,
        uint256 oracleAnswer
    );
    event RevenueRouted(
        uint256 indexed totalAmount,
        uint256 toReserve,
        uint256 toDebtRepayment,
        uint256 toSurplus,
        bytes32 indexed memo
    );
    event OverflowInvested(
        address indexed b20Asset,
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
        address indexed b20Asset,
        uint256 b20RawSold,
        uint256 usdcProceeds,
        uint256 debtRepaid,
        bytes32 indexed memo
    );
    event OperatingCostPaid(address indexed to, uint256 usdcAmount, bytes32 indexed memo);

    error OnlyAgent();
    error OnlyOwner();
    error Reentrancy();
    error ZeroAddress();
    error InvalidConfig();
    error ZeroAmount();
    error ZeroOutputAmount();
    error InvalidRecipient();
    error MaxAssetsReached();
    error AssetAlreadyRegistered(address b20Asset);
    error AssetNotRegistered(address b20Asset);
    error ReserveFloorProtected(uint256 requested, uint256 availableSurplus);
    error InsufficientReserve(uint256 requested, uint256 availableReserve);
    error InsufficientSurplus(uint256 requested, uint256 availableSurplus);
    error InsufficientCollateral(uint256 requested, uint256 availableRaw);
    error CollateralLtvExceeded(uint256 projectedLtvBps, uint256 maxLtvBps);
    error CreditFrozen();
    error InvalidOracleRound(address b20Asset);
    error StaleOraclePrice(address b20Asset, uint256 updatedAt, uint256 maxOracleDelay);
    error StalePriceAfterMultiplierChange(uint256 anchorMultiplier, uint256 currentMultiplier);
    error OracleRoundNotUpdated(uint80 anchorRoundId, uint80 currentRoundId);
    error ExcessiveVenueSlippage(uint256 actualOut, uint256 minimumExpected);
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
        address primaryB20_,
        address primaryNavOracle_,
        address executionVenue_,
        address policyRegistry_,
        uint64 policyId_,
        address agent_,
        address liquidityDesk_,
        uint256 operatingReserveFloor_,
        uint256 maxLtvBps_,
        uint256 repaymentBps_,
        uint256 maxOracleDelay_,
        uint256 maxSlippageBps_
    ) {
        if (
            usdc_ == address(0) ||
            primaryB20_ == address(0) ||
            primaryNavOracle_ == address(0) ||
            executionVenue_ == address(0) ||
            policyRegistry_ == address(0) ||
            agent_ == address(0) ||
            liquidityDesk_ == address(0)
        ) revert ZeroAddress();
        if (
            maxLtvBps_ == 0 ||
            maxLtvBps_ >= BPS ||
            repaymentBps_ > BPS ||
            maxOracleDelay_ < 60 ||
            maxOracleDelay_ > 7 days ||
            maxSlippageBps_ > MAX_SLIPPAGE_CAP_BPS
        ) {
            revert InvalidConfig();
        }

        usdc = IERC20Like(usdc_);
        b20 = IB20Token(primaryB20_);
        navOracle = IAggregatorV3(primaryNavOracle_);
        executionVenue = IB20ExecutionVenue(executionVenue_);
        policyRegistry = IPolicyRegistryLike(policyRegistry_);
        policyId = policyId_;
        owner = msg.sender;
        agent = agent_;
        liquidityDesk = liquidityDesk_;
        operatingReserveFloor = operatingReserveFloor_;
        maxLtvBps = maxLtvBps_;
        repaymentBps = repaymentBps_;
        maxOracleDelay = maxOracleDelay_;
        maxSlippageBps = maxSlippageBps_;

        _registerAsset(primaryB20_, primaryNavOracle_);
    }

    function registerAsset(address b20_, address navOracle_) external onlyOwner {
        _registerAsset(b20_, navOracle_);
    }

    function assetCount() external view returns (uint256) {
        return assetList.length;
    }

    /**
     * @notice Re-anchors priceAnchorMultiplier after a B20 corporate action, gated by onlyOwner
     *         and strictly requiring a fresh Chainlink oracle round with roundId > anchorRoundId.
     */
    function syncMultiplierAnchor(address b20Addr) external onlyOwner {
        AssetConfig storage cfg = assetConfigs[b20Addr];
        if (!cfg.registered) revert AssetNotRegistered(b20Addr);

        (uint80 roundId, uint256 answer, ) = _readFreshOracle(b20Addr, cfg.navOracle);
        uint256 currentMult = cfg.b20.uiMultiplier();
        if (currentMult != cfg.priceAnchorMultiplier && roundId <= cfg.anchorRoundId) {
            revert OracleRoundNotUpdated(cfg.anchorRoundId, roundId);
        }

        cfg.priceAnchorMultiplier = currentMult;
        cfg.anchorRoundId = roundId;
        emit MultiplierAnchorSynced(b20Addr, currentMult, roundId, answer);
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
     * @notice Invests strictly from investableSurplus into the primary B20 asset via executionVenue.
     */
    function investOverflow(
        uint256 usdcAmount,
        uint256 minRawAmount,
        bytes32 memo
    ) external onlyAgent nonReentrant {
        _investOverflow(address(b20), usdcAmount, minRawAmount, memo);
    }

    /**
     * @notice Invests strictly from investableSurplus into a specific registered B20 asset.
     */
    function investOverflowAsset(
        address b20Addr,
        uint256 usdcAmount,
        uint256 minRawAmount,
        bytes32 memo
    ) external onlyAgent nonReentrant {
        _investOverflow(b20Addr, usdcAmount, minRawAmount, memo);
    }

    /**
     * @notice Draws working capital against healthy B20 collateral into operatingReserve,
     *         strictly below maxLtvBps using ceiling division.
     */
    function drawWorkingCapital(uint256 usdcAmount, bytes32 memo) external onlyAgent nonReentrant {
        if (usdcAmount == 0) revert ZeroAmount();
        _requireHeldCollateralHealthy();
        if (!policyRegistry.policyExists(policyId)) revert B20PolicyMissing(policyId);
        if (!policyRegistry.isAuthorized(policyId, liquidityDesk)) {
            revert B20PolicyBlocked(liquidityDesk);
        }

        (uint256 collateralValue, ) = _healthyCollateralValueUsdc();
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
     * @notice Unwinds primary B20 collateral via executionVenue with oracle-bounded slippage protection.
     *         Callable by agent, or by liquidityDesk during an active credit freeze to self-liquidate debt.
     */
    function deleverageB20(uint256 rawAmount, bytes32 memo) external nonReentrant {
        _requireDeleverageCaller();
        _deleverage(address(b20), rawAmount, 0, memo);
    }

    /**
     * @notice Unwinds a specific registered B20 asset via executionVenue with explicit and oracle-bounded slippage guards.
     *         Callable by agent, or by liquidityDesk during an active credit freeze to self-liquidate debt.
     */
    function deleverageAsset(
        address b20Addr,
        uint256 rawAmount,
        uint256 minUsdcOut,
        bytes32 memo
    ) external nonReentrant {
        _requireDeleverageCaller();
        _deleverage(b20Addr, rawAmount, minUsdcOut, memo);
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

    /**
     * @notice Returns the live implied UI share price (USDC6 per 1.0 UI share) of the primary B20 asset
     *         derived from Chainlink NAV and B20 uiMultiplier(). Returns 0 if the oracle round is invalid.
     */
    function referencePriceUsdc() public view returns (uint256) {
        AssetConfig storage cfg = assetConfigs[address(b20)];
        (, uint256 answer, , bool invalid, ) = _peekOracle(cfg);
        if (invalid || answer == 0) return 0;
        uint256 mult = cfg.b20.uiMultiplier();
        if (mult == 0) return 0;
        return (answer * WAD * USDC_UNIT) / (mult * (10 ** cfg.oracleDecimals));
    }

    function getPortfolio() external view returns (AssetPosition[] memory positions) {
        uint256 len = assetList.length;
        positions = new AssetPosition[](len);
        for (uint256 i = 0; i < len; i++) {
            address addr = assetList[i];
            AssetConfig storage cfg = assetConfigs[addr];
            (, uint256 answer, uint256 updatedAt, bool oracleStale, bool multStale) = _peekOracle(
                cfg
            );
            uint256 rawBal = cfg.b20.balanceOf(address(this));
            uint256 uiShares = cfg.b20.balanceOfUI(address(this));
            uint256 mult = cfg.b20.uiMultiplier();
            uint256 colVal = answer == 0
                ? 0
                : (rawBal * answer * USDC_UNIT) / (SHARE_UNIT * (10 ** cfg.oracleDecimals));
            uint256 sharePrice = (answer == 0 || mult == 0)
                ? 0
                : (answer * WAD * USDC_UNIT) / (mult * (10 ** cfg.oracleDecimals));

            positions[i] = AssetPosition({
                asset: addr,
                oracle: address(cfg.navOracle),
                symbol: cfg.b20.symbol(),
                rawBalance: rawBal,
                uiShares: uiShares,
                collateralValueUsdc: colVal,
                impliedSharePriceUsdc: sharePrice,
                oracleUpdatedAt: updatedAt,
                oracleStale: oracleStale,
                multiplierStale: multStale,
                paused: cfg.b20.isPaused(TRANSFER_FEATURE)
            });
        }
    }

    function getHealth() external view returns (HealthSnapshot memory snap) {
        bool policyOk = policyRegistry.policyExists(policyId) &&
            policyRegistry.isAuthorized(policyId, address(this)) &&
            policyRegistry.isAuthorized(policyId, address(executionVenue)) &&
            policyRegistry.isAuthorized(policyId, liquidityDesk);

        uint256 totalRaw = 0;
        uint256 totalUi = 0;
        uint256 healthyColVal = 0;
        bool anyHeldOracleStale = false;
        bool anyHeldMultStale = false;
        bool anyHeldPaused = false;
        bool anyAssetHealthy = false;

        for (uint256 i = 0; i < assetList.length; i++) {
            AssetConfig storage cfg = assetConfigs[assetList[i]];
            uint256 rawBal = cfg.b20.balanceOf(address(this));
            totalRaw += rawBal;
            totalUi += cfg.b20.balanceOfUI(address(this));

            (, uint256 answer, , bool oStale, bool mStale) = _peekOracle(cfg);
            bool paused = cfg.b20.isPaused(TRANSFER_FEATURE);
            bool assetHealthy = !oStale && !mStale && !paused && policyOk && answer > 0;
            if (assetHealthy) anyAssetHealthy = true;

            if (rawBal > 0) {
                if (oStale) anyHeldOracleStale = true;
                if (mStale) anyHeldMultStale = true;
                if (paused) anyHeldPaused = true;
                if (assetHealthy) {
                    healthyColVal +=
                        (rawBal * answer * USDC_UNIT) /
                        (SHARE_UNIT * (10 ** cfg.oracleDecimals));
                }
            }
        }

        snap.operatingReserve = operatingReserve;
        snap.operatingReserveFloor = operatingReserveFloor;
        snap.investableSurplus = investableSurplus;
        snap.b20RawBalance = totalRaw;
        snap.b20UiShares = totalUi;
        snap.collateralValueUsdc = healthyColVal;
        snap.debtUsdc = debtUsdc;
        snap.maxLtvBps = maxLtvBps;
        snap.currentLtvBps = healthyColVal == 0
            ? (debtUsdc > 0 ? BPS : 0)
            : _ceilDiv(debtUsdc * BPS, healthyColVal);

        {
            AssetConfig storage primary = assetConfigs[address(b20)];
            (
                ,
                uint256 primaryAnswer,
                uint256 primaryUpdatedAt,
                bool primaryOracleStale,
                bool primaryMultStale
            ) = _peekOracle(primary);
            uint256 primaryMult = primary.b20.uiMultiplier();

            snap.referencePriceUsdc = (primaryAnswer == 0 || primaryMult == 0)
                ? 0
                : (primaryAnswer * WAD * USDC_UNIT) /
                    (primaryMult * (10 ** primary.oracleDecimals));
            snap.oracleUpdatedAt = primaryUpdatedAt;
            snap.oracleStale = anyHeldOracleStale || (totalRaw == 0 && !anyAssetHealthy && primaryOracleStale);
            snap.priceStale =
                snap.oracleStale ||
                anyHeldMultStale ||
                (totalRaw == 0 && !anyAssetHealthy && primaryMultStale);
            snap.creditFrozen = debtUsdc == 0
                ? (!policyOk || !anyAssetHealthy)
                : (!policyOk ||
                    anyHeldOracleStale ||
                    anyHeldMultStale ||
                    anyHeldPaused ||
                    snap.currentLtvBps >= maxLtvBps);
        }
    }

    function _registerAsset(address b20_, address navOracle_) internal {
        if (b20_ == address(0) || navOracle_ == address(0)) revert ZeroAddress();
        if (assetList.length >= MAX_ASSETS) revert MaxAssetsReached();
        if (assetConfigs[b20_].registered) revert AssetAlreadyRegistered(b20_);

        IAggregatorV3 feed = IAggregatorV3(navOracle_);
        (uint80 roundId, , ) = _readFreshOracle(b20_, feed);
        uint8 feedDecimals = feed.decimals();
        if (feedDecimals > 18) revert InvalidConfig();
        uint256 anchorMult = IB20Token(b20_).uiMultiplier();
        if (anchorMult == 0) revert InvalidConfig();

        assetConfigs[b20_] = AssetConfig({
            b20: IB20Token(b20_),
            navOracle: feed,
            oracleDecimals: feedDecimals,
            priceAnchorMultiplier: anchorMult,
            anchorRoundId: roundId,
            registered: true
        });
        assetList.push(b20_);

        emit AssetRegistered(b20_, navOracle_, anchorMult, roundId);
    }

    function _investOverflow(
        address b20Addr,
        uint256 usdcAmount,
        uint256 minRawAmount,
        bytes32 memo
    ) internal {
        if (usdcAmount == 0) revert ZeroAmount();
        if (operatingReserve < operatingReserveFloor || usdcAmount > investableSurplus) {
            revert ReserveFloorProtected(usdcAmount, investableSurplus);
        }
        AssetConfig storage cfg = assetConfigs[b20Addr];
        if (!cfg.registered) revert AssetNotRegistered(b20Addr);

        (uint256 oracleAnswer, uint8 oracleDec) = _requireValidAssetOracle(b20Addr, cfg);
        _requireB20Transferable(cfg.b20);
        if (_isCreditFrozen()) revert CreditFrozen();

        uint256 usdcBefore = usdc.balanceOf(address(this));
        uint256 b20Before = cfg.b20.balanceOf(address(this));

        require(usdc.approve(address(executionVenue), 0), "USDC approve reset failed");
        require(usdc.approve(address(executionVenue), usdcAmount), "USDC approve failed");
        executionVenue.buyB20(b20Addr, usdcAmount, minRawAmount, memo);
        require(usdc.approve(address(executionVenue), 0), "USDC approve clear failed");

        uint256 usdcAfter = usdc.balanceOf(address(this));
        uint256 b20After = cfg.b20.balanceOf(address(this));

        uint256 usdcSpent = usdcBefore - usdcAfter;
        uint256 b20Received = b20After - b20Before;
        if (usdcSpent == 0 || usdcSpent > usdcAmount || b20Received == 0 || b20Received < minRawAmount) {
            revert ZeroOutputAmount();
        }

        // Independent Chainlink NAV slippage bound against actual USDC spent
        uint256 fairRaw = (usdcSpent * SHARE_UNIT * (10 ** oracleDec)) / (oracleAnswer * USDC_UNIT);
        if (fairRaw == 0) revert ZeroOutputAmount();
        uint256 oracleMinRaw = (fairRaw * (BPS - maxSlippageBps)) / BPS;
        if (b20Received < oracleMinRaw) {
            revert ExcessiveVenueSlippage(b20Received, oracleMinRaw);
        }

        investableSurplus -= usdcSpent;
        uint256 uiSharesBought = cfg.b20.toUIAmount(b20Received);
        emit OverflowInvested(b20Addr, usdcSpent, b20Received, uiSharesBought, memo);
    }

    function _deleverage(
        address b20Addr,
        uint256 rawAmount,
        uint256 minUsdcOut,
        bytes32 memo
    ) internal {
        if (rawAmount == 0) revert ZeroAmount();
        AssetConfig storage cfg = assetConfigs[b20Addr];
        if (!cfg.registered) revert AssetNotRegistered(b20Addr);

        (uint256 oracleAnswer, uint8 oracleDec) = _requireValidAssetOracle(b20Addr, cfg);
        _requireB20Transferable(cfg.b20);

        uint256 rawBal = cfg.b20.balanceOf(address(this));
        if (rawAmount > rawBal) revert InsufficientCollateral(rawAmount, rawBal);

        uint256 fairUsdc = (rawAmount * oracleAnswer * USDC_UNIT) / (SHARE_UNIT * (10 ** oracleDec));
        if (fairUsdc == 0) revert ZeroOutputAmount();
        uint256 oracleMinUsdc = (fairUsdc * (BPS - maxSlippageBps)) / BPS;
        uint256 requiredMinUsdc = minUsdcOut > oracleMinUsdc ? minUsdcOut : oracleMinUsdc;
        if (requiredMinUsdc == 0) revert ZeroOutputAmount();

        uint256 usdcBefore = usdc.balanceOf(address(this));
        require(cfg.b20.approve(address(executionVenue), 0), "B20 approve reset failed");
        require(cfg.b20.approve(address(executionVenue), rawAmount), "B20 approve failed");
        executionVenue.sellB20(b20Addr, rawAmount, requiredMinUsdc, memo);
        require(cfg.b20.approve(address(executionVenue), 0), "B20 approve clear failed");

        uint256 usdcProceeds = usdc.balanceOf(address(this)) - usdcBefore;
        if (usdcProceeds < requiredMinUsdc) {
            revert ExcessiveVenueSlippage(usdcProceeds, requiredMinUsdc);
        }

        uint256 debtRepaid = debtUsdc > 0
            ? (usdcProceeds > debtUsdc ? debtUsdc : usdcProceeds)
            : 0;
        uint256 netToTreasury = usdcProceeds - debtRepaid;
        if (debtRepaid > 0) {
            debtUsdc -= debtRepaid;
            require(usdc.transfer(liquidityDesk, debtRepaid), "Debt repayment failed");
        }
        if (netToTreasury > 0) {
            _routeRevenue(netToTreasury, memo);
        }

        emit CollateralDeleveraged(b20Addr, rawAmount, usdcProceeds, debtRepaid, memo);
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

    function _readFreshOracle(
        address b20Addr,
        IAggregatorV3 feed
    ) internal view returns (uint80 roundId, uint256 answer, uint256 updatedAt) {
        int256 rawAnswer;
        uint80 answeredInRound;
        (roundId, rawAnswer, , updatedAt, answeredInRound) = feed.latestRoundData();
        if (
            rawAnswer <= 0 ||
            updatedAt == 0 ||
            answeredInRound < roundId ||
            updatedAt > block.timestamp
        ) {
            revert InvalidOracleRound(b20Addr);
        }
        if (block.timestamp - updatedAt > maxOracleDelay) {
            revert StaleOraclePrice(b20Addr, updatedAt, maxOracleDelay);
        }
        answer = uint256(rawAnswer);
    }

    function _requireValidAssetOracle(
        address b20Addr,
        AssetConfig storage cfg
    ) internal view returns (uint256 answer, uint8 oracleDec) {
        (, answer, ) = _readFreshOracle(b20Addr, cfg.navOracle);
        uint256 currentMult = cfg.b20.uiMultiplier();
        if (currentMult != cfg.priceAnchorMultiplier) {
            revert StalePriceAfterMultiplierChange(cfg.priceAnchorMultiplier, currentMult);
        }
        oracleDec = cfg.oracleDecimals;
    }

    function _peekOracle(
        AssetConfig storage cfg
    )
        internal
        view
        returns (
            uint80 roundId,
            uint256 answer,
            uint256 updatedAt,
            bool oracleStale,
            bool multMismatch
        )
    {
        int256 rawAnswer;
        uint80 answeredInRound;
        (roundId, rawAnswer, , updatedAt, answeredInRound) = cfg.navOracle.latestRoundData();
        bool invalid = rawAnswer <= 0 ||
            updatedAt == 0 ||
            answeredInRound < roundId ||
            updatedAt > block.timestamp;
        oracleStale = invalid || (block.timestamp - updatedAt > maxOracleDelay);
        answer = invalid ? 0 : uint256(rawAnswer);
        multMismatch = cfg.b20.uiMultiplier() != cfg.priceAnchorMultiplier;
    }

    function _healthyCollateralValueUsdc()
        internal
        view
        returns (uint256 healthyColVal, bool anyHeldUnhealthy)
    {
        bool policyOk = policyRegistry.policyExists(policyId) &&
            policyRegistry.isAuthorized(policyId, address(this)) &&
            policyRegistry.isAuthorized(policyId, address(executionVenue)) &&
            policyRegistry.isAuthorized(policyId, liquidityDesk);

        uint256 len = assetList.length;
        for (uint256 i = 0; i < len; i++) {
            AssetConfig storage cfg = assetConfigs[assetList[i]];
            uint256 rawBal = cfg.b20.balanceOf(address(this));
            if (rawBal == 0) continue;

            (, uint256 answer, , bool oStale, bool mStale) = _peekOracle(cfg);
            bool paused = cfg.b20.isPaused(TRANSFER_FEATURE);
            if (oStale || mStale || paused || !policyOk || answer == 0) {
                anyHeldUnhealthy = true;
            } else {
                healthyColVal +=
                    (rawBal * answer * USDC_UNIT) /
                    (SHARE_UNIT * (10 ** cfg.oracleDecimals));
            }
        }
    }

    function _requireHeldCollateralHealthy() internal view {
        uint256 len = assetList.length;
        for (uint256 i = 0; i < len; i++) {
            address addr = assetList[i];
            AssetConfig storage cfg = assetConfigs[addr];
            if (cfg.b20.balanceOf(address(this)) == 0) continue;
            _requireValidAssetOracle(addr, cfg);
            _requireB20Transferable(cfg.b20);
        }
    }

    function _requireDeleverageCaller() internal view {
        if (msg.sender == agent) return;
        if (msg.sender == liquidityDesk && debtUsdc > 0 && _isCreditFrozen()) return;
        revert OnlyAgent();
    }

    function _isCreditFrozen() internal view returns (bool) {
        if (debtUsdc == 0) return false;
        (uint256 colVal, bool anyHeldUnhealthy) = _healthyCollateralValueUsdc();
        if (anyHeldUnhealthy) return true;
        uint256 ltv = colVal == 0 ? BPS : _ceilDiv(debtUsdc * BPS, colVal);
        return ltv >= maxLtvBps;
    }

    function _requireB20Transferable(IB20Token token) internal view {
        if (token.isPaused(TRANSFER_FEATURE)) revert B20TokenPaused();
        if (!policyRegistry.policyExists(policyId)) revert B20PolicyMissing(policyId);
        if (!policyRegistry.isAuthorized(policyId, address(this))) {
            revert B20PolicyBlocked(address(this));
        }
        if (!policyRegistry.isAuthorized(policyId, address(executionVenue))) {
            revert B20PolicyBlocked(address(executionVenue));
        }
    }

    function _ceilDiv(uint256 a, uint256 b) internal pure returns (uint256) {
        return a == 0 ? 0 : (a + b - 1) / b;
    }
}
