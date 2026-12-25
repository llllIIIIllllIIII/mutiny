// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @title TestTap
/// @notice Testnet only. Hands each address one helping of the demo memecoin, so anyone can try a
///         mutiny without trading on the curve first. Top it up by sending it tokens.
contract TestTap {
    using SafeERC20 for IERC20;

    IERC20 public immutable token;
    uint256 public immutable helping;
    mapping(address => bool) public served;

    error AlreadyServed();
    error TestnetOnly();

    constructor(IERC20 token_, uint256 helping_) {
        if (block.chainid == 56) revert TestnetOnly();
        token = token_;
        helping = helping_;
    }

    function pour() external {
        if (served[msg.sender]) revert AlreadyServed();
        served[msg.sender] = true;
        token.safeTransfer(msg.sender, helping);
    }
}
