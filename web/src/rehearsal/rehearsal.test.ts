import { describe, expect, it } from "vitest";
import type { Hex } from "viem";
import { createRehearsalBackend, HELM_WINDOW, MUSTER_SECONDS, randomHex, UNIT, YOUR_TOKENS, type RehearsalBackend } from ".";
import type { Seat } from "../backend";

const M = 1_000_000n * UNIT;

function setup(crew = false) {
  let ms = 1_800_000_000_000;
  const b = createRehearsalBackend({ clock: () => ms, stepMs: 0, crew });
  return { b, tick: (s: number) => (ms += s * 1000) };
}

/** Seat 2 is the only real nominee and it is this account. */
async function open(b: RehearsalBackend) {
  const n = b.makeSeal(b.account());
  const id = await b.openMuster([randomHex(), n.seal, randomHex(), randomHex()]);
  return { id, salt: n.salt };
}

/** The contract tests use several voters; here one account casts several ballots. */
async function vote(b: RehearsalBackend, id: number, weight: bigint, seat: Seat) {
  await b.castBallot(id, weight, seat);
}

async function count(b: RehearsalBackend, id: number) {
  b.fastForward(MUSTER_SECONDS);
  await b.closeMuster(id);
  const m = (await b.musters()).find((x) => x.id === id)!;
  return m.phase === "counting" ? b.settle(id) : m.result;
}

async function funded(amount = YOUR_TOKENS) {
  const { b, tick } = setup();
  tick(1);
  await b.seal(amount);
  tick(1);
  return { b, tick };
}

// Quorum is 100M and this account holds 40M, so the tests that need a win add the simulated crew.
async function fundedWithCrew() {
  const s = setup(true);
  s.tick(1);
  await s.b.seal(YOUR_TOKENS);
  return s;
}

describe("the story", () => {
  it("quorum reached: the nominee takes the royalties, and the hold is locked in between", async () => {
    const { b } = await fundedWithCrew();
    const salt = b.knownSeals()[0].salt;
    await vote(b, 0, YOUR_TOKENS, 2);
    expect(await count(b, 0)).toBe(2);
    expect((await b.vault()).holds).toBe(1);
    await expect(b.draw()).rejects.toThrow();
    await b.takeHelm(0, salt);
    expect((await b.vault()).captain).toBe(b.account());
    expect((await b.vault()).holds).toBe(0);
    await b.draw();
    expect((await b.vault()).hold).toBe(0n);
  });

  it("short of quorum is just quiet", async () => {
    const { b } = await fundedWithCrew();
    await vote(b, 0, 34n * M, 2); // crew 65M + 34M = 99M
    expect(await count(b, 0)).toBe(0);
    const [m] = await b.musters();
    expect(m.phase).toBe("quiet");
    expect((await b.vault()).holds).toBe(0);
  });

  it("exactly quorum wins", async () => {
    const { b } = await fundedWithCrew();
    await vote(b, 0, 35n * M, 2);
    expect(await count(b, 0)).toBe(2);
  });

  it("support does not add up across seats", async () => {
    const { b } = await fundedWithCrew();
    await vote(b, 0, YOUR_TOKENS, 3);
    expect(await count(b, 0)).toBe(0);
  });
});

describe("what leaks and what does not", () => {
  it("never returns a tally, and has no result before the close", async () => {
    const { b } = await funded();
    const { id } = await open(b);
    await vote(b, id, YOUR_TOKENS, 2);
    const [m] = await b.musters();
    expect(Object.keys(m)).not.toContain("tally");
    expect(m.result).toBe(0);
    expect(m.outcomeHandle).toBeNull();
    await expect(b.closeMuster(id)).rejects.toThrow();
  });

  it("shows your weight only after you sign", async () => {
    const { b } = await funded();
    const { id } = await open(b);
    await vote(b, id, 25n * M, 2);
    expect((await b.position(id)).locked).toBeNull();
    await b.reveal(id);
    expect((await b.position(id)).locked).toBe(25n * M);
  });

  it("asking for more than you hold moves zero but still counts as a ballot", async () => {
    const { b } = await funded();
    const { id } = await open(b);
    await vote(b, id, YOUR_TOKENS + 1n, 2);
    expect(await b.reveal(id)).toEqual({ sealed: YOUR_TOKENS, locked: 0n });
    expect((await b.musters())[0].ballots).toBe(1);
  });

  it("an unknown seat backs nobody, and empty ballots are ballots", async () => {
    const { b } = await funded();
    const { id } = await open(b);
    await vote(b, id, YOUR_TOKENS, 0);
    await vote(b, id, 0n, 0);
    expect((await b.musters())[0].ballots).toBe(2);
    expect(await count(b, id)).toBe(0);
  });

  it("casting never moves the ceiling", async () => {
    const { b } = await funded();
    const { id } = await open(b);
    await vote(b, id, YOUR_TOKENS, 2);
    expect((await b.musters())[0].ceiling).toBe(YOUR_TOKENS);
  });
});

