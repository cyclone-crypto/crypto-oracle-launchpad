# Crypto Oracle Launchpad — Ammora Builder entry

Static launchpad/exchange for **GIWA Sepolia (chain 91342)** built with the
official Ammora SDK. It launches tokens on Ammora ALC bonding curves, quotes
and swaps on the curve, and graduates a ready curve to on-chain liquidity.
Testnet only. No server, no custody, no private keys: every transaction is
signed by the visitor's own EVM wallet.

## Defaults

- Launchpad name: **Crypto Oracle Launchpad**
- Default token form: `Koko Test Token` / `KOKO` (editable)
- Fee: taken from the selected on-chain Ammora config and shown before signing
  (pool-creation fee in ETH, curve fee in bps, creator/partner shares).
  The app does not add its own fee.
- Config choice: first enabled config that passes the graduation-safety
  checks below; the user can pick another safe config.

## Proof of SDK usage

- Package pinned exactly: `@ammora-protocol/sdk@0.3.9` (+ `viem`).
- Deployment pinned from SDK: `giwaSepoliaAutoRouteDeployment`
  (chain 91342, launch protocolVersion 4, factory
  `0x35353a2Dab7426EcCAe6f5FB267702a542ab68fA`, config registry
  `0x6d043014972b87406C4757a5f2d655A24e0b0aF9`).
- `ALCClient.listConfigs` loads live configs from the registry.
- `ALCClient.planLaunchWithTokenConfigFromConfig` plans the launch tx.
- `ALCClient.getState`, `quoteExactInput`, `planSwapExactInput` drive
  curve state, quotes, and swaps; `planERC20Approvals` plans exact-amount
  approvals.
- `ALCClient.getMigrationProgress` + `getMigrationPreflight` drive the
  graduation flow; migration is sent only when preflight says ready.
- Safety gates in `src/ammora.ts`: chain forced/checked to 91342, quarantined
  Config 6 and its hash blocked, `migrationBaseThreshold` must be 0, quote
  token must be GIWA WETH, every tx simulated with `eth_call` before the
  wallet opens, partial fills disabled, slippage + 10-minute deadline set.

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
3. Wait for configs to load. Check the selected config's pool-creation fee
   and curve fee. You need GIWA Sepolia ETH for gas + pool-creation fee
   (faucet: https://faucet.giwa.io).
4. Edit token name/symbol if wanted, tap **Launch with Ammora SDK**, review
   target/value in MetaMask, confirm. Wait for the confirmed hash.
5. Open the launch tx in the explorer, copy the ALC curve address from the
   creation logs/contract creation, paste it into **ALC curve address**,
   tap **Load curve**. Status should be Active.
6. Buy test: you need WETH on GIWA Sepolia plus ETH for gas. Enter a small
   WETH amount, **Get quote**, then **Swap**; approve the exact WETH amount,
   then confirm the swap. Sell works the same way with token approval.
7. Graduation: only possible after the curve reaches its WETH threshold
   (status ReadyToMigrate). Tap **Graduate**; the app refuses until Ammora
   preflight says ready, then migration is one wallet transaction.
8. Post the public website link on X yourself, then submit the website link
   in the Ammora Season 2 Builder mission for review.

## Known limits

- Uses existing on-chain configs; it does not register a brand-new config
  with custom recipients. Partner/creator fee shares therefore follow the
  selected config.
- Curve address must be pasted after launch (also saved in localStorage).
- Post-graduation pool trading UI is not included; graduation creates the
  canonical pool and the app displays its address.
- Live config loading depends on GIWA Sepolia RPC availability from the
  visitor's network; set `VITE_GIWA_RPC_URL` if the public RPC is blocked.
