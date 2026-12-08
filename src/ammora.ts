import {
  ALCClient,
  giwaSepoliaAutoRouteDeployment,
  planERC20Approvals,
  segmentedALCConfigRegistryV3Abi,
  type ALCConfigCatalogEntry,
} from '@ammora-protocol/sdk';
import {
  createPublicClient,
  createWalletClient,
  custom,
  defineChain,
  fallback,
  formatUnits,
  http,
  isAddress,
  parseUnits,
  zeroAddress,
  type Address,
  type EIP1193Provider,
  type Hex,
} from 'viem';

export const CHAIN_ID = 91342;
export const EXPLORER = 'https://sepolia-explorer.giwa.io';
const deployment = giwaSepoliaAutoRouteDeployment;
if (deployment.chain.id !== CHAIN_ID || deployment.contracts.launch.protocolVersion !== 4) {
  throw new Error('Unexpected Ammora GIWA deployment in SDK');
}
export const launch = deployment.contracts.launch;
export const wrappedNative = deployment.contracts.tokens.wrappedNative;

const rpcUrls = [
  import.meta.env.VITE_GIWA_RPC_URL as string | undefined,
  deployment.chain.rpcUrls[0],
  'https://sepolia-rpc-flashblocks.giwa.io',
].filter((x): x is string => Boolean(x));

export const giwaSepolia = defineChain({
  id: CHAIN_ID,
  name: 'GIWA Sepolia',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: rpcUrls } },
  blockExplorers: { default: { name: 'GIWA Sepolia Explorer', url: EXPLORER } },
  testnet: true,
});

export const publicClient = createPublicClient({
  chain: giwaSepolia,
  transport: fallback(rpcUrls.map((url) => http(url, { timeout: 20_000, retryCount: 1 }))),
});

// Config 6 in this registry is quarantined by Ammora docs: its policy can
// sell all base inventory and fail migration. Never offer it for a launch.
export const QUARANTINED_CONFIG_ID = 6n;
export const QUARANTINED_CONFIG_HASH =
  '0x6048908774397e0691bb0e19f72dabb790eb0d892d6081d3622b39e7f738e667';

export function configSafety(entry: ALCConfigCatalogEntry): string[] {
  const issues: string[] = [];
  if (!entry.enabled) issues.push('disabled');
  if (entry.configId === QUARANTINED_CONFIG_ID) issues.push('quarantined Config 6');
  if (entry.configHash.toLowerCase() === QUARANTINED_CONFIG_HASH) issues.push('quarantined hash');
  if (entry.config.migrationBaseThreshold !== 0n) issues.push('migrationBaseThreshold must be 0');
  if (entry.config.quoteToken.toLowerCase() !== wrappedNative.toLowerCase()) {
    issues.push('quote token is not GIWA WETH');
  }
  if (entry.config.migrationQuoteThreshold <= 0n) issues.push('no quote migration threshold');
  if (entry.config.totalSupply <= 0n) issues.push('empty supply');
  return issues;
}

export const catalogClient = new ALCClient(publicClient, zeroAddress, launch.configRegistry);

export async function loadConfigs(): Promise<ALCConfigCatalogEntry[]> {
  // Load one config at a time: a single malformed registry entry must not
  // prevent every valid config from being offered.
  const nextConfigId = await publicClient.readContract({
    address: launch.configRegistry,
    abi: segmentedALCConfigRegistryV3Abi,
    functionName: 'nextConfigId',
  });
  const ids = Array.from({ length: Number(nextConfigId - 1n) }, (_, i) => BigInt(i + 1));
  const settled = await Promise.allSettled(
    ids.map(async (configId) => ({ configId, ...(await catalogClient.getConfig(configId)) })),
  );
  return settled
    .filter((r): r is PromiseFulfilledResult<ALCConfigCatalogEntry> => r.status === 'fulfilled')
    .map((r) => r.value)
    .filter((entry) => entry.enabled);
}

export type Injected = EIP1193Provider & {
  on?: (event: string, handler: (...args: never[]) => void) => void;
  removeListener?: (event: string, handler: (...args: never[]) => void) => void;
};

export function injectedProvider(): Injected | undefined {
  return (window as unknown as { ethereum?: Injected }).ethereum;
}

export async function connectWallet(): Promise<{ account: Address; chainId: number }> {
  const provider = injectedProvider();
  if (!provider) throw new Error('No EVM wallet found. Open this page in MetaMask browser.');
  const accounts = (await provider.request({ method: 'eth_requestAccounts' })) as string[];
  if (!accounts[0] || !isAddress(accounts[0])) throw new Error('Wallet returned no account.');
  await ensureGiwa(provider);
  const chainHex = (await provider.request({ method: 'eth_chainId' })) as string;
  return { account: accounts[0], chainId: Number.parseInt(chainHex, 16) };
}

export async function ensureGiwa(provider: Injected): Promise<void> {
  const chainHex = `0x${CHAIN_ID.toString(16)}`;
  try {
    await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: chainHex }] });
  } catch (error) {
    const code = (error as { code?: number }).code;
    if (code !== 4902) throw error;
    await provider.request({
      method: 'wallet_addEthereumChain',
      params: [{
        chainId: chainHex,
        chainName: 'GIWA Sepolia',
        nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
        rpcUrls: [deployment.chain.rpcUrls[0]],
        blockExplorerUrls: [EXPLORER],
      }],
    });
  }
}

export function walletClient(account: Address) {
  const provider = injectedProvider();
  if (!provider) throw new Error('No EVM wallet found.');
  return createWalletClient({ account, chain: giwaSepolia, transport: custom(provider) });
}

export type Tx = { to: Address; data: Hex; value?: bigint };

export async function sendAndWait(account: Address, tx: Tx): Promise<Hex> {
  const provider = injectedProvider();
  if (!provider) throw new Error('No EVM wallet found.');
  await ensureGiwa(provider);
  // Simulate first so a doomed transaction is explained before the wallet opens.
  await publicClient.call({ account, to: tx.to, data: tx.data, value: tx.value ?? 0n });
  const hash = await walletClient(account).sendTransaction({
    account,
    chain: giwaSepolia,
    to: tx.to,
    data: tx.data,
    value: tx.value ?? 0n,
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 120_000 });
  if (receipt.status !== 'success') throw new Error(`Transaction reverted: ${hash}`);
  return hash;
}

export async function planLaunch(args: {
  entry: ALCConfigCatalogEntry;
  name: string;
  symbol: string;
  metadataURI: string;
  creatorMetadataURI: string;
}) {
  const issues = configSafety(args.entry);
  if (issues.length) throw new Error(`Unsafe config: ${issues.join(', ')}`);
  return catalogClient.planLaunchWithTokenConfigFromConfig({
    factory: launch.factory,
    name: args.name,
    symbol: args.symbol,
    metadataURI: args.metadataURI,
    creatorMetadataURI: args.creatorMetadataURI,
    configId: args.entry.configId,
    tokenDecimals: args.entry.config.tokenDecimals,
    poolCreationFee: args.entry.config.poolCreationFee,
  });
}

export function curveClient(curve: Address) {
  return new ALCClient(publicClient, curve, launch.configRegistry);
}

export async function approvalTxs(
  account: Address,
  requirements: readonly { token: Address; spender: Address; amount: bigint }[],
): Promise<Tx[]> {
  const plans = await planERC20Approvals(publicClient, account, requirements);
  return plans.flatMap((plan) => plan.transactions.map((tx) => ({ ...tx })));
}

export { formatUnits, parseUnits, isAddress };
export type { Address, ALCConfigCatalogEntry };