describe("getting weight back", () => {
  it("needs only the clock", async () => {
    const { b } = await funded();
    const { id } = await open(b);
    await vote(b, id, 25n * M, 2);
    await vote(b, id, 5n * M, 3);
    await expect(b.reclaim(id)).rejects.toThrow();
    b.fastForward(MUSTER_SECONDS);
    await b.reclaim(id);
    expect((await b.reveal(id)).sealed).toBe(YOUR_TOKENS);
    await expect(b.reclaim(id)).rejects.toThrow();
  });

  it("before the count does not change the result", async () => {
    const { b } = await fundedWithCrew();
    await vote(b, 0, YOUR_TOKENS, 2);
    b.fastForward(MUSTER_SECONDS);
    await b.reclaim(0);
    await b.closeMuster(0);
    expect(await b.settle(0)).toBe(2);
  });
});

describe("abuse and edges", () => {
  it("rejects the wrong salt", async () => {
    const { b } = await fundedWithCrew();
    await vote(b, 0, YOUR_TOKENS, 2);
    await count(b, 0);
    await expect(b.takeHelm(0, randomHex() as Hex)).rejects.toThrow();
  });

  it("an absent winner forfeits and the hold reopens", async () => {
    const { b } = await fundedWithCrew();
    const salt = b.knownSeals()[0].salt;
    await vote(b, 0, YOUR_TOKENS, 2);
    await count(b, 0);
    await expect(b.forfeitHelm(0)).rejects.toThrow();
    b.fastForward(HELM_WINDOW + 1);
    await expect(b.takeHelm(0, salt)).rejects.toThrow();
    await b.forfeitHelm(0);
    expect((await b.vault()).holds).toBe(0);
  });

  it("musters that close together compete by weight, whoever is counted first", async () => {
    const { b } = await fundedWithCrew();
    const rival = await open(b); // same closing moment, but only this account's 40M can join it
    expect((await b.musters())[0].closesAt).toBe((await b.musters())[1].closesAt);
    await vote(b, 0, YOUR_TOKENS, 2);
    b.fastForward(MUSTER_SECONDS);
    await b.closeMuster(rival.id);
    await b.closeMuster(0);
    expect(await b.settle(rival.id)).toBe(0);
    expect(await b.settle(0)).toBe(2);
  });

  it("a muster that could never reach quorum does not lock the hold", async () => {
    const { b } = await funded(); // 40M sealed, 100M needed
    const { id } = await open(b);
    await vote(b, id, YOUR_TOKENS, 2);
    b.fastForward(MUSTER_SECONDS);
    await b.closeMuster(id);
    expect((await b.musters())[0].phase).toBe("quiet");
    expect((await b.vault()).holds).toBe(0);
  });

  it("a second muster can still be counted after the handover", async () => {
    const { b } = await fundedWithCrew();
    const salt = b.knownSeals()[0].salt;
    const second = await open(b); // crew back both, but their tokens are locked in the first
    await vote(b, 0, YOUR_TOKENS, 2);
    expect(await count(b, 0)).toBe(2);
    await b.takeHelm(0, salt);
    await b.closeMuster(second.id);
    expect(await b.settle(second.id)).toBe(0);
    expect((await b.vault()).holds).toBe(0);
  });

  it("refuses a late ballot and a draw by a stranger", async () => {
    const { b } = await funded();
    const { id } = await open(b);
    b.fastForward(MUSTER_SECONDS);
    await expect(vote(b, id, 1n, 1)).rejects.toThrow();
    await expect(b.draw()).rejects.toThrow();
  });

  it("a muster with no ballots closes straight to quiet", async () => {
    const { b } = await funded();
    const { id } = await open(b);
    b.fastForward(MUSTER_SECONDS);
    await b.closeMuster(id);
    expect((await b.musters())[0].phase).toBe("quiet");
    expect((await b.vault()).holds).toBe(0);
  });
});
