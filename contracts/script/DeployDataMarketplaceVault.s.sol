// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {DataMarketplaceVault, IUsdcToken} from "../src/DataMarketplaceVault.sol";

interface Vm {
    function envAddress(string calldata name) external returns (address);
    function startBroadcast() external;
    function stopBroadcast() external;
}

/// @notice Deploys DataMarketplaceVault to Base Sepolia (or Base mainnet).
/// Required env vars:
/// - ARENA_BASE_USDC_ADDRESS (Base Sepolia Circle USDC: 0x036CbD53842c5426634e7929541eC2318f3dCF7e)
/// - ARENA_BASE_TREASURY_ADDRESS (AlphaArena treasury address receiving prepaid credits + 20% dataset fees)
contract DeployDataMarketplaceVault {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function run() external returns (DataMarketplaceVault vault) {
        address usdc = vm.envAddress("ARENA_BASE_USDC_ADDRESS");
        address treasury = vm.envAddress("ARENA_BASE_TREASURY_ADDRESS");

        vm.startBroadcast();
        vault = new DataMarketplaceVault(IUsdcToken(usdc), treasury);
        vm.stopBroadcast();
    }
}
