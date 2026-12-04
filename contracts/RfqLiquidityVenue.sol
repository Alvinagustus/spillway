// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

interface IVenueERC20 {
    function balanceOf(address account) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

interface IVenueB20 is IVenueERC20 {
    function transferWithMemo(address to, uint256 rawAmount, bytes32 memo) external returns (bool);
    function transferFromWithMemo(
        address from,
        address to,
        uint256 rawAmount,
        bytes32 memo
    ) external returns (bool);
}

interface IVenueAggregatorV3 {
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

interface IB20ExecutionVenue {
    function quoteBuy(
        address b20Token,
        uint256 maxUsdcIn
    ) external view returns (uint256 rawB20Out, uint256 effectiveUsdcIn);

    function quoteSell(address b20Token, uint256 rawB20In) external view returns (uint256 usdcOut);

    function buyB20(
        address b20Token,
        uint256 maxUsdcIn,
        uint256 minRawB20Out,
        bytes32 memo
    ) external returns (uint256 rawB20Out, uint256 usdcSpent);

    function sellB20(
        address b20Token,
        uint256 rawB20In,
        uint256 minUsdcOut,
        bytes32 memo
    ) external returns (uint256 usdcOut);
}

/**
 * @title RfqLiquidityVenue
 * @notice Pluggable onchain RFQ execution venue for Base Sepolia B20 tokenized stocks.
 *         Quotes bids/asks around Chainlink raw-token NAV with an explicit spreadBps and
 *         settles B20 transfers using 2-arg Memo events. Replaceable by a DEX adapter on Mainnet.
 */
contract RfqLiquidityVenue is IB20ExecutionVenue {
    uint256 private constant BPS = 10_000;
    uint256 private constant SHARE_UNIT = 1e8;
    uint256 private constant USDC_UNIT = 1e6;
    uint256 private constant MAX_SPREAD_BPS = 1000; // 10% hard ceiling

    IVenueERC20 public immutable usdc;
    address public immutable owner;
    uint256 public immutable maxOracleDelay;
    uint256 public spreadBps;

    mapping(address => address) public navOracles;

    uint256 private _locked = 1;

    event AssetOracleConfigured(address indexed b20Token, address indexed navOracle);
    event SpreadUpdated(uint256 oldSpreadBps, uint256 newSpreadBps);
    event VenueSwapBuy(
        address indexed buyer,
        address indexed b20Token,
        uint256 usdcSpent,
        uint256 rawB20Out,
        uint256 spreadBps,
        bytes32 indexed memo
    );
    event VenueSwapSell(
        address indexed seller,
        address indexed b20Token,
        uint256 rawB20In,
        uint256 usdcOut,
        uint256 spreadBps,
        bytes32 indexed memo
    );

    error OnlyOwner();
    error Reentrancy();
    error ZeroAddress();
    error InvalidSpread();
    error InvalidOracleDelay();
    error UnsupportedAsset(address b20Token);
    error InvalidOracleAnswer();
    error StaleOracleAnswer(uint256 updatedAt, uint256 maxOracleDelay);
    error VenueSlippageExceeded();
    error InsufficientVenueLiquidity();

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

    constructor(address usdc_, uint256 initialSpreadBps_, uint256 maxOracleDelay_) {
        if (usdc_ == address(0)) revert ZeroAddress();
        if (initialSpreadBps_ > MAX_SPREAD_BPS) revert InvalidSpread();
        if (maxOracleDelay_ < 60 || maxOracleDelay_ > 7 days) revert InvalidOracleDelay();
        usdc = IVenueERC20(usdc_);
        owner = msg.sender;
        maxOracleDelay = maxOracleDelay_;
        spreadBps = initialSpreadBps_;
    }

    function setAssetOracle(address b20Token, address navOracle) external onlyOwner {
        if (b20Token == address(0) || navOracle == address(0)) revert ZeroAddress();
        navOracles[b20Token] = navOracle;
        emit AssetOracleConfigured(b20Token, navOracle);
    }

    function setSpreadBps(uint256 newSpreadBps) external onlyOwner {
        if (newSpreadBps > MAX_SPREAD_BPS) revert InvalidSpread();
        uint256 prev = spreadBps;
        spreadBps = newSpreadBps;
        emit SpreadUpdated(prev, newSpreadBps);
    }

    function quoteBuy(
        address b20Token,
        uint256 maxUsdcIn
    ) public view returns (uint256 rawB20Out, uint256 effectiveUsdcIn) {
        (uint256 answer, uint256 feedScale) = _readAssetPrice(b20Token);
        uint256 askFactor = BPS + spreadBps;
        uint256 denom = answer * USDC_UNIT * askFactor;
        rawB20Out = (maxUsdcIn * SHARE_UNIT * feedScale * BPS) / denom;
        if (rawB20Out == 0) return (0, 0);

        uint256 numerator = rawB20Out * denom;
        uint256 scale = SHARE_UNIT * feedScale * BPS;
        effectiveUsdcIn = (numerator + scale - 1) / scale;
        if (effectiveUsdcIn > maxUsdcIn) effectiveUsdcIn = maxUsdcIn;
    }

    function quoteSell(address b20Token, uint256 rawB20In) public view returns (uint256 usdcOut) {
        (uint256 answer, uint256 feedScale) = _readAssetPrice(b20Token);
        uint256 bidFactor = BPS - spreadBps;
        usdcOut = (rawB20In * answer * USDC_UNIT * bidFactor) / (SHARE_UNIT * feedScale * BPS);
    }

    function buyB20(
        address b20Token,
        uint256 maxUsdcIn,
        uint256 minRawB20Out,
        bytes32 memo
    ) external nonReentrant returns (uint256 rawB20Out, uint256 usdcSpent) {
        (rawB20Out, usdcSpent) = quoteBuy(b20Token, maxUsdcIn);
        if (rawB20Out == 0 || rawB20Out < minRawB20Out || usdcSpent == 0) {
            revert VenueSlippageExceeded();
        }
        IVenueB20 token = IVenueB20(b20Token);
        if (token.balanceOf(address(this)) < rawB20Out) revert InsufficientVenueLiquidity();

        require(usdc.transferFrom(msg.sender, address(this), usdcSpent), "Venue USDC pull failed");
        require(token.transferWithMemo(msg.sender, rawB20Out, memo), "Venue B20 transfer failed");

        emit VenueSwapBuy(msg.sender, b20Token, usdcSpent, rawB20Out, spreadBps, memo);
    }

    function sellB20(
        address b20Token,
        uint256 rawB20In,
        uint256 minUsdcOut,
        bytes32 memo
    ) external nonReentrant returns (uint256 usdcOut) {
        usdcOut = quoteSell(b20Token, rawB20In);
        if (usdcOut == 0 || usdcOut < minUsdcOut) revert VenueSlippageExceeded();
        if (usdc.balanceOf(address(this)) < usdcOut) revert InsufficientVenueLiquidity();

        IVenueB20 token = IVenueB20(b20Token);
        require(
            token.transferFromWithMemo(msg.sender, address(this), rawB20In, memo),
            "Venue B20 pull failed"
        );
        require(usdc.transfer(msg.sender, usdcOut), "Venue USDC transfer failed");

        emit VenueSwapSell(msg.sender, b20Token, rawB20In, usdcOut, spreadBps, memo);
    }

    function _readAssetPrice(
        address b20Token
    ) internal view returns (uint256 answer, uint256 feedScale) {
        address oracle = navOracles[b20Token];
        if (oracle == address(0)) revert UnsupportedAsset(b20Token);
        IVenueAggregatorV3 feed = IVenueAggregatorV3(oracle);
        (uint80 roundId, int256 rawAnswer, , uint256 updatedAt, uint80 answeredInRound) = feed
            .latestRoundData();
        if (
            rawAnswer <= 0 ||
            updatedAt == 0 ||
            answeredInRound < roundId ||
            updatedAt > block.timestamp
        ) {
            revert InvalidOracleAnswer();
        }
        if (block.timestamp - updatedAt > maxOracleDelay) {
            revert StaleOracleAnswer(updatedAt, maxOracleDelay);
        }
        uint8 dec = feed.decimals();
        if (dec > 18) revert InvalidOracleAnswer();
        answer = uint256(rawAnswer);
        feedScale = 10 ** dec;
    }
}
