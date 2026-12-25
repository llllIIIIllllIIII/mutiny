// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint8, euint64, externalEuint8, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {IMutinyVault} from "./IMutinyVault.sol";
import {SealedMeme, Sailmaker} from "./SealedMeme.sol";

/// @title Mutiny
/// @notice Lets holders of an OpenFour memecoin take the royalty stream away from an absent creator.
///         The creator can see that a vote is open. They cannot see whether it is winning.
///
///         A muster is one vote. Holders lock encrypted weight behind an encrypted choice. When it
///         closes, the contract decrypts exactly one small number: 0 for "nothing happened", or the
///         seat of the nominee who won. Not the tally, not the margin, not anyone's weight.
///
/// @dev Who can decrypt what:
///      - a ballot's weight: the voter, and nobody else
///      - a ballot's seat: nobody through this contract. It is never stored and never shared. A voter
///        can still keep and publish their own copy, so this is not bribery-proof
///      - the four running tallies: nobody, ever, including after a win
///      - the heaviest weight of a watch: nobody. It only decides between rival musters
///      - the outcome (0..4): everyone, but only after the muster closes
contract Mutiny is ZamaMultiChainConfig {
    uint8 public constant SEATS = 4;
    /// @notice How long a winner has to take the helm before the captain can draw again.
    uint40 public constant HELM_WINDOW = 3 days;
    /// @notice A muster has to be closed within this time or it counts for nothing. Once closed, it is
    ///         also how long to wait for a decryption proof before the hold can be released without one.
    uint40 public constant COUNT_WINDOW = 7 days;
    /// @notice Longest muster length accepted from a vault. Voters' tokens are locked until the close,
    ///         which can be up to one and a half lengths away.
    uint32 public constant MAX_MUSTER = 30 days;

    enum Phase {
        None,
        Open, // taking ballots
        Counting, // outcome is encrypted, waiting for its decryption proof until `helmDeadline`
        Quiet, // no quorum, or a rival closing at the same moment was at least as heavy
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
    /// @dev At some ballot, enough sealed tokens existed to make a quorum possible.
    mapping(uint256 id => bool) private _reachable;

    /// @dev Musters on one vault that close together form a watch and compete by weight. Heaviest
    ///      so far in each watch, encrypted.
    mapping(address vault => mapping(uint40 closesAt => euint64)) private _heaviest;
    /// @dev Musters of a watch that could have won and have not been closed yet.
    mapping(address vault => mapping(uint40 closesAt => uint256)) private _uncounted;
    /// @dev Where a muster stands against others on its vault: later watch first, then later close.
    mapping(uint256 id => uint256) private _rank;
    mapping(address vault => uint256) private _helmRank;
    uint64 private _closings;

    event MusterOpened(
        uint256 indexed id,
        address indexed vault,
        address indexed opener,
        uint64 quorum,
        uint40 closesAt,
        bytes32[SEATS] seals
    );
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
    error MusterTooLong();
    error RivalNotClosed();

    constructor(Sailmaker sailmaker_) {
        sailmaker = sailmaker_;
    }

    // ─── Opening ────────────────────────────────────────────────────────────────

    /// @notice Open a muster on `vault`. Anyone can, for any reason, so an open muster proves nothing.
    /// @dev All musters on a vault close at shared moments, every `musterSeconds`, so a muster lasts
    ///      between half and one and a half lengths. Rivals that close together are ranked by weight.
    ///      Without this, a captain could rush a small muster of their own through first and void a
    ///      much bigger one.
    /// @param seals One per seat, from `sealFor`. With fewer than four nominees, repeat them with a
    ///        fresh salt each. Do not leave a seat nobody can claim: a captain could pile weight on it
    ///        and win for no one. Seals look alike, so the number of nominees stays hidden.
    function openMuster(IMutinyVault vault, bytes32[SEATS] calldata seals) external returns (uint256 id) {
        if (vault.mutiny() != address(this)) revert NotAMutinyVault();
        address token = vault.taxVaultToken();
        SealedMeme sealedToken = sailmaker.seal(token);

        uint32 length = vault.musterSeconds();
        if (length > MAX_MUSTER) revert MusterTooLong();

        uint256 quorum = (IERC20(token).totalSupply() * vault.quorumBps()) / 10_000 / sealedToken.rate();
        if (quorum == 0) revert QuorumTooSmall();

        id = _musters.length;
        Muster storage m = _musters.push();
        m.vault = vault;
        m.sealedToken = sealedToken;
        m.quorum = SafeCast.toUint64(quorum);
        m.openedAt = uint40(block.timestamp);
        m.closesAt = nextClose(length);
        m.phase = Phase.Open;
        _seals[id] = seals;

        emit MusterOpened(id, address(vault), msg.sender, m.quorum, m.closesAt, seals);
    }

    /// @notice When a muster of this length would close if it opened now.
    function nextClose(uint32 length) public view returns (uint40) {
        uint256 end = (block.timestamp / length + 1) * length;
        if (end - block.timestamp < length / 2) end += length;
        return uint40(end);
    }

    /// @notice The seal that hides a nominee until they win.
    function sealFor(address vault, address nominee, bytes32 salt) public view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), vault, nominee, salt));
    }

    // ─── Voting ─────────────────────────────────────────────────────────────────

    /// @notice Lock encrypted weight behind an encrypted seat (1..4). Any other seat backs nobody.
    /// @dev Needs `sealedToken.setOperator(mutiny, until)` first. Asking for more than you hold moves
    ///      zero, by ERC-7984 rules, and looks identical on chain. Call it as often as you like: a
    ///      zero-weight ballot is cover for everyone else. It only works as cover from a wallet that
    ///      has held sealed tokens. A wallet that never did has a balance everyone knows is zero.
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

        if (!_reachable[id] && m.sealedToken.inferredTotalSupply() >= m.quorum) {
            _reachable[id] = true;
            _uncounted[address(m.vault)][m.closesAt]++;
        }

        m.ballots++;
        emit BallotCast(id, msg.sender);
    }

    /// @notice Take your weight back once the muster's time is up.
    /// @dev Waits for the clock and nothing else in this contract: no captain, keeper or decryption
    ///      proof is involved. Like any FHE call, it needs Zama's host contracts to be running.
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
    /// @dev Between two musters of exactly the same weight, the one closed first wins.
    function closeMuster(uint256 id) external {
        Muster storage m = _get(id);
        if (m.phase != Phase.Open) revert WrongPhase(m.phase);
        if (block.timestamp < m.closesAt) revert MusterStillOpen();

        if (_reachable[id]) _uncounted[address(m.vault)][m.closesAt]--;

        // Nobody could have won, or nobody counted it in time, so there is nothing to decrypt and no
        // reason to pause the captain. Without the time limit, an old win could be kept and used
        // years later by people who no longer hold a single token.
        if (!_reachable[id] || block.timestamp > m.closesAt + COUNT_WINDOW) {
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

        ebool wins = FHE.ge(best, m.quorum);
        address vault = address(m.vault);
        euint64 heaviest = _heaviest[vault][m.closesAt];
        if (FHE.isInitialized(heaviest)) {
            ebool heavier = FHE.gt(best, heaviest);
            wins = FHE.and(wins, heavier);
            best = FHE.select(heavier, best, heaviest);
        }
        FHE.allowThis(best);
        _heaviest[vault][m.closesAt] = best;
        _rank[id] = (uint256(m.closesAt) << 64) | ++_closings;

        euint8 outcome = FHE.select(wins, leader, FHE.asEuint8(0));
        FHE.allowThis(outcome);
        FHE.makePubliclyDecryptable(outcome);

        m.outcome = outcome;
        m.phase = Phase.Counting;
        m.helmDeadline = uint40(block.timestamp) + COUNT_WINDOW;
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
    /// @dev Waits until every rival that closed at the same moment has been counted. Otherwise a
    ///      lighter winner could take the helm and empty the hold before the heavier one is closed.
    function takeHelm(uint256 id, bytes32 salt) external {
        Muster storage m = _get(id);
        if (m.phase != Phase.Carried) revert WrongPhase(m.phase);
        if (block.timestamp > m.helmDeadline) revert HelmExpired();
        if (_isStale(id, m)) revert StaleMuster();
        if (_uncounted[address(m.vault)][m.closesAt] != 0) revert RivalNotClosed();
        if (sealFor(address(m.vault), msg.sender, salt) != _seals[id][m.result - 1]) revert WrongSeal();

        m.phase = Phase.Done;
        _helmRank[address(m.vault)] = _rank[id];
        m.vault.releaseHold();
        m.vault.replaceCaptain(msg.sender);
        emit HelmTaken(id, msg.sender);
    }

    /// @notice Release the hold if the winner never showed up, a heavier or later muster took the helm
    ///         first, or no decryption proof ever arrived.
    /// @dev A losing captain cannot use the last case to dodge a result: anyone can settle, for a week.
    function forfeitHelm(uint256 id) external {
        Muster storage m = _get(id);
        if (m.phase != Phase.Carried && m.phase != Phase.Counting) revert WrongPhase(m.phase);
        if (!_isStale(id, m) && block.timestamp <= m.helmDeadline) revert HelmStillClaimable();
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

    /// @notice What a worried captain can read here while a muster is open. Seal amounts are public per
    ///         address too, so they can also add up the ceilings of the wallets that cast ballots.
    /// @return ballots Ballots cast, including empty ones.
    /// @return ceiling The most weight that could exist: every sealed token there is. A captain who
    ///         sees this below quorum knows they are safe, so holders should seal early and widely.
    /// @return quorum Weight one nominee needs.
    function captainsView(uint256 id) external view returns (uint32 ballots, uint256 ceiling, uint64 quorum) {
        Muster storage m = _get(id);
        return (m.ballots, m.sealedToken.inferredTotalSupply(), m.quorum);
    }

    /// @dev A muster loses its claim once one that ranks above it on the same vault has taken the helm.
    function _isStale(uint256 id, Muster storage m) private view returns (bool) {
        return _rank[id] < _helmRank[address(m.vault)];
    }

    function _get(uint256 id) private view returns (Muster storage) {
        if (id >= _musters.length) revert NoSuchMuster();
        return _musters[id];
    }
}
