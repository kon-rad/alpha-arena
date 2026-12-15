// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {HtsAssociation} from "./HtsAssociation.sol";

interface ISplitToken {
    function balanceOf(address account) external view returns (uint256);
    function transfer(address to, uint256 value) external returns (bool);
}

/// @notice An immutable receiving account for one character's discrete x402 payments.
/// A native Hedera CryptoTransfer credits its associated HTS fungible token directly.
contract CallRevenueSplit {
    error InvalidDestination();
    error TransferFailed();
    error ReentrantRelease();

    bytes32 public immutable personaKey;
    ISplitToken public immutable token;
    address public immutable reserve;
    address public immutable owner;
    address public immutable treasury;
    uint256 public totalReleased;
    mapping(address => uint256) public released;
    bool private entered;

    event Released(address indexed recipient, uint256 amount, uint256 lifetimeReleased);

    constructor(bytes32 key, ISplitToken asset, address compute, address creator, address platform) {
        if (key == 0 || address(asset) == address(0) || compute == address(0) || creator == address(0) ||
            platform == address(0) || compute == address(this) || creator == address(this) || platform == address(this)) {
            revert InvalidDestination();
        }
        personaKey = key;
        token = asset;
        reserve = compute;
        owner = creator;
        treasury = platform;
    }

    function associateToken() external { HtsAssociation.associate(address(token)); }

    modifier nonReentrant() {
        if (entered) revert ReentrantRelease();
        entered = true;
        _;
        entered = false;
    }

    function received() public view returns (uint256) {
        return totalReleased + token.balanceOf(address(this));
    }

    /// @dev Every 10 indivisible units follow R,O,R,T,R,O,R,T,R,O. Each cumulative
    /// entitlement is monotone, including when a single smallest unit is received.
    function entitlement(address recipient, uint256 gross) public view returns (uint256 due) {
        uint256 cycles = gross / 10;
        uint256 tail = gross % 10;
        uint256 compute = cycles * 5 + (tail + 1) / 2;
        uint256 creator = cycles * 3 + (tail + 2) / 4;
        if (recipient == reserve) due += compute;
        if (recipient == owner) due += creator;
        if (recipient == treasury) due += gross - compute - creator;
    }

    function releasable(address recipient) external view returns (uint256) {
        return entitlement(recipient, received()) - released[recipient];
    }

    function release() external nonReentrant {
        uint256 gross = received();
        _release(reserve, gross);
        if (owner != reserve) _release(owner, gross);
        if (treasury != reserve && treasury != owner) _release(treasury, gross);
    }

    // A frozen or unassociated beneficiary cannot prevent another from collecting.
    function releaseFor(address recipient) external nonReentrant {
        _release(recipient, received());
    }

    function _release(address recipient, uint256 gross) private {
        uint256 total = entitlement(recipient, gross);
        uint256 amount = total - released[recipient];
        if (amount == 0) return;
        released[recipient] = total;
        totalReleased += amount;
        if (!token.transfer(recipient, amount)) revert TransferFailed();
        emit Released(recipient, amount, total);
    }
}
