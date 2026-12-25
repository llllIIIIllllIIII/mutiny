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
| Outcome (0, or the winning seat) | after the close | after the close | after the close | yes, one number |
| How close a failed muster came | no | no | no | never |
| Tokens each address sealed | yes | yes | yes | public |
| Sealed balance after the first transfer or ballot | own only | no | no | only by its holder |

The access rules are in one file, [`Mutiny.sol`](../contracts/src/Mutiny.sol). Search for `FHE.allow` and
`makePubliclyDecryptable`: the only account ever granted access is the voter, on their own locked weight, and the only
value ever made public is `outcome`.

## What still leaks

1. **Ballots are visible as events.** The captain sees that address X cast a ballot. They cannot tell a ballot with 5% of
   supply from an empty one: both do the same FHE work and the same storage writes
   (`test_emptyBallotCostsTheSameWorkAsARealOne`). Empty ballots are free apart from gas, so anyone can add cover.
2. **Sealing is public.** Wrapping a token shows the address and the amount. The total sealed supply is a hard ceiling on
   support, so a captain who sees 3% sealed against a 10% quorum knows they are safe. The app shows this number in the
   captain's column instead of hiding it. What helps: seal early, seal for other reasons, and move sealed tokens to a
   fresh address before voting, because that transfer has a hidden amount.
3. **Timing.** Sealing 40M tokens and casting a ballot a minute later invites a guess.
4. **A win confirms at least the quorum.** The margin stays hidden, but "at least 10% of supply" is now known.
5. **A lone voter learns about the others.** If you hold 9% against a 10% quorum and your seat wins, you know others brought
   at least 1%. You learn this once per muster, and it costs you your whole weight for its full length.
6. **Network metadata.** Your RPC and Zama's relayer see your IP address. Use your own RPC or a mixnet if that matters.

## What this does not stop

- **Bribery.** A voter can publish their own ballot inputs, so a buyer can check a vote. This is not receipt-free voting.
- **Buying the quorum.** Anyone who locks more than the quorum for a whole muster wins. The creator picks the quorum (1% to
  50% of total supply) at launch, and that number is the price of a hostile takeover. Flash loans do not work, because
  weight stays locked until the close.
- **A captain who draws early.** Royalties already drawn are gone. A mutiny moves what is in the hold and everything after.
- **Tokens that did not opt in.** The creator has to pick this template at launch. Mutiny cannot take over a token that
  was launched without it.

## Who you trust

- **Zama Protocol.** The coprocessor computes honestly, and fewer than the threshold of KMS nodes collude. If enough nodes
  colluded, they could decrypt tallies and ballots. They could not move funds.
- **OpenFour's `ForwardVault`** to forward 94% of royalties, as its published source does.
- **No operator.** The contracts have no owner, admin key, pause or upgrade. Closing, settling and forfeiting are open to
  anyone. Taking your weight back needs only the clock, so it works even if nobody ever closes the muster.

## Misuse to expect

- A well-funded group could use a low quorum to grab a healthy token's royalties. Pick a quorum you can live with.
- Someone could open musters to scare a captain. An open muster proves nothing, and the app says so.
- A crew could promise one nominee and seal another. Check the seal against the address and salt before you vote:
  `sealFor(vault, nominee, salt)` is a public view.
