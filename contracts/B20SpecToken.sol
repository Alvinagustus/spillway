// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

interface IPolicyRegistry {
    function policyExists(uint64 policyId) external view returns (bool);
    function isAuthorized(uint64 policyId, address account) external view returns (bool);
}

/**
 * @title B20SpecToken
 * @notice Base B20 / ERC-8056 tokenized stock implementation aligned with live Base Mainnet
 *         precompiles (8 decimals, pausedFeatures/isPaused(uint8), PolicyRegistry uint64,
 *         uiMultiplier, and 2-arg Memo(caller, memo)).
 */
contract B20SpecToken {
    uint8 public constant decimals = 8;
    uint8 public constant TRANSFER_FEATURE = 0;
    uint256 private constant WAD = 1e18;

    string public name;
    string public symbol;
    address public owner;
    IPolicyRegistry public immutable policyRegistry;
    uint64 public immutable policyId;

    uint256 public totalSupply;
    uint256 private _multiplier = WAD;
    uint256 private _pausedMask;

    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);
    event Memo(address indexed caller, bytes32 indexed memo);
    event Announcement(uint256 indexed id, string description, string uri);
    event EndAnnouncement(uint256 indexed id);
    event FeaturePauseUpdated(uint8 indexed feature, bool isPaused);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    error OnlyOwner();
    error TokenPaused(uint8 feature);
    error PolicyDoesNotExist(uint64 policyId);
    error NotAuthorized(uint64 policyId, address account);
    error InsufficientBalance();
    error InsufficientAllowance();
    error InvalidMultiplier();
    error ZeroAddress();

    modifier onlyOwner() {
        if (msg.sender != owner) revert OnlyOwner();
        _;
    }

    constructor(
        string memory name_,
        string memory symbol_,
        address policyRegistry_,
        uint64 policyId_
    ) {
        if (policyRegistry_ == address(0)) revert ZeroAddress();
        name = name_;
        symbol = symbol_;
        policyRegistry = IPolicyRegistry(policyRegistry_);
        policyId = policyId_;
        owner = msg.sender;
    }

    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        address prev = owner;
        owner = newOwner;
        emit OwnershipTransferred(prev, newOwner);
    }

    function mint(address to, uint256 rawAmount) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        totalSupply += rawAmount;
        balanceOf[to] += rawAmount;
        emit Transfer(address(0), to, rawAmount);
    }

    function setFeaturePaused(uint8 feature, bool isPaused_) external onlyOwner {
        uint256 mask = 1 << feature;
        if (isPaused_) {
            _pausedMask |= mask;
        } else {
            _pausedMask &= ~mask;
        }
        emit FeaturePauseUpdated(feature, isPaused_);
    }

    function isPaused(uint8 feature) public view returns (bool) {
        return (_pausedMask & (1 << feature)) != 0;
    }

    function pausedFeatures() external view returns (uint8[] memory) {
        uint8 count = 0;
        for (uint8 i = 0; i < 8; i++) {
            if (isPaused(i)) count++;
        }
        uint8[] memory features = new uint8[](count);
        uint8 idx = 0;
        for (uint8 i = 0; i < 8; i++) {
            if (isPaused(i)) {
                features[idx++] = i;
            }
        }
        return features;
    }

    function updateUIMultiplier(
        uint256 newMultiplier,
        uint256 announcementId,
        string calldata description,
        string calldata uri
    ) external onlyOwner {
        if (newMultiplier == 0) revert InvalidMultiplier();
        emit Announcement(announcementId, description, uri);
        _multiplier = newMultiplier;
        emit EndAnnouncement(announcementId);
    }

    function uiMultiplier() public view returns (uint256) {
        return _multiplier;
    }

    function multiplier() external view returns (uint256) {
        return _multiplier;
    }

    function toUIAmount(uint256 rawAmount) public view returns (uint256) {
        return (rawAmount * _multiplier) / WAD;
    }

    function fromUIAmount(uint256 uiAmount) public view returns (uint256) {
        return (uiAmount * WAD) / _multiplier;
    }

    function balanceOfUI(address account) external view returns (uint256) {
        return toUIAmount(balanceOf[account]);
    }

    function totalSupplyUI() external view returns (uint256) {
        return toUIAmount(totalSupply);
    }

    /// @dev Mirrors B20 spec: approve() is NOT policy-gated.
    function approve(address spender, uint256 amount) external returns (bool) {
        if (spender == address(0)) revert ZeroAddress();
        allowance[msg.sender][spender] = amount;
        emit Approval(msg.sender, spender, amount);
        return true;
    }

    function transfer(address to, uint256 rawAmount) external returns (bool) {
        _transfer(msg.sender, to, rawAmount);
        return true;
    }

    function transferFrom(address from, address to, uint256 rawAmount) external returns (bool) {
        _spendAllowance(from, msg.sender, rawAmount);
        _transfer(from, to, rawAmount);
        return true;
    }

    function transferWithMemo(address to, uint256 rawAmount, bytes32 memo) external returns (bool) {
        _transfer(msg.sender, to, rawAmount);
        emit Memo(msg.sender, memo);
        return true;
    }

    function transferFromWithMemo(
        address from,
        address to,
        uint256 rawAmount,
        bytes32 memo
    ) external returns (bool) {
        _spendAllowance(from, msg.sender, rawAmount);
        _transfer(from, to, rawAmount);
        emit Memo(msg.sender, memo);
        return true;
    }

    function _spendAllowance(address from, address spender, uint256 amount) internal {
        uint256 allowed = allowance[from][spender];
        if (allowed < amount) revert InsufficientAllowance();
        if (allowed != type(uint256).max) {
            allowance[from][spender] = allowed - amount;
        }
    }

    function _transfer(address from, address to, uint256 rawAmount) internal {
        if (isPaused(TRANSFER_FEATURE)) revert TokenPaused(TRANSFER_FEATURE);
        if (to == address(0)) revert ZeroAddress();
        if (!policyRegistry.policyExists(policyId)) revert PolicyDoesNotExist(policyId);
        if (!policyRegistry.isAuthorized(policyId, from)) revert NotAuthorized(policyId, from);
        if (!policyRegistry.isAuthorized(policyId, to)) revert NotAuthorized(policyId, to);
        if (balanceOf[from] < rawAmount) revert InsufficientBalance();
        balanceOf[from] -= rawAmount;
        balanceOf[to] += rawAmount;
        emit Transfer(from, to, rawAmount);
    }
}
