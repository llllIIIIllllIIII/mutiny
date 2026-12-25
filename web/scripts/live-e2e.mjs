// Headless end-to-end run of the live backend: the same code the browser runs, with a local key as the wallet.
//
//   KEY_FILE=/path/to/key node scripts/live-e2e.mjs
//
// Optional: DEPLOYMENT (default ../contracts/deployments/97.json), RPC_URL, UNSEAL=0 to skip the last part.
// Only chain 97 is accepted. Against an anvil fork of chain 97 the steps that need Zama's off-chain
// services to see the chain (user decryption, settle, take helm, unseal) are skipped and said so.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createPublicClient, createWalletClient, formatEther, http, numberToHex, parseEther } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";
import { node } from "@zama-fhe/sdk/node";
import { createServer } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
const rpcUrl = process.env.RPC_URL ?? "https://bsc-testnet-rpc.publicnode.com";
const deploymentFile = process.env.DEPLOYMENT ?? fileURLToPath(new URL("../../contracts/deployments/97.json", import.meta.url));
const SEAT = 2;
const MAX_WAIT_SECONDS = 20 * 60;

const t0 = Date.now();
const log = (...m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s]`, ...m);
const step = (m) => log("      ", m);

async function loadKey() {
  const file = process.env.KEY_FILE ?? process.env.DEPLOYER_KEY_FILE;
  if (!file) throw new Error("Set KEY_FILE to the deployer key file.");
  const match = (await readFile(file, "utf8")).match(/(?:0x)?([0-9a-fA-F]{64})(?![0-9a-fA-F])/);
  // Never echo the file: a parse error must not leak its content.
  if (!match) throw new Error("No private key found in KEY_FILE.");
  return privateKeyToAccount(`0x${match[1]}`);
}

/** A minimal EIP-1193 wallet around a local key. */
function keyProvider(account) {
  const reader = createPublicClient({ chain: bscTestnet, transport: http(rpcUrl) });
  const wallet = createWalletClient({ account, chain: bscTestnet, transport: http(rpcUrl) });
  return {
    async request({ method, params }) {
      switch (method) {
        case "eth_requestAccounts":
        case "eth_accounts": return [account.address];
        case "eth_chainId": return numberToHex(await reader.getChainId());
        case "wallet_switchEthereumChain": throw new Error("The RPC is not BSC testnet.");
        case "eth_signTypedData_v4": return account.signTypedData(JSON.parse(params[1]));
        case "eth_sendTransaction": {
          const { to, data, value, gas } = params[0];
          return wallet.sendTransaction({ to, data, value: value && BigInt(value), gas: gas && BigInt(gas) });
        }
        default: return reader.request({ method, params });
      }
    },
  };
}

const vite = await createServer({ root, configFile: false, logLevel: "error", appType: "custom", server: { middlewareMode: true, hmr: false } });
try {
  const rpc = createPublicClient({ chain: bscTestnet, transport: http(rpcUrl) });
  const chainId = await rpc.getChainId();
  if (chainId !== 97) throw new Error(`Refusing to run on chain ${chainId}. Only BSC testnet (97).`);
  const fork = /anvil/i.test(await rpc.request({ method: "web3_clientVersion" }));
  const deployment = JSON.parse(await readFile(deploymentFile, "utf8"));
  const account = await loadKey();
  const { createLiveBackend } = await vite.ssrLoadModule("/src/live/index.ts");
  const app = createLiveBackend(deployment, { provider: keyProvider(account), rpcUrl, relayer: async () => node() });

  await app.connect();
  let v = await app.vault();
  let me = await app.position(null);
  log(`${fork ? "anvil fork of " : ""}chain 97, account ${me.account}, ${formatEther(me.gas)} tBNB`);
  log(`vault ${v.address}: ${v.token.symbol}, captain ${v.captain}, muster ${v.musterSeconds}s, hold ${formatEther(v.hold)} BNB`);
  if (me.gas === 0n) throw new Error("The account has no tBNB. Fund it first.");
  if (v.musterSeconds > MAX_WAIT_SECONDS && !fork) throw new Error(`A muster lasts ${v.musterSeconds}s. Deploy a short testnet vault for this run.`);

  const supply = await rpc.readContract({
    address: v.token.address, abi: [{ type: "function", name: "totalSupply", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] }],
    functionName: "totalSupply",
  });
  const unit = v.sealed?.rate ?? 10n ** 12n;
  const quorum = (supply * BigInt(v.quorumBps)) / 10_000n / unit;

  // Seal enough to carry a muster if the account can afford it, otherwise everything it has.
  if (me.open > 0n) {
    const amount = me.open > quorum * 2n ? quorum * 2n : me.open;
    log(`seal ${amount} units (quorum is ${quorum})`);
    await app.seal(amount, step);
    v = await app.vault();
  }
  if (!v.sealed) throw new Error("The account holds none of the token, so there is nothing to seal.");

  let sealedBefore = null;
  if (!fork) {
    sealedBefore = (await app.reveal(null, step)).sealed;
    log(`own sealed balance decrypts to ${sealedBefore}`);
  }

  const nominee = app.makeSeal(account.address);
  const filler = () => app.makeSeal(account.address).seal;
  const seals = [filler(), nominee.seal, filler(), filler()];
  log("open a muster, this account hidden in seat", SEAT);
  const id = await app.openMuster(seals, step);
  let muster = (await app.musters()).find((m) => m.id === id);
  log(`muster ${id}: ${muster.phase}, quorum ${muster.quorum}, ceiling ${muster.ceiling}`);

  // More than the balance moves zero, so on a fork (no decryption) asking for the quorum is still safe.
  const weight = sealedBefore === null || sealedBefore >= quorum ? quorum : sealedBefore;
  const expected = weight >= muster.quorum && (sealedBefore === null || sealedBefore >= weight) ? SEAT : 0;
  if (expected === 0) log("note: not enough sealed tokens for quorum, expecting all quiet");
  log("cast a weighted ballot");
  await app.castBallot(id, weight, SEAT, step);
  log("cast an empty ballot (cover)");
  await app.castBallot(id, 0n, 0, step);

  if (!fork) {
    const mine = await app.reveal(id, step);
    log(`decrypted: sealed ${mine.sealed}, locked ${mine.locked}`);
    if (mine.locked !== weight) throw new Error(`Expected ${weight} locked.`);
  }

  muster = (await app.musters()).find((m) => m.id === id);
  log(`ballots ${muster.ballots}, closes in ${muster.closesAt - app.now()}s`);
  if (fork) {
    await rpc.request({ method: "evm_increaseTime", params: [muster.closesAt - app.now() + 5] });
    await rpc.request({ method: "evm_mine", params: [] });
    await app.vault(); // refreshes the chain clock
  }
  while (Number((await rpc.getBlock()).timestamp) <= muster.closesAt) await new Promise((r) => setTimeout(r, 5_000));

  log("close");
  await app.closeMuster(id, step);
  muster = (await app.musters()).find((m) => m.id === id);
  log(`phase ${muster.phase}, outcome handle ${muster.outcomeHandle}`);

  const expectRefusal = async (label, promise) => {
    try { await promise; } catch (e) { log(`refused as expected (${label}): ${e.message}`); return; }
    throw new Error(`${label} should have been refused`);
  };

  if (fork) {
    await expectRefusal("close twice", app.closeMuster(id));
    log("skipped on a fork: user decryption, settle, take helm");
  } else {
    log("settle");
    const result = await app.settle(id, step);
    log(`result: seat ${result}`);
    if (result !== expected) throw new Error(`Expected seat ${expected}.`);
    if (result !== 0) {
      log("take the helm");
      await app.takeHelm(id, nominee.salt, step);
      v = await app.vault();
      if (v.captain.toLowerCase() !== account.address.toLowerCase()) throw new Error("Captain did not change.");
      log(`captain is now ${v.captain}`);
    }
  }

  v = await app.vault();
  if (v.captain.toLowerCase() === account.address.toLowerCase()) {
    if (v.hold === 0n) {
      // Stand in for a royalty payment so that draw has something to move.
      const wallet = createWalletClient({ account, chain: bscTestnet, transport: http(rpcUrl) });
      await rpc.waitForTransactionReceipt({ hash: await wallet.sendTransaction({ to: v.address, value: parseEther("0.0001") }) });
    }
    if (v.holds > 0) await expectRefusal("draw while the hold is locked", app.draw());
    else { log("draw"); await app.draw(step); log(`hold is now ${formatEther((await app.vault()).hold)} BNB`); }
  }

  log("reclaim");
  await app.reclaim(id, step);
  if (!fork) log(`sealed balance after reclaim: ${(await app.reveal(id, step)).sealed}`);
  await expectRefusal("reclaim twice", app.reclaim(id));

  if (fork) log("skipped on a fork: unseal");
  else if (process.env.UNSEAL !== "0") {
    // An odd amount, so that it cannot be mistaken for an unfinished unsealing of an earlier run.
    const before = { open: (await app.position(null)).open, sealed: (await app.reveal(null, step)).sealed };
    const out = before.sealed / 10n + BigInt(Date.now() % 1000) + 1n;
    if (out > before.sealed) log("note: not enough sealed tokens to try unsealing");
    else {
      log(`unseal ${out} units`);
      await expectRefusal("unseal more than held", app.unseal(before.sealed + 1n));
      await app.unseal(out, step);
      const after = { open: (await app.position(null)).open, sealed: (await app.reveal(null, step)).sealed };
      log(`plain ${before.open} -> ${after.open}, sealed ${before.sealed} -> ${after.sealed}`);
      // An unfinished unsealing from an earlier run is paid out too, so the plain side may gain more.
      if (after.sealed !== before.sealed - out || after.open < before.open + out) throw new Error("Unsealing moved the wrong amount.");
    }
  }

  log("public log, newest first:");
  for (const l of (await app.log()).slice(0, 12)) log("      ", new Date(l.at * 1000).toISOString().slice(11, 19), l.text);
  log("PASS");
} catch (error) {
  log("FAIL:", error.message);
  if (error.cause) log("cause:", error.cause.shortMessage ?? error.cause.message);
  process.exitCode = 1;
} finally {
  await vite.close();
}
// The FHE runtime can keep handles open after the run is over.
process.exit(process.exitCode ?? 0);
