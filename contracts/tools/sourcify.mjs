// Verifies a deployed contract on Sourcify from the compiler's own metadata:
//   node sourcify.mjs MutinyVault <address> <creation tx>
// `forge verify-contract` leaves the OpenZeppelin 4 files out of the input, because two remappings
// share one import prefix, so this lists the sources from the metadata instead.
import { readFile } from "node:fs/promises";

const [name, address, creationTransactionHash] = process.argv.slice(2);
const root = new URL("../", import.meta.url);
const { metadata } = JSON.parse(await readFile(new URL(`out/${name}.sol/${name}.json`, root), "utf8"));
const { compilationTarget, ...settings } = metadata.settings;
const sources = {};
for (const path of Object.keys(metadata.sources)) sources[path] = { content: await readFile(new URL(path, root), "utf8") };
const api = "https://sourcify.dev/server/v2/verify";
const job = await (await fetch(`${api}/97/${address}`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    stdJsonInput: { language: "Solidity", sources, settings: { ...settings, outputSelection: { "*": { "*": ["*"] } } } },
    compilerVersion: metadata.compiler.version,
    contractIdentifier: Object.entries(compilationTarget)[0].join(":"),
    creationTransactionHash,
  }),
})).json();
if (!job.verificationId) throw new Error(JSON.stringify(job));
for (;;) {
  await new Promise((r) => setTimeout(r, 3000));
  const state = await (await fetch(`${api}/${job.verificationId}`)).json();
  if (!state.isJobCompleted) continue;
  console.log(state.contract.match ?? state.error.message.slice(0, 400), `https://repo.sourcify.dev/97/${address}`);
  break;
}
