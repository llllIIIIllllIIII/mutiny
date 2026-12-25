import { describe, expect, it } from "vitest";
import type { Hex } from "viem";
import { COUNT_WINDOW, createRehearsalBackend, HELM_WINDOW, MUSTER_SECONDS, randomHex, UNIT, YOUR_TOKENS, type RehearsalBackend } from ".";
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

/** The story gives this account less than a quorum. Some rules only show with more. */
async function rich(amount: bigint) {
  const s = setup();
  (s.b as unknown as { open: bigint }).open = amount;
  await s.b.seal(amount);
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

describe("unsealing", () => {
  it("returns plain tokens and publishes the amount", async () => {
    const { b } = await funded();
    await b.unseal(15n * M);
    expect((await b.position(null)).open).toBe(15n * M);
    expect((await b.reveal(null)).sealed).toBe(25n * M);
    expect((await b.log())[0].text).toMatch(/^0x\w{4}…\w{4} unsealed 15,000,000 GHOST$/);
  });

  it("asking for more than is free moves zero, which is public too", async () => {
    const { b } = await funded();
    const { id } = await open(b);
    await vote(b, id, YOUR_TOKENS, 2);
    await b.unseal(YOUR_TOKENS);
    expect((await b.position(id)).open).toBe(0n);
    expect((await b.log()).some((l) => l.text.endsWith(" unsealed 0 GHOST"))).toBe(true);
  });

  it("lowers the public bounds during a vote, but not after it", async () => {
    const { b, tick } = await funded();
    const { id } = await open(b);
    await vote(b, id, 10n * M, 2);
    await b.unseal(5n * M);
    tick(1);
    expect((await b.musters())[0]).toMatchObject({ reach: 35n * M, ceiling: 35n * M });
    b.fastForward(2 * MUSTER_SECONDS);
    await b.reclaim(id);
    await b.unseal(35n * M);
    expect((await b.musters())[0]).toMatchObject({ reach: 35n * M, ceiling: 35n * M });
  });

  it("needs something sealed and an amount", async () => {
    const { b } = setup();
    await expect(b.unseal(1n)).rejects.toThrow();
    await b.seal(M);
    await expect(b.unseal(0n)).rejects.toThrow();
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

  it("a winner waits until every rival of the same moment that could have won is closed", async () => {
    const { b } = await fundedWithCrew();
    const salt = b.knownSeals()[0].salt;
    const second = await open(b); // crew back both, but their tokens are locked in the first
    await vote(b, 0, YOUR_TOKENS, 2);
    expect(await count(b, 0)).toBe(2);
    await expect(b.takeHelm(0, salt)).rejects.toThrow("Another muster closed at the same moment and has not been counted. Close it first.");
    expect((await b.vault()).captain).toBe(b.captainAddress);
    await b.closeMuster(second.id); // closing is enough, its result can still be on the way
    await b.takeHelm(0, salt);
    expect((await b.vault()).captain).toBe(b.account());
    expect(await b.settle(second.id)).toBe(0);
    expect((await b.vault()).holds).toBe(0);
  });

  it("a rival nobody voted in could not have won, so the winner does not wait for it", async () => {
    const { b } = await rich(100n * M);
    const winner = await open(b);
    const idle = await open(b);
    await vote(b, winner.id, 100n * M, 2);
    expect(await count(b, winner.id)).toBe(2);
    await b.takeHelm(winner.id, winner.salt);
    expect((await b.vault()).captain).toBe(b.account());
    expect((await b.musters()).find((m) => m.id === idle.id)!.phase).toBe("open");
  });

  it("a muster closed more than 7 days late is quiet, even with a quorum behind it", async () => {
    const { b } = await fundedWithCrew();
    await vote(b, 0, YOUR_TOKENS, 2);
    const [m] = await b.musters();
    b.fastForward(m.closesAt + COUNT_WINDOW + 1 - b.now());
    await b.closeMuster(0);
    expect((await b.musters())[0]).toMatchObject({ phase: "quiet", result: 0, outcomeHandle: null });
    expect((await b.vault()).holds).toBe(0);
  });

  it("exactly 7 days late still counts", async () => {
    const { b } = await fundedWithCrew();
    await vote(b, 0, YOUR_TOKENS, 2);
    const [m] = await b.musters();
    b.fastForward(m.closesAt + COUNT_WINDOW - b.now());
    await b.closeMuster(0);
    expect(await b.settle(0)).toBe(2);
  });

  it.each([0, 1])("of two equal musters the one closed first wins (first: %i)", async (first) => {
    const { b } = await rich(200n * M);
    const musters = [await open(b), await open(b)];
    for (const m of musters) await vote(b, m.id, 100n * M, 2);
    b.fastForward(2 * MUSTER_SECONDS);
    const [winner, loser] = [musters[first], musters[1 - first]];
    await b.closeMuster(winner.id);
    await b.closeMuster(loser.id);
    expect(await b.settle(loser.id)).toBe(0); // quiet, although it reached the quorum
    expect(await b.settle(winner.id)).toBe(2);
    await b.takeHelm(winner.id, winner.salt);
    expect((await b.vault()).captain).toBe(b.account());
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
