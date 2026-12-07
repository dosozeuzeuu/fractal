# Lethe Wallet: Chrome extension

The post-quantum Lethe Wallet as a Manifest V3 Chrome extension. It is the same wallet as
`letheprivacy.xyz/wallet`: the key, address, signing and relaying code is imported unchanged from
`apps/lethe/src/lib/pq/`, so a recovery phrase opens the same wallet in both.

## Build

```sh
npm install                                     # at the repo root
npm -w @fractal/lethe-extension run build       # → apps/lethe-extension/dist
npm -w @fractal/lethe-extension run package     # → apps/lethe-extension/release/lethe-wallet-<version>.zip
```

`build` also runs `scripts/check.mjs`, which fails if `dist/` contains anything Chrome Web Store
rejects under Manifest V3: remote scripts or styles, inline scripts, `eval` / `new Function`, or
a manifest pointing at missing files.

## Try it locally

Chrome → `chrome://extensions` → turn on Developer mode → **Load unpacked** → pick `dist/`.

## How it works

- **Popup** (`index.html`): unlock, balance, receive, send, activity, settings.
- **Setup in a tab** (`index.html?view=tab#create` / `#restore`): a popup closes on any outside
  click, so creating or restoring a wallet always happens in a full tab.
- **Storage**: the recovery phrase is stored encrypted with the user's password (PBKDF2-SHA256
  600k → AES-256-GCM) in the extension's localStorage. While unlocked it is held in
  `chrome.storage.session` (memory only, extension pages only) and auto-locks after 15 minutes.
- **Network**: blockchain reads go to `rpc.elysium.kinetiq.xyz`. Signed actions go to the relayer at
  `https://www.letheprivacy.xyz/api/qwallet`, the only host permission (the relayer sends no CORS
  headers, so the extension needs it).
- **No background service worker, no content scripts**: the extension never touches web pages.
- **Permissions**: `storage`, plus the relayer host.

## Release checklist

1. Bump `version` in both `package.json` and `public/manifest.json` (the build checks they match).
2. `npm -w @fractal/lethe-extension run package`.
3. Upload the zip in the Chrome Web Store Developer Dashboard. Listing text, permission
   justifications and data disclosures are in `store/LISTING.md`; images are in `store/`.
4. The privacy policy is served from `apps/lethe/public/privacy.html` at `/privacy`.
