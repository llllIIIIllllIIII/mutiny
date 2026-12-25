// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {BaseTaxVault} from "./taxvault/BaseTaxVault.sol";
import {ModuleEncodeSchema, ParamDescriptor} from "./libraries/OpenFourTypes.sol";

/// @title MutinyVault
/// @notice An OpenFour royalty template with a removable captain.
///
///         A creator who launches with this template keeps the token's royalty stream for as long as
///         holders are happy. If enough supply secretly agrees to replace them, the stream moves.
///
/// @dev Plugs into OpenFour's audited `ForwardVault` (TYPE_ID `SafuSkill.ForwardVault.v1`): the
///      platform clones this contract, calls `initialize`, and forwards ~94% of every royalty here.
///      No OpenFour change or approval is needed. All FHE lives in the `Mutiny` contract, so this
///      template stays small enough to read in one sitting.
contract MutinyVault is BaseTaxVault {
    using SafeERC20 for IERC20;

    struct Params {
        address captain;
        uint16 quorumBps;
        uint32 musterSeconds;
    }

    bytes32 public constant TYPE_ID = keccak256("Mutiny.MutinyVault.v1");
    uint16 public constant MIN_QUORUM_BPS = 100; // 1% of supply
    uint16 public constant MAX_QUORUM_BPS = 5_000; // 50% of supply
    uint32 public constant MAX_MUSTER = 30 days;

    /// @notice The only contract that can remove a captain.
    address public immutable mutiny;
    /// @notice Shortest muster a creator may choose. Minutes on testnet, a day on mainnet.
    uint32 public immutable minMuster;
    address private immutable _author;

    /// @notice Who can draw the royalties right now.
    address public captain;
    /// @notice When the current captain took over. Musters opened before this are void.
    uint40 public captainSince;
    /// @notice Share of total supply that must back one nominee.
    uint16 public quorumBps;
    /// @notice How long a muster stays open.
    uint32 public musterSeconds;
    /// @notice Musters whose result is being read, or whose winner has not taken the helm yet.
    /// @dev Drawing is paused while this is non-zero, so a losing captain cannot empty the hold in
    ///      the gap between the count and the handover.
    uint32 public holds;

    event CaptainChanged(address indexed from, address indexed to, bool mutinied);
    event Drawn(address indexed captain, address indexed asset, uint256 amount);
    event HoldChanged(uint32 holds);

    error NotCaptain();
    error NotMutiny();
    error HoldLocked();
    error ZeroAddress();
    error BadQuorum();
    error BadMuster();
    error NativeSendFailed();

    modifier onlyMutiny() {
        if (msg.sender != mutiny) revert NotMutiny();
        _;
    }

    constructor(address mutiny_, uint32 minMuster_, address author_) {
        if (mutiny_ == address(0)) revert ZeroAddress();
        if (minMuster_ == 0 || minMuster_ > MAX_MUSTER) revert BadMuster();
        mutiny = mutiny_;
        minMuster = minMuster_;
        _author = author_;
        _disableInitializers();
    }

    // ─── OpenFour template surface ──────────────────────────────────────────────

    /// @notice Receives the ~6% OpenFour developer royalty. Zero waives it.
    function authorWallet() public view override returns (address) {
        return _author;
    }

    function _customInit(address[] calldata, bytes calldata initParams) internal override {
        _setTypeId(TYPE_ID);
        Params memory p = abi.decode(initParams, (Params));
        if (p.captain == address(0)) revert ZeroAddress();
        if (p.quorumBps < MIN_QUORUM_BPS || p.quorumBps > MAX_QUORUM_BPS) revert BadQuorum();
        if (p.musterSeconds < minMuster || p.musterSeconds > MAX_MUSTER) revert BadMuster();
        captain = p.captain;
        captainSince = uint40(block.timestamp);
        quorumBps = p.quorumBps;
        musterSeconds = p.musterSeconds;
        emit CaptainChanged(address(0), p.captain, false);
    }

    /// @notice What four.meme's create page renders when a creator pastes this template's address.
    function moduleEncodeSchema() external pure override returns (ModuleEncodeSchema memory) {
        ParamDescriptor[] memory p = new ParamDescriptor[](3);
        p[0] = ParamDescriptor({
            name: "captain",
            abiType: "address",
            decimals: 0,
            optional: false,
            title: "Captain",
            defaultValue: "",
            hint: "Receives the token's royalties until holders vote for someone else",
            minValue: "",
            maxValue: ""
        });
        p[1] = ParamDescriptor({
            name: "quorumBps",
            abiType: "uint16",
            decimals: 0,
            optional: false,
            title: "Mutiny quorum (bps of supply)",
            defaultValue: "1000",
            hint: "Share of total supply that must secretly back one nominee. 1000 = 10%",
            minValue: "100",
            maxValue: "5000"
        });
        p[2] = ParamDescriptor({
            name: "musterSeconds",
            abiType: "uint32",
            decimals: 0,
            optional: false,
            title: "Muster length (seconds)",
            defaultValue: "259200",
            hint: "How long a vote stays open. 259200 = 3 days",
            minValue: "",
            maxValue: "2592000"
        });
        return ModuleEncodeSchema("taxvault", 1, p);
    }

    // ─── Captain ────────────────────────────────────────────────────────────────

    /// @notice Send everything in the hold to `to`. Pass `address(0)` for the native coin.
    function draw(address asset, address to) external returns (uint256 amount) {
        if (msg.sender != captain) revert NotCaptain();
        if (holds != 0) revert HoldLocked();
        if (to == address(0)) revert ZeroAddress();
        if (asset == address(0)) {
            amount = address(this).balance;
            emit Drawn(msg.sender, asset, amount);
            (bool ok,) = to.call{value: amount}("");
            if (!ok) revert NativeSendFailed();
        } else {
            amount = IERC20(asset).balanceOf(address(this));
            emit Drawn(msg.sender, asset, amount);
            IERC20(asset).safeTransfer(to, amount);
        }
    }

    /// @notice Step down on purpose. No vote needed.
    function handOver(address to) external {
        if (msg.sender != captain) revert NotCaptain();
        if (to == address(0)) revert ZeroAddress();
        emit CaptainChanged(msg.sender, to, false);
        captain = to;
        // `captainSince` is left alone on purpose. Otherwise a captain could void every open
        // muster by handing the helm to a second wallet of their own.
    }

    // ─── Mutiny ─────────────────────────────────────────────────────────────────

    function lockHold() external onlyMutiny {
        emit HoldChanged(++holds);
    }

    function releaseHold() external onlyMutiny {
        emit HoldChanged(--holds);
    }

    function replaceCaptain(address to) external onlyMutiny {
        emit CaptainChanged(captain, to, true);
        captain = to;
        captainSince = uint40(block.timestamp);
    }
}
