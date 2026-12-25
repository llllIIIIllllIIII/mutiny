// Launches the demo memecoin on OpenFour with MutinyVault as its royalty vault, then buys a little
// so there are royalties to fight over, and fills a tap that hands visitors tokens to vote with.
// Run deploy.mjs first.
//
//   DEPLOYER_KEY_FILE=... node launch.mjs --rpc <url>
//
// The platform's create signer is not ours, so this uses a proxy set of our own that reuses the
// OpenFour implementations on BSC testnet (made once, then recorded).
//
// Optional: CAPTAIN, QUORUM_BPS (default 1000), MUSTER_SECONDS (default the template minimum),
// BUY_BNB (default 0.01).
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  encodeAbiParameters, encodePacked, formatEther, getAddress, keccak256,
  parseAbi, parseAbiParameters, parseEther, toHex, zeroAddress, zeroHash,
} from "viem";
import { artifact, connect, envInt } from "./lib.mjs";

const coreAbi = parseAbi([
  "function signer() view returns (address)",
  "function wrappedNative() view returns (address)",
  "function createToken(bytes createArgs, bytes signature) payable returns (address)",
  "function buyByBudget(address token, uint256 maxPay, uint256 minOut, uint256 options, bytes proof) payable",
]);
const wbnbAbi = parseAbi(["function deposit() payable", "function approve(address, uint256) returns (bool)"]);
const tokenAbi = parseAbi([
  "function founder() view returns (address)",
  "function balanceOf(address) view returns (uint256)",
  "function transfer(address, uint256) returns (bool)",
  "function dispatchTax()",
]);
const forwardAbi = parseAbi(["function clonedVault() view returns (address)", "function template() view returns (address)"]);

const ctx = await connect();
const { record, client, wallet, account, save } = ctx;

if (!(await ctx.hasCode(record.template))) throw new Error("No template on this chain. Run deploy.mjs first.");

/** Runs the vendored OpenFour script, which only speaks environment variables and files. */
async function forkOpenFour() {
  const out = await mkdtemp(join(tmpdir(), "openfour-"));
  const before = await client.getBalance({ address: account.address });
  const startBlock = await client.getBlockNumber();
  try {
    const script = fileURLToPath(new URL("./openfour/fork-from-chain.cjs", import.meta.url));
    const code = await new Promise((done, fail) => {
      const env = { ...process.env, RPC_URL: ctx.rpc, DEPLOYER_PRIVATE_KEY: ctx.key, OPENFOUR_OUT_DIR: out };
      for (const name of ["SOURCE_DEPLOYMENT", "SIGNER_ADDRESS", "TREASURY_ADDRESS", "PRESET_AUTHOR", "DRY_RUN"]) delete env[name];
      spawn(process.execPath, [script], { stdio: "inherit", env }).on("exit", done).on("error", fail);
    });
    if (code !== 0) throw new Error("OpenFour fork script failed, see its output above");
    const fork = JSON.parse(await readFile(join(out, "fork-deployment.json"), "utf8"));
    // Count its transactions too, so the total says how much testnet BNB a full run needs.
    for (let n = startBlock + 1n, end = await client.getBlockNumber(); n <= end; n++) {
      const block = await client.getBlock({ blockNumber: n, includeTransactions: true });
      for (const tx of block.transactions.filter((t) => getAddress(t.from) === account.address)) {
        ctx.count(await client.getTransactionReceipt({ hash: tx.hash }));
      }
    }
    console.log(`  OpenFour proxy set cost ${formatEther(before - (await client.getBalance({ address: account.address })))} BNB`);
    return {
      core: fork.addresses.core,
      tools: fork.addresses.tools,
      registry: fork.addresses.registry,
      feeRouter: fork.addresses.feeRouter,
      createDeployer: fork.addresses.createDeployer,
      presetId: fork.presets.bondingTaxV1,
    };
  } finally {
    await rm(out, { recursive: true, force: true });
  }
}

if (!(await ctx.hasCode(record.openfour?.core))) {
  console.log("forking an OpenFour proxy set...");
  record.openfour = await forkOpenFour();
  await save();
}
const { core, presetId } = record.openfour;
const send = async (label, request) => ctx.mined(label, await wallet.writeContract(request));
const read = (address, abi, functionName, args = []) => client.readContract({ address, abi, functionName, args });
const wbnb = await read(core, coreAbi, "wrappedNative");

