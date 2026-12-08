import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CHAIN_ID,
  EXPLORER,
  approvalTxs,
  configSafety,
  connectWallet,
  curveClient,
  formatUnits,
  isAddress,
  launch,
  loadConfigs,
  parseUnits,
  planLaunch,
  publicClient,
  sendAndWait,
  type Address,
  type ALCConfigCatalogEntry,
} from './ammora';

type CurveState = Awaited<ReturnType<ReturnType<typeof curveClient>['getState']>>;
type Progress = Awaited<ReturnType<ReturnType<typeof curveClient>['getMigrationProgress']>>;
type Quote = Awaited<ReturnType<ReturnType<typeof curveClient>['quoteExactInput']>>;

const short = (a?: string) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '—');
const errText = (e: unknown) =>
  e instanceof Error ? e.message.split('\n')[0] : String(e);

export default function App() {
  const [account, setAccount] = useState<Address>();
  const [chainId, setChainId] = useState<number>();
  const [configs, setConfigs] = useState<ALCConfigCatalogEntry[]>([]);
  const [configId, setConfigId] = useState('');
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
  const [busy, setBusy] = useState('');
  const [status, setStatus] = useState('Loading Ammora configs from GIWA Sepolia…');
  const [hashes, setHashes] = useState<string[]>([]);

  const selected = useMemo(
    () => configs.find((c) => c.configId.toString() === configId),
    [configs, configId],
  );
  const safeConfigs = useMemo(
    () => configs.filter((c) => configSafety(c).length === 0),
    [configs],
  );

  const refreshConfigs = useCallback(async () => {
    setBusy('configs');
    try {
      const items = await loadConfigs();
      setConfigs(items);
      const firstSafe = items.find((c) => configSafety(c).length === 0);
      if (firstSafe) setConfigId(firstSafe.configId.toString());
      setStatus(
        `${items.length} enabled configs loaded · ${items.filter((c) => !configSafety(c).length).length} pass graduation-safety checks.`,
      );
    } catch (e) {
      setStatus(`Config load failed: ${errText(e)}`);
    } finally {
      setBusy('');
    }
  }, []);

  useEffect(() => {
    void refreshConfigs();
    const saved = localStorage.getItem('koko-launchpad-curve');
    if (saved) setCurve(saved);
  }, [refreshConfigs]);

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

  function requireWallet(): Address {
    if (!account) throw new Error('Connect wallet first.');
    if (chainId !== CHAIN_ID) throw new Error(`Wrong chain. Use GIWA Sepolia ${CHAIN_ID}.`);
    return account;
  }

  async function onLaunch() {
    setBusy('launch');
    try {
      const from = requireWallet();
      if (!selected) throw new Error('No safe config selected.');
      if (!name.trim() || !symbol.trim()) throw new Error('Token name and symbol are required.');
      const tx = await planLaunch({
        entry: selected,
        name: name.trim(),
        symbol: symbol.trim().toUpperCase(),
        metadataURI: metadataURI.trim(),
        creatorMetadataURI: creatorMetadataURI.trim(),
      });
      setStatus(
        `Review in wallet: launch to ${short(tx.to)}, value ${formatUnits(tx.value ?? 0n, 18)} ETH pool-creation fee.`,
      );
      const hash = await sendAndWait(from, tx);
      setHashes((h) => [hash, ...h]);
      setStatus(`Launch confirmed: ${hash}. Open it in the explorer to copy the curve address.`);
    } catch (e) {
      setStatus(`Launch failed: ${errText(e)}`);
    } finally {
      setBusy('');
    }
  }

  async function loadCurve() {
    if (!isAddress(curve)) throw new Error('Enter a valid ALC curve address.');
    const client = curveClient(curve);
    const [nextState, nextProgress] = await Promise.all([
      client.getState(),
      client.getMigrationProgress(),
    ]);
    setState(nextState);
    setProgress(nextProgress);
    localStorage.setItem('koko-launchpad-curve', curve);
    return { client, nextState, nextProgress };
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
    setBusy('quote');
    try {
      const { client, nextState } = await loadCurve();
      const decimals = direction === 'buy' ? 18 : (selected?.config.tokenDecimals ?? 18);
      const raw = parseUnits(amount || '0', decimals);
      if (raw <= 0n) throw new Error('Amount must be above zero.');
      const nextQuote = await client.quoteExactInput(raw, direction === 'sell');
      setQuote(nextQuote);
      setStatus(
        nextState.status === 1
          ? `Quote ready · out ${nextQuote.amountOut.toString()} raw · fee ${nextQuote.fee.toString()} raw.`
          : `Curve status is ${nextState.status}; trading may be closed.`,
      );
    } catch (e) {
      setStatus(`Quote failed: ${errText(e)}`);
    } finally {
      setBusy('');
    }
  }

  async function onSwap() {
    setBusy('swap');
    try {
      const from = requireWallet();
      const { client, nextState } = await loadCurve();
      if (nextState.status !== 1) throw new Error(`Curve is not Active (status ${nextState.status}).`);
      const decimals = direction === 'buy' ? 18 : (selected?.config.tokenDecimals ?? 18);
      const raw = parseUnits(amount || '0', decimals);
      const plan = await client.planSwapExactInput({
        includedAmountIn: raw,
        baseForQuote: direction === 'sell',
        allowPartialFill: false,
        slippageBps: Number(slippage),
        recipient: from,
        deadline: BigInt(Math.floor(Date.now() / 1000) + 600),
      });
      setQuote(plan.quote);
      const approvals = await approvalTxs(from, plan.approvalRequirements);
      for (const tx of approvals) {
        setStatus(`Approve ${short(tx.to)} in wallet…`);
        const hash = await sendAndWait(from, tx);
        setHashes((h) => [hash, ...h]);
      }
      setStatus(
        `Review swap in wallet: min out ${plan.quote.minimumAmountOut.toString()} raw, recipient ${short(from)}.`,
      );
      const hash = await sendAndWait(from, plan.transaction);
      setHashes((h) => [hash, ...h]);
      await loadCurve();
      setStatus(`Swap confirmed: ${hash}`);
    } catch (e) {
      setStatus(`Swap failed: ${errText(e)}`);
    } finally {
      setBusy('');
    }
  }

  async function onMigrate() {
    setBusy('migrate');
    try {
      const from = requireWallet();
      if (!isAddress(curve)) throw new Error('Enter a valid ALC curve address.');
      const client = curveClient(curve);
      const preflight = await client.getMigrationPreflight();
      setProgress(preflight.progress);
      if (preflight.progress.migrated) {
        setStatus(`Already graduated. Canonical pool: ${preflight.progress.canonicalPool}`);
        return;
      }
      if (!preflight.ready) {
        throw new Error(`Not ready to graduate: ${preflight.issues.join('; ') || 'threshold not reached'}`);
      }
      setStatus(`Review migration in wallet: ${short(preflight.transaction.to)}.`);
      const hash = await sendAndWait(from, preflight.transaction);
      setHashes((h) => [hash, ...h]);
      await loadCurve();
      setStatus(`Graduation confirmed: ${hash}`);
    } catch (e) {
      setStatus(`Graduation failed: ${errText(e)}`);
    } finally {
      setBusy('');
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
        <button onClick={refreshConfigs} disabled={busy === 'configs'}>Reload configs</button>
      </section>

      <div className="grid">
        <section className="card">
          <h2>1 · Launch token</h2>
          <label>
            Ammora config (graduation-safe only)
            <select value={configId} onChange={(e) => setConfigId(e.target.value)}>
              <option value="">Select config…</option>
              {safeConfigs.map((c) => (
                <option key={c.configId.toString()} value={c.configId.toString()}>
                  Config #{c.configId.toString()} · fee {c.config.cliffFeeBps} bps · decimals {c.config.tokenDecimals}
                </option>
              ))}
            </select>
          </label>
          {selected && (
            <dl>
              <div><dt>Pool-creation fee</dt><dd>{formatUnits(selected.config.poolCreationFee, 18)} ETH</dd></div>
              <div><dt>Curve fee</dt><dd>{selected.config.cliffFeeBps} bps</dd></div>
              <div><dt>Creator / partner share</dt><dd>{selected.config.creatorFeeShareBps} / {selected.config.partnerFeeShareBps} bps</dd></div>
              <div><dt>Graduation target</dt><dd>{formatUnits(selected.config.migrationQuoteThreshold, 18)} WETH</dd></div>
              <div><dt>Partner recipient</dt><dd>{short(selected.config.partnerRecipient)}</dd></div>
              <div><dt>Config hash</dt><dd>{short(selected.configHash)}</dd></div>
            </dl>
          )}
          <label>Token name<input value={name} onChange={(e) => setName(e.target.value)} /></label>
          <label>Symbol<input value={symbol} onChange={(e) => setSymbol(e.target.value)} /></label>
          <label>Metadata URI (optional)<input value={metadataURI} onChange={(e) => setMetadataURI(e.target.value)} placeholder="ipfs://… or https://…" /></label>
          <label>Creator metadata URI (optional)<input value={creatorMetadataURI} onChange={(e) => setCreatorMetadataURI(e.target.value)} /></label>
          <button className="primary wide" onClick={onLaunch} disabled={!selected || busy === 'launch'}>
            {busy === 'launch' ? 'Launching…' : 'Launch with Ammora SDK'}
          </button>
          <p className="hint">Factory {short(launch.factory)} · Registry {short(launch.configRegistry)}. Quarantined Config 6 is blocked.</p>
        </section>

        <section className="card">
          <h2>2 · Trade &amp; graduate</h2>
          <label>ALC curve address<input value={curve} onChange={(e) => setCurve(e.target.value.trim())} placeholder="0x…" /></label>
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
              <select value={direction} onChange={(e) => setDirection(e.target.value as 'buy' | 'sell')}>
                <option value="buy">Buy with WETH</option>
                <option value="sell">Sell token</option>
              </select>
            </label>
            <label>Amount<input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
            <label>Slippage bps<input inputMode="numeric" value={slippage} onChange={(e) => setSlippage(e.target.value)} /></label>
          </div>
          {quote && (
            <p className="hint">
              Quote out {quote.amountOut.toString()} raw · fee {quote.fee.toString()} raw ·
              left {quote.amountLeft.toString()} raw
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
        Built with @ammora-protocol/sdk 0.3.9 · GIWA Sepolia testnet · no private keys,
        no server custody. Verify chain {CHAIN_ID} in your wallet before signing.
      </footer>
    </main>
  );
}
