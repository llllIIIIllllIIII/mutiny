import type { RelayerConfig, ZamaSDK } from "@zama-fhe/sdk";
import type { EIP1193Provider, PublicClient, WalletClient } from "viem";

export type { RelayerConfig };

export interface FheClients {
  publicClient: PublicClient;
  walletClient: WalletClient;
  ethereum: EIP1193Provider;
  rpcUrl: string;
  /** Defaults to the browser transport. Node scripts pass the node() one. */
  relayer?: () => Promise<RelayerConfig>;
}

/** Everything FHE is imported here, on first use, so that reading the page costs none of it. */
export async function loadSdk(c: FheClients): Promise<ZamaSDK> {
  const [core, viem, chains, relayer] = await Promise.all([
    import("@zama-fhe/sdk"),
    import("@zama-fhe/sdk/viem"),
    import("@zama-fhe/sdk/chains"),
    c.relayer ? c.relayer() : import("@zama-fhe/sdk/web").then((m) => m.web()),
  ]);
  const chain = { ...chains.bscTestnet, network: c.rpcUrl };
  return new core.ZamaSDK(
    viem.createConfig({
      chains: [chain],
      publicClient: c.publicClient,
      walletClient: c.walletClient,
      // Permits persist in the browser so a holder signs once, not on every visit.
      storage: typeof indexedDB === "undefined" ? core.memoryStorage : core.indexedDBStorage,
      relayers: { [chain.id]: relayer },
    }),
  );
}