const templateAbi = (await artifact("MutinyVault.sol/MutinyVault.json")).abi;
if (!(await ctx.hasCode(record.token))) {
  if (getAddress(await read(core, coreAbi, "signer")) !== account.address) {
    throw new Error("This key is not the create signer of the recorded OpenFour set.");
  }
  const minMuster = await read(record.template, templateAbi, "minMuster");
  const captain = getAddress(process.env.CAPTAIN ?? account.address);
  const initData = encodeAbiParameters(parseAbiParameters("address, uint16, uint32"), [
    captain, envInt("QUORUM_BPS", 1000), envInt("MUSTER_SECONDS", Number(minMuster)),
  ]);
  // ForwardVault decodes one struct, so this needs the outer tuple (and its offset word).
  const vaultInit = encodeAbiParameters(parseAbiParameters("(address template, bytes initData)"), [
    { template: record.template, initData },
  ]);
  // Field order of the Bonding Tax "token" schema. The whole 3% trade tax is creator royalty.
  const tokenParams = encodeAbiParameters(
    parseAbiParameters("(address,uint256,uint256,uint256,uint256,uint256,uint256,uint256,bytes32,bytes)"),
    [[account.address, 300n, 300n, 100n, 0n, 0n, 0n, parseEther("10000"), keccak256(toHex("SafuSkill.ForwardVault.v1")), vaultInit]],
  );
  const { timestamp } = await client.getBlock();
  // An idle fork's last block can be old, and the signature must outlive the next one.
  const now = BigInt(Math.floor(Date.now() / 1000));
  const createArgs = encodeAbiParameters(
    parseAbiParameters(
      "(uint256 requestId, uint256 presetId, uint256 validTimestamp, uint256 createFee, uint256 presaleQuote, bool antiSniperEnabled, address partner, (string name, string symbol, string tokenUri, uint256 maxSupply, uint256 saleAmount, uint256 raiseAmount, address quoteAsset, bytes32 tokenSalt, bytes tokenParams, bytes vaultParams, bytes curveParams, bytes tradeParams, bytes migrateParams, bytes customDataParams) initParams)",
    ),
    [{
      requestId: BigInt(Date.now()),
      presetId: BigInt(presetId),
      validTimestamp: (timestamp > now ? timestamp : now) + 3600n,
      createFee: 0n,
      presaleQuote: 0n,
      antiSniperEnabled: false,
      partner: zeroAddress,
      initParams: {
        name: "Ghost Ship", symbol: "GHOST", tokenUri: "",
        maxSupply: parseEther("10000000000"), saleAmount: parseEther("8000000000"), raiseAmount: parseEther("0.1"),
        quoteAsset: wbnb, tokenSalt: zeroHash, tokenParams,
        vaultParams: "0x", curveParams: "0x", tradeParams: "0x", migrateParams: "0x", customDataParams: "0x",
      },
    }],
  );
  const digest = keccak256(
    encodePacked(["string", "uint256", "address", "bytes32"], ["createOpenFourToken", BigInt(client.chain.id), account.address, keccak256(createArgs)]),
  );
  const signature = await account.signMessage({ message: { raw: digest } });
  const { result: token, request } = await client.simulateContract({
    account, address: core, abi: coreAbi, functionName: "createToken", args: [createArgs, signature],
  });
  const receipt = await send("createToken", request);
  // The simulated address is only a prediction: take the one the receipt's logs actually mention.
  const created = receipt.logs.some((log) => getAddress(log.address) === getAddress(token));
  if (!created) throw new Error("createToken mined but the predicted token emitted nothing; check the tx.");
  record.token = getAddress(token);
  record.txs = { ...record.txs, createToken: receipt.transactionHash };
  delete record.txs.buy; // a new token has not been bought or flushed yet
  delete record.txs.dispatchTax;
  await save();
}

record.forwardVault = await read(record.token, tokenAbi, "founder");
record.vault = await read(record.forwardVault, forwardAbi, "clonedVault");
if (getAddress(await read(record.forwardVault, forwardAbi, "template")) !== getAddress(record.template)) {
  throw new Error("The recorded token does not use the recorded template.");
}
await save();
console.log(`  token ${record.token}\n  forwardVault ${record.forwardVault}\n  vault ${record.vault}`);

if (!record.txs?.buy) {
  const budget = parseEther(process.env.BUY_BNB ?? "0.01");
  await send("wrap BNB", { address: wbnb, abi: wbnbAbi, functionName: "deposit", value: budget });
  await send("approve WBNB", { address: wbnb, abi: wbnbAbi, functionName: "approve", args: [core, budget] });
  const buy = await send("buy", { address: core, abi: coreAbi, functionName: "buyByBudget", args: [record.token, budget, 0n, 0n, "0x"] });
  record.txs = { ...record.txs, buy: buy.transactionHash };
  await save();
}

// The curve books a trade's tax after moving the tokens, so the royalty waits for this call. Outside
// the block above so that a run interrupted after the buy still flushes it.
if ((await client.getBalance({ address: record.vault })) === 0n && !record.txs.dispatchTax) {
  const flush = await send("dispatchTax", { address: record.token, abi: tokenAbi, functionName: "dispatchTax" });
  record.txs.dispatchTax = flush.transactionHash;
  await save();
}

// Something for visitors to vote with: one helping each, a little over the quorum.
if (!(await ctx.hasCode(record.tap))) {
  const supply = parseEther("10000000000");
  const quorum = (supply * BigInt(envInt("QUORUM_BPS", 1000))) / 10_000n;
  const helping = (quorum * 12n) / 10n;
  const hash = await wallet.deployContract({ ...(await artifact("TestTap.sol/TestTap.json")), args: [record.token, helping] });
  const receipt = await ctx.mined("tap", hash);
  record.tap = getAddress(receipt.contractAddress);
  record.txs = { ...record.txs, tap: hash };
  await save();
}
if ((await read(record.token, tokenAbi, "balanceOf", [record.tap])) === 0n) {
  const mine = await read(record.token, tokenAbi, "balanceOf", [account.address]);
  await send("fill the tap", { address: record.token, abi: tokenAbi, functionName: "transfer", args: [record.tap, (mine * 3n) / 4n] });
}

const hold = await client.getBalance({ address: record.vault });
console.log(`  royalties in the vault: ${formatEther(hold)} BNB`);
console.log(`  captain: ${await read(record.vault, templateAbi, "captain")}`);
if (hold === 0n) throw new Error("No royalties reached the vault.");
await ctx.summary();
