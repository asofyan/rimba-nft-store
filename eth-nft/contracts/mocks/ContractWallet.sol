// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {IERC1271} from "@openzeppelin/contracts/interfaces/IERC1271.sol";
import {ERC721Holder} from "@openzeppelin/contracts/token/ERC721/utils/ERC721Holder.sol";

/// Khusus tes: wallet EIP-1271 yang bisa menolak tanda tangannya sendiri, atau menghabiskan semua gas.
contract ContractWallet is IERC1271, ERC721Holder {
    enum Mode {
        Valid,
        Invalid,
        BurnGas
    }

    address private immutable owner = msg.sender;
    Mode public mode;

    function setMode(Mode _mode) external {
        mode = _mode;
    }

    function run(address target, bytes calldata data) external {
        require(msg.sender == owner, "not owner");
        (bool ok,) = target.call(data);
        require(ok, "call failed");
    }

    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        while (mode == Mode.BurnGas) {}
        (address signer, ECDSA.RecoverError err,) = ECDSA.tryRecover(hash, signature);
        bool valid = mode == Mode.Valid && err == ECDSA.RecoverError.NoError && signer == owner;
        return valid ? IERC1271.isValidSignature.selector : bytes4(0xffffffff);
    }
}
