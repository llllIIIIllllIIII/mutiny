# Mutiny

**Take the royalties away from a memecoin creator who left. They can see that a vote is open. They cannot see whether it is
winning.**

When a creator walks away, every trade still pays them. Holders who want to take over have to organise in a public chat,
where the creator can read along, sell into it, or come back just long enough to stall.

Mutiny is a royalty template for [OpenFour](https://github.com/four-meme-community/openfour-docs), Four.meme's launch
engine. A creator adds it at launch. Holders can then vote for a new captain with encrypted ballots. When voting closes,
the contract decrypts one number: 0 means nothing happened, 1 to 4 is the seat that won. Vote totals are never decrypted,
not even after a win.

**Website:** https://lllliiiilllliiii.github.io/mutiny/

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

A token whose creator left has no one working on it, so trading fades, and with it the fees that Four.meme and BNB
Chain earn. Community takeovers already happen, but the new team starts without the royalties. With this template:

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
| Mutiny | [`0x4FCdD653a1045C77186F2252db7f7f977c13dcdE`](https://testnet.bscscan.com/address/0x4FCdD653a1045C77186F2252db7f7f977c13dcdE) | [source](https://repo.sourcify.dev/97/0x4FCdD653a1045C77186F2252db7f7f977c13dcdE) | Encrypted musters |
| MutinyVault template | [`0x6389bD560445f21Dd697c3E4A033448DA7681Eb7`](https://testnet.bscscan.com/address/0x6389bD560445f21Dd697c3E4A033448DA7681Eb7) | [source](https://repo.sourcify.dev/97/0x6389bD560445f21Dd697c3E4A033448DA7681Eb7) | What a creator pastes into OpenFour |
| Sailmaker | [`0x94feE34b08E45EeC31f6628dC4880c16BB377C9a`](https://testnet.bscscan.com/address/0x94feE34b08E45EeC31f6628dC4880c16BB377C9a) | [source](https://repo.sourcify.dev/97/0x94feE34b08E45EeC31f6628dC4880c16BB377C9a) | Makes one sealed token per memecoin |
| SealedMeme (sGHOST) | [`0xa769D54e88859f2fd61988Ff4C64E29c8c8Ac128`](https://testnet.bscscan.com/address/0xa769D54e88859f2fd61988Ff4C64E29c8c8Ac128) | [source](https://repo.sourcify.dev/97/0xa769D54e88859f2fd61988Ff4C64E29c8c8Ac128) | ERC-7984 wrapper of the demo token |
| TestTap | [`0xF950F2a944e25e057f14B1853eC0d02E96E7Db14`](https://testnet.bscscan.com/address/0xF950F2a944e25e057f14B1853eC0d02E96E7Db14) | [source](https://repo.sourcify.dev/97/0xF950F2a944e25e057f14B1853eC0d02E96E7Db14) | Hands visitors test tokens |
| Demo vault | [`0x498c4DFEc9EE0214294F526cC5f2431275Ad7041`](https://testnet.bscscan.com/address/0x498c4DFEc9EE0214294F526cC5f2431275Ad7041) | | $GHOST's royalties, cloned from the template by OpenFour |
| $GHOST | [`0x6cA6108dDcA3fC6E0535aE3Eee329d01c145ee92`](https://testnet.bscscan.com/address/0x6cA6108dDcA3fC6E0535aE3Eee329d01c145ee92) | | Demo memecoin with a 3% trade royalty, launched on OpenFour |

A full mutiny with real FHE, run on 2026-12-25 with five wallets of ours. The captain was the wallet that launched the
token, and the wallet that took over never voted:

| Step | Wallet | Transaction |
|---|---|---|
| Token launched with Mutiny as its royalty vault | `0xf0Bb…` | [createToken](https://testnet.bscscan.com/tx/0xf4cc690abdad2da9563e4510114d3441654d091c6192f935752759b4fab57a6c) |
| Muster opened with four hidden nominees | `0x4Cc6…` | [openMuster](https://testnet.bscscan.com/tx/0x35f2f435f9e2394565c13053b85ade66510ec65db069cc456841345b5c816f68) |
| Ballot, 60M on seat 2 | `0x60D0…` | [castBallot](https://testnet.bscscan.com/tx/0xc8cbbca7e99daf9b0844e0d5de9e466c4fb7461c75ce66ed01e72294738cf8bb) |
| Ballot, 60M on seat 2 | `0x4F95…` | [castBallot](https://testnet.bscscan.com/tx/0x881c78f395cb871de4fab71b13d5baa04651985b3e51f76de7d2e1cafefd7578) |
| Ballot, **empty** | `0x4Cc6…` | [castBallot](https://testnet.bscscan.com/tx/0x9cc74b0d7299e1751402046584924ac40275e4d64613ed7b65200cc7999161d0) |
| Closed and compared under encryption | `0x60D0…` | [closeMuster](https://testnet.bscscan.com/tx/0x84518e02a67f32f5117e4448cede43afb7b6cf48f737b2f2cc5c3139fecaf8e1) |
| Zama's signed result accepted: seat 2 | `0x60D0…` | [settle](https://testnet.bscscan.com/tx/0x9528ea5c80e11031146706d62d0aff1a7ffe643de5b5769348a302546b5528a4) |
| The nominee shows up and becomes captain | `0x3223…` | [takeHelm](https://testnet.bscscan.com/tx/0xcb34d30fb7a1777daf6883527a382231b2df9ba4a43454b656f5b82214d5f4df) |

We are telling you which ballot was empty. The chain does not. Each voter had sealed 120M, so the public amounts allow any
split. The last real ballot used 1,099,858 gas and the empty one 1,099,834. The 24 gas between them is two zero bytes in the
random ciphertext. (The first ballot of any muster costs more because it fills empty storage.)

The vote in the video is the next one on the same vault: four ballots, one of them empty, and
[seat 2 again](https://testnet.bscscan.com/tx/0x6ba868e95395e7b29bb3ad16724effdae8de8527bdca25e1518998f61ffce788).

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
