// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC721Receiver} from "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";
import {RimbaCollection} from "../RimbaCollection.sol";

/// Khusus tes: penerima yang mint sekali lagi dari dalam onERC721Received.
contract ReentrantMinter is IERC721Receiver {
    RimbaCollection private immutable collection;
    bool private reentered;

    constructor(RimbaCollection _collection) {
        collection = _collection;
    }

    function start() external {
        collection.mint("ipfs://outer", 500);
    }

    function onERC721Received(address, address, uint256, bytes calldata) external returns (bytes4) {
        if (!reentered) {
            reentered = true;
            collection.mint("ipfs://inner", 100);
        }
        return IERC721Receiver.onERC721Received.selector;
    }
}
