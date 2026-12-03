// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/**
 * @title PolicyRegistryMock
 * @notice Mirrors Base's PolicyRegistry singleton (0x8453...0002) using uint64 policyId.
 */
contract PolicyRegistryMock {
    address public owner;
    mapping(uint64 => bool) private _exists;
    mapping(uint64 => mapping(address => bool)) private _blocked;

    event PolicyCreated(uint64 indexed policyId);
    event PolicyBlockUpdated(uint64 indexed policyId, address indexed account, bool isBlocked);

    error OnlyOwner();

    modifier onlyOwner() {
        if (msg.sender != owner) revert OnlyOwner();
        _;
    }

    constructor() {
        owner = msg.sender;
    }

    function createPolicy(uint64 policyId) external onlyOwner {
        _exists[policyId] = true;
        emit PolicyCreated(policyId);
    }

    function setBlocked(uint64 policyId, address account, bool isBlocked) external onlyOwner {
        _blocked[policyId][account] = isBlocked;
        emit PolicyBlockUpdated(policyId, account, isBlocked);
    }

    function policyExists(uint64 policyId) external view returns (bool) {
        return _exists[policyId];
    }

    /// @dev Mirrors Base PolicyRegistry: never reverts, returns !blocked for account.
    function isAuthorized(uint64 policyId, address account) external view returns (bool) {
        return !_blocked[policyId][account];
    }
}
