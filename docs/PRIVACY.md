# Privacy and threat model

What Mutiny hides, what it does not, and who you have to trust. If the code and this page disagree, that is a bug.

## Who can see what

| Fact | The holder | The captain | Anyone with an explorer | Ever decrypted? |
|---|---|---|---|---|
| A muster is open, who opened it, and when it closes | yes | yes | yes | public |
| Which address cast a ballot, and when | yes | yes | yes | public |
| Whether that ballot carried any weight | own only | no | no | only by its voter |
| Weight behind a ballot | own only | no | no | only by its voter |
| Seat a ballot backs | own, client side | no | no | never. The contract does not store it |
| Running support per seat | no | no | no | **never, not even after a win** |
| Who the nominees are | if told off chain | no | no | the winner shows themselves when they take the helm |
| How many nominees there are | if told off chain | no | no | never. Unused seats hold extra seals for the same nominees |
| Heaviest weight among rival musters | no | no | no | never |
| Outcome (0, or the winning seat) | after the close | after the close | after the close | yes, one number |
| How close a failed muster came | no | no | no | never decrypted. Rival musters can narrow it down once it is above the quorum |
| Tokens each address sealed | yes | yes | yes | public |
| Sealed balance after the first transfer or ballot | own only | no | no | only by its holder, until they unseal: that amount is public |

The access rules are in one file, [`Mutiny.sol`](../contracts/src/Mutiny.sol). Search for `FHE.allow` and
`makePubliclyDecryptable`: the only account ever granted access is the voter, on their own locked weight, and the only
value ever made public is `outcome`. "Never decrypted" is a statement about the contract. Some facts can still be worked out
from public data, and the next section says which.

## What still leaks

1. **Ballots are visible as events.** The captain sees that address X cast a ballot. If X has held sealed tokens, they
   cannot tell a ballot with 5% of supply from an empty one: both do the same FHE work and the same storage writes
   (`test_emptyBallotCostsTheSameWorkAsARealOne`).
2. **An empty ballot from a brand new wallet fools nobody.** A wallet that never held sealed tokens has a balance everyone
   knows is zero, so its ballot must be empty. One hidden transfer to it, even of zero, fixes that
   (`test_coverOnlyWorksFromAWalletThatWasSentSealedTokens`).
3. **Sealing is public, so every wallet has a ceiling.** Wrapping a token shows the address and the amount. A captain can add
   up the ceilings of the wallets that voted, and knows they are safe while that sum is under the quorum. After a win the
   same sums can prove that some wallets backed the winner. Example: ballots from wallets that sealed 60M, 50M and 30M, a
   100M quorum and a win for seat 2 prove that the first wallet backed seat 2 with at least 20M.
   Two things help. Seal more than you vote with, so that no single wallet was needed to reach the quorum. Or move sealed
   tokens to another address before voting. That transfer has a hidden amount, so the ceilings stop lining up with the
   voters. The website does not offer the transfer yet; it takes a direct call to `confidentialTransfer`.
4. **Timing.** Sealing 40M tokens and casting a ballot a minute later invites a guess.
5. **A win confirms at least the quorum, and rivals can narrow down the margin.** The contract never decrypts it. But anyone
   who locks a known weight of at least the quorum in their own muster, closing at the same moment, learns from the
   outcomes whether they were heavier. Several such musters give a range.
6. **A lone voter learns about the others.** If you hold 9% against a 10% quorum and your seat wins, you know others brought
   at least 1%. It costs you your weight only until the close, which can be seconds if you vote last.
7. **Opening a muster is public.** The opener's address is in the event, and people will guess that the opener is a nominee.
   Open from a wallet with no ties to you, or ask someone else to open.
8. **Unsealing publishes the amount.** If you unseal everything while a muster is open, people can tell whether your ballot
   carried weight. Wait until after the close.
9. **People talk.** Voters have to be told, privately, which seat is whose. Anyone who was told can tell the captain. The
   captain still cannot learn weights, choices or totals from that.
10. **Network metadata.** Your RPC and Zama's relayer see your IP address. Use your own RPC or a mixnet if that matters.

## What this does not stop

- **Bribery.** A voter can publish their own ballot, and a voting contract can even make it decryptable on chain, so a buyer
  can check a vote. This is not receipt-free voting.
