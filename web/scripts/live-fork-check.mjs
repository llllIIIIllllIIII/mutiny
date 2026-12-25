// Runs live-e2e.mjs on a local anvil fork of BSC testnet, with a freshly deployed stack and a throwaway key.
// Needs anvil and `forge build` in contracts/. Costs nothing and touches no real chain.
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { concatHex, createPublicClient, createWalletClient, encodeAbiParameters, http, parseEther, zeroAddress } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";

const artifact = async (path) => {
  const a = JSON.parse(await readFile(new URL(`../../contracts/out/${path}`, import.meta.url), "utf8"));
  return { abi: a.abi, bytecode: a.bytecode.object };
};
const port = 8600 + Math.floor(Math.random() * 300);
const rpcUrl = `http://127.0.0.1:${port}`;
const fork = process.env.FORK_URL ?? "https://bsc-testnet-rpc.publicnode.com";
const anvil = spawn("anvil", ["--fork-url", fork, "--port", String(port), "--silent"], { stdio: ["ignore", "inherit", "inherit"] });
const dir = await mkdtemp(join(tmpdir(), "mutiny-fork-"));

try {
  const client = createPublicClient({ chain: bscTestnet, transport: http(rpcUrl) });
  for (let i = 0; ; i++) {
    try { await client.getChainId(); break; } catch (e) { if (i > 60) throw e; await new Promise((r) => setTimeout(r, 500)); }
  }
  const key = generatePrivateKey();
  const account = privateKeyToAccount(key);
  await client.request({ method: "anvil_setBalance", params: [account.address, "0x8ac7230489e80000"] });
  const wallet = createWalletClient({ account, chain: bscTestnet, transport: http(rpcUrl) });
  const mined = async (hash) => {
    const receipt = await client.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error("deployment transaction failed");
    return receipt;
  };
  const deploy = async (path, args = []) =>
    (await mined(await wallet.deployContract({ ...(await artifact(path)), args }))).contractAddress;

  const block = await client.getBlockNumber();
  const sailmaker = await deploy("SealedMeme.sol/Sailmaker.json");
  const mutiny = await deploy("Mutiny.sol/Mutiny.json", [sailmaker]);
  const template = await deploy("MutinyVault.sol/MutinyVault.json", [mutiny, 60, zeroAddress]);
  const token = await deploy("Mutiny.t.sol/Meme.json");
  // The template cannot be initialised itself, so clone it (EIP-1167) the way the platform does.
  const vault = (await mined(await wallet.sendTransaction({
    data: concatHex(["0x3d602d80600a3d3981f3363d3d373d3d3d363d73", template, "0x5af43d82803e903d91602b57fd5bf3"]),
  }))).contractAddress;
  const { abi } = await artifact("MutinyVault.sol/MutinyVault.json");
  const params = encodeAbiParameters([{ type: "address" }, { type: "uint16" }, { type: "uint32" }], [account.address, 1000, 120]);
  await mined(await wallet.writeContract({ address: vault, abi, functionName: "initialize", args: [token, "0x0000000000000000000000000000000000000001", account.address, [], params] }));
  await mined(await wallet.sendTransaction({ to: vault, value: parseEther("0.01") }));

  const deployment = join(dir, "deployment.json");
  const keyFile = join(dir, "key");
  await writeFile(deployment, JSON.stringify({ chainId: 97, sailmaker, mutiny, template, vault, token, block: Number(block) }));
  await writeFile(keyFile, key, { mode: 0o600 });
  const code = await new Promise((done) =>
    spawn(process.execPath, [fileURLToPath(new URL("./live-e2e.mjs", import.meta.url))], {
      stdio: "inherit",
      env: { ...process.env, RPC_URL: rpcUrl, DEPLOYMENT: deployment, KEY_FILE: keyFile },
    }).on("exit", done),
  );
  process.exitCode = code ?? 1;
} finally {
  anvil.kill();
  await rm(dir, { recursive: true, force: true });
}
