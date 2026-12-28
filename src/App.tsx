import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CHAIN_ID,
  OWNER_FEE_BPS,
  EXPLORER,
  TEMPLATE_CONFIG_ID,
  approvalTxs,
  connectWallet,
  curveClient,
  formatUnits,
  isAddress,
  launch,
  injectedProvider,
  loadTemplate,
  parseAmount,
  parseLaunchReceipt,
  parseSlippageBps,
  planAtomicLaunch,
  publicClient,
  sendAndWait,
  sendAndWaitReceipt,
  tokenDecimals,
  wrappedNative,
  type Address,
  type AmmoraV4ConfigSnapshot,
} from './ammora';

type CurveState = Awaited<ReturnType<ReturnType<typeof curveClient>['getState']>>;
type Progress = Awaited<ReturnType<ReturnType<typeof curveClient>['getMigrationProgressAtBlock']>>;
type Quote = Awaited<ReturnType<ReturnType<typeof curveClient>['quoteExactInput']>>;

const short = (a?: string) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '—');
const errText = (e: unknown) =>
  e instanceof Error ? e.message.split('\n')[0] : String(e);

export default function App() {
  const [account, setAccount] = useState<Address>();
  const [chainId, setChainId] = useState<number>();
  const [template, setTemplate] = useState<AmmoraV4ConfigSnapshot>();
  const [name, setName] = useState('Crypto Oracle Test Token');
  const [symbol, setSymbol] = useState('ORACLE');
  const [metadataURI, setMetadataURI] = useState('');
  const [creatorMetadataURI, setCreatorMetadataURI] = useState('');
  const [curve, setCurve] = useState('');
  const [state, setState] = useState<CurveState>();
  const [progress, setProgress] = useState<Progress>();
  const [direction, setDirection] = useState<'buy' | 'sell'>('buy');
  const [amount, setAmount] = useState('0.001');
  const [slippage, setSlippage] = useState('100');
  const [quote, setQuote] = useState<Quote>();
  const [quoteMeta, setQuoteMeta] = useState<{ direction: 'buy' | 'sell'; outDecimals: number; inDecimals: number }>();
  const busyRef = useRef('');
  const [busy, setBusy] = useState('');
  const [status, setStatus] = useState('Loading Ammora V4 template config from GIWA Sepolia…');
  const [hashes, setHashes] = useState<string[]>([]);

  const refreshTemplate = useCallback(async () => {
    setBusy('template');
    try {
      const snapshot = await loadTemplate();
      setTemplate(snapshot);
      setStatus(
        `V4 template Config #${snapshot.configId.toString()} verified · ` +
          `graduation ${formatUnits(snapshot.config.migrationQuoteThreshold, 18)} WETH · ` +
          `pool-creation fee ${formatUnits(snapshot.config.poolCreationFee, 18)} ETH.`,
      );
    } catch (e) {
      setTemplate(undefined);
      setStatus(`Template load failed: ${errText(e)}`);
    } finally {
      setBusy('');
    }
  }, []);

  useEffect(() => {
    void refreshTemplate();
    const saved = localStorage.getItem('crypto-oracle-launchpad-curve');
    if (saved) setCurve(saved);
  }, [refreshTemplate]);

  // Keep UI state honest when the user switches account/chain in the
  // wallet; otherwise requireWallet() would pass on stale values.
  useEffect(() => {
    const provider = injectedProvider();
    if (!provider?.on) return;
    const onAccounts = (...args: never[]) => {
      const accounts = args[0] as unknown as string[];
      setAccount(
        accounts?.[0] && isAddress(accounts[0]) ? (accounts[0] as Address) : undefined,
      );
    };
    const onChain = (...args: never[]) => {
      setChainId(Number.parseInt(args[0] as unknown as string, 16));
    };
    provider.on('accountsChanged', onAccounts);
    provider.on('chainChanged', onChain);
    return () => {
      provider.removeListener?.('accountsChanged', onAccounts);
      provider.removeListener?.('chainChanged', onChain);
    };
  }, []);

  async function onConnect() {
    setBusy('wallet');
    try {
      const result = await connectWallet();
      setAccount(result.account);
      setChainId(result.chainId);
      setStatus(
        result.chainId === CHAIN_ID
          ? `Wallet connected on GIWA Sepolia (${CHAIN_ID}).`
          : `Wrong chain ${result.chainId}. Switch to GIWA Sepolia ${CHAIN_ID}.`,
      );
    } catch (e) {
      setStatus(`Connect failed: ${errText(e)}`);
    } finally {
      setBusy('');
    }
  }

  // One operation at a time: busy state alone cannot stop a double-tap
  // (or launch+swap together) before React re-renders.
  function beginOp(op: string): boolean {
    if (busyRef.current) return false;
    busyRef.current = op;
    setBusy(op);
    return true;
  }
  function endOp() {
    busyRef.current = '';
    setBusy('');
  }

  function requireWallet(): Address {
    if (!account) throw new Error('Connect wallet first.');
    if (chainId !== CHAIN_ID) throw new Error(`Wrong chain. Use GIWA Sepolia ${CHAIN_ID}.`);
    return account;
  }

  async function onLaunch() {
    if (!beginOp('launch')) return;
    try {
      const from = requireWallet();
      if (!name.trim() || name.trim().length > 64) throw new Error('Token name is required (max 64 chars).');
      if (!/^[A-Za-z0-9]{1,12}$/.test(symbol.trim())) throw new Error('Symbol must be 1-12 letters/digits.');
      for (const uri of [metadataURI.trim(), creatorMetadataURI.trim()]) {
        if (uri && (uri.length > 512 || !/^(ipfs:\/\/|https:\/\/)/.test(uri))) {
          throw new Error('Metadata URI must start with ipfs:// or https:// (max 512 chars).');
        }
      }
      const plan = await planAtomicLaunch({
        account: from,
        name: name.trim(),
        symbol: symbol.trim().toUpperCase(),
        metadataURI: metadataURI.trim(),
        creatorMetadataURI: creatorMetadataURI.trim(),
      });
      setTemplate(plan.template);
      setStatus(
        `Review in wallet: create your Config + token in one tx to ${short(plan.tx.to)}, ` +
          `value ${formatUnits(plan.tx.value ?? 0n, 18)} ETH. Fee/LP/leftover recipient: ${short(from)}.`,
      );
      const { hash, receipt } = await sendAndWaitReceipt(from, plan.tx);
      setHashes((h) => [hash, ...h]);
      try {
        const created = parseLaunchReceipt(receipt);
        setCurve(created.curve);
        localStorage.setItem('crypto-oracle-launchpad-curve', created.curve);
        setStatus(
          `Launch confirmed: Config #${created.configId.toString()} · token ${created.token} · curve ${created.curve}`,
        );
      } catch (e) {
        // The tx succeeded; never report it as failed (user might relaunch).
        setStatus(`Launch confirmed: ${hash} · receipt parse failed (${errText(e)}); read token/curve from the explorer, do not relaunch.`);
      }
    } catch (e) {
      setStatus(`Launch failed: ${errText(e)}`);
    } finally {
      endOp();
    }
  }

  async function loadCurve() {
    if (!isAddress(curve)) throw new Error('Enter a valid ALC curve address.');
    const client = curveClient(curve);
    const [nextState, nextProgress] = await Promise.all([
      client.getState(),
      client.getMigrationProgressAtBlock(await publicClient.getBlockNumber()),
    ]);
    // The trade UI is WETH-only (18 decimals hardcoded, labelled WETH):
    // a curve quoted in another token would scale buy amounts wrongly.
    if (nextState.quoteToken.toLowerCase() !== wrappedNative.toLowerCase()) {
      throw new Error(`Curve quote token ${nextState.quoteToken} is not GIWA WETH; this UI trades WETH curves only.`);
    }
    const decimals = await tokenDecimals(nextState.baseToken);
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) {
      throw new Error(`Base token decimals ${decimals} are implausible; refusing to scale amounts.`);
    }
    setState(nextState);
    setProgress(nextProgress);
    localStorage.setItem('crypto-oracle-launchpad-curve', curve);
    // Return fresh decimals: callers must not read the baseDecimals
    // state value from a previous curve in the same tick.
    return { client, nextState, nextProgress, decimals };
  }

  async function onLoadCurve() {
    setBusy('curve');
    try {
      const { nextState } = await loadCurve();
      setStatus(`Curve loaded · status ${nextState.status} · fee ${nextState.currentFeeBps} bps.`);
    } catch (e) {
      setStatus(`Curve load failed: ${errText(e)}`);
    } finally {
      setBusy('');
    }
  }

  async function onQuote() {
    if (!beginOp('quote')) return;
    try {
      const { client, nextState, decimals: freshDecimals } = await loadCurve();
      const decimals = direction === 'buy' ? 18 : freshDecimals;
      const raw = parseAmount(amount, decimals);
      const nextQuote = await client.quoteExactInput(raw, direction === 'sell');
      const outDecimals = direction === 'buy' ? freshDecimals : 18;
      setQuote(nextQuote);
      setQuoteMeta({ direction, outDecimals, inDecimals: decimals });
      setStatus(
        nextState.status === 1
          ? `Quote ready · out ${formatUnits(nextQuote.amountOut, outDecimals)} ${direction === 'buy' ? 'tokens' : 'WETH'} · fee ${nextQuote.fee.toString()} raw.`
          : `Curve status is ${nextState.status}; trading may be closed.`,
      );
    } catch (e) {
      setStatus(`Quote failed: ${errText(e)}`);
    } finally {
      endOp();
    }
  }

  async function onSwap() {
    if (!beginOp('swap')) return;
    try {
      const from = requireWallet();
      const { client, nextState, decimals: freshDecimals } = await loadCurve();
      if (nextState.status !== 1) throw new Error(`Curve is not Active (status ${nextState.status}).`);
      const decimals = direction === 'buy' ? 18 : freshDecimals;
      const raw = parseAmount(amount, decimals);
      const plan = await client.planSwapExactInput({
        includedAmountIn: raw,
        baseForQuote: direction === 'sell',
        allowPartialFill: false,
        slippageBps: parseSlippageBps(slippage),
        recipient: from,
        deadline: BigInt(Math.floor(Date.now() / 1000) + 600),
      });
      setQuote(plan.quote);
      setQuoteMeta({ direction, outDecimals: direction === 'buy' ? freshDecimals : 18, inDecimals: decimals });
      const approvals = await approvalTxs(from, plan.approvalRequirements);
      for (const tx of approvals) {
        setStatus(`Approve ${short(tx.to)} in wallet…`);
        const hash = await sendAndWait(from, tx);
        setHashes((h) => [hash, ...h]);
      }
      setStatus(
        `Review swap in wallet: min out ${formatUnits(plan.quote.minimumAmountOut, direction === 'buy' ? freshDecimals : 18)} ${direction === 'buy' ? 'tokens' : 'WETH'}, recipient ${short(from)}.`,
      );
      const hash = await sendAndWait(from, plan.transaction);
      setHashes((h) => [hash, ...h]);
      try {
        await loadCurve();
        setStatus(`Swap confirmed: ${hash}`);
      } catch (e) {
        setStatus(`Swap confirmed: ${hash} · curve refresh failed (${errText(e)}).`);
      }
    } catch (e) {
      setStatus(`Swap failed: ${errText(e)}`);
    } finally {
      endOp();
    }
  }

  async function onMigrate() {
    if (!beginOp('migrate')) return;
    try {
      const from = requireWallet();
      if (!isAddress(curve)) throw new Error('Enter a valid ALC curve address.');
      const client = curveClient(curve);
      const [nextState, nextProgress] = await Promise.all([
        client.getState(),
        client.getMigrationProgressAtBlock(await publicClient.getBlockNumber()),
      ]);
      setState(nextState);
      setProgress(nextProgress);
      if (nextState.status === 3 || nextProgress.migrated) {
        setStatus(`Already graduated. Canonical pool: ${nextState.canonicalPool}`);
        return;
      }
      if (nextState.status !== 2 || !nextProgress.ready) {
        throw new Error(
          `Not ready to graduate: status ${nextState.status}, progress ${(nextProgress.progressBps / 100).toFixed(2)}%.`,
        );
      }
      const plan = await client.planMigrate();
      setStatus(`Review migration in wallet: ${short(plan.transaction.to)}.`);
      const hash = await sendAndWait(from, plan.transaction);
      setHashes((h) => [hash, ...h]);
      try {
        await loadCurve();
        setStatus(`Graduation confirmed: ${hash}`);
      } catch (e) {
        setStatus(`Graduation confirmed: ${hash} · curve refresh failed (${errText(e)}).`);
      }
    } catch (e) {
      setStatus(`Graduation failed: ${errText(e)}`);
    } finally {
      endOp();
    }
  }

  async function checkBlock() {
    try {
      const block = await publicClient.getBlockNumber();
      setStatus(`GIWA Sepolia RPC OK · latest block ${block.toString()}.`);
    } catch (e) {
      setStatus(`RPC check failed: ${errText(e)}`);
    }
  }

  return (
    <main>
      <header>
        <div>
          <p className="eyebrow">AMMORA SDK · GIWA SEPOLIA · CHAIN {CHAIN_ID}</p>
          <h1>Crypto Oracle Launchpad</h1>
          <p className="lede">
            Launch a token on an Ammora bonding curve, trade it, and graduate it to
            on-chain liquidity. Testnet only — every transaction is signed by your wallet.
          </p>
        </div>
        <button className="primary" onClick={onConnect} disabled={busy === 'wallet'}>
          {account ? `${short(account)} · ${chainId ?? '?'}` : 'Connect wallet'}
        </button>
      </header>

      <section className="status" aria-live="polite">
        <strong>Status</strong>
        <span>{status}</span>
        <button onClick={checkBlock}>Check RPC</button>
        <button onClick={refreshTemplate} disabled={busy === 'template'}>Reload template</button>
      </section>

      <div className="grid">
        <section className="card">
          <h2>1 · Launch token</h2>
          {template ? (
            <dl>
              <div><dt>Template</dt><dd>Config #{TEMPLATE_CONFIG_ID.toString()} · {short(template.configHash)}</dd></div>
              <div><dt>Your Config</dt><dd>Created for your wallet in the launch tx</dd></div>
              <div><dt>Supply</dt><dd>{formatUnits(template.config.totalSupply, template.config.tokenDecimals)} tokens · {template.config.tokenDecimals} decimals</dd></div>
              <div><dt>Pool-creation fee</dt><dd>{formatUnits(template.config.poolCreationFee, 18)} ETH</dd></div>
              <div><dt>Owner fee</dt><dd>{OWNER_FEE_BPS} bps (1.5%)</dd></div>
              <div><dt>Creator share</dt><dd>{template.config.creatorShareOfNonProtocolBps} bps of non-protocol fees</dd></div>
              <div><dt>Graduation target</dt><dd>{formatUnits(template.config.migrationQuoteThreshold, 18)} WETH</dd></div>
              <div><dt>Fee / LP / leftover recipient</dt><dd>{account ? short(account) : 'your connected wallet'}</dd></div>
            </dl>
          ) : (
            <p className="hint">Template config not loaded yet. Tap Reload template.</p>
          )}
          <label>Token name<input value={name} onChange={(e) => setName(e.target.value)} /></label>
          <label>Symbol<input value={symbol} onChange={(e) => setSymbol(e.target.value)} /></label>
          <label>Metadata URI (optional)<input value={metadataURI} onChange={(e) => setMetadataURI(e.target.value)} placeholder="ipfs://… or https://…" /></label>
          <label>Creator metadata URI (optional)<input value={creatorMetadataURI} onChange={(e) => setCreatorMetadataURI(e.target.value)} /></label>
          <button className="primary wide" onClick={onLaunch} disabled={!account || !template || busy === 'launch'}>
            {busy === 'launch' ? 'Launching…' : 'Create Config + Launch with Ammora SDK'}
          </button>
          <p className="hint">Factory {short(launch.factory)} · Registry {short(launch.configRegistry)}. One wallet transaction registers your own V4 Config (template economics with 1.5% owner fee, your wallet as fee/LP/leftover recipient) and creates the token + curve. Simulated before signing.</p>
        </section>

        <section className="card">
          <h2>2 · Trade &amp; graduate</h2>
          <label>ALC curve address<input value={curve} onChange={(e) => { setCurve(e.target.value.trim()); setState(undefined); setProgress(undefined); setQuote(undefined); }} placeholder="0x…" /></label>
          <button className="wide" onClick={onLoadCurve} disabled={busy === 'curve'}>Load curve</button>
          {state && progress && (
            <dl>
              <div><dt>Status</dt><dd>{['Uninitialized', 'Active', 'ReadyToMigrate', 'Migrated'][state.status] ?? state.status}</dd></div>
              <div><dt>Base token</dt><dd>{short(state.baseToken)}</dd></div>
              <div><dt>Quote token</dt><dd>{short(state.quoteToken)}</dd></div>
              <div><dt>Quote reserve</dt><dd>{formatUnits(state.quoteReserve, 18)} WETH</dd></div>
              <div><dt>Graduation</dt><dd>{(progress.progressBps / 100).toFixed(2)}%</dd></div>
              <div><dt>Canonical pool</dt><dd>{short(state.canonicalPool)}</dd></div>
            </dl>
          )}
          <div className="row">
            <label>Side
              <select value={direction} onChange={(e) => { setDirection(e.target.value as 'buy' | 'sell'); setQuote(undefined); }}>
                <option value="buy">Buy with WETH</option>
                <option value="sell">Sell token</option>
              </select>
            </label>
            <label>Amount<input inputMode="decimal" value={amount} onChange={(e) => { setAmount(e.target.value); setQuote(undefined); }} /></label>
            <label>Slippage bps (max 5000)<input inputMode="numeric" value={slippage} onChange={(e) => setSlippage(e.target.value)} /></label>
          </div>
          {quote && quoteMeta && (
            <p className="hint">
              Quote out {formatUnits(quote.amountOut, quoteMeta.outDecimals)} {quoteMeta.direction === 'buy' ? 'tokens' : 'WETH'} ·
              fee {quote.fee.toString()} raw ·
              left {formatUnits(quote.amountLeft, quoteMeta.inDecimals)}
            </p>
          )}
          <div className="row">
            <button onClick={onQuote} disabled={busy === 'quote'}>Get quote</button>
            <button className="primary" onClick={onSwap} disabled={busy === 'swap'}>
              {busy === 'swap' ? 'Swapping…' : 'Swap'}
            </button>
            <button onClick={onMigrate} disabled={busy === 'migrate'}>
              {busy === 'migrate' ? 'Graduating…' : 'Graduate'}
            </button>
          </div>
          <p className="hint">
            Buy needs WETH in your wallet plus GIWA ETH for gas. Approvals are exact-amount
            and shown in your wallet before signing. Graduation is a separate transaction
            after the curve reaches ReadyToMigrate.
          </p>
        </section>
      </div>

      {hashes.length > 0 && (
        <section className="card">
          <h2>Transactions</h2>
          <ul>
            {hashes.map((hash) => (
              <li key={hash}>
                <a href={`${EXPLORER}/tx/${hash}`} target="_blank" rel="noreferrer">{hash}</a>
              </li>
            ))}
          </ul>
        </section>
      )}

      <footer>
        Built with @ammora-protocol/sdk 0.4.4 · owner fee 1.5% · GIWA Sepolia testnet · no private keys,
        no server custody. Verify chain {CHAIN_ID} in your wallet before signing.
      </footer>
    </main>
  );
}
