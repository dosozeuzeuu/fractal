# Chrome Web Store listing: Lethe Wallet

Everything to paste into the Developer Dashboard, tab by tab. Upload `release/lethe-wallet-0.1.0.zip`
(from `npm -w @fractal/lethe-extension run package`).

## Store listing tab

**Name** (from the manifest): Lethe Wallet

**Summary** (from the manifest, 132 characters max):
A post-quantum wallet for Elysium. Signs with ML-DSA-44 (FIPS 204); your keys never leave this device.

**Description:**

Lethe Wallet is a self-custody wallet for the Elysium network that a quantum computer can’t open.

Most crypto wallets sign with ECDSA, which a large enough quantum computer could break. Lethe Wallet signs every transaction with ML-DSA-44, the post-quantum signature standard NIST published in 2024 (FIPS 204). Your funds sit in a smart wallet on Elysium that only moves when it sees a valid ML-DSA signature from your key, checked on-chain.

• Post-quantum signatures: ML-DSA-44 (FIPS 204), verified on-chain by the wallet contract.
• Self-custody: a 24-word recovery phrase made in your browser. Lethe never sees it.
• Encrypted on your device: the phrase is stored only in your browser, encrypted with your password (PBKDF2 + AES-256-GCM). The wallet locks itself after 15 minutes.
• Receive right away: your address is fixed by your key, so it can receive HYPE and tokens before the wallet is created on-chain. It is created with your first send.
• Simple fees: Lethe’s relayer pays the gas and is repaid from your wallet with a fee you see and sign. It can never take more than you signed.
• Same wallet everywhere: restore the same wallet on letheprivacy.xyz/wallet with your recovery phrase.

Beta: the wallet and its post-quantum verifier have not been audited yet. Keep amounts small.

Lethe Wallet only protects funds inside this wallet. Transfers on Elysium are public; for private transfers use the Lethe Black Pool at letheprivacy.xyz.

Website: https://www.letheprivacy.xyz

**Category:** Productivity → Tools (or the closest finance/tools category the dashboard offers)

**Language:** English

**Graphic assets** (in this folder):
- Store icon 128×128: `../public/icons/128.png`
- Screenshots 1280×800: `screenshot-1-1280x800.png`, `screenshot-2-1280x800.png`, `screenshot-3-1280x800.png`
- Small promo tile 440×280: `promo-small-440x280.png`

**Official URL / Homepage:** https://www.letheprivacy.xyz
**Support URL:** https://www.letheprivacy.xyz

## Privacy tab

**Single purpose:**
A self-custody cryptocurrency wallet for the Elysium network that signs transactions with post-quantum ML-DSA-44 keys kept on the user’s device.

**Permission justification:**
- `storage`: Keeps the wallet unlocked between popup openings for up to 15 minutes, in chrome.storage.session (memory only, cleared on lock or browser close). The encrypted recovery phrase itself is stored in the extension’s own local storage.
- Host permission `https://www.letheprivacy.xyz/api/*`: Sends the transactions the user signs to Lethe’s relayer, which submits them to the Elysium network and pays the gas up front. No other site is accessed with special permissions; the extension does not read or change any web pages.

**Are you using remote code?** No, I am not using remote code. (All JavaScript is bundled in the package, unminified. Network requests only fetch blockchain data and submit signed transactions; they never load code.)

**Data usage: what the extension collects** (data that leaves the device):
- Financial and payment information: **Yes**. Transactions the user chooses to send (wallet address, recipient, amount, fee, signature) are sent to the relayer and published on the public Elysium blockchain.
- Everything else (personally identifiable info, health, authentication info, personal communications, location, web history, user activity, website content): **No**. The password and recovery phrase never leave the device.

**Certify** all three: not sold to third parties; not used or transferred for purposes unrelated to the single purpose; not used to determine creditworthiness or for lending.

**Privacy policy URL:** https://www.letheprivacy.xyz/privacy

## Distribution tab

Visibility: Public (or Unlisted for a quiet first release). Regions: all, unless legal advice says otherwise.

## Test instructions for reviewers (if asked)

No account is needed. Click the toolbar icon → “Create a new wallet” (opens a tab) → write down the 24 words → type the three words asked → set a password. The wallet opens and shows its Elysium address. Sending needs a little HYPE on Elysium (chain 99901).
