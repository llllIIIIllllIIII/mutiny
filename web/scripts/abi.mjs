// Regenerates src/live/abi.ts from the compiled contracts: node scripts/abi.mjs (after forge build).
import { readFile, writeFile } from "node:fs/promises";

const file = new URL("../src/live/abi.ts", import.meta.url);
const contracts = {
  mutinyAbi: "Mutiny.sol/Mutiny.json",
  vaultAbi: "MutinyVault.sol/MutinyVault.json",
  sealedMemeAbi: "SealedMeme.sol/SealedMeme.json",
  sailmakerAbi: "SealedMeme.sol/Sailmaker.json",
  tapAbi: "TestTap.sol/TestTap.json",
};
let old = await readFile(file, "utf8");
for (const [name, path] of Object.entries(contracts)) {
  const { abi } = JSON.parse(await readFile(new URL(`../../contracts/out/${path}`, import.meta.url), "utf8"));
  const line = `export const ${name} = ${JSON.stringify(abi)} as const;`;
  const at = new RegExp(`^export const ${name} = .*$`, "m");
  old = at.test(old) ? old.replace(at, () => line) : `${old.trimEnd()}\n${line}\n`;
}
await writeFile(file, old);
