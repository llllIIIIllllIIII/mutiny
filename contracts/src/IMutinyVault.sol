// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice What Mutiny needs from a vault. See `openfour/MutinyVault.sol`.
interface IMutinyVault {
    function mutiny() external view returns (address);
    function taxVaultToken() external view returns (address);
    function captain() external view returns (address);
    function captainSince() external view returns (uint40);
    function quorumBps() external view returns (uint16);
    function musterSeconds() external view returns (uint32);
    function lockHold() external;
    function releaseHold() external;
    function replaceCaptain(address to) external;
}
