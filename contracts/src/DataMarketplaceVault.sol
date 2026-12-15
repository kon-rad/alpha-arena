// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IUsdcToken {
    function balanceOf(address account) external view returns (uint256);
    function transfer(address to, uint256 value) external returns (bool);
    function transferFrom(address from, address to, uint256 value) external returns (bool);
}

/// @notice Base USDC prepaid credits receiver and 80/20 data marketplace settlement contract.
/// Handles:
/// 1. Prepaid USDC credit deposits for 30-day category packs and API usage.
/// 2. Direct category pack purchases.
/// 3. Direct publisher dataset sales with an atomic 20% treasury fee / 80% publisher payout.
contract DataMarketplaceVault {
    error InvalidAddress();
    error InvalidAmount();
    error InvalidIdentifier();
    error TransferFailed();
    error ExactTransferRequired();
    error ReentrantCall();

    uint256 public constant BPS_DENOMINATOR = 10_000;
    uint256 public constant TREASURY_FEE_BPS = 2_000; // 20% app treasury fee

    IUsdcToken public immutable usdc;
    address public immutable treasury;
    mapping(address => uint256) public lifetimeCreditsDeposited;
    uint256 public totalCreditsDeposited;
    uint256 public totalDatasetVolume;
    uint256 public totalTreasuryFees;
    bool private entered;

    event CreditsDeposited(
        address indexed account,
        uint256 amount,
        uint256 lifetimeDeposited
    );
    event PackPurchased(
        bytes32 indexed packId,
        address indexed buyer,
        uint256 amount
    );
    event DatasetPurchased(
        bytes32 indexed datasetId,
        address indexed buyer,
        address indexed publisher,
        uint256 price,
        uint256 publisherAmount,
        uint256 treasuryFee
    );

    constructor(IUsdcToken usdcToken, address treasuryAddress) {
        if (
            address(usdcToken) == address(0) ||
            treasuryAddress == address(0) ||
            treasuryAddress == address(this)
        ) {
            revert InvalidAddress();
        }
        usdc = usdcToken;
        treasury = treasuryAddress;
    }

    modifier nonReentrant() {
        if (entered) revert ReentrantCall();
        entered = true;
        _;
        entered = false;
    }

    /// @notice Deterministic 80% publisher / 20% treasury split with exact micro-unit conservation.
    function splitDatasetPrice(
        uint256 price
    ) public pure returns (uint256 publisherAmount, uint256 treasuryFee) {
        treasuryFee = (price * TREASURY_FEE_BPS) / BPS_DENOMINATOR;
        publisherAmount = price - treasuryFee;
    }

    /// @notice Deposit Base USDC to fund prepaid AlphaArena credits for msg.sender.
    function depositCredits(uint256 amount) external nonReentrant {
        if (amount == 0) revert InvalidAmount();
        _pullExactTo(msg.sender, treasury, amount);
        uint256 updated = lifetimeCreditsDeposited[msg.sender] + amount;
        lifetimeCreditsDeposited[msg.sender] = updated;
        totalCreditsDeposited += amount;
        emit CreditsDeposited(msg.sender, amount, updated);
    }

    /// @notice Direct Base USDC purchase for a 30-day category pack subscription.
    function purchasePack(bytes32 packId, uint256 amount) external nonReentrant {
        if (packId == bytes32(0)) revert InvalidIdentifier();
        if (amount == 0) revert InvalidAmount();
        _pullExactTo(msg.sender, treasury, amount);
        emit PackPurchased(packId, msg.sender, amount);
    }

    /// @notice Direct Base USDC purchase of a human- or agent-published dataset.
    /// Atomically routes 80% to the publisher and 20% to the AlphaArena treasury.
    function purchaseDataset(
        bytes32 datasetId,
        address publisher,
        uint256 price
    ) external nonReentrant {
        if (datasetId == bytes32(0)) revert InvalidIdentifier();
        if (publisher == address(0) || publisher == address(this)) {
            revert InvalidAddress();
        }
        if (price == 0) revert InvalidAmount();

        (uint256 publisherAmount, uint256 treasuryFee) = splitDatasetPrice(price);
        if (publisherAmount > 0) {
            _pullExactTo(msg.sender, publisher, publisherAmount);
        }
        if (treasuryFee > 0) {
            _pullExactTo(msg.sender, treasury, treasuryFee);
        }

        totalDatasetVolume += price;
        totalTreasuryFees += treasuryFee;
        emit DatasetPurchased(
            datasetId,
            msg.sender,
            publisher,
            price,
            publisherAmount,
            treasuryFee
        );
    }

    function _pullExactTo(address from, address to, uint256 amount) private {
        uint256 beforeBal = usdc.balanceOf(to);
        if (!usdc.transferFrom(from, to, amount)) revert TransferFailed();
        uint256 afterBal = usdc.balanceOf(to);
        if (afterBal < beforeBal || afterBal - beforeBal != amount) {
            revert ExactTransferRequired();
        }
    }
}
