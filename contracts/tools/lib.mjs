// Shared plumbing for the deployment scripts: arguments, the key, chain guards and the record file.
import { readFile, rename, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createPublicClient, createWalletClient, defineChain, formatEther, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const here = (path) => fileURLToPath(new URL(path, import.meta.url));

export function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const value = process.argv[i + 1];
  if (!value || value.startsWith("--")) throw new Error(`--${name} needs a value`);
  return value;
}

export function envInt(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  if (!/^\d+$/.test(raw)) throw new Error(`${name} must be a whole number`);
  return Number(raw);
}

async function loadKey() {
  let text = process.env.DEPLOYER_PRIVATE_KEY;
  if (!text) {
    const file = process.env.DEPLOYER_KEY_FILE;
    if (!file) throw new Error("Set DEPLOYER_PRIVATE_KEY or DEPLOYER_KEY_FILE.");
    text = await readFile(file, "utf8");
  }
  // Never echo the input: an error message must not leak it.
  const match = text.match(/(?<![0-9a-fA-F])(?:0x)?([0-9a-fA-F]{64})(?![0-9a-fA-F])/);
  if (!match) throw new Error("No private key found in DEPLOYER_PRIVATE_KEY / DEPLOYER_KEY_FILE.");
  return `0x${match[1]}`;
}

export async function connect() {
  const rpc = arg("rpc", process.env.RPC_URL);
  if (!rpc) throw new Error("Pass --rpc <url> or set RPC_URL.");
  const probe = createPublicClient({ transport: http(rpc) });
  const chainId = await probe.getChainId();
  // An allow list, not a block list: BSC mainnet (56) and every other live chain are refused.
  const local = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])[:/]?/.test(rpc);
  if (chainId !== 97 && !(chainId === 31337 && local)) {
    throw new Error(`Refusing chain ${chainId}: only BSC testnet (97) or a local anvil.`);
  }
  // A local fork reports chain 97 too, so ask the node what it is before naming the record.
  const version = await probe.request({ method: "web3_clientVersion" }).catch(() => "");
  const anvil = /anvil/i.test(version);

  const chain = defineChain({
    id: chainId,
    name: anvil ? "anvil" : "BSC testnet",
    nativeCurrency: { name: "BNB", symbol: "BNB", decimals: 18 },
    rpcUrls: { default: { http: [rpc] } },
  });
  const key = await loadKey();
  const account = privateKeyToAccount(key);
  const client = createPublicClient({ chain, transport: http(rpc), pollingInterval: 1000 });
  const wallet = createWalletClient({ account, chain, transport: http(rpc) });

  // Rehearsals on a fork must never overwrite the record of the real testnet deployment.
  const file = here(`../deployments/${chainId}${anvil ? ".anvil" : ""}.json`);
  let record;
  try {
    record = JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    record = { chainId };
  }
  const save = async () => {
    await writeFile(`${file}.tmp`, `${JSON.stringify(record, null, 2)}\n`);
    await rename(`${file}.tmp`, file);
  };

  const gas = { used: 0n, cost: 0n };
  const count = (receipt) => {
    gas.used += receipt.gasUsed;
    gas.cost += receipt.gasUsed * receipt.effectiveGasPrice;
  };
  const mined = async (label, hash) => {
    const receipt = await client.waitForTransactionReceipt({ hash, timeout: 180_000 });
    if (receipt.status !== "success") throw new Error(`${label} reverted (tx ${hash})`);
    count(receipt);
    console.log(`  ${label}: tx ${hash} gas ${receipt.gasUsed}`);
    return receipt;
  };
  const hasCode = async (address) => !!address && (await client.getCode({ address })) !== undefined;
  const summary = async () => {
    const price = await client.getGasPrice();
    console.log(
      `gas used by this run: ${gas.used} (${formatEther(gas.cost)} BNB paid, gas price now ${price} wei); ` +
        `balance left ${formatEther(await client.getBalance({ address: account.address }))} BNB`,
    );
  };

  console.log(`rpc chain ${chainId}${anvil ? " (anvil)" : ""}, deployer ${account.address}, record ${file}`);
  return { rpc, key, account, client, wallet, record, save, mined, count, gas, hasCode, summary };
}

export async function artifact(path) {
  const json = JSON.parse(await readFile(here(`../out/${path}`), "utf8").catch(() => {
    throw new Error(`Missing out/${path}. Run "forge build" in contracts/ first.`);
  }));
  return { abi: json.abi, bytecode: json.bytecode.object };
}
