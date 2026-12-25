// Reads the public history of the deployment and ships it with the site: node scripts/snapshot.mjs
// Writes src/live/history.json, which the page starts from instead of reading weeks of blocks itself.
// Continues from an existing file for the same deployment. Read-only. Optional: RPC_URL.
import { readFile, rename, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createPublicClient, erc20Abi, getAddress, http, zeroAddress } from "viem";
import { bscTestnet } from "viem/chains";
import { createServer } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
const file = new URL("../src/live/history.json", import.meta.url);
// About 20 seconds behind the head: a block that is dropped later must not end up in the file.
const SETTLED = 50n;

const vite = await createServer({ root, configFile: false, logLevel: "error", appType: "custom", server: { middlewareMode: true, hmr: false, ws: false } });
try {
  const d = JSON.parse(await readFile(new URL("../src/deployment.json", import.meta.url), "utf8"));
  const client = createPublicClient({
    chain: bscTestnet,
    transport: http(process.env.RPC_URL ?? "https://bsc-testnet-rpc.publicnode.com", { retryCount: 4, retryDelay: 400 }),
  });
  if ((await client.getChainId()) !== d.chainId) throw new Error(`The RPC is not chain ${d.chainId}.`);
  const { createLog } = await vite.ssrLoadModule("/src/live/logs.ts");
  const { sailmakerAbi } = await vite.ssrLoadModule("/src/live/abi.ts");

  const token = getAddress(d.token);
  const [symbol, decimals, sealed] = await Promise.all([
    client.readContract({ address: token, abi: erc20Abi, functionName: "symbol" }),
    client.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }),
    client.readContract({ address: getAddress(d.sailmaker), abi: sailmakerAbi, functionName: "sealedOf", args: [token] }),
  ]);
  const log = createLog();
  const lines = await log.readLog({
    client, mutiny: getAddress(d.mutiny), vault: getAddress(d.vault), token, symbol, decimals,
    wrapper: sealed === zeroAddress ? null : sealed, fromBlock: BigInt(d.block),
  }, SETTLED);
  const saved = log.saved();
  // Renamed into place, so that an interrupted run cannot leave half a file behind and break the build.
  const draft = new URL("../src/live/history.json.tmp", import.meta.url);
  await writeFile(draft, `${JSON.stringify(saved)}\n`);
  await rename(draft, file);
  console.log(`src/live/history.json: ${lines.length} lines, blocks ${d.block} to ${BigInt(saved.next) - 1n}`);
} catch (error) {
  console.error("No snapshot:", error.shortMessage ?? error.message);
  process.exitCode = 1;
} finally {
  await vite.close();
}
process.exit(process.exitCode ?? 0);
