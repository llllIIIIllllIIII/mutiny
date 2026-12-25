// Deploys Sailmaker, Mutiny and the MutinyVault template. Safe to run again: whatever already has
// code is kept.
//
//   DEPLOYER_KEY_FILE=... node deploy.mjs --rpc <url>
//
// Optional: MIN_MUSTER (seconds, default 180), TEMPLATE_AUTHOR (receives ~6% of royalties,
// default the deployer).
import { getAddress } from "viem";
import { artifact, connect, envInt } from "./lib.mjs";

const ctx = await connect();
const { record, wallet, account, save } = ctx;
const minMuster = envInt("MIN_MUSTER", 180);
const author = getAddress(process.env.TEMPLATE_AUTHOR ?? account.address);

async function ensure(key, path, args) {
  if (await ctx.hasCode(record[key])) {
    console.log(`  ${key}: already at ${record[key]}`);
    return false;
  }
  const hash = await wallet.deployContract({ ...(await artifact(path)), args });
  const receipt = await ctx.mined(key, hash);
  record[key] = getAddress(receipt.contractAddress);
  record.txs = { ...record.txs, [key]: hash };
  // The app scans logs from here, so keep the block of the earliest contract still in use.
  if (key === "sailmaker") record.block = Number(receipt.blockNumber);
  console.log(`  ${key}: ${record[key]}`);
  await save();
  return true;
}

// A contract wired to a replaced dependency would be silently wrong, so redeploy what depends on it.
if (await ensure("sailmaker", "SealedMeme.sol/Sailmaker.json", [])) delete record.mutiny;
if (await ensure("mutiny", "Mutiny.sol/Mutiny.json", [record.sailmaker])) delete record.template;
if (await ensure("template", "MutinyVault.sol/MutinyVault.json", [record.mutiny, minMuster, author])) {
  record.templateArgs = { minMuster, author };
  // A new template means the token and vault made from the old one are no longer this deployment.
  for (const key of ["token", "vault", "forwardVault", "tap"]) delete record[key];
}
record.vault ??= null;
record.token ??= null;
await save();
await ctx.summary();
