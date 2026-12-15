// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {DataMarketplaceVault, IUsdcToken} from "../src/DataMarketplaceVault.sol";
import {ExactToken} from "./CallMeterVault.t.sol";

contract DataMarketplaceVaultTest {
    function testFuzzDatasetSplitConservation(uint96 rawPrice) public {
        uint256 price = uint256(rawPrice) % 1_000_000_000_000 + 1;
        ExactToken usdc = new ExactToken();
        address treasury = address(0xBEEF);
        address publisher = address(0xCAFE);
        DataMarketplaceVault vault = new DataMarketplaceVault(
            IUsdcToken(address(usdc)),
            treasury
        );

        usdc.mint(address(this), price);
        usdc.approve(address(vault), price);

        vault.purchaseDataset(keccak256("port-congestion-v1"), publisher, price);

        uint256 expectedFee = (price * 2_000) / 10_000;
        uint256 expectedPublisher = price - expectedFee;

        require(usdc.balanceOf(publisher) == expectedPublisher, "publisher mismatch");
        require(usdc.balanceOf(treasury) == expectedFee, "treasury mismatch");
        require(
            usdc.balanceOf(publisher) + usdc.balanceOf(treasury) == price,
            "conservation failed"
        );
        require(vault.totalDatasetVolume() == price, "volume mismatch");
        require(vault.totalTreasuryFees() == expectedFee, "fee total mismatch");
    }

    function testDepositCreditsAndPurchasePack() public {
        ExactToken usdc = new ExactToken();
        address treasury = address(0x1111);
        DataMarketplaceVault vault = new DataMarketplaceVault(
            IUsdcToken(address(usdc)),
            treasury
        );

        uint256 topup = 24_000_000; // 24.00 USDC
        uint256 packPrice = 19_000_000; // 19.00 USDC (Risk & Weather)
        usdc.mint(address(this), topup + packPrice);
        usdc.approve(address(vault), topup + packPrice);

        vault.depositCredits(topup);
        require(vault.lifetimeCreditsDeposited(address(this)) == topup, "credits mismatch");
        require(vault.totalCreditsDeposited() == topup, "total credits mismatch");

        vault.purchasePack(keccak256("pack:risk-weather"), packPrice);
        require(usdc.balanceOf(treasury) == topup + packPrice, "treasury balance mismatch");
    }

    function testPublisherEqualsTreasuryStillConserves() public {
        ExactToken usdc = new ExactToken();
        address treasury = address(0x2222);
        DataMarketplaceVault vault = new DataMarketplaceVault(
            IUsdcToken(address(usdc)),
            treasury
        );
        uint256 price = 5_000_000; // 5.00 USDC
        usdc.mint(address(this), price);
        usdc.approve(address(vault), price);

        vault.purchaseDataset(keccak256("platform-dataset"), treasury, price);
        require(usdc.balanceOf(treasury) == price, "full amount mismatch");
    }

    function testRejectsZeroPriceOrZeroPublisher() public {
        ExactToken usdc = new ExactToken();
        DataMarketplaceVault vault = new DataMarketplaceVault(
            IUsdcToken(address(usdc)),
            address(0x3333)
        );

        (bool okZeroPrice, ) = address(vault).call(
            abi.encodeWithSelector(
                vault.purchaseDataset.selector,
                keccak256("x"),
                address(0x4444),
                0
            )
        );
        require(!okZeroPrice, "zero price must revert");

        (bool okZeroPub, ) = address(vault).call(
            abi.encodeWithSelector(
                vault.purchaseDataset.selector,
                keccak256("x"),
                address(0),
                1_000_000
            )
        );
        require(!okZeroPub, "zero publisher must revert");
    }
}
