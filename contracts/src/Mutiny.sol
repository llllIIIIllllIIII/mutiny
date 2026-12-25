// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint8, euint64, externalEuint8, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {IMutinyVault} from "./IMutinyVault.sol";
import {SealedMeme, Sailmaker} from "./SealedMeme.sol";

/// @title Mutiny
/// @notice Lets holders of an OpenFour memecoin take the royalty stream away from an absent creator,
///         without the creator (or anyone else) being able to see it coming.
///
///         A muster is one vote. Holders lock encrypted weight behind an encrypted choice. When it
///         closes, the contract decrypts exactly one small number: 0 for "nothing happened", or the
///         seat of the nominee who reached quorum. Not the tally, not the margin, not who was in.
///
/// @dev Who can decrypt what:
///      - a ballot's weight: the voter, and nobody else
///      - a ballot's choice: nobody. It is never stored and no one is granted access
///      - the four running tallies: nobody, ever, including after a win
///      - the outcome (0..4): everyone, but only after the muster closes
contract Mutiny is ZamaMultiChainConfig {
    uint8 public constant SEATS = 4;
    /// @notice How long a winner has to take the helm before the captain can draw again.
    uint40 public constant HELM_WINDOW = 3 days;

    enum Phase {
        None,
        Open, // taking ballots
        Counting, // outcome is encrypted, waiting for its decryption proof
        Quiet, // no nominee reached quorum. Nothing else is known
        Carried, // a nominee won and may take the helm
        Done // helm taken, expired, or overtaken by a newer captain
    }

    struct Muster {
        IMutinyVault vault;
        SealedMeme sealedToken;
        uint64 quorum; // in sealed-token units
        uint40 openedAt;
        uint40 closesAt;
        uint40 helmDeadline;
        uint32 ballots;
        Phase phase;
        uint8 result;
        euint8 outcome;
    }

    Sailmaker public immutable sailmaker;

    Muster[] private _musters;
    mapping(uint256 id => bytes32[SEATS]) private _seals;
    mapping(uint256 id => euint64[SEATS]) private _tally;
    mapping(uint256 id => mapping(address voter => euint64)) private _locked;

    event MusterOpened(uint256 indexed id, address indexed vault, uint64 quorum, uint40 closesAt, bytes32[SEATS] seals);
    /// @dev Says that a ballot was cast. Says nothing about whether it carried any weight.
    event BallotCast(uint256 indexed id, address indexed voter);
    event MusterClosed(uint256 indexed id, euint8 outcome);
    event AllQuiet(uint256 indexed id);
    event MutinyCarried(uint256 indexed id, uint8 seat, uint40 helmDeadline);
    event HelmTaken(uint256 indexed id, address indexed newCaptain);
    event HelmForfeited(uint256 indexed id);
    event Reclaimed(uint256 indexed id, address indexed voter);

    error NotAMutinyVault();
    error NoSuchMuster();
    error MusterNotOpen();
    error MusterStillOpen();
    error WrongPhase(Phase phase);
    error BadOutcome();
    error WrongSeal();
    error HelmExpired();
    error HelmStillClaimable();
    error StaleMuster();
    error NothingLocked();
    error QuorumTooSmall();

    constructor(Sailmaker sailmaker_) {
        sailmaker = sailmaker_;
    }

    // ─── Opening ────────────────────────────────────────────────────────────────

    /// @notice Open a muster on `vault`. Anyone can, for any reason, so an open muster proves nothing.
    /// @param seals One per seat, from `sealFor`. Fill unused seats with random bytes: they look the
    ///        same as real ones, so the number of nominees stays hidden too.
    function openMuster(IMutinyVault vault, bytes32[SEATS] calldata seals) external returns (uint256 id) {
        if (vault.mutiny() != address(this)) revert NotAMutinyVault();
        address token = vault.taxVaultToken();
        SealedMeme sealedToken = sailmaker.seal(token);

        uint256 quorum = (IERC20(token).totalSupply() * vault.quorumBps()) / 10_000 / sealedToken.rate();
        if (quorum == 0) revert QuorumTooSmall();

        id = _musters.length;
        Muster storage m = _musters.push();
        m.vault = vault;
        m.sealedToken = sealedToken;
        m.quorum = SafeCast.toUint64(quorum);
        m.openedAt = uint40(block.timestamp);
        m.closesAt = uint40(block.timestamp) + vault.musterSeconds();
        m.phase = Phase.Open;
        _seals[id] = seals;

        emit MusterOpened(id, address(vault), m.quorum, m.closesAt, seals);
    }

    /// @notice The seal that hides a nominee until they win.
    function sealFor(address vault, address nominee, bytes32 salt) public view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), vault, nominee, salt));
    }

    // ─── Voting ─────────────────────────────────────────────────────────────────

    /// @notice Lock encrypted weight behind an encrypted seat (1..4). Any other seat backs nobody.
    /// @dev Needs `sealedToken.setOperator(mutiny, until)` first. Asking for more than you hold moves
    ///      zero, by ERC-7984 rules, and looks identical on chain. Call it as often as you like: a
    ///      zero-weight ballot is free cover for everyone else.
    function castBallot(
        uint256 id,
        externalEuint64 weightInput,
        externalEuint8 seatInput,
        bytes calldata inputProof
    ) external {
        Muster storage m = _get(id);
        if (m.phase != Phase.Open || block.timestamp >= m.closesAt) revert MusterNotOpen();

        euint64 asked = FHE.fromExternal(weightInput, inputProof);
        euint8 seat = FHE.fromExternal(seatInput, inputProof);

        FHE.allowTransient(asked, address(m.sealedToken));
        euint64 moved = m.sealedToken.confidentialTransferFrom(msg.sender, address(this), asked);

        euint64 zero = FHE.asEuint64(0);
        for (uint8 i = 0; i < SEATS; i++) {
            // Every seat is touched on every ballot, so gas and storage writes say nothing.
            euint64 sum = FHE.add(_tally[id][i], FHE.select(FHE.eq(seat, i + 1), moved, zero));
            FHE.allowThis(sum);
            _tally[id][i] = sum;
        }

        euint64 locked = FHE.add(_locked[id][msg.sender], moved);
        FHE.allowThis(locked);
        FHE.allow(locked, msg.sender);
        _locked[id][msg.sender] = locked;

        m.ballots++;
        emit BallotCast(id, msg.sender);
    }

    /// @notice Take your weight back once the muster's time is up.
    /// @dev Depends on nothing but the clock. No keeper, captain or decryption service can trap it.
    function reclaim(uint256 id) external {
        Muster storage m = _get(id);
        if (block.timestamp < m.closesAt) revert MusterStillOpen();
        euint64 locked = _locked[id][msg.sender];
        if (!FHE.isInitialized(locked)) revert NothingLocked();
        _locked[id][msg.sender] = euint64.wrap(0);
        FHE.allowTransient(locked, address(m.sealedToken));
        m.sealedToken.confidentialTransfer(msg.sender, locked);
        emit Reclaimed(id, msg.sender);
    }

    // ─── Counting ───────────────────────────────────────────────────────────────

    /// @notice Work out the outcome under encryption and make only that readable. Anyone can call.
    function closeMuster(uint256 id) external {
        Muster storage m = _get(id);
        if (m.phase != Phase.Open) revert WrongPhase(m.phase);
        if (block.timestamp < m.closesAt) revert MusterStillOpen();

        if (m.ballots == 0) {
            m.phase = Phase.Quiet;
            emit AllQuiet(id);
            return;
        }

        euint64 best = _tally[id][0];
        euint8 leader = FHE.asEuint8(1);
        for (uint8 i = 1; i < SEATS; i++) {
            ebool ahead = FHE.gt(_tally[id][i], best);
            best = FHE.select(ahead, _tally[id][i], best);
            leader = FHE.select(ahead, FHE.asEuint8(i + 1), leader);
        }
        euint8 outcome = FHE.select(FHE.ge(best, m.quorum), leader, FHE.asEuint8(0));
        FHE.allowThis(outcome);
        FHE.makePubliclyDecryptable(outcome);

        m.outcome = outcome;
        m.phase = Phase.Counting;
        m.vault.lockHold();
        emit MusterClosed(id, outcome);
    }

    /// @notice Post the decrypted outcome with its KMS proof. Anyone can call.
    function settle(uint256 id, uint8 result, bytes calldata decryptionProof) external {
        Muster storage m = _get(id);
        if (m.phase != Phase.Counting) revert WrongPhase(m.phase);

        bytes32[] memory handles = new bytes32[](1);
        handles[0] = euint8.unwrap(m.outcome);
        FHE.checkSignatures(handles, abi.encode(result), decryptionProof);
        if (result > SEATS) revert BadOutcome();

        m.result = result;
        if (result == 0) {
            m.phase = Phase.Quiet;
            m.vault.releaseHold();
            emit AllQuiet(id);
        } else {
            m.phase = Phase.Carried;
            m.helmDeadline = uint40(block.timestamp) + HELM_WINDOW;
            emit MutinyCarried(id, result, m.helmDeadline);
        }
    }

    // ─── Handover ───────────────────────────────────────────────────────────────

    /// @notice The winning nominee shows themselves for the first time and takes the royalty stream.
    function takeHelm(uint256 id, bytes32 salt) external {
        Muster storage m = _get(id);
        if (m.phase != Phase.Carried) revert WrongPhase(m.phase);
        if (block.timestamp > m.helmDeadline) revert HelmExpired();
        if (m.openedAt <= m.vault.captainSince()) revert StaleMuster();
        if (sealFor(address(m.vault), msg.sender, salt) != _seals[id][m.result - 1]) revert WrongSeal();

        m.phase = Phase.Done;
        m.vault.releaseHold();
        m.vault.replaceCaptain(msg.sender);
        emit HelmTaken(id, msg.sender);
    }

    /// @notice Release the hold if the winner never showed up, or another muster got there first.
    function forfeitHelm(uint256 id) external {
        Muster storage m = _get(id);
        if (m.phase != Phase.Carried) revert WrongPhase(m.phase);
        bool stale = m.openedAt <= m.vault.captainSince();
        if (!stale && block.timestamp <= m.helmDeadline) revert HelmStillClaimable();
        m.phase = Phase.Done;
        m.vault.releaseHold();
        emit HelmForfeited(id);
    }

    // ─── Views ──────────────────────────────────────────────────────────────────

    function musterCount() external view returns (uint256) {
        return _musters.length;
    }

    function musters(uint256 id) external view returns (Muster memory) {
        return _get(id);
    }

    function sealsOf(uint256 id) external view returns (bytes32[SEATS] memory) {
        return _seals[id];
    }

    /// @notice Encrypted handle. Only `voter` can decrypt it.
    function lockedOf(uint256 id, address voter) external view returns (euint64) {
        return _locked[id][voter];
    }

    /// @notice Encrypted handles. Published so anyone can check that nobody was granted access.
    function tallyOf(uint256 id) external view returns (euint64[SEATS] memory) {
        return _tally[id];
    }

    /// @notice Everything a worried captain can learn while a muster is open.
    /// @return ballots Ballots cast, including empty ones.
    /// @return ceiling The most weight that could exist: every sealed token there is. A captain who
    ///         sees this below quorum knows they are safe, so holders should seal early and widely.
    /// @return quorum Weight one nominee needs.
    function captainsView(uint256 id) external view returns (uint32 ballots, uint256 ceiling, uint64 quorum) {
        Muster storage m = _get(id);
        return (m.ballots, m.sealedToken.inferredTotalSupply(), m.quorum);
    }

    function _get(uint256 id) private view returns (Muster storage) {
        if (id >= _musters.length) revert NoSuchMuster();
        return _musters[id];
    }
}
