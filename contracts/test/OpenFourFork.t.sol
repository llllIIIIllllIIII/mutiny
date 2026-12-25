// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {console2} from "forge-std/console2.sol";
import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";
import {EncryptedInput} from "@fhevm/forge/LibEncryptedInput.sol";
import {Mutiny} from "../src/Mutiny.sol";
import {IMutinyVault} from "../src/IMutinyVault.sol";
import {SealedMeme, Sailmaker} from "../src/SealedMeme.sol";
import {MutinyVault} from "../src/openfour/MutinyVault.sol";
import "./helpers/OpenFour.sol";

/// The whole story against the OpenFour contracts that are live on BSC testnet: a real TaxToken,
/// the real bonding curve and the real ForwardVault. The only cheat on OpenFour itself is
/// replacing the create signer, because the platform's signing key is not ours.
contract OpenFourForkTest is TestFhevm {
    IOpenFourCoreLike internal constant CORE = IOpenFourCoreLike(0xd6DAC7815A3B007822E0829bcDB3f193041285Db);
    uint256 internal constant BONDING_TAX_PRESET = 1778027615723;
    bytes32 internal constant FORWARD_VAULT = keccak256("SafuSkill.ForwardVault.v1");
    bytes32 internal constant SALT = keccak256("salt");
    uint32 internal constant LENGTH = 180;
    uint16 internal constant QUORUM_BPS = 500;
    uint256 internal constant BUDGET = 0.01 ether;

    bool internal forked;
    Mutiny internal mutiny;
    Sailmaker internal sailmaker;
    MutinyVault internal template;
    MutinyVault internal vault;
    ITaxTokenLike internal token;
    IWrappedNativeLike internal wbnb;
    SealedMeme internal sealedMeme;

    address internal creator = makeAddr("creator");
    address internal author = makeAddr("author");
    address internal nominee = makeAddr("nominee");
    address internal ana = makeAddr("ana");
    address internal bo = makeAddr("bo");

    function setUp() public virtual override {
        super.setUp();
        FhevmChain memory chain = getFhevmChain("testnet", "bnb_smart_chain_testnet");
        chain.rpcUrl = vm.envOr("BSC_TESTNET_RPC_URL", chain.rpcUrl);
        try fhevm.createSelectFork(chain) {
            forked = true;
        } catch {
            return;
        }
        assertEq(block.chainid, 97);
        sailmaker = new Sailmaker();
        mutiny = new Mutiny(sailmaker);
        template = new MutinyVault(address(mutiny), LENGTH, author);
        wbnb = IWrappedNativeLike(CORE.wrappedNative());
    }

    function test_realOpenFourToken_royaltiesChangeHandsByMutiny() public {
        if (!forked) {
            vm.skip(true, "BSC testnet RPC unreachable (set BSC_TESTNET_RPC_URL)");
        }

        _launch();
        vault = MutinyVault(payable(IForwardVaultLike(token.founder()).clonedVault()));
        assertEq(IForwardVaultLike(token.founder()).template(), address(template));
        assertEq(vault.authorWallet(), author);
        assertEq(vault.taxVaultToken(), address(token));
        assertEq(vault.captain(), creator);
        assertEq(vault.mutiny(), address(mutiny));

        // Royalties from real curve trades. TaxToken only dispatches before a token transfer, and
        // the curve books a trade's tax after it, so the last trade's royalty waits in the token
        // until the next transfer or a call to `dispatchTax`, which anyone can make.
        _buy(ana);
        assertEq(address(vault).balance, 0, "first royalty is still inside the token");
        _buy(bo);
        uint256 afterTwoBuys = address(vault).balance;
        assertGt(afterTwoBuys, 0, "the second buy flushes the first royalty");
        token.dispatchTax();
        uint256 hold = address(vault).balance;
        uint256 cut = wbnb.balanceOf(author);
        console2.log("hold (wei)", hold);
        console2.log("author cut (wei, WBNB)", cut);
        assertGt(hold, afterTwoBuys);
        assertGt(cut, 0);
        // ForwardVault floors the author's share on every receipt, so allow a wei per receipt.
        assertApproxEqAbs(cut, (hold + cut) * 600 / 10_000, 2);

        sealedMeme = sailmaker.seal(address(token));
        uint64 weight = _seal(ana) + _seal(bo);

        bytes32[4] memory seals;
        seals[0] = keccak256("decoy 1");
        seals[1] = mutiny.sealFor(address(vault), nominee, SALT);
        seals[2] = keccak256("decoy 3");
        seals[3] = keccak256("decoy 4");
        uint256 id = mutiny.openMuster(IMutinyVault(address(vault)), seals);
        uint64 quorum = mutiny.musters(id).quorum;
        console2.log("quorum (sealed units)", quorum);
        console2.log("support (sealed units)", weight);
        assertGe(weight, quorum);

        _vote(id, ana, 2);
        _vote(id, bo, 2);

        vm.warp(mutiny.musters(id).closesAt);
        mutiny.closeMuster(id);
        (uint8 result, bytes memory proof) = decryptPublicWithSignatures(mutiny.musters(id).outcome);
        assertEq(result, 2);
        mutiny.settle(id, result, proof);

        vm.prank(nominee);
        mutiny.takeHelm(id, SALT);
        assertEq(vault.captain(), nominee);

        vm.prank(creator);
        vm.expectRevert(MutinyVault.NotCaptain.selector);
        vault.draw(address(0), creator);

        vm.prank(nominee);
        uint256 first = vault.draw(address(0), nominee);
        assertEq(first, hold);
        assertEq(nominee.balance, hold);

        // Trading goes on and the stream now pays the new captain, with no action on OpenFour.
        _buy(makeAddr("cy"));
        token.dispatchTax();
        uint256 later = address(vault).balance;
        console2.log("royalties after takeover (wei)", later);
        assertGt(later, 0);
        vm.prank(nominee);
        vault.draw(address(0), nominee);
        assertEq(nominee.balance, hold + later);
    }

    /// Creates a memecoin through the deployed OpenFour core with our template as its royalty vault.
    function _launch() internal {
        (address signer, uint256 signerKey) = makeAddrAndKey("fork signer");
        vm.prank(CORE.owner());
        CORE.setSigner(signer);

        bytes memory initData = abi.encode(creator, QUORUM_BPS, LENGTH);
        TaxParams memory tax = TaxParams({
            founder: creator,
            buyFeeRate: 300,
            sellFeeRate: 300,
            rateFounder: 100, // the whole tax is creator royalty
            rateHolder: 0,
            rateBurn: 0,
            rateLiquidity: 0,
            minShare: 10_000 ether,
            taxVaultTypeId: FORWARD_VAULT,
            taxVaultInitParams: abi.encode(ForwardVaultInit(address(template), initData))
        });
        CreateArgs memory args;
        args.requestId = uint256(keccak256(abi.encode("mutiny fork test", block.number)));
        args.presetId = BONDING_TAX_PRESET;
        args.validTimestamp = block.timestamp + 1 hours;
        args.initParams.name = "Ghost Ship";
        args.initParams.symbol = "GHOST";
        args.initParams.maxSupply = 10_000_000_000 ether;
        args.initParams.saleAmount = 8_000_000_000 ether;
        args.initParams.raiseAmount = 0.1 ether;
        args.initParams.quoteAsset = address(wbnb);
        // The module schema encodes its fields as one tuple, so the dynamic struct keeps its offset.
        args.initParams.tokenParams = abi.encode(tax);
        args.initParams.vaultParams = "";
        args.initParams.curveParams = "";
        args.initParams.tradeParams = "";
        args.initParams.migrateParams = "";
        args.initParams.customDataParams = "";

        bytes memory createArgs = abi.encode(args);
        bytes32 digest =
            keccak256(abi.encodePacked("createOpenFourToken", block.chainid, creator, keccak256(createArgs)));
        (uint8 v, bytes32 r, bytes32 s) =
            vm.sign(signerKey, keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", digest)));

        vm.prank(creator);
        token = ITaxTokenLike(CORE.createToken(createArgs, abi.encodePacked(r, s, v)));
        console2.log("token", address(token));
        console2.log("ForwardVault", token.founder());
        console2.log("minDispatchQuote (wei)", token.minDispatchQuote());
    }

    function _buy(address who) internal {
        vm.deal(who, BUDGET);
        vm.startPrank(who);
        wbnb.deposit{value: BUDGET}();
        wbnb.approve(address(CORE), BUDGET);
        CORE.buyByBudget(address(token), BUDGET, 0, 0, "");
        vm.stopPrank();
    }

    /// Wraps everything `who` bought. Returns the amount in sealed units.
    function _seal(address who) internal returns (uint64 units) {
        uint256 rate = sealedMeme.rate();
        uint256 amount = token.balanceOf(who) / rate * rate;
        assertGt(amount, 0);
        vm.startPrank(who);
        token.approve(address(sealedMeme), amount);
        sealedMeme.wrap(who, amount);
        sealedMeme.setOperator(address(mutiny), type(uint48).max);
        vm.stopPrank();
        units = uint64(amount / rate);
    }

    function _vote(uint256 id, address who, uint8 seat) internal {
        uint64 units = decrypt(sealedMeme.confidentialBalanceOf(who), address(sealedMeme), who == ana ? "ana" : "bo");
        EncryptedInput memory input = encryptValues(tvUint64(units), tvUint8(seat), address(mutiny), who);
        vm.prank(who);
        mutiny.castBallot(id, input.externalEuint64At(0), input.externalEuint8At(1), input.inputProof());
    }
}
