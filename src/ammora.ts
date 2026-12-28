import {
  AmmoraV4LaunchCurveClient,
  assertAmmoraV4Config,
  buildRegisterConfigAndCreateAmmoraV4Launch,
  getAmmoraV4ConfigAtBlock,
  giwaSepoliaAutoRouteDeployment,
  parseAmmoraV4ConfigCreatedReceipt,
  parseAmmoraV4LaunchCreatedReceipt,
  planERC20Approvals,
  type AmmoraV4Config,
  type AmmoraV4ConfigSnapshot,
} from '@ammora-protocol/sdk';
import {
  createPublicClient,
  createWalletClient,
  custom,
  defineChain,
  erc20Abi,
  fallback,
  formatUnits,
  http,
  isAddress,
  parseUnits,
  zeroAddress,
  type Address,
  type EIP1193Provider,
  type Hex,
  type TransactionReceipt,
} from 'viem';

export const CHAIN_ID = 91342;
export const OWNER_FEE_BPS = 150; // 1.5% launchpad owner fee (Builder Program preset)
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

// V4 flow (SDK 0.4.4 / Ammora launchpad guide): the deployed registry is
// protocol V4, so configs must be read with getAmmoraV4ConfigAtBlock — the
// legacy ALCClient (segmented V3 ABI) cannot decode them. The launchpad
// creates its OWN reusable Config derived from a qualified on-chain template
// (recipient-only change, economics inherited unchanged), then issues the
// token. Config registration + token/ALC creation happen atomically in one
// wallet transaction via buildRegisterConfigAndCreateAmmoraV4Launch.
//
// Template #10 is the concentrated-graduation test config named in the
// Ammora docs: enabled, WETH quote, migrationBaseThreshold = 0. Its hash is
// pinned below and checked fail-closed before every launch. Config #6 is
// quarantined by Ammora (can sell all base inventory and fail migration)
// and must never be used, even if re-enabled.
export const TEMPLATE_CONFIG_ID = 10n;
export const TEMPLATE_CONFIG_HASH =
  '0xec0f91c5bf2943454abdc139170e5ea204a38fc1e102541a6a27224ec881a293';
export const QUARANTINED_CONFIG_ID = 6n;
export const QUARANTINED_CONFIG_HASH =
  '0x6048908774397e0691bb0e19f72dabb790eb0d892d6081d3622b39e7f738e667';

export function templateSafety(snapshot: AmmoraV4ConfigSnapshot): string[] {
  const issues: string[] = [];
  if (snapshot.configId === QUARANTINED_CONFIG_ID) issues.push('quarantined Config 6');
  if (snapshot.configHash.toLowerCase() === QUARANTINED_CONFIG_HASH) {
    issues.push('quarantined hash');
  }
  if (snapshot.configId !== TEMPLATE_CONFIG_ID) issues.push('not the pinned template config');
  if (snapshot.configHash.toLowerCase() !== TEMPLATE_CONFIG_HASH) {
    issues.push('template hash changed');
  }
  if (!snapshot.enabled) issues.push('template disabled');
  if (snapshot.config.migrationBaseThreshold !== 0n) {
    issues.push('migrationBaseThreshold must be 0');
  }
  if (snapshot.config.quoteToken.toLowerCase() !== wrappedNative.toLowerCase()) {
    issues.push('quote token is not GIWA WETH');
  }
  if (snapshot.config.migrationQuoteThreshold <= 0n) issues.push('no quote migration threshold');
  if (snapshot.config.totalSupply <= 0n) issues.push('empty supply');
  if (snapshot.config.tokenDecimals < 6 || snapshot.config.tokenDecimals > 9) {
    issues.push('token decimals outside 6-9');
  }
  if (snapshot.config.migrationMode !== 0) issues.push('template is not concentrated graduation');
  if (snapshot.segments.length === 0) issues.push('template has no curve segments');
  return issues;
}

export async function loadTemplate(): Promise<AmmoraV4ConfigSnapshot> {
  const blockNumber = await publicClient.getBlockNumber();
  const snapshot = await getAmmoraV4ConfigAtBlock(
    publicClient,
    launch.configRegistry,
    TEMPLATE_CONFIG_ID,
    blockNumber,
  );
  const issues = templateSafety(snapshot);
  if (issues.length) throw new Error(`Unsafe template config: ${issues.join(', ')}`);
  return snapshot;
}

/**
 * Derive the launchpad's own Config from the template: economics, curve
 * segments and graduation are inherited; cliff fee is set to the
 * Builder Program 1.5% owner-fee preset and fee/LP/
 * leftover recipients become the connected wallet (the Config owner and
 * token Creator are that same wallet in this flow).
 */
