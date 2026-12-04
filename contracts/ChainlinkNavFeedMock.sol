// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/**
 * @title ChainlinkNavFeedMock
 * @notice Chainlink AggregatorV3Interface implementation for Base Sepolia mirroring live
 *         Base Mainnet Coinbase B20 Chainlink Total-Return NAV feeds (8 decimals).
 */
contract ChainlinkNavFeedMock {
    uint8 public constant decimals = 8;
    uint256 public constant version = 1;

    string public description;
    address public immutable updater;

    uint80 private _roundId;
    int256 private _answer;
    uint256 private _startedAt;
    uint256 private _updatedAt;
    uint80 private _answeredInRound;

    event AnswerUpdated(int256 indexed current, uint256 indexed roundId, uint256 updatedAt);

    error OnlyUpdater();
    error ZeroAddress();
    error InvalidAnswer();

    modifier onlyUpdater() {
        if (msg.sender != updater) revert OnlyUpdater();
        _;
    }

    constructor(string memory description_, int256 initialAnswer_, address updater_) {
        if (updater_ == address(0)) revert ZeroAddress();
        if (initialAnswer_ <= 0) revert InvalidAnswer();

        description = description_;
        updater = updater_;
        _roundId = 1;
        _answer = initialAnswer_;
        _startedAt = block.timestamp;
        _updatedAt = block.timestamp;
        _answeredInRound = 1;

        emit AnswerUpdated(initialAnswer_, 1, block.timestamp);
    }

    function updateAnswer(int256 newAnswer) external onlyUpdater {
        if (newAnswer <= 0) revert InvalidAnswer();
        _roundId += 1;
        _answer = newAnswer;
        _startedAt = block.timestamp;
        _updatedAt = block.timestamp;
        _answeredInRound = _roundId;

        emit AnswerUpdated(newAnswer, _roundId, block.timestamp);
    }

    /**
     * @notice Fault-injection helper for testing stale heartbeats, negative answers, and
     *         incomplete oracle rounds on local/testnet environments.
     */
    function setRoundData(
        uint80 roundId_,
        int256 answer_,
        uint256 updatedAt_,
        uint80 answeredInRound_
    ) external onlyUpdater {
        _roundId = roundId_;
        _answer = answer_;
        _startedAt = updatedAt_;
        _updatedAt = updatedAt_;
        _answeredInRound = answeredInRound_;

        emit AnswerUpdated(answer_, roundId_, updatedAt_);
    }

    function latestRoundData()
        external
        view
        returns (
            uint80 roundId,
            int256 answer,
            uint256 startedAt,
            uint256 updatedAt,
            uint80 answeredInRound
        )
    {
        return (_roundId, _answer, _startedAt, _updatedAt, _answeredInRound);
    }
}
