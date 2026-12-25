# Mutiny

**Take the royalties away from a memecoin creator who left. They can see that a vote is open. They cannot see whether it is
winning.**

When a creator walks away, every trade still pays them. Holders who want to take over have to organise in a public chat,
where the creator can read along, sell into it, or come back just long enough to stall.

Mutiny is a royalty template for [OpenFour](https://github.com/four-meme-community/openfour-docs), Four.meme's launch
engine. A creator adds it at launch. Holders can then vote for a new captain with encrypted ballots. When voting closes,
the contract decrypts one number: 0 means nothing happened, 1 to 4 is the seat that won. Vote totals are never decrypted,
not even after a win.

**Website:** @@SITE@@ · **Video:** @@VIDEO@@

![The same vote as seen by a holder, the captain and the chain](docs/img/rehearsal.png)

## Try it

| | |
|---|---|
| **Rehearsal** | The website opens on it. A simulation in your browser, with no wallet and no real encryption. It takes two minutes. |
| **BNB testnet** | Switch to **BNB testnet** at the top right. Connect a wallet with a little tBNB, press **Get test GHOST** and run a real encrypted vote. Votes last 5 to 15 minutes. |

Run it yourself with Node 22 and [Foundry](https://getfoundry.sh) 1.7:

```bash
cd contracts && npm ci --legacy-peer-deps && npm test
```

```bash
cd web && npm ci && npm run dev
```

## Why Four.meme would want it

A token whose creator left has no one working on it, so trading fades, and with it the fees that Four.meme, the holders and
BNB Chain live on. Community takeovers already happen, but the new team starts without the royalties. With this template:

- **Holders have a reason to stay.** The income that pays for the work can move to whoever does the work.
- **Creators have something to show.** Launching with it says: if I leave, you can replace me.
- **OpenFour changes nothing.** It is a normal `ForwardVault` template that a creator pastes in at launch.

## How it works

The words used here: a **muster** is one vote. The **captain** is whoever receives the royalties, at first the creator. A
**seat** is a hidden candidate. The **hold** is the money waiting in the vault.

```mermaid
flowchart LR
  T[Trades of the memecoin] -->|royalty| F[OpenFour ForwardVault]
  F -->|94%| V[MutinyVault<br/>holds royalties for the captain]
  F -->|6%| A[Template author]
  H[Holders] -->|1. seal tokens, amount public| S[SealedMeme<br/>ERC-7984]
  H -->|2. encrypted weight and seat| M[Mutiny]
  S -->|weight locked until the close| M
  M -->|3. one number| K[Zama KMS]
  K -->|4. number and proof| M
  M -->|5. nominee becomes captain| V
```

1. **Seal.** Holders wrap the memecoin into a confidential ERC-7984 token.
2. **Open a muster.** Anyone can open one. It has four seats, each holding a hash that hides a nominee. The opener tells
   people they trust, privately, which seat is whose, and gives them the salt to check it.
3. **Cast.** A ballot is an encrypted weight and an encrypted seat. A seat of 0 backs nobody and serves as cover.
4. **Close.** The contract compares the four encrypted totals, checks the best one against the quorum and against any rival
   muster closing at the same moment, and makes only the winning seat number decryptable.
5. **Take the helm.** Once every rival of the same moment is closed, the winning nominee opens their seal and becomes
   captain. From then on the royalties are theirs.

The core of it, from [`Mutiny.closeMuster`](contracts/src/Mutiny.sol):

```solidity
ebool wins = FHE.ge(best, m.quorum);                       // reached the quorum?
...
euint8 outcome = FHE.select(wins, leader, FHE.asEuint8(0)); // 0, or the winning seat
FHE.makePubliclyDecryptable(outcome);                      // the only value ever revealed
```

### Why this needs FHE

The contract adds up weights nobody can see and compares totals nobody can see. Commit and reveal would expose every voter
at the reveal. A zero-knowledge proof of the total needs someone who has seen every vote. Here nobody has.

## What is private, and what is not

| Hidden | Public |
|---|---|
| Weight and seat of each ballot | Which address cast a ballot, and when |
| Support per seat, before and after | How many tokens each address sealed |
| How close a failed muster came | Total sealed supply, which caps the possible support, and any amount unsealed later |
| Who the nominees are, until one wins | Who opened a muster, when it closes, and the winning seat |

"Hidden" means that the contract never decrypts it. Public seal amounts still let a determined captain work out some bounds,
rival musters can narrow down a margin, and voters can choose to reveal their own ballots, so this does not stop bribery. The full threat model, including what our own review broke and how we fixed it, is in
[docs/PRIVACY.md](docs/PRIVACY.md).

## Live on BNB Chain testnet

Sources are verified on Sourcify.

| Contract | Address | | Role |
|---|---|---|---|
| Mutiny | [`0x0D0Fac146B46Cc179c2395C9156dC22D4cc84532`](https://testnet.bscscan.com/address/0x0D0Fac146B46Cc179c2395C9156dC22D4cc84532) | [source](https://repo.sourcify.dev/97/0x0D0Fac146B46Cc179c2395C9156dC22D4cc84532) | Encrypted musters |
| MutinyVault template | [`0xdC74aa5aD0B89cAC5777A20feaaBEB7F12CB2eE6`](https://testnet.bscscan.com/address/0xdC74aa5aD0B89cAC5777A20feaaBEB7F12CB2eE6) | [source](https://repo.sourcify.dev/97/0xdC74aa5aD0B89cAC5777A20feaaBEB7F12CB2eE6) | What a creator pastes into OpenFour |
| Sailmaker | [`0x94feE34b08E45EeC31f6628dC4880c16BB377C9a`](https://testnet.bscscan.com/address/0x94feE34b08E45EeC31f6628dC4880c16BB377C9a) | [source](https://repo.sourcify.dev/97/0x94feE34b08E45EeC31f6628dC4880c16BB377C9a) | Makes one sealed token per memecoin |
| SealedMeme (sGHOST) | [`0xcBaB24a2066455a3D87A4836e9b34486122De60C`](https://testnet.bscscan.com/address/0xcBaB24a2066455a3D87A4836e9b34486122De60C) | [source](https://repo.sourcify.dev/97/0xcBaB24a2066455a3D87A4836e9b34486122De60C) | ERC-7984 wrapper of the demo token |
| TestTap | [`0x26e829DD76B21923390D3a6a8eAc362B8Ac33f0f`](https://testnet.bscscan.com/address/0x26e829DD76B21923390D3a6a8eAc362B8Ac33f0f) | [source](https://repo.sourcify.dev/97/0x26e829DD76B21923390D3a6a8eAc362B8Ac33f0f) | Hands visitors test tokens |
| Demo vault | [`0x223d4FC51d13706b8E1E777963df95EeEB37f26a`](https://testnet.bscscan.com/address/0x223d4FC51d13706b8E1E777963df95EeEB37f26a) | | $GHOST's royalties, cloned from the template by OpenFour |
| $GHOST | [`0x60076F5de2E615Fe7DA6b10Be8344b4CF6685E6a`](https://testnet.bscscan.com/address/0x60076F5de2E615Fe7DA6b10Be8344b4CF6685E6a) | | Demo memecoin with a 3% trade royalty, launched on OpenFour |

A full mutiny with real FHE, run on 2026-12-25. The captain was the wallet that launched the token, and a different wallet
took over:

| Step | Transaction |
|---|---|
| Token launched with Mutiny as its royalty vault | [createToken](https://testnet.bscscan.com/tx/0x5a9bddf88c905405789280bdc1a9f5a4baf0f0d0dcc0f3662fb55a673ea01640) |
| Muster opened with four seals | [openMuster](https://testnet.bscscan.com/tx/0xec140ad5ee79b619ff83f3b620ab6610a9f542854d40a15b2912b11b8648075e) |
| Two ballots, one real and one empty | [first](https://testnet.bscscan.com/tx/0x98b00ee0e4b3f68843a40c8451b20539b516c8a4cd96d79e32529addfd8b357b), [second](https://testnet.bscscan.com/tx/0xb79dcedb356e7f996f92924f057a3269b8ecadd7dc09f7fbbf9b784003e9f3c1) |
| Closed and compared under encryption | [closeMuster](https://testnet.bscscan.com/tx/0x020e023d308727c445308cf389ec318437ad8bdde9071547aa10c19057ffe3c6) |
| Zama's signed result accepted: seat 2 | [settle](https://testnet.bscscan.com/tx/0x37a6f671577ee1b2889c2264c24d2eca0e2b83448c5c2d9582be5c82a2305f80) |
| The nominee becomes captain | [takeHelm](https://testnet.bscscan.com/tx/0xc7a59e77ccd6d790f60440fc5afaf97f7c76e40e39d1265d9e4b310102475330) |

The demo vault uses a 1% quorum and votes of about 10 minutes, so that one visitor can go through every step alone. A real
token should ask for much more.

**One thing to know about this deployment.** OpenFour's public testnet contracts only accept launches signed by the
platform. So `$GHOST` was launched through our own proxies of the same OpenFour implementation contracts, made with
OpenFour's published `fork-from-chain` script. The fork test runs the same flow against OpenFour's own testnet core. On
the OpenFour side it replaces only that signer; encryption and decryption are simulated by Zama's test library there.

## Tests

| Command | What it covers |
|---|---|
| `cd contracts && npm test` | 35 tests on Zama's local FHE stack: the full story, who can decrypt what, every attack our review fixed, and a fuzz test that compares results with a plain recount |
| `cd contracts && npm run test:fork` | A real OpenFour launch, trade, takeover and payout on a fork of BNB testnet |
| `cd web && npm test` | 28 tests: the rehearsal follows the contract's rules, and the log reader copes with weeks of history and a failing RPC |
| `cd web && KEY_FILE=... node scripts/live-e2e.mjs` | The full flow on public testnet with real FHE |

## Using it on a token

Today the template is on testnet only. Once there is one on BNB Chain: on the token creation page, choose **Unverified
Royalty**, which Four.meme marks as unaudited, and paste the template address. OpenFour reads `moduleEncodeSchema()` and
shows three fields:

| Field | Meaning | Limits |
|---|---|---|
| Captain | Who receives royalties at the start | |
| Quorum | Share of total supply one nominee needs | 1% to 50% |
| Muster length | How long votes last, roughly | 5 minutes to 30 days here. A mainnet template would start at 1 day |

Pick the quorum with care: whoever can lock that much across a close can take the royalties.

## Known limits

- Not audited, testnet only.
- A token must use this template from launch. It cannot be added later.
- A captain can withdraw royalties until someone sends the close transaction. The prize is the stream after it.
- Do not use it with tokens that pay rewards to holders by balance. Sealed tokens would lose them.
- We tested the contract side of OpenFour. We have not launched through the four.meme website.
- Encryption in the browser takes about 10 to 20 seconds.

## Before mainnet

- An outside audit of `Mutiny.sol` and `MutinyVault.sol`.
- A minimum vote length of a day or more, set once in the template.
- An opening deposit, paid to whoever settles, so that nuisance musters cost something.
- `ZamaMultiChainConfig` picks Zama's addresses by chain. We only ran it on BNB testnet.

## Next

1. Submit the template to OpenFour for review, and get an outside audit.
2. Let voters move sealed tokens to a second wallet from the website, which hides who can carry how much.
3. Launch one token with it on BNB Chain.

## What is ours and what is not

Built for the BNB Privacy Hackathon; all of `Mutiny.sol`, `SealedMeme.sol`, `MutinyVault.sol`, the tests and the website
are new. We build on:

- [OpenFour docs](https://github.com/four-meme-community/openfour-docs): `contracts/src/openfour/{taxvault,libraries,interfaces}`
  are copied from there and carry MIT license headers. `contracts/tools/openfour/fork-from-chain.cjs` is adapted from
  their published deploy guide.
- [Zama FHEVM](https://docs.zama.org) for the encrypted arithmetic and decryption, and `@zama-fhe/sdk` in the browser.
- [OpenZeppelin](https://github.com/OpenZeppelin/openzeppelin-confidential-contracts) for the ERC-7984 wrapper.

Built with help from an AI coding assistant. MIT license, see [LICENSE](LICENSE).
