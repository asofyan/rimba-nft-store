// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {ERC721URIStorage} from "@openzeppelin/contracts/token/ERC721/extensions/ERC721URIStorage.sol";
import {ERC2981} from "@openzeppelin/contracts/token/common/ERC2981.sol";

/// Koleksi bersama: siapa pun mint untuk dirinya sendiri dan membayar gas sendiri.
/// Tidak ada owner, pause, upgrade, burn, atau perubahan royalti setelah mint.
contract RimbaCollection is ERC721URIStorage, ERC2981 {
    uint96 public constant MAX_ROYALTY_BPS = 1000; // 10%

    uint256 public nextTokenId = 1;

    event Minted(uint256 indexed tokenId, address indexed creator, string uri, uint96 royaltyBps);

    error EmptyURI();
    error RoyaltyTooHigh(uint96 royaltyBps);

    constructor() ERC721("Rimba Collection", "RIMBA") {}

    function mint(string calldata uri, uint96 royaltyBps) external returns (uint256 tokenId) {
        if (bytes(uri).length == 0) revert EmptyURI();
        if (royaltyBps > MAX_ROYALTY_BPS) revert RoyaltyTooHigh(royaltyBps);

        tokenId = nextTokenId++;
        _setTokenURI(tokenId, uri);
        if (royaltyBps > 0) _setTokenRoyalty(tokenId, msg.sender, royaltyBps);
        emit Minted(tokenId, msg.sender, uri, royaltyBps);
        _safeMint(msg.sender, tokenId); // panggilan eksternal ke penerima: harus terakhir
    }

    function supportsInterface(bytes4 id) public view override(ERC721URIStorage, ERC2981) returns (bool) {
        return super.supportsInterface(id);
    }
}
