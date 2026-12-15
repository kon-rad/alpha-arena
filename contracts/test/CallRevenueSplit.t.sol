// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {CallRevenueSplit, ISplitToken} from "../src/CallRevenueSplit.sol";
import {ExactToken} from "./CallMeterVault.t.sol";

contract CallRevenueSplitTest {
    function testFuzzOneUnitEpochs(uint16 total, uint8 step) public {
        uint256 gross = uint256(total) % 513;
        uint256 interval = uint256(step) + 1;
        ExactToken token = new ExactToken();
        address compute = address(17);
        address creator = address(18);
        address platform = address(19);
        CallRevenueSplit split = new CallRevenueSplit(bytes32(uint256(1)), ISplitToken(address(token)), compute, creator, platform);
        uint256 added;
        while (added < gross) {
            uint256 amount = gross-added < interval ? gross-added : interval;
            token.mint(address(split), amount);
            split.releaseFor(creator);
            split.release();
            added += amount;
        }
        require(split.received() == gross && split.totalReleased() == gross);
        require(token.balanceOf(address(split)) == 0);
        require(token.balanceOf(compute) == gross/10*5+(gross%10+1)/2);
        require(token.balanceOf(creator) == gross/10*3+(gross%10+2)/4);
        split.release();
        require(token.balanceOf(compute)+token.balanceOf(creator)+token.balanceOf(platform)==gross);
    }

    function testSharedWalletReceivesAllRoles() public {
        ExactToken token = new ExactToken();
        CallRevenueSplit split = new CallRevenueSplit(bytes32(uint256(1)), ISplitToken(address(token)), address(this), address(this), address(this));
        token.mint(address(split), 21);
        split.releaseFor(address(8));
        require(split.totalReleased() == 0);
        split.release();
        require(token.balanceOf(address(this)) == 21 && split.received() == 21);
    }
}
