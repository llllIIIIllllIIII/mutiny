// Copies the deployed addresses into the file the UI reads: node scripts/live-deployment.mjs [97.json]
import { readFile, writeFile } from "node:fs/promises";

const from = process.argv[2] ?? new URL("../../contracts/deployments/97.json", import.meta.url);
const d = JSON.parse(await readFile(from, "utf8"));
if (d.chainId !== 97) throw new Error(`Refusing chain ${d.chainId}: only BSC testnet (97).`);
const keys = ["chainId", "sailmaker", "mutiny", "template", "vault", "token", "tap", "block"];
const missing = keys.filter((k) => d[k] === undefined || d[k] === null);
if (missing.length) throw new Error(`Missing in the deployment file: ${missing.join(", ")}`);
const out = Object.fromEntries(keys.map((k) => [k, d[k]]));
await writeFile(new URL("../src/deployment.json", import.meta.url), `${JSON.stringify(out, null, 2)}\n`);
console.log("web/src/deployment.json updated:", out);
