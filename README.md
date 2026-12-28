# Crypto Oracle Launchpad — Ammora Builder entry

Static launchpad/exchange for **GIWA Sepolia (chain 91342)** built with the
official Ammora SDK. It launches tokens on Ammora ALC bonding curves, quotes
and swaps on the curve, and graduates a ready curve to on-chain liquidity.
Testnet only. No server, no custody, no private keys: every transaction is
signed by the visitor's own EVM wallet.

## Defaults

- Launchpad name: **Crypto Oracle Launchpad**
- Default token form: `Crypto Oracle Test Token` / `ORACLE` (editable)
- Config: the app creates the visitor's OWN V4 Config, derived from the
  pinned on-chain template Config #10 (concentrated graduation, WETH quote,
  `migrationBaseThreshold = 0`, hash pinned and checked fail-closed).
  Economics are inherited except the Builder Program 1.5% owner fee (2,000,000 supply, 9 decimals, 150 bps (1.5%) owner/curve fee, 0.0005 WETH graduation target, 0 ETH pool-creation fee);
  fee/LP/leftover recipients become the connected wallet. The app adds no
  fee of its own. Quarantined Config #6 is never used.

## Proof of SDK usage

- Package pinned exactly: `@ammora-protocol/sdk@0.4.4` (+ `viem`).
- Deployment pinned from SDK: `giwaSepoliaAutoRouteDeployment`
  (chain 91342, launch protocolVersion 4, factory
  `0x35353a2Dab7426EcCAe6f5FB267702a542ab68fA`, config registry
  `0x6d043014972b87406C4757a5f2d655A24e0b0aF9`).
- `getAmmoraV4ConfigAtBlock` reads the V4 template config (the legacy
  `ALCClient` V3 ABI cannot decode the V4 registry — that was the
  "0 configs loaded" bug).
- `assertAmmoraV4Config` + `buildRegisterConfigAndCreateAmmoraV4Launch`
  register the visitor's own Config and create token + ALC curve atomically
  in one wallet transaction; `parseAmmoraV4LaunchCreatedReceipt` /
  `parseAmmoraV4ConfigCreatedReceipt` read the canonical Config ID, token
  and curve from the receipt.
- `AmmoraV4LaunchCurveClient` (`getState`, `quoteExactInput`,
  `planSwapExactInput`, `getMigrationProgressAtBlock`, `planMigrate`)
  drives curve state, quotes, swaps and graduation; `planERC20Approvals`
  plans exact-amount approvals.
- Safety gates in `src/ammora.ts`: chain forced/checked to 91342, template
  ID/hash pinned, quarantined Config 6 and its hash blocked,
  `migrationBaseThreshold` must be 0, quote token must be GIWA WETH, every
  tx simulated with `eth_call` before the wallet opens, partial fills
  disabled, slippage + 10-minute deadline set.

## Run locally

```bash
npm install
npm run dev
```

Optional: copy `.env.example` to `.env` and set `VITE_GIWA_RPC_URL` to your
own GIWA Sepolia RPC. Default RPC is the official
`https://sepolia-rpc.giwa.io` with the flashblocks endpoint as fallback.

## Verify

```bash
npm run typecheck
npm test
npm run build
```

## Deploy (easiest public options)

The build output is a plain static site in `dist/`.

1. **Vercel / Netlify / Cloudflare Pages** (recommended): import this folder
   as a Git repo or drag-and-drop the `dist/` folder. Build command
   `npm run build`, output directory `dist`. No env vars required.
2. **GitHub Pages**: push the repo, build in Actions, publish `dist/`.

After deploy, open the public URL in the MetaMask in-app browser so the
wallet provider is available.

## Manual test steps for Tuan

1. Deploy `dist/` (or approve a deploy route first), open the public URL in
   MetaMask browser.
2. Tap **Connect wallet**; approve adding/switching to **GIWA Sepolia
   (91342)**. Confirm the header shows your address and chain 91342.
3. Wait for the V4 template config to verify. You need GIWA Sepolia ETH for
   gas (pool-creation fee is 0; faucet: https://faucet.giwa.io).
4. Edit token name/symbol if wanted, tap **Create Config + Launch with
   Ammora SDK**, review target/value in MetaMask, confirm. One transaction
   registers your own Config and creates the token + curve.
5. The app fills the curve address from the receipt. Tap **Load curve**;
   status should be Active.
6. Buy test: you need WETH on GIWA Sepolia plus ETH for gas. Enter a small
   WETH amount, **Get quote**, then **Swap**; approve the exact WETH amount,
   then confirm the swap. Sell works the same way with token approval.
7. Graduation: only possible after the curve reaches its WETH threshold
   (status ReadyToMigrate). Tap **Graduate**; the app refuses until Ammora
   preflight says ready, then migration is one wallet transaction.
8. Post the public website link on X yourself, then submit the website link
   in the Ammora Season 2 Builder mission for review.

## Known limits

- Each launch registers a fresh Config derived from template #10 economics;
  custom supply/threshold/fee editing is not exposed in the UI.
- Curve address is filled from the launch receipt (also saved in
  localStorage); paste manually for curves created elsewhere.
- Post-graduation pool trading UI is not included; graduation creates the
  canonical pool and the app displays its address.
- Live template loading depends on GIWA Sepolia RPC availability from the
  visitor's network; set `VITE_GIWA_RPC_URL` if the public RPC is blocked.
