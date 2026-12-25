# Privacy and threat model

What Mutiny hides, what it does not, and who you have to trust. If the code and this page disagree, that is a bug.

## Who can see what

| Fact | The holder | The captain | Anyone with an explorer | Ever decrypted? |
|---|---|---|---|---|
| A muster is open, and when it closes | yes | yes | yes | public |
| Which address cast a ballot, and when | yes | yes | yes | public |
| Whether that ballot carried any weight | own only | no | no | only by its voter |
| Weight behind a ballot | own only | no | no | only by its voter |
| Seat a ballot backs | own, client side | no | no | never. The contract does not store it |
| Running support per seat | no | no | no | **never, not even after a win** |
| Who the nominees are | if told off chain | no | no | the winner shows themselves when they take the helm |
| How many nominees there are | if told off chain | no | no | never. Unused seats hold random seals |
| Heaviest weight among rival musters | no | no | no | never |
| Outcome (0, or the winning seat) | after the close | after the close | after the close | yes, one number |
| How close a failed muster came | no | no | no | never |
| Tokens each address sealed | yes | yes | yes | public |
| Sealed balance after the first transfer or ballot | own only | no | no | only by its holder |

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
   What helps is moving sealed tokens to another address before voting. That transfer has a hidden amount, so the ceilings
   stop lining up with the voters.
4. **Timing.** Sealing 40M tokens and casting a ballot a minute later invites a guess.
5. **A win confirms at least the quorum.** The margin stays hidden, but "at least the quorum" is now known.
6. **A lone voter learns about the others.** If you hold 9% against a 10% quorum and your seat wins, you know others brought
   at least 1%. You learn this once per muster, and it costs you your whole weight for its full length.
7. **Network metadata.** Your RPC and Zama's relayer see your IP address. Use your own RPC or a mixnet if that matters.

## What this does not stop

- **Bribery.** A voter can publish their own ballot, and a voting contract can even make it decryptable on chain, so a buyer
  can check a vote. This is not receipt-free voting.
- **Buying the quorum.** Anyone who locks at least the quorum until the close wins, unless a rival muster closing at the same
  moment is heavier. That includes a captain who was just thrown out: with enough tokens they can win a later muster back. The creator picks the quorum (1% to
  50% of total supply) at launch, and that number is the price of a hostile takeover. Flash loans do not work, because
  weight stays locked until the close.
- **A captain who draws early.** The close time is public, and a captain can empty the hold right up to it. The prize of a
  mutiny is the royalty stream from then on, not what is in the hold today.
- **Nuisance musters.** Anyone, even without tokens, can keep opening musters that will fail. Each one pauses the
  captain's withdrawals from the close until anyone posts the decryption proof. The pause is skipped
  while fewer tokens are sealed than the quorum needs.
- **Holder rewards.** Some tokens pay rewards to holders by balance. Sealed tokens would earn those for the wrapper, which
  cannot pass them on. Use this template on tokens without a holder reward.
- **Tokens that did not opt in.** The creator has to pick this template at launch. Mutiny cannot take over a token that
  was launched without it.

## Who you trust

- **Zama Protocol.** The coprocessor computes honestly, and fewer than the threshold of KMS nodes collude. If enough nodes
  colluded, they could decrypt tallies and ballots, and they could sign a false outcome, which would hand over the royalty
  stream.
- **OpenFour's `ForwardVault`** to forward 94% of royalties, as its published source does.
- **No operator.** The contracts have no owner, admin key, pause or upgrade. Closing, settling and forfeiting are open to
  anyone. Taking your weight back waits for the clock and nothing else in our contracts, so it works even if nobody ever
  closes the muster. It does need Zama's host contracts to be running, and turning sealed tokens back into plain ones needs
  a decryption.
- **If no decryption proof ever comes,** anyone can release the captain's hold after 7 days.

## Misuse to expect

- A well-funded group could use a low quorum to grab a healthy token's royalties. Pick a quorum you can live with.
- Someone could open musters to scare a captain. An open muster proves nothing, and the app says so.
- A crew could promise one nominee and seal another. Check the seal against the address and salt before you vote:
  `sealFor(vault, nominee, salt)` is a public view.

## What review changed

Before deploying we attacked our own contracts with a second set of tests. These came out of it:

| Attack | Fix | Test |
|---|---|---|
| A captain answers a big mutiny with a small one of their own and takes the helm first | Musters that close together are ranked by encrypted weight | `test_captainCannotVoidABiggerMutinyWithASmallOne` |
| A captain piles weight on an unused seat, so "nobody" wins | Fill all four seats with seals for the same nominee | `test_fourSealsForOneNominee_beatASpoiler` |
| No decryption proof arrives and the hold stays locked | Release after 7 days | `test_missingDecryptionProofCannotLockTheHoldForever` |
| A fake vault locks voters' tokens for 136 years | Musters are capped | `test_vaultCannotLockVotersForYears` |
| Junk musters pause the captain | No pause when a quorum was out of reach. Still possible once enough tokens are sealed | `test_musterThatCouldNeverWinDoesNotPauseTheCaptain` |

This was our own review, not an audit.
