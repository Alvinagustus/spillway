// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/**
 * @title B20SpecToken
 * @notice Faithful Base B20 / ERC-8056 tokenized stock implementation (8 decimals,
 *         uiMultiplier, policy authorization, pause controls, and transferWithMemo).
 */
contract B20SpecToken {
    uint8 public constant decimals = 8;
    uint256 private constant WAD = 1e18;

    string public name;
    string public symbol;
    address public owner;
    bytes32 public immutable policyId;

    uint256 public totalSupply;
    uint256 private _multiplier = WAD;
    bool public paused;

    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    mapping(address => bool) public blocked;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);
    event Memo(address indexed from, address indexed to, uint256 value, bytes32 indexed memo);
    event Announcement(uint256 indexed id, string description, string uri);
    event EndAnnouncement(uint256 indexed id);
    event PolicyBlockUpdated(address indexed account, bool isBlocked);
    event PauseUpdated(bool isPaused);

    error OnlyOwner();
    error TokenPaused();
    error NotAuthorized(bytes32 policyId, address account);
    error InsufficientBalance();
    error InsufficientAllowance();
    error InvalidMultiplier();
    error ZeroAddress();

    modifier onlyOwner() {
        if (msg.sender != owner) revert OnlyOwner();
        _;
    }

    constructor(string memory name_, string memory symbol_, bytes32 policyId_) {
        name = name_;
        symbol = symbol_;
        policyId = policyId_;
        owner = msg.sender;
    }

    function mint(address to, uint256 rawAmount) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        totalSupply += rawAmount;
        balanceOf[to] += rawAmount;
        emit Transfer(address(0), to, rawAmount);
    }

    function setBlocked(address account, bool isBlocked) external onlyOwner {
        blocked[account] = isBlocked;
        emit PolicyBlockUpdated(account, isBlocked);
    }

    function setPaused(bool isPaused) external onlyOwner {
        paused = isPaused;
        emit PauseUpdated(isPaused);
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

    function policyExists(bytes32 id) external view returns (bool) {
        return id == policyId;
    }

    function isAuthorized(bytes32 id, address account) public view returns (bool) {
        if (id != policyId) return false;
        return !blocked[account];
    }

    /// @dev Mirrors B20 spec: approve() is NOT policy-gated.
    function approve(address spender, uint256 amount) external returns (bool) {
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
        emit Memo(msg.sender, to, rawAmount, memo);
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
        emit Memo(from, to, rawAmount, memo);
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
        if (paused) revert TokenPaused();
        if (to == address(0)) revert ZeroAddress();
        if (!isAuthorized(policyId, from)) revert NotAuthorized(policyId, from);
        if (!isAuthorized(policyId, to)) revert NotAuthorized(policyId, to);
        if (balanceOf[from] < rawAmount) revert InsufficientBalance();
        balanceOf[from] -= rawAmount;
        balanceOf[to] += rawAmount;
        emit Transfer(from, to, rawAmount);
    }
}