export function deriveOwnConfig(
  template: AmmoraV4ConfigSnapshot,
  owner: Address,
): AmmoraV4Config {
  const config: AmmoraV4Config = {
    ...template.config,
    cliffFeeBps: OWNER_FEE_BPS,
    partnerRecipient: owner,
    leftoverReceiver: owner,
    liquidityDistribution: {
      ...template.config.liquidityDistribution,
      partner: owner,
    },
  };
  assertAmmoraV4Config(config, template.segments);
  return config;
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

export async function sendAndWaitReceipt(
  account: Address,
  tx: Tx,
): Promise<{ hash: Hex; receipt: TransactionReceipt }> {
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
  return { hash, receipt };
}

export async function sendAndWait(account: Address, tx: Tx): Promise<Hex> {
  return (await sendAndWaitReceipt(account, tx)).hash;
}

/**
 * Plan the atomic V4 launch: register the launchpad's own Config (derived
 * from the pinned template, recipients = connected wallet) and create the
 * token + ALC curve in one transaction. The template is re-read and
 * re-checked at a fresh block on every plan; sendAndWaitReceipt simulates
 * the exact calldata again before MetaMask opens.
 */
export async function planAtomicLaunch(args: {
  account: Address;
  name: string;
  symbol: string;
  metadataURI: string;
  creatorMetadataURI: string;
}): Promise<{ tx: Tx; template: AmmoraV4ConfigSnapshot; config: AmmoraV4Config }> {
  const template = await loadTemplate();
  const config = deriveOwnConfig(template, args.account);
  const built = buildRegisterConfigAndCreateAmmoraV4Launch(config, template.segments, {
    name: args.name,
    symbol: args.symbol,
    metadataURI: args.metadataURI,
    creatorMetadataURI: args.creatorMetadataURI,
    tokenDecimals: config.tokenDecimals,
    callback: zeroAddress,
    callbackData: '0x',
  });
  return {
    tx: { to: launch.factory, data: built.data, value: built.value },
    template,
    config,
  };
}

/** Receipt-derived identities are canonical; never trust a prediction. */
export function parseLaunchReceipt(receipt: TransactionReceipt) {
  const created = parseAmmoraV4LaunchCreatedReceipt(receipt, launch.factory);
  const registered = parseAmmoraV4ConfigCreatedReceipt(receipt, launch.configRegistry);
  return { ...created, configHash: registered.configHash };
}

export function curveClient(curve: Address) {
  return new AmmoraV4LaunchCurveClient(publicClient, curve, {
    launchFactory: launch.factory,
    feePolicy: launch.feePolicy,
  });
}

export async function tokenDecimals(token: Address): Promise<number> {
  return publicClient.readContract({ address: token, abi: erc20Abi, functionName: 'decimals' });
}

export async function approvalTxs(
  account: Address,
  requirements: readonly { token: Address; spender: Address; amount: bigint }[],
): Promise<Tx[]> {
  const plans = await planERC20Approvals(publicClient, account, requirements);
  return plans.flatMap((plan) => plan.transactions.map((tx) => ({ ...tx })));
}

/** Slippage input must be an integer 0..5000 bps; NaN/negative/huge
 * values would otherwise reach the SDK swap plan unchecked, and
 * 10000 bps (100%) would set minimumAmountOut to 0. */
export function parseSlippageBps(raw: string): number {
  if (!raw.trim()) throw new Error('Slippage must be an integer between 0 and 5000 bps.');
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0 || value > 5_000) {
    throw new Error('Slippage must be an integer between 0 and 5000 bps.');
  }
  return value;
}

/**
 * Parse a user amount at the token's decimals. parseUnits alone silently
 * truncates excess fractional digits (0.0000000001 at 9 decimals -> 0,
 * 1.0000000001 -> exactly 1) and accepts negatives, so validate the
 * shape, the fractional length and positivity here.
 */
export function parseAmount(raw: string, decimals: number): bigint {
  const text = raw.trim();
  if (!/^\d+(\.\d+)?$/.test(text) && !/^\.\d+$/.test(text)) {
    throw new Error('Amount must be a positive decimal number.');
  }
  const frac = text.split('.')[1] ?? '';
  if (frac.length > decimals) {
    throw new Error(`Amount has more than ${decimals} decimal places for this token.`);
  }
  const value = parseUnits(text, decimals);
  if (value <= 0n) throw new Error('Amount must be above zero.');
  return value;
}

export { formatUnits, parseUnits, isAddress };
export type { Address, AmmoraV4Config, AmmoraV4ConfigSnapshot };
