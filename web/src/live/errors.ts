import { BaseError, ContractFunctionRevertedError, UserRejectedRequestError } from "viem";

const PHASES = ["unknown", "open", "being counted", "all quiet", "carried", "done"];

const SENTENCES: Record<string, string> = {
  NotAMutinyVault: "That vault does not answer to this Mutiny contract.",
  NoSuchMuster: "There is no such muster.",
  MusterNotOpen: "This muster is closed to new ballots.",
  MusterStillOpen: "The muster is still open. Wait for the clock.",
  BadOutcome: "The decrypted outcome is not a valid seat.",
  WrongSeal: "That salt and this account do not open the winning seal. Use the nominee's wallet and saved salt.",
  HelmExpired: "The three days to take the helm have passed. Release the hold instead.",
  HelmStillClaimable: "It is too early to release the hold: the count or the winner still has time.",
  StaleMuster: "A heavier or later muster already took the helm, so this one no longer counts.",
  RivalNotClosed: "Another muster closed at the same moment and has not been counted. Close it first.",
  NothingLocked: "You have nothing locked in this muster.",
  MusterTooLong: "That vault asks for musters longer than 30 days.",
  AlreadyServed: "This wallet already had its helping of test tokens.",
  QuorumTooSmall: "The quorum rounds down to zero, so no muster can be opened.",
  NotCaptain: "Only the captain can draw the hold.",
  HoldLocked: "The hold is locked while a count is running.",
  ZeroAddress: "An address is missing.",
  NativeSendFailed: "The captain's address refused the payment.",
  ERC20InsufficientBalance: "You do not hold that many unsealed tokens.",
  ERC20InsufficientAllowance: "The sealed token is not approved to take your tokens yet. Try sealing again.",
  ERC7984UnauthorizedSpender: "Mutiny is not approved to move your sealed tokens yet. Try again.",
  InvalidUnwrapRequest: "This unsealing is already finished.",
  ERC7984ZeroBalance: "You have no sealed tokens yet. Seal some first.",
};

/** Turn whatever a wallet, node or contract threw into one plain sentence. */
export function readable(error: unknown): Error {
  if (!(error instanceof BaseError)) {
    const e = error as { code?: number; message?: string };
    if (e?.code === 4001) return new Error("You declined the request in your wallet.");
    return error instanceof Error ? error : new Error(e?.message ?? String(error));
  }
  if (error.walk((e) => e instanceof UserRejectedRequestError)) {
    return new Error("You declined the request in your wallet.", { cause: error });
  }
  const reverted = error.walk((e) => e instanceof ContractFunctionRevertedError);
  if (reverted instanceof ContractFunctionRevertedError) {
    const name = reverted.data?.errorName;
    if (name === "WrongPhase") {
      const phase = PHASES[Number(reverted.data?.args?.[0])] ?? "in another state";
      return new Error(`This muster has already moved on: it is ${phase}.`, { cause: error });
    }
    if (name && SENTENCES[name]) return new Error(SENTENCES[name], { cause: error });
    return new Error(`The contract refused: ${name ?? reverted.reason ?? reverted.signature ?? "no reason given"}.`, { cause: error });
  }
  if (/insufficient funds/i.test(error.message)) {
    return new Error("Not enough testnet BNB to pay for gas.", { cause: error });
  }
  return new Error(error.shortMessage, { cause: error });
}
