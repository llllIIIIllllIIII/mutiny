// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";
import {EncryptedInput} from "@fhevm/forge/LibEncryptedInput.sol";
import {FhevmHCUMeter} from "@fhevm/forge/IFhevm.sol";
import {euint8, euint64, externalEuint8, externalEuint64} from "encrypted-types/EncryptedTypes.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {Mutiny} from "../src/Mutiny.sol";
import {IMutinyVault} from "../src/IMutinyVault.sol";
import {SealedMeme, Sailmaker} from "../src/SealedMeme.sol";
import {MutinyVault} from "../src/openfour/MutinyVault.sol";

contract Meme is ERC20 {
    constructor() ERC20("Ghost Ship", "GHOST") {
        _mint(msg.sender, 1_000_000_000 ether);
    }
}

contract MutinyTest is TestFhevm {
    Mutiny internal mutiny;
    Sailmaker internal sailmaker;
    MutinyVault internal template;
    MutinyVault internal vault;
    Meme internal meme;
    SealedMeme internal sealedMeme;

    address internal captain = makeAddr("captain");
    address internal nominee = makeAddr("nominee");
    address internal ana = makeAddr("ana");
    address internal bo = makeAddr("bo");
    address internal cy = makeAddr("cy");
    bytes32 internal constant SALT = keccak256("salt");
    uint64 internal constant M = 1_000_000; // one whole token, sealed units
    uint32 internal constant LENGTH = 3 days;

    function setUp() public virtual override {
        super.setUp();
        meme = new Meme();
        sailmaker = new Sailmaker();
        mutiny = new Mutiny(sailmaker);
        template = new MutinyVault(address(mutiny), 5 minutes, address(0));
        vault = _launch(captain, 1_000, LENGTH);
        sealedMeme = sailmaker.seal(address(meme));
        vm.warp(block.timestamp + 1);

        _fund(ana, 60_000_000);
        _fund(bo, 50_000_000);
        _fund(cy, 30_000_000);
        vm.deal(address(vault), 7 ether);
    }

    // ─── Helpers ────────────────────────────────────────────────────────────────

    function _launch(address captain_, uint16 bps, uint32 length) internal returns (MutinyVault v) {
        v = MutinyVault(payable(Clones.clone(address(template))));
        v.initialize(address(meme), address(0xBEEF), captain_, new address[](0), abi.encode(captain_, bps, length));
    }

    function _fund(address who, uint256 whole) internal {
        meme.transfer(who, whole * 1 ether);
        vm.startPrank(who);
        meme.approve(address(sealedMeme), type(uint256).max);
        sealedMeme.wrap(who, whole * 1 ether);
        sealedMeme.setOperator(address(mutiny), type(uint48).max);
        vm.stopPrank();
    }

    function _open() internal returns (uint256 id) {
        bytes32[4] memory seals;
        seals[0] = keccak256("decoy 1");
        seals[1] = mutiny.sealFor(address(vault), nominee, SALT);
        seals[2] = keccak256("decoy 3");
        seals[3] = keccak256("decoy 4");
        vm.prank(ana);
        id = mutiny.openMuster(IMutinyVault(address(vault)), seals);
    }

    function _vote(uint256 id, address who, uint64 whole, uint8 seat) internal {
        (externalEuint64 w, externalEuint8 s, bytes memory proof) = _ballot(who, whole, seat);
        vm.prank(who);
        mutiny.castBallot(id, w, s, proof);
    }

    function _ballot(address who, uint64 whole, uint8 seat)
        internal
        returns (externalEuint64 w, externalEuint8 s, bytes memory proof)
    {
        EncryptedInput memory input = encryptValues(tvUint64(whole * M), tvUint8(seat), address(mutiny), who);
        return (input.externalEuint64At(0), input.externalEuint8At(1), input.inputProof());
    }

    function _count(uint256 id) internal returns (uint8 result) {
        vm.warp(block.timestamp + LENGTH);
        return _countNow(id);
    }

    function _balance(string memory who) internal returns (uint64) {
        return decrypt(sealedMeme.confidentialBalanceOf(makeAddr(who)), address(sealedMeme), who);
    }

    // ─── The story ──────────────────────────────────────────────────────────────

    function test_quorumReached_nomineeTakesTheRoyalties() public {
        uint256 id = _open(); // quorum: 10% of 1B = 100M
        _vote(id, ana, 60_000_000, 2);
        _vote(id, bo, 50_000_000, 2);
        _vote(id, cy, 30_000_000, 1);

        assertEq(_count(id), 2);
        assertEq(uint8(mutiny.musters(id).phase), uint8(Mutiny.Phase.Carried));

        // The captain cannot empty the hold between the count and the handover.
        vm.prank(captain);
        vm.expectRevert(MutinyVault.HoldLocked.selector);
        vault.draw(address(0), captain);

        vm.prank(nominee);
        mutiny.takeHelm(id, SALT);
        assertEq(vault.captain(), nominee);

        vm.prank(nominee);
        vault.draw(address(0), nominee);
        assertEq(nominee.balance, 7 ether);

        vm.prank(captain);
        vm.expectRevert(MutinyVault.NotCaptain.selector);
        vault.draw(address(0), captain);
    }

    function test_oneTokenShort_isJustQuiet() public {
        uint256 id = _open();
        _vote(id, ana, 60_000_000, 2);
        _vote(id, bo, 39_999_999, 2);

        assertEq(_count(id), 0);
        assertEq(uint8(mutiny.musters(id).phase), uint8(Mutiny.Phase.Quiet));
        assertEq(vault.captain(), captain);

        vm.prank(captain);
        vault.draw(address(0), captain);
        assertEq(captain.balance, 7 ether);
    }

    function test_exactQuorumWins() public {
        uint256 id = _open();
        _vote(id, ana, 60_000_000, 4);
        _vote(id, bo, 40_000_000, 4);
        assertEq(_count(id), 4);
    }

    function test_splitVoteDoesNotAddUpAcrossSeats() public {
        uint256 id = _open();
        _vote(id, ana, 60_000_000, 1);
        _vote(id, bo, 50_000_000, 3);
        assertEq(_count(id), 0);
    }

    // ─── What leaks and what does not ───────────────────────────────────────────

    function test_nobodyCanReadATally_evenAfterAWin() public {
        uint256 id = _open();
        _vote(id, ana, 60_000_000, 2);
        _vote(id, bo, 50_000_000, 2);
        assertEq(_count(id), 2);

        euint64[4] memory tally = mutiny.tallyOf(id);
        for (uint256 i = 0; i < 4; i++) {
            vm.expectRevert();
            this.readPublic(tally[i]);
            vm.expectRevert();
            this.readAs(tally[i], address(mutiny), "ana");
            vm.expectRevert();
            this.readAs(tally[i], address(mutiny), "captain");
        }
    }

    function test_outcomeIsUnreadableUntilTheMusterCloses() public {
        uint256 id = _open();
        _vote(id, ana, 60_000_000, 2);
        assertEq(euint8.unwrap(mutiny.musters(id).outcome), bytes32(0));
        vm.expectRevert(Mutiny.MusterStillOpen.selector);
        mutiny.closeMuster(id);
    }

    function test_onlyTheVoterCanReadTheirWeight() public {
        uint256 id = _open();
        _vote(id, ana, 60_000_000, 2);
        euint64 locked = mutiny.lockedOf(id, ana);
        assertEq(decrypt(locked, address(mutiny), "ana"), 60_000_000 * M);
        vm.expectRevert();
        this.readAs(locked, address(mutiny), "captain");
    }

    function test_emptyBallotCostsTheSameWorkAsARealOne() public {
        uint256 id = _open();
        _vote(id, cy, 1, 1); // warm the storage slots

        resetHCU();
        _vote(id, ana, 60_000_000, 2);
        uint256 real = lastHCU().transaction;

        resetHCU();
        _vote(id, bo, 0, 0);
        assertEq(lastHCU().transaction, real);
    }

    function test_askingForMoreThanYouHoldMovesNothing() public {
        uint256 id = _open();
        _vote(id, ana, 60_000_001, 2);
        assertEq(decrypt(mutiny.lockedOf(id, ana), address(mutiny), "ana"), 0);
        assertEq(_balance("ana"), 60_000_000 * M);
    }

    function test_unknownSeatBacksNobody() public {
        uint256 id = _open();
        _vote(id, ana, 60_000_000, 9);
        _vote(id, bo, 50_000_000, 0);
        assertEq(_count(id), 0);
    }

    function test_captainsViewShowsOnlyCountAndCeiling() public {
        uint256 id = _open();
        _vote(id, ana, 60_000_000, 2);
        _vote(id, bo, 0, 0);
        (uint32 ballots, uint256 ceiling, uint64 quorum) = mutiny.captainsView(id);
        assertEq(ballots, 2);
        assertEq(ceiling, 140_000_000 * uint256(M));
        assertEq(quorum, 100_000_000 * M);
    }

    // ─── Getting your weight back ───────────────────────────────────────────────

    function test_reclaimNeedsOnlyTheClock() public {
        uint256 id = _open();
        _vote(id, ana, 25_000_000, 2);
        _vote(id, ana, 5_000_000, 3);
        assertEq(_balance("ana"), 30_000_000 * M);

        vm.prank(ana);
        vm.expectRevert(Mutiny.MusterStillOpen.selector);
        mutiny.reclaim(id);

        vm.warp(block.timestamp + LENGTH); // never closed, never settled
        vm.prank(ana);
        mutiny.reclaim(id);
        assertEq(_balance("ana"), 60_000_000 * M);

        vm.prank(ana);
        vm.expectRevert(Mutiny.NothingLocked.selector);
        mutiny.reclaim(id);
    }

    function test_reclaimBeforeTheCountDoesNotChangeTheResult() public {
        uint256 id = _open();
        _vote(id, ana, 60_000_000, 2);
        _vote(id, bo, 50_000_000, 2);
        vm.warp(block.timestamp + LENGTH);
        vm.prank(ana);
        mutiny.reclaim(id);
        assertEq(_countNow(id), 2);
    }

    // ─── Abuse ──────────────────────────────────────────────────────────────────

    function test_forgedOutcomeIsRejected() public {
        uint256 id = _open();
        _vote(id, ana, 60_000_000, 2);
        vm.warp(block.timestamp + LENGTH);
        mutiny.closeMuster(id);
        (, bytes memory proof) = decryptPublicWithSignatures(mutiny.musters(id).outcome);
        vm.expectRevert();
        mutiny.settle(id, 2, proof);
    }

    function test_onlyTheSealedNomineeCanTakeTheHelm() public {
        uint256 id = _open();
        _vote(id, ana, 60_000_000, 2);
        _vote(id, bo, 50_000_000, 2);
        _count(id);
        vm.prank(cy);
        vm.expectRevert(Mutiny.WrongSeal.selector);
        mutiny.takeHelm(id, SALT);
        vm.prank(nominee);
        vm.expectRevert(Mutiny.WrongSeal.selector);
        mutiny.takeHelm(id, bytes32("wrong"));
    }

    function test_absentWinnerForfeits_andTheHoldReopens() public {
        uint256 id = _open();
        _vote(id, ana, 60_000_000, 2);
        _vote(id, bo, 50_000_000, 2);
        _count(id);

        vm.expectRevert(Mutiny.HelmStillClaimable.selector);
        mutiny.forfeitHelm(id);

        vm.warp(block.timestamp + 3 days + 1);
        vm.prank(nominee);
        vm.expectRevert(Mutiny.HelmExpired.selector);
        mutiny.takeHelm(id, SALT);

        mutiny.forfeitHelm(id);
        vm.prank(captain);
        vault.draw(address(0), captain);
        assertEq(captain.balance, 7 ether);
    }

    /// Two crews win at once. The second one to show up must not undo the first.
    function test_overlappingWinnerGoesStaleOnceSomeoneTakesTheHelm() public {
        address dee = makeAddr("dee");
        _fund(dee, 120_000_000);
        uint256 first = _open();
        uint256 second = _open();
        _vote(first, ana, 60_000_000, 2);
        _vote(first, bo, 50_000_000, 2);
        _vote(second, dee, 120_000_000, 2);
        assertEq(_count(first), 2);
        assertEq(_countNow(second), 2);
        assertEq(vault.holds(), 2);

        vm.prank(nominee);
        mutiny.takeHelm(first, SALT);
        vm.prank(nominee);
        vm.expectRevert(Mutiny.StaleMuster.selector);
        mutiny.takeHelm(second, SALT);

        // Still one hold, until anyone clears the stale win. No need to wait for the window.
        vm.prank(nominee);
        vm.expectRevert(MutinyVault.HoldLocked.selector);
        vault.draw(address(0), nominee);
        mutiny.forfeitHelm(second);
        vm.prank(nominee);
        vault.draw(address(0), nominee);
        assertEq(nominee.balance, 7 ether);
    }

    function test_musterWithoutBallotsNeverTouchesTheHold() public {
        uint256 id = _open();
        vm.warp(block.timestamp + LENGTH);
        mutiny.closeMuster(id);
        assertEq(uint8(mutiny.musters(id).phase), uint8(Mutiny.Phase.Quiet));
        assertEq(vault.holds(), 0);
    }

    function test_captainCannotDodgeByHandingOverToASecondWallet() public {
        uint256 id = _open();
        _vote(id, ana, 60_000_000, 2);
        _vote(id, bo, 50_000_000, 2);
        vm.prank(captain);
        vault.handOver(cy);
        assertEq(_count(id), 2);
        vm.prank(nominee);
        mutiny.takeHelm(id, SALT);
        assertEq(vault.captain(), nominee);
    }

    function test_nobodyElseCanTouchTheVault() public {
        vm.expectRevert(MutinyVault.NotMutiny.selector);
        vault.replaceCaptain(ana);
        vm.expectRevert(MutinyVault.NotMutiny.selector);
        vault.lockHold();
        vm.expectRevert(MutinyVault.NotMutiny.selector);
        vault.releaseHold();
        vm.expectRevert(MutinyVault.NotCaptain.selector);
        vault.handOver(ana);
    }

    function test_lateBallotIsRefused() public {
        uint256 id = _open();
        (externalEuint64 w, externalEuint8 s, bytes memory proof) = _ballot(ana, 1, 1);
        vm.warp(block.timestamp + LENGTH);
        vm.prank(ana);
        vm.expectRevert(Mutiny.MusterNotOpen.selector);
        mutiny.castBallot(id, w, s, proof);
    }

    function test_ballotFitsInsideOneTransactionBudget() public {
        uint256 id = _open();
        _vote(id, cy, 1, 1);
        resetHCU();
        _vote(id, ana, 60_000_000, 2);
        FhevmHCUMeter memory hcu = lastHCU();
        assertLt(hcu.transaction, 20_000_000);
        emit log_named_uint("ballot HCU", hcu.transaction);
        emit log_named_uint("ballot HCU depth", hcu.maxHandle);
    }

    // ─── Bounds ─────────────────────────────────────────────────────────────────

    function test_initBounds() public {
        address clone = Clones.clone(address(template));
        address[] memory none = new address[](0);
        vm.expectRevert(MutinyVault.BadQuorum.selector);
        MutinyVault(payable(clone)).initialize(address(meme), address(1), captain, none, abi.encode(captain, 99, LENGTH));
        vm.expectRevert(MutinyVault.BadQuorum.selector);
        MutinyVault(payable(clone)).initialize(address(meme), address(1), captain, none, abi.encode(captain, 5001, LENGTH));
        vm.expectRevert(MutinyVault.BadMuster.selector);
        MutinyVault(payable(clone)).initialize(address(meme), address(1), captain, none, abi.encode(captain, 1000, 299));
    }

    /// Any split of weight over seats: the contract agrees with a plain recount.
    function testFuzz_outcomeMatchesAPlainRecount(uint64[3] memory w, uint8[3] memory seat) public {
        address[3] memory who = [ana, bo, cy];
        uint64[3] memory cap = [uint64(60_000_000), 50_000_000, 30_000_000];
        uint256[5] memory plain;
        uint256 id = _open();
        for (uint256 i = 0; i < 3; i++) {
            w[i] = uint64(bound(w[i], 0, cap[i]));
            seat[i] = uint8(bound(seat[i], 0, 4));
            _vote(id, who[i], w[i], seat[i]);
            plain[seat[i]] += w[i];
        }
        uint8 want;
        uint256 best;
        for (uint8 s = 1; s <= 4; s++) {
            if (plain[s] > best) (best, want) = (plain[s], s);
        }
        if (best < 100_000_000) want = 0;
        assertEq(_count(id), want);
    }

    // ─── External wrappers so expectRevert can catch SDK calls ──────────────────

    function readPublic(euint64 v) external returns (uint64) {
        return decryptPublic(v);
    }

    function readAs(euint64 v, address dapp, string calldata who) external returns (uint64) {
        return decrypt(v, dapp, who);
    }

    function _countNow(uint256 id) internal returns (uint8 result) {
        mutiny.closeMuster(id);
        bytes memory proof;
        (result, proof) = decryptPublicWithSignatures(mutiny.musters(id).outcome);
        mutiny.settle(id, result, proof);
    }
}
