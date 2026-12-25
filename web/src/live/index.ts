import {
  createPublicClient,
  createWalletClient,
  custom,
  encodeAbiParameters,
  getAddress,
  http,
  keccak256,
  numberToHex,
  parseEventLogs,
  zeroAddress,
  zeroHash,
  type Abi,
  type Address,
  type Chain,
  type EIP1193Provider,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
} from "viem";
import { bscTestnet } from "viem/chains";
import type { ZamaSDK } from "@zama-fhe/sdk";
import type { Backend, LogLine, Muster, Phase, Position, Seat, SealedNominee, Step, Vault } from "../backend";
import { erc20Abi, foreignErrors, mutinyAbi, sailmakerAbi, sealedMemeAbi, tapAbi, vaultAbi } from "./abi";
import { readable } from "./errors";
import { loadSdk, type RelayerConfig } from "./fhe";
import { createLog } from "./logs";

export interface Deployment {
  chainId: number | null;
  sailmaker: string | null;
  mutiny: string | null;
  template: string | null;
  vault: string | null;
  token: string | null;
  /** Hands visitors demo tokens. Optional. */
  tap?: string | null;
  /** First block worth scanning for events. */
  block: number | string | null;
}

export interface LiveOptions {
  /** EIP-1193 wallet. Defaults to window.ethereum. */
  provider?: EIP1193Provider;
  rpcUrl?: string;
  /** FHE transport. Defaults to the browser one. */
  relayer?: () => Promise<RelayerConfig>;
  pollMs?: number;
}

const RPC = "https://bsc-testnet-rpc.publicnode.com";
const PHASES: (Phase | null)[] = [null, "open", "counting", "quiet", "carried", "done"];
const OPERATOR_SECONDS = 30 * 24 * 60 * 60;
const SEALED_DECIMALS = 6;
/** Older musters are not worth one round of reads each on every refresh. */
const MUSTERS_SHOWN = 30;
const UINT64_MAX = 2n ** 64n - 1n;

interface Deployed {
  sailmaker: Address;
  mutiny: Address;
  vault: Address;
  token: Address;
  block: bigint;
}

interface Meta {
  name: string;
  symbol: string;
  decimals: number;
}

