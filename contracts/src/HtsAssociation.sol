// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IHederaAssociation {
    function associateToken(address account, address token) external returns (int64);
}

library HtsAssociation {
    error AssociationFailed(int64 code);

    function associate(address token) internal {
        // Hedera Token Service returns SUCCESS (22) or TOKEN_ALREADY_ASSOCIATED_TO_ACCOUNT (194).
        int64 result = IHederaAssociation(address(0x167)).associateToken(address(this), token);
        if (result != 22 && result != 194) revert AssociationFailed(result);
    }
}
