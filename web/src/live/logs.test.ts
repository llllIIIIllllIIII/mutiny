import { encodeAbiParameters, encodeEventTopics, pad, parseAbi, parseEventLogs, zeroAddress, zeroHash, type Address, type Hex, type Log, type PublicClient } from "viem";
import { expect, test } from "vitest";
import { mutinyAbi, sealedMemeAbi } from "./abi";
import { createLog, type LogSource } from "./logs";

const at = (n: number) => pad(`0x${n.toString(16)}`, { size: 20 }) as Address;
const [mutiny, vault, token, wrapper, ann, bob] = [1, 2, 3, 4, 5, 6].map((n) => at(n + 0xa0)) as [Address, Address, Address, Address, Address, Address];
const erc20 = parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)"]);
const request = pad("0x77");

/** Contracts far apart in time, and a node that refuses long ranges and now and then answers 429. */
function chain() {
  let index = 0;
  const entry = (address: Address, block: number, topics: unknown, data: Hex = "0x", tx = block) => ({
    address, topics: topics as [Hex, ...Hex[]], data, blockNumber: BigInt(block), blockTimestamp: BigInt(block * 2),
    transactionHash: pad(`0x${tx.toString(16)}`), logIndex: index++,
  });
  const seals = [zeroHash, zeroHash, zeroHash, zeroHash] as const;
  const opened = (id: bigint, of: Address, block: number) =>
    entry(mutiny, block, encodeEventTopics({ abi: mutinyAbi, eventName: "MusterOpened", args: { id, vault: of, opener: ann } }),
      encodeAbiParameters([{ type: "uint64" }, { type: "uint40" }, { type: "bytes32[4]" }], [1n, 9, seals]));
  const voted = (id: bigint, voter: Address, block: number) =>
    entry(mutiny, block, encodeEventTopics({ abi: mutinyAbi, eventName: "BallotCast", args: { id, voter } }));
  const moved = (from: Address, to: Address, amount: Hex, block: number) =>
    entry(wrapper, block, encodeEventTopics({ abi: sealedMemeAbi, eventName: "ConfidentialTransfer", args: { from, to, amount } }));
  const paid = (from: Address, value: bigint, block: number) =>
    entry(token, block, encodeEventTopics({ abi: erc20, eventName: "Transfer", args: { from, to: wrapper } }), encodeAbiParameters([{ type: "uint256" }], [value]));
  const all = [
    paid(ann, 1_500n * 10n ** 18n, 200), moved(zeroAddress, ann, zeroHash, 200),
    opened(0n, vault, 300), opened(1n, at(0xff), 301), voted(0n, ann, 400), voted(1n, bob, 401),
    // An event from some other version of the contract.
    entry(mutiny, 402, [pad("0x99")]),
    moved(ann, zeroAddress, request, 5_000_000),
    entry(wrapper, 5_000_100, encodeEventTopics({ abi: sealedMemeAbi, eventName: "UnwrapFinalized", args: { receiver: ann, unwrapRequestId: request } }),
      encodeAbiParameters([{ type: "bytes32" }, { type: "uint64" }], [request, 250_000_000n])),
  ];
  const calls = { logs: 0 };
  const client = {
    getBlockNumber: async () => 5_400_000n,
    getLogs: async ({ address, fromBlock, toBlock }: { address: Address | Address[]; fromBlock: bigint; toBlock: bigint }) => {
      if (toBlock - fromBlock >= 9_999n) throw new Error("range too long");
      if (++calls.logs === 3) throw new Error("429");
      const found = all.filter((l) => [address].flat().includes(l.address) && l.blockNumber >= fromBlock && l.blockNumber <= toBlock);
      // Like viem: asked for one event, it hands back decoded ones.
      return address === token ? parseEventLogs({ abi: erc20, logs: found as unknown as Log[] }) : found;
    },
  } as unknown as PublicClient;
  return { client, calls };
}

test("four weeks of history are read in full, in one request per range", async () => {
  const { client, calls } = chain();
  const source: LogSource = { client, mutiny, vault, token, symbol: "GHOST", decimals: 18, wrapper, fromBlock: 100n };
  const log = createLog();
  expect(log.known.complete).toBe(false);
  const lines = await log.readLog(source);

  expect(lines.map((l) => l.text.replace(/0x\w+…\w+/, "X"))).toEqual([
    "X unsealed 250 GHOST",
    "X cast a ballot in muster 1",
    "X opened muster 1 with four sealed names",
    "X sealed 1,500 GHOST",
  ]);
  expect(lines[0]!.at).toBe(10_000_200);
  expect(log.known.complete).toBe(true);
  // 546 ranges, one retry, one question about the plain token.
  expect(calls.logs).toBe(548);

  // Another vault's muster is not ours, and a request id is not an amount.
  expect(log.known.voters(0)).toHaveLength(1);
  expect(log.known.voters(1)).toEqual([]);
  const voter = log.known.voters(0)[0]!;
  expect(log.known.sealedBy(voter)).toBe(1_500n * 10n ** 18n);
  expect(log.known.unwrapsBy(voter)).toEqual([request]);

  // The next look only reads what is new.
  await log.readLog(source);
  expect(calls.logs).toBe(549);
});
