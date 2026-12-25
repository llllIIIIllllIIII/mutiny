// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/interfaces/IERC20Metadata.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {ERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/token/ERC7984/extensions/ERC7984ERC20Wrapper.sol";

/// @title SealedMeme
/// @notice A 1:1 confidential wrapper around one memecoin. Wrapping is public; every balance and
///         transfer after that is an encrypted ERC-7984 amount.
/// @dev Not specific to Mutiny. Any confidential app can share the same wrapper, which is good for
///      Mutiny: the more reasons there are to hold a sealed token, the less a wrap says.
///
///      Not for tokens that pay rewards to holders by balance. Those rewards would accrue to this
///      contract, which has no way to pass them on.
contract SealedMeme is ERC7984ERC20Wrapper, ZamaMultiChainConfig {
    constructor(IERC20Metadata token)
        ERC7984(string.concat("Sealed ", token.name()), string.concat("s", token.symbol()), "")
        ERC7984ERC20Wrapper(IERC20(address(token)))
    {}
}

/// @title Sailmaker
/// @notice Deploys exactly one SealedMeme per token, for anyone, forever at the same address.
contract Sailmaker {
    mapping(address token => SealedMeme) public sealedOf;

    event Sealed(address indexed token, address indexed sealedToken);

    function seal(address token) external returns (SealedMeme wrapper) {
        wrapper = sealedOf[token];
        if (address(wrapper) != address(0)) return wrapper;
        wrapper = new SealedMeme{salt: bytes32(uint256(uint160(token)))}(IERC20Metadata(token));
        sealedOf[token] = wrapper;
        emit Sealed(token, address(wrapper));
    }
}