export function createLiveBackend(deployment: Deployment, options: LiveOptions = {}): Backend {
  const rpcUrl = options.rpcUrl ?? RPC;
  const client: PublicClient = createPublicClient({
    chain: bscTestnet as Chain,
    transport: http(rpcUrl, { retryCount: 4, retryDelay: 400 }),
    batch: { multicall: true },
  });
  const listeners = new Set<() => void>();
  const { readLog, known: facts } = createLog();
  // Cleartext the holder has revealed, by handle. A handle changes whenever the balance does.
  const revealed = new Map<Hex, bigint>();
  let account: Address | null = null;
  let sdk: Promise<ZamaSDK> | null = null;
  let meta: Meta | null = null;
  let wrapper: { address: Address; rate: bigint } | null = null;
  let skew = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  let fingerprint = "";
  let watching = false;

  const emit = () => listeners.forEach((l) => l());

  function deployed(): Deployed {
    const { chainId, sailmaker, mutiny, vault, token, block } = deployment;
    if (!sailmaker || !mutiny || !vault || !token || block === null) {
      throw new Error("Mutiny is not deployed on BSC testnet yet. Use the rehearsal.");
    }
    if (chainId !== bscTestnet.id) throw new Error("This build only runs against BSC testnet (chain 97).");
    return {
      sailmaker: getAddress(sailmaker),
      mutiny: getAddress(mutiny),
      vault: getAddress(vault),
      token: getAddress(token),
      block: BigInt(block),
    };
  }

  // ─── Wallet ───────────────────────────────────────────────────────────────

  function wallet(): EIP1193Provider {
    const p = options.provider ?? (globalThis as { ethereum?: EIP1193Provider }).ethereum;
    if (!p) throw new Error("No wallet found. Install a browser wallet, or use the rehearsal.");
    return p;
  }

  function setAccount(next: Address | null) {
    if (next === account) return;
    account = next;
    sdk = null;
    revealed.clear();
    emit();
  }

  function watchWallet(p: EIP1193Provider) {
    if (watching || !p.on) return;
    watching = true;
    p.on("accountsChanged", (list) => setAccount(list[0] ? getAddress(list[0]) : null));
    p.on("chainChanged", () => emit());
  }

  async function ensureChain() {
    const p = wallet();
    const chainId = numberToHex(bscTestnet.id);
    if (Number(await p.request({ method: "eth_chainId" })) === bscTestnet.id) return;
    try {
      await p.request({ method: "wallet_switchEthereumChain", params: [{ chainId }] });
    } catch (error) {
      // 4902: the wallet has never heard of this chain.
      if ((error as { code?: number }).code !== 4902) throw readable(error);
      await p.request({
        method: "wallet_addEthereumChain",
        params: [
          {
            chainId,
            chainName: "BNB Smart Chain Testnet",
            nativeCurrency: { name: "Test BNB", symbol: "tBNB", decimals: 18 },
            rpcUrls: [RPC],
            blockExplorerUrls: ["https://testnet.bscscan.com"],
          },
        ],
      });
    }
    if (Number(await p.request({ method: "eth_chainId" })) !== bscTestnet.id) {
      throw new Error("Switch your wallet to BNB Smart Chain Testnet to continue.");
    }
  }

  async function connect(): Promise<Address> {
    try {
      const p = wallet();
      const list = (await p.request({ method: "eth_requestAccounts" })) as string[];
      if (!list[0]) throw new Error("The wallet shared no account.");
      watchWallet(p);
      await ensureChain();
      setAccount(getAddress(list[0]));
      return account!;
    } catch (error) {
      throw readable(error);
    }
  }

  const walletClient = () =>
    createWalletClient({ account: account!, chain: bscTestnet as Chain, transport: custom(wallet()) });

  async function signer(): Promise<Address> {
    if (!account) await connect();
    await ensureChain();
    return account!;
  }

  function fhe(): Promise<ZamaSDK> {
    sdk ??= loadSdk({
      publicClient: client,
      walletClient: walletClient(),
      ethereum: wallet(),
      rpcUrl,
      relayer: options.relayer,
    }).catch((error) => {
      sdk = null;
      throw error;
    });
    return sdk;
  }

  /** Simulate first so that a revert arrives as a sentence, then send and wait. */
  async function send(
    step: Step | undefined,
    message: string,
    call: { address: Address; abi: Abi; functionName: string; args: readonly unknown[] },
  ): Promise<TransactionReceipt> {
    const from = await signer();
    try {
      const request = { ...call, abi: [...call.abi, ...foreignErrors] as Abi, account: from };
      await client.simulateContract(request);
      // FHE calls go through upgradeable proxies: leave headroom over the estimate.
      const gas = ((await client.estimateContractGas(request)) * 12n) / 10n;
      step?.(`${message}: confirm in your wallet`);
      const hash = await walletClient().writeContract({ ...request, account: from, gas, chain: bscTestnet as Chain });
      step?.(`${message}: waiting for the chain`);
      const receipt = await client.waitForTransactionReceipt({ hash, timeout: 180_000 });
      if (receipt.status !== "success") throw new Error(`The transaction failed on chain (${hash}).`);
      emit();
      return receipt;
    } catch (error) {
      throw readable(error);
    }
  }

  // ─── Reading ──────────────────────────────────────────────────────────────

  async function tokenMeta(): Promise<Meta> {
    if (meta) return meta;
    const { token } = deployed();
    const [name, symbol, decimals] = await Promise.all(
      (["name", "symbol", "decimals"] as const).map((functionName) =>
        client.readContract({ address: token, abi: erc20Abi, functionName }),
      ),
    );
    return (meta = { name: name as string, symbol: symbol as string, decimals: Number(decimals) });
  }

  async function sealedToken(): Promise<{ address: Address; rate: bigint } | null> {
    if (wrapper) return wrapper;
    const { sailmaker, token } = deployed();
    const address = await client.readContract({ address: sailmaker, abi: sailmakerAbi, functionName: "sealedOf", args: [token] });
    if (address === zeroAddress) return null;
    const rate = await client.readContract({ address, abi: sealedMemeAbi, functionName: "rate" });
    return (wrapper = { address, rate });
  }

  async function rate(): Promise<bigint> {
    const sealed = await sealedToken();
    if (sealed) return sealed.rate;
    const { decimals } = await tokenMeta();
    return decimals > SEALED_DECIMALS ? 10n ** BigInt(decimals - SEALED_DECIMALS) : 1n;
  }

  async function vault(): Promise<Vault> {
    const d = deployed();
    const read = <T>(functionName: "captain" | "captainSince" | "quorumBps" | "musterSeconds" | "holds") =>
      client.readContract({ address: d.vault, abi: vaultAbi, functionName }) as Promise<T>;
    const [info, sealed, captain, captainSince, quorumBps, musterSeconds, holds, hold, block] = await Promise.all([
      tokenMeta(),
      sealedToken(),
      read<Address>("captain"),
      read<number>("captainSince"),
      read<number>("quorumBps"),
      read<number>("musterSeconds"),
      read<number>("holds"),
      client.getBalance({ address: d.vault }),
      client.getBlock(),
    ]);
    skew = Number(block.timestamp) - Math.floor(Date.now() / 1000);
    return {
      address: d.vault,
      token: { address: d.token, name: info.name, symbol: info.symbol },
      sealed,
      captain,
      captainSince: Number(captainSince),
      quorumBps: Number(quorumBps),
      musterSeconds: Number(musterSeconds),
      holds: Number(holds),
      hold,
    };
  }

  const musterAt = (id: number) =>
    client.readContract({ address: deployed().mutiny, abi: mutinyAbi, functionName: "musters", args: [BigInt(id)] });

  async function musterCount(): Promise<number> {
    return Number(await client.readContract({ address: deployed().mutiny, abi: mutinyAbi, functionName: "musterCount" }));
  }

  /** Public arithmetic a captain could do with the event log. */
  function reachOf(id: number, ballots: number, ceiling: bigint): Pick<Muster, "voters" | "reach"> {
    const voters = facts.voters(id);
    if (ballots === 0) return { voters, reach: 0n };
    const sealed = voters.map((v) => facts.sealedBy(v));
    if (!facts.complete || !wrapper || facts.ballots(id) < ballots || sealed.includes(null)) return { voters, reach: ceiling };
    const sum = sealed.reduce<bigint>((a, b) => a + b!, 0n) / wrapper.rate;
    return { voters, reach: sum < ceiling ? sum : ceiling };
  }

  async function musters(): Promise<Muster[]> {
    const d = deployed();
    const count = await musterCount();
    const found: Muster[] = [];
    let ceiling: bigint | null = null;
    for (let id = count - 1; id >= 0 && found.length < MUSTERS_SHOWN; id--) {
      const m = await musterAt(id);
      if (getAddress(m.vault) !== d.vault) continue;
      const mutiny = { address: d.mutiny, abi: mutinyAbi, args: [BigInt(id)] } as const;
      const phase = PHASES[m.phase]!;
      const [seals, tallies, supply, releasable]: [unknown, unknown, bigint, boolean] = await Promise.all([
        client.readContract({ ...mutiny, functionName: "sealsOf" }),
        client.readContract({ ...mutiny, functionName: "tallyOf" }),
        ceiling ?? client.readContract({ address: m.sealedToken, abi: sealedMemeAbi, functionName: "inferredTotalSupply" }),
        // Which rival ranks higher is private to the contract, so ask it instead of guessing.
        phase === "carried" || phase === "counting"
          ? client.simulateContract({ ...mutiny, functionName: "forfeitHelm" }).then(() => true, () => false)
          : false,
      ]);
      ceiling = supply;
      found.push({
        id,
        vault: d.vault,
        phase,
        openedAt: Number(m.openedAt),
        closesAt: Number(m.closesAt),
        helmDeadline: Number(m.helmDeadline),
        ballots: Number(m.ballots),
        quorum: m.quorum,
        ceiling: supply,
        ...reachOf(id, Number(m.ballots), supply),
        result: m.result as Seat,
        seals: seals as unknown as Muster["seals"],
        tallyHandles: tallies as unknown as Muster["tallyHandles"],
        outcomeHandle: m.outcome === zeroHash ? null : m.outcome,
        releasable,
      });
    }
    return found;
  }

  async function handles(holder: Address, musterId: number | null) {
    const d = deployed();
    const sealed = await sealedToken();
    const [balance, locked] = await Promise.all([
      sealed
        ? client.readContract({ address: sealed.address, abi: sealedMemeAbi, functionName: "confidentialBalanceOf", args: [holder] })
        : zeroHash,
      musterId === null
        ? zeroHash
        : client.readContract({ address: d.mutiny, abi: mutinyAbi, functionName: "lockedOf", args: [BigInt(musterId), holder] }),
    ]);
    return { sealed, balance: balance as Hex, locked: locked as Hex };
  }

  // The zero handle was never written: it means plaintext 0 and the relayer must not see it.
  const known = (handle: Hex) => (handle === zeroHash ? 0n : (revealed.get(handle) ?? null));

  async function position(musterId: number | null): Promise<Position> {
    const d = deployed();
    const holder = account;
    if (!holder) {
      return {
        account: zeroAddress, gas: 0n, open: 0n, sealedHandle: null, sealed: null,
        lockedHandle: null, locked: null, approved: false,
      };
    }
    const [gas, balance, unit, h] = await Promise.all([
      client.getBalance({ address: holder }),
      client.readContract({ address: d.token, abi: erc20Abi, functionName: "balanceOf", args: [holder] }),
      rate(),
      handles(holder, musterId),
    ]);
    const approved = h.sealed
      ? await client.readContract({ address: h.sealed.address, abi: sealedMemeAbi, functionName: "isOperator", args: [holder, d.mutiny] })
      : false;
    return {
      account: holder,
      gas,
      open: balance / unit,
      sealedHandle: h.balance === zeroHash ? null : h.balance,
      sealed: known(h.balance),
      lockedHandle: h.locked === zeroHash ? null : h.locked,
      locked: musterId === null ? null : known(h.locked),
      approved,
    };
  }

  async function log(): Promise<LogLine[]> {
    const d = deployed();
    const [info, sealed, count] = await Promise.all([tokenMeta(), sealedToken(), musterCount()]);
    const mine = new Set<number>();
    const all = await Promise.all(Array.from({ length: count }, (_, id) => musterAt(id)));
    all.forEach((m, id) => {
      if (getAddress(m.vault) === d.vault) mine.add(id);
    });
    return readLog({
      client, mutiny: d.mutiny, vault: d.vault, token: d.token, symbol: info.symbol,
      decimals: info.decimals, wrapper: sealed?.address ?? null, fromBlock: d.block, musters: mine,
    });
  }

  // ─── Acting ───────────────────────────────────────────────────────────────

  async function reveal(musterId: number | null, step?: Step) {
    const d = deployed();
    const holder = await signer();
    const h = await handles(holder, musterId);
    const wanted = [
      { encryptedValue: h.balance, contractAddress: h.sealed?.address ?? zeroAddress },
      { encryptedValue: h.locked, contractAddress: d.mutiny },
    ].filter((w) => w.encryptedValue !== zeroHash && !revealed.has(w.encryptedValue));
    if (wanted.length) {
      try {
        step?.("Loading the encryption library");
        const zama = await fhe();
        step?.("Sign in your wallet to prove this account is yours");
        // One permit for both contracts, so the holder is asked to sign at most once.
        await zama.permits.grantPermit(h.sealed ? [h.sealed.address, d.mutiny] : [d.mutiny]);
        step?.("Decrypting your own balances");
        const clear = await zama.decryption.decryptValues(wanted);
        for (const w of wanted) revealed.set(w.encryptedValue, BigInt(clear[w.encryptedValue]!));
        emit();
      } catch (error) {
        throw readable(error);
      }
    }
    return { sealed: known(h.balance)!, locked: known(h.locked)! };
  }

  async function seal(amount: bigint, step?: Step): Promise<void> {
    if (amount <= 0n) throw new Error("Enter an amount above zero.");
    const d = deployed();
    const holder = await signer();
    const units = amount * (await rate());
    const balance = await client.readContract({ address: d.token, abi: erc20Abi, functionName: "balanceOf", args: [holder] });
    if (units > balance) throw new Error("You do not hold that many unsealed tokens. Enter less.");

    if (!(await sealedToken())) {
      await send(step, "Creating the sealed token", {
        address: d.sailmaker, abi: sailmakerAbi, functionName: "seal", args: [d.token],
      });
    }
    const sealed = await sealedToken();
    if (!sealed) throw new Error("The sealed token has not appeared yet. Try again in a moment.");

    const allowance = await client.readContract({
      address: d.token, abi: erc20Abi, functionName: "allowance", args: [holder, sealed.address],
    });
    if (allowance < units) {
      await send(step, "Approving the amount to seal", {
        address: d.token, abi: erc20Abi, functionName: "approve", args: [sealed.address, units],
      });
    }
    await send(step, "Sealing (the amount is public)", {
      address: sealed.address, abi: sealedMemeAbi, functionName: "wrap", args: [holder, units],
    });
  }

  async function castBallot(id: number, weight: bigint, seat: Seat, step?: Step): Promise<void> {
    if (weight < 0n || weight > UINT64_MAX) throw new Error("Weight is out of range.");
    const d = deployed();
    const holder = await signer();
    const sealed = await sealedToken();
    if (!sealed) throw new Error("Nobody has sealed this token yet.");
    const m = await musterAt(id).catch((e) => {
      throw readable(e);
    });
    // Checked before asking for any signature: encryption and approval are wasted on a closed muster.
    if (PHASES[m.phase] !== "open" || Math.floor(Date.now() / 1000) + skew >= Number(m.closesAt)) {
      throw new Error("This muster is closed to new ballots.");
    }

    const approved = await client.readContract({
      address: sealed.address, abi: sealedMemeAbi, functionName: "isOperator", args: [holder, d.mutiny],
    });
    if (!approved) {
      const until = Math.floor(Date.now() / 1000) + skew + OPERATOR_SECONDS;
      await send(step, "Letting Mutiny move your sealed tokens", {
        address: sealed.address, abi: sealedMemeAbi, functionName: "setOperator", args: [d.mutiny, until],
      });
    }

    let encrypted;
    try {
      step?.("Encrypting your weight and seat in this browser");
      encrypted = await (await fhe()).encrypt({
        values: [
          { value: weight, type: "euint64" },
          { value: BigInt(seat), type: "euint8" },
        ],
        contractAddress: d.mutiny,
        userAddress: holder,
      });
    } catch (error) {
      throw readable(error);
    }
    await send(step, "Casting the ballot", {
      address: d.mutiny,
      abi: mutinyAbi,
      functionName: "castBallot",
      args: [BigInt(id), encrypted.encryptedValues[0]!, encrypted.encryptedValues[1]!, encrypted.inputProof],
    });
  }

  function makeSeal(nominee: Address): SealedNominee {
    const d = deployed();
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const salt: Hex = `0x${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
    // Must stay identical to Mutiny.sealFor, or the winner could never take the helm.
    const seal = keccak256(
      encodeAbiParameters(
        [{ type: "uint256" }, { type: "address" }, { type: "address" }, { type: "address" }, { type: "bytes32" }],
        [BigInt(bscTestnet.id), d.mutiny, d.vault, nominee, salt],
      ),
    );
    return { nominee, salt, seal };
  }

  const onMutiny = (step: Step | undefined, message: string, functionName: string, args: readonly unknown[]) =>
    send(step, message, { address: deployed().mutiny, abi: mutinyAbi, functionName, args });

  async function openMuster(seals: readonly [Hex, Hex, Hex, Hex], step?: Step): Promise<number> {
    const receipt = await onMutiny(step, "Posting four seals", "openMuster", [deployed().vault, seals]);
    const [opened] = parseEventLogs({ abi: mutinyAbi, eventName: "MusterOpened", logs: receipt.logs });
    if (!opened) throw new Error("The muster opened but its number could not be read. Reload the page.");
    return Number(opened.args.id);
  }

  async function settle(id: number, step?: Step): Promise<Seat> {
    await signer();
    const m = await musterAt(id).catch((e) => {
      throw readable(e);
    });
    if (PHASES[m.phase] !== "counting") throw new Error("This muster is not waiting for its count.");
    step?.("Fetching the decrypted number and its proof");
    const zama = await fhe();
    let decrypted;
    // The coprocessor needs a little while after the close before the number can be read.
    for (let attempt = 1; ; attempt++) {
      try {
        decrypted = await zama.decryption.decryptPublicValues([m.outcome]);
        break;
      } catch (error) {
        if (attempt === 6) throw readable(error);
        step?.("The count is not readable yet, trying again");
        await new Promise((r) => setTimeout(r, attempt * 5_000));
      }
    }
    const result = Number(decrypted.clearValues[m.outcome]) as Seat;
    await onMutiny(step, "Posting the number and its proof", "settle", [BigInt(id), result, decrypted.decryptionProof]);
    return result;
  }

  async function poll() {
    try {
      const [v, list] = await Promise.all([vault(), musters()]);
      const next = [v.captain, v.hold, v.holds, v.sealed?.address, ...list.map((m) => `${m.phase}${m.ballots}`)].join("|");
      if (fingerprint && next !== fingerprint) emit();
      fingerprint = next;
    } catch {
      // Not deployed or the RPC is unreachable: the UI's own reads report that.
    }
  }

  return {
    kind: "live",
    explorer: "https://testnet.bscscan.com",
    account: () => account,
    connect,
    vault,
    musters,
    position,
    log,
    now: () => Math.floor(Date.now() / 1000) + skew,
    reveal,
    pour: deployment.tap
      ? async (step) =>
          void (await send(step, "Taking test tokens", {
            address: getAddress(deployment.tap!), abi: tapAbi, functionName: "pour", args: [],
          }))
      : null,
    seal,
    castBallot,
    reclaim: async (id, step) => void (await onMutiny(step, "Returning your sealed tokens", "reclaim", [BigInt(id)])),
    makeSeal,
    openMuster,
    closeMuster: async (id, step) =>
      void (await onMutiny(step, "Comparing the sealed tallies under encryption", "closeMuster", [BigInt(id)])),
    settle,
    takeHelm: async (id, salt, step) =>
      void (await onMutiny(step, "Opening your seal for the first time", "takeHelm", [BigInt(id), salt])),
    forfeitHelm: async (id, step) =>
      void (await onMutiny(step, "Releasing the hold", "forfeitHelm", [BigInt(id)])),
    async draw(step) {
      const to = await signer();
      await send(step, "Drawing the hold", {
        address: deployed().vault, abi: vaultAbi, functionName: "draw", args: [zeroAddress, to],
      });
    },
    onChange(listener) {
      listeners.add(listener);
      timer ??= setInterval(() => void poll(), options.pollMs ?? 12_000);
      return () => {
        listeners.delete(listener);
        if (!listeners.size && timer) {
          clearInterval(timer);
          timer = null;
        }
      };
    },
  };
}
