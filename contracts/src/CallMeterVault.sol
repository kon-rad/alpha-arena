// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {HtsAssociation} from "./HtsAssociation.sol";

interface ICallToken {
    function balanceOf(address who) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @notice Escrow for one configured, non-rebasing, exact-transfer ERC-20.
/// Prices, deposits and credits are denominated in its smallest unit.
contract CallMeterVault {
    error InvalidTerms();
    error InvalidVoucher();
    error CallClosed();
    error Unauthorized();
    error TransferFailed();

    ICallToken public immutable token;
    address public immutable treasury;
    uint64 public constant CLAIM_WINDOW = 120;
    bytes32 private constant DOMAIN_TYPE = keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 public constant VOUCHER_TYPE = keccak256("CallVoucher(bytes32 callId,bytes32 termsHash,uint64 cumulativeSeconds)");
    uint256 private constant HALF_ORDER = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;
    uint256 private locked;

    /// @param characterId Directory ID hash or registry-qualified identity hash.
    /// @param meterSigner Caller-selected session public key for duration vouchers.
    /// @param operator Provider's authorized closing address, frozen at funding.
    /// @param reserve Destination for inference and other compute revenue.
    struct Terms {
        bytes32 characterId;
        address meterSigner;
        address operator;
        address reserve;
        address owner;
        uint128 rate;
        uint64 maxSeconds;
        uint128 deposit;
    }

    struct Call {
        Terms terms;
        address payer;
        bytes32 termsHash;
        uint64 openedAt;
        uint64 stopAt;
        uint64 settledSeconds;
        bool closed;
    }

    mapping(bytes32 => Call) private calls;
    mapping(address => uint256) public claimable;

    event Funded(bytes32 indexed id, address indexed payer, bytes32 indexed characterId, bytes32 termsHash, uint128 deposit);
    event TickSettled(bytes32 indexed id, uint64 cumulativeSeconds, uint256 cumulativeCharge);
    event StopRequested(bytes32 indexed id, uint64 stoppedAt);
    event Closed(bytes32 indexed id, uint256 totalCharge, uint256 refund);
    event Withdrawn(address indexed recipient, uint256 amount);

    constructor(ICallToken paymentToken, address platformTreasury) {
        if (address(paymentToken) == address(0) || platformTreasury == address(0)) revert InvalidTerms();
        token = paymentToken;
        treasury = platformTreasury;
    }

    modifier nonReentrant() {
        if (locked != 0) revert Unauthorized();
        locked = 1;
        _;
        locked = 0;
    }

    function associateToken() external { HtsAssociation.associate(address(token)); }

    function getCall(bytes32 id) external view returns (Call memory) {
        return calls[id];
    }

    function startCall(bytes32 clientNonce, Terms calldata terms) external nonReentrant returns (bytes32 id) {
        if (
            terms.characterId == 0 || clientNonce == 0 || terms.meterSigner == address(0) ||
            terms.operator == address(0) || terms.owner == address(0) || terms.reserve == address(0) ||
            terms.rate == 0 || terms.maxSeconds == 0 ||
            uint256(terms.rate) * terms.maxSeconds > terms.deposit
        ) revert InvalidTerms();
        id = keccak256(abi.encode(msg.sender, clientNonce));
        Call storage c = calls[id];
        if (c.payer != address(0)) revert InvalidTerms();
        c.terms = terms;
        c.payer = msg.sender;
        c.termsHash = keccak256(abi.encode(terms));
        c.openedAt = uint64(block.timestamp);
        c.stopAt = c.openedAt + terms.maxSeconds;

        uint256 beforeBalance = token.balanceOf(address(this));
        if (!token.transferFrom(msg.sender, address(this), terms.deposit) ||
            token.balanceOf(address(this)) != beforeBalance + terms.deposit) revert TransferFailed();
        emit Funded(id, c.payer, terms.characterId, c.termsHash, terms.deposit);
    }

    function voucherDigest(bytes32 id, uint64 secondsUsed) public view returns (bytes32) {
        bytes32 domain = keccak256(abi.encode(DOMAIN_TYPE, keccak256("AlphaArena CallMeterVault"), keccak256("1"), block.chainid, address(this)));
        bytes32 voucher = keccak256(abi.encode(VOUCHER_TYPE, id, calls[id].termsHash, secondsUsed));
        return keccak256(abi.encodePacked(hex"1901", domain, voucher));
    }

    function settleTick(bytes32 id, uint64 secondsUsed, uint8 v, bytes32 r, bytes32 s) external nonReentrant {
        _settle(id, calls[id], secondsUsed, v, r, s);
    }

    /// @notice Fast close: the provider accepts the caller's last signed total.
    function endCall(bytes32 id, uint64 secondsUsed, uint8 v, bytes32 r, bytes32 s) external nonReentrant {
        Call storage c = calls[id];
        if (msg.sender != c.terms.operator) revert Unauthorized();
        if (c.closed) revert CallClosed();
        // Already-settled seconds require no additional signature.
        if (secondsUsed != c.settledSeconds) _settle(id, c, secondsUsed, v, r, s);
        _close(id, c);
    }

    /// @notice Stop immediately; the provider has a short window to deliver
    /// already-earned signed vouchers before the payer can recover the balance.
    function requestClose(bytes32 id) external nonReentrant {
        Call storage c = calls[id];
        if (msg.sender != c.payer) revert Unauthorized();
        if (c.closed) revert CallClosed();
        if (block.timestamp < c.stopAt) c.stopAt = uint64(block.timestamp);
        emit StopRequested(id, c.stopAt);
    }

    function refundExpired(bytes32 id) external nonReentrant {
        Call storage c = calls[id];
        if (c.payer == address(0) || c.closed || block.timestamp <= uint256(c.stopAt) + CLAIM_WINDOW) revert CallClosed();
        _close(id, c);
    }

    function _settle(bytes32 id, Call storage c, uint64 used, uint8 v, bytes32 r, bytes32 s) private {
        if (c.payer == address(0) || c.closed || block.timestamp > uint256(c.stopAt) + CLAIM_WINDOW) revert CallClosed();
        if (used <= c.settledSeconds || uint256(c.openedAt) + used > block.timestamp ||
            uint256(c.openedAt) + used > c.stopAt || (v != 27 && v != 28) || uint256(s) > HALF_ORDER) revert InvalidVoucher();
        if (ecrecover(voucherDigest(id, used), v, r, s) != c.terms.meterSigner) revert InvalidVoucher();
        uint256 beforeCharge = uint256(c.settledSeconds) * c.terms.rate;
        uint256 afterCharge = uint256(used) * c.terms.rate;
        if (afterCharge > c.terms.deposit) revert InvalidVoucher();
        c.settledSeconds = used;
        // All three floored cumulative shares are monotone. Paying their deltas
        // gives identical results for one voucher or any heartbeat partition.
        claimable[c.terms.reserve] += afterCharge / 2 - beforeCharge / 2;
        claimable[c.terms.owner] += (afterCharge * 3 / 10) - (beforeCharge * 3 / 10);
        claimable[treasury] += afterCharge / 5 - beforeCharge / 5;
        emit TickSettled(id, used, afterCharge);
    }

    function _close(bytes32 id, Call storage c) private {
        c.closed = true;
        uint256 charge = uint256(c.settledSeconds) * c.terms.rate;
        uint256 refund = c.terms.deposit - charge;
        // Assign at most two remaining atomic units to the treasury once.
        claimable[treasury] += charge - charge / 2 - (charge * 3 / 10) - charge / 5;
        claimable[c.payer] += refund;
        emit Closed(id, charge, refund);
    }

    /// @notice A relayer may withdraw on behalf of any recipient. The
    /// destination is fixed, including for unused deposits.
    function withdrawFor(address recipient) external nonReentrant {
        uint256 amount = claimable[recipient];
        if (amount == 0) return;
        claimable[recipient] = 0;
        if (!token.transfer(recipient, amount)) revert TransferFailed();
        emit Withdrawn(recipient, amount);
    }
}