- **Buying the quorum.** Anyone who locks at least the quorum at the close wins, unless a rival muster closing at the same
  moment is heavier, or equally heavy and closed first. That includes a captain who was just thrown out: with enough tokens
  they can win a later muster back. The creator picks the quorum (1% to 50% of total supply) at launch. Flash loans do not
  work, because the weight has to stay locked across the close. A loan of a few seconds does, so the real price of a
  takeover can be well below the price of the quorum.
- **A last-minute muster.** A rival has to be opened at least half a muster length before the close. Someone who opens at
  the last possible moment may face no rival at that close. Open a muster for every close you care about: it is cheap and
  needs no tokens.
- **A captain who draws early.** A captain can empty the hold until someone sends the close transaction, which can be later
  than the close time. The prize of a mutiny is the royalty stream from then on, not what is in the hold today.
- **Nuisance musters.** Anyone, even without tokens, can keep opening musters that will fail. Once enough tokens are sealed
  for a quorum, each one pauses the captain's withdrawals from the moment it is closed until anyone posts the decryption
  proof, and a winner has to wait until every rival of the same moment has been closed. Closing costs about a third of the
  gas it takes to open one and vote in it.
- **Holder rewards.** Some tokens pay rewards to holders by balance. Sealed tokens would earn those for the wrapper, which
  cannot pass them on. Use this template on tokens without a holder reward.
- **Tokens that did not opt in.** The creator has to pick this template at launch. Mutiny cannot take over a token that
  was launched without it.

## Who you trust

- **Zama Protocol.** The coprocessor computes honestly, and fewer than the threshold of KMS nodes collude. If enough nodes
  colluded, they could decrypt tallies and ballots, and they could sign a false outcome, which would hand over the royalty
  stream.
- **OpenFour's `ForwardVault`** to forward 94% of royalties, as its published source does. It is an upgradeable proxy that
  OpenFour controls, so OpenFour could change where royalties go. Zama's on-chain contracts are upgradeable too.
- **No operator of ours.** `Mutiny`, `SealedMeme` and `Sailmaker` have no owner, admin key, pause or upgrade. The vault has
  an owner field inherited from OpenFour's base contract, set to the launcher, but no function gives it any power. Closing,
  settling and forfeiting are open to anyone. Taking your weight back waits for the clock and nothing else in our contracts, so it works even if nobody ever
  closes the muster. It does need Zama's host contracts to be running, and turning sealed tokens back into plain ones needs
  a decryption.
- **If no decryption proof ever comes,** anyone can release the captain's hold after 7 days.

## Misuse to expect

- A well-funded group could use a low quorum to grab a healthy token's royalties. Pick a quorum you can live with.
- Someone could open musters to scare a captain. An open muster proves nothing, and the app says so.
- A crew could promise one nominee and seal another. Check the seal against the address and salt before you vote:
  `sealFor(vault, nominee, salt)` is a public view.

## What review changed

We attacked our own contracts twice with separate sets of tests, the second time after a first testnet deployment, and
redeployed. These came out of it:

| Attack | Fix | Test |
|---|---|---|
| A captain answers a big mutiny with a small one of their own and takes the helm first | Musters that close together are ranked by encrypted weight | `test_captainCannotVoidABiggerMutinyWithASmallOne` |
| A lighter rival winner is closed first, takes the helm and empties the hold before the heavier muster is closed | The helm waits until every rival of the same moment is closed | `test_lighterWinnerCannotEmptyTheHoldBeforeTheHeavierIsClosed` |
| A win that nobody closed is kept for a year and used by someone who sold their tokens | A muster has to be closed within 7 days | `test_oldWinCannotBeUsedAWeekLater` |
| A captain piles weight on an unused seat, so "nobody" wins | Fill all four seats with seals for the same nominee | `test_fourSealsForOneNominee_beatASpoiler` |
| No decryption proof arrives and the hold stays locked | Release after 7 days | `test_missingDecryptionProofCannotLockTheHoldForever` |
| A fake vault locks voters' tokens for 136 years | Musters are capped | `test_vaultCannotLockVotersForYears` |
| Junk musters pause the captain | No pause when a quorum was out of reach. Still possible once enough tokens are sealed | `test_musterThatCouldNeverWinDoesNotPauseTheCaptain` |

This was our own review, not an audit.
