import { useEffect, useRef, useState } from 'react';
import { Brand } from './components/Logo';
import { River } from './components/River';
import { Mist, useLandingMotion } from './components/Motion';
import { CrossingStage, Ferry, ForgetStream, Moon } from './components/Scenes';

const TOKEN = {
  symbol: 'LETHE',
  address: '0x4dc6fb57cd7af23d928b2ab29bd4f43b300ea402',
  explorer: 'https://elysium.kinetiq.xyz/explorer/address/0x4dc6fb57cd7af23d928b2ab29bd4f43b300ea402',
};

/** The token's contract address with a copy button. */
function TokenCA({ compact = false }: { compact?: boolean }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(TOKEN.address); setCopied(true); window.setTimeout(() => setCopied(false), 1600); } catch { /* clipboard blocked */ }
  };
  return (
    <div className={`l-ca ${compact ? 'compact' : ''}`}>
      <span className="l-ca-sym">${TOKEN.symbol}</span>
      <code className="l-ca-addr">{compact ? `${TOKEN.address.slice(0, 6)}…${TOKEN.address.slice(-4)}` : TOKEN.address}</code>
      <button type="button" className="l-ca-copy" onClick={copy} aria-label="Copy the LETHE contract address">{copied ? 'Copied' : 'Copy'}</button>
    </div>
  );
}

const STEPS = [
  {
    n: 'I',
    name: 'Shield',
    gr: 'εἴσοδος',
    text: 'Deposit HYPE into the Lethe vault. Your wallet and the amount are public for this one step; what comes out of it is not. The deposit becomes a sealed note that only your keys can open.',
  },
  {
    n: 'II',
    name: 'Wander',
    gr: 'πλάνη',
    text: 'Inside, notes move without a trace. Pay another Lethe user, trade a token, split or merge balances. Every move is a new set of sealed notes; nothing on-chain says whose they are.',
  },
  {
    n: 'III',
    name: 'Prove',
    gr: 'ἀπόδειξις',
    text: 'Each move carries a zero-knowledge proof, built in your browser, that the notes are yours, unspent and balanced. The vault checks the proof, never you.',
  },
  {
    n: 'IV',
    name: 'Emerge',
    gr: 'ἔξοδος',
    text: 'Withdraw to any address, whenever you like. The chain sees HYPE leave the vault, and nothing links it back to the wallet that put it in.',
  },
];

const MACHINE = [
  {
    t: 'Notes, not balances',
    d: [
      'Lethe holds no account balances. It holds notes: a commitment H(owner, amount, token, randomness) computed with the Poseidon2 hash. The commitment hides everything in it, and the randomness means two notes for the same amount never look alike.',
      'Your private balance is simply the notes your keys can open.',
    ],
  },
  {
    t: 'The tree of forgotten notes',
    d: [
      'Every commitment is appended to an on-chain Poseidon2 Merkle tree of depth 24: room for 16,777,216 notes. To spend, you prove your note is somewhere in the tree without saying where.',
      'The vault keeps recent roots, so a proof made a few blocks ago still verifies.',
    ],
  },
  {
    t: 'Nullifiers stop double spending',
    d: [
      'Spending a note publishes its nullifier, a hash of the note and a secret key only you hold. The vault refuses any nullifier it has seen before.',
      'A nullifier cannot be linked to the note it cancels, so spending reveals nothing about which deposit it came from.',
    ],
  },
  {
    t: 'One proof per move',
    d: [
      'Every action runs one circuit, written in Noir: up to 3 notes in, 3 notes out. It checks membership in the tree, the nullifiers, that value in equals value out plus fees, and that you authorised it.',
      'Your browser builds an UltraHonk proof of it with Barretenberg. The circuit has 91,187 gates; the proof takes seconds and is checked on-chain by a verifier contract.',
    ],
  },
  {
    t: 'Keys from one signature',
    d: [
      'Turning Lethe on asks your wallet for one signature. From it Lethe derives a spending key, a nullifier key and an X25519 viewing key. Lethe notes are encrypted with post-quantum cryptography, so your history stays private even against future quantum computers (X25519 + ML-KEM)',
      'Each move is also signed by your wallet as EIP-712 data under the name Lethe, and that signature is verified inside the proof. Leaked viewing keys can read, never spend.',
    ],
  },
  {
    t: 'Sealed for the receiver',
    d: [
      'Each new note is encrypted to its owner: an ephemeral X25519 key exchange, HKDF-SHA256, then ChaCha20-Poly1305. The ciphertext rides along in the transaction.',
      'Your browser scans the vault’s events and opens the notes meant for you. Nobody else can tell which ones those are.',
    ],
  },
  {
    t: 'Gas without a face',
    d: [
      'Paying gas from your wallet would sign your name to every move. Lethe uses ERC-4337: a relayer submits the transaction, and the vault pays the gas back from your private HYPE.',
      'On-chain, the sender is the relayer and the actor is the vault. Your address does not appear.',
    ],
  },
  {
    t: 'Trades the market cannot attribute',
    d: [
      'A private trade spends your HYPE notes and hands the vault a route. The vault swaps in the token’s own pool, on Uniswap v4, Ramses or Uniswap v3, and the tokens come back to you as a new sealed note.',
      'If the swap fails or slips past your limit, the full amount returns as a note: nothing is lost in transit.',
    ],
  },
  {
    t: 'A bridge with no middleman',
    d: [
      'Lethe bridges over Elysium’s own canonical bridge to HyperEVM, so no third party ever holds the funds. Bringing HYPE in, your HyperEVM wallet sends it straight into the vault as a sealed note: that wallet never acts on Elysium at all.',
      'Sending HYPE out, the vault withdraws to any HyperEVM address you choose. Once Elysium’s rollup confirms it, usually within a day or two, anyone can release it there, and only the recipient is paid.',
    ],
  },
  {
    t: 'Proof on your terms',
    d: [
      'Privacy should not mean you can never show anything. Any payment can produce a receipt: a link that proves that one transfer, its amount and its receiver, to whoever you give it to.',
      'Anyone can check a receipt without a wallet. It opens that one payment and nothing else in your history.',
    ],
  },
  {
    t: 'Rails on the river',
    d: [
      'The vault has a deposit cap, and large withdrawals wait 24 hours, so a mistake or an attack can be caught in time. A guardian can stop new deposits, or pause the whole vault in an emergency. Pausing freezes movement; it cannot move anyone’s notes.',
      'Contracts are upgradeable by the admin while in beta. That admin is a single key today and will move to a multisig with a timelock.',
    ],
  },
];

const SEEN = [
  ['A wallet deposited HYPE', 'Which notes that deposit became'],
  ['A note was spent (a nullifier)', 'Which note, and whose'],
  ['New sealed notes were added', 'Who owns them, and how much they hold'],
  ['The vault bought or sold a token', 'Who the trade was for'],
  ['HYPE left the vault to an address', 'Which deposit it came from'],
];

const FAQ = [
  ['Is Lethe a mixer?', 'Lethe is a private balance. You keep funds inside, pay, trade and withdraw when you choose. It is closer to a shielded wallet than a one-shot mixer, and you keep full control: nobody can move your notes but you.'],
  ['Can Lethe freeze or take my funds?', 'No one can spend your notes without your keys and your wallet’s signature. A guardian can pause the vault in an emergency, which stops movement but moves nothing. The beta admin can upgrade the contracts, which is why that key moves to a multisig with a timelock.'],
  ['How private is it, honestly?', 'As private as the crowd around you. With few users, a deposit followed closely by a withdrawal of the same amount is easy to match. Wait between steps, vary amounts, keep private gas on, and withdraw to fresh addresses.'],
  ['How do I bring HYPE in, or take it out?', 'In the app’s Bridge tab. In: your HyperEVM wallet sends HYPE through Elysium’s own bridge straight into a private note, usually in under a minute. Out: the vault sends HYPE to a HyperEVM address you pick, claimable there once the rollup confirms it, usually within a day or two. You can also simply shield HYPE you already hold on Elysium.'],
  ['What if I lose my device?', 'Connect the same wallet anywhere and sign again. Your keys are re-derived and your notes are found by scanning the chain.'],
  ['Can I prove a payment later?', 'Yes. Any payment can produce a receipt that proves that one transfer to a person you choose, without opening the rest of your history.'],
];

/** The crossing: the steps on the left, and a stage on the right that acts out whichever step is in view. */
function Crossing() {
  const [active, setActive] = useState(0);
  const items = useRef<(HTMLLIElement | null)[]>([]);
  useEffect(() => {
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) setActive(Number((e.target as HTMLElement).dataset.step));
    }, { rootMargin: '-45% 0px -45% 0px' });
    items.current.forEach((el) => el && io.observe(el));
    return () => io.disconnect();
  }, []);
  return (
    <div className="l-cross">
      <ol className="l-cross-list">
        {STEPS.map((s, i) => (
          <li key={s.n} data-step={i} ref={(el) => { items.current[i] = el; }} className={i === active ? 'on' : ''}>
            <button type="button" onClick={() => setActive(i)} aria-pressed={i === active}>
              <span className="l-num" aria-hidden="true">{s.n}</span>
              <span className="l-cross-name">{s.name} <span className="l-gr" lang="grc">{s.gr}</span></span>
            </button>
            <p>{s.text}</p>
          </li>
        ))}
      </ol>
      <div className="l-cross-stage"><CrossingStage step={active} /></div>
    </div>
  );
}

export default function Landing() {
  const [scrolled, setScrolled] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useLandingMotion(root);
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 40);
    on(); window.addEventListener('scroll', on, { passive: true });
    return () => window.removeEventListener('scroll', on);
  }, []);

  return (
    <div className="lethe" ref={root}>
      <header className={`l-nav ${scrolled ? 'solid' : ''}`}>
        <div className="l-wrap l-nav-row">
          <Brand />
          <nav className="l-links" aria-label="Sections">
            <a href="#crossing">How it works</a>
            <a href="#machine">The machine</a>
            <a href="#seen">What stays hidden</a>
            <a href="#token">$LETHE</a>
            <a href="#faq">Questions</a>
            <a href="/terminal">Terminal</a>
          </nav>
          <a className="btn" href="/app">Enter Lethe</a>
        </div>
      </header>

      <main>
        <div className="l-current" aria-hidden="true"><span className="l-drop" /></div>
        <section className="l-hero">
          <Moon />
          <River />
          <div className="l-wrap l-hero-body">
            <p className="l-greek l-load" aria-hidden="true">{'ΛΗΘΗ'.split('').map((ch, i) => <span key={i} style={{ ['--i' as string]: i }}>{ch}</span>)}</p>
            <h1 aria-label="Drink from Lethe. The chain forgets."><Mist lines={['Drink from Lethe.', 'The chain forgets.']} delay={350} /></h1>
            <p className="l-lede l-load" style={{ ['--i' as string]: 6 }}>
              Private money on Elysium. Shield HYPE, pay, trade and withdraw from a balance nobody can trace.
              Every move is proven with zero knowledge and post-quantum note encryption (X25519 + ML-KEM).
            </p>
            <div className="l-actions l-load" style={{ ['--i' as string]: 8 }}>
              <a className="btn" href="/app">Enter Lethe</a>
              <a className="btn ghost" href="#crossing">How it works</a>
            </div>
            <div className="l-load" style={{ ['--i' as string]: 9 }}><TokenCA compact /></div>
          </div>
          <p className="l-myth l-wrap"><span className="l-load" style={{ ['--i' as string]: 11 }}>
            In the underworld, souls drank from the river Lethe and forgot everything they had been.
          </span></p>
        </section>

        <section className="l-sec l-problem">
          <div className="l-wrap l-split">
            <h2><Mist lines={['Every wallet on Elysium leaves a trail.']} /></h2>
            <div className="l-prose" data-reveal>
              <p>
                Elysium is fast, open and public. Every swap, every transfer and every balance sits in plain view, tied to
                your address forever. Anyone can follow it: traders copying your entries, bots front-running your size,
                strangers adding up what you hold.
              </p>
              <p>
                Lethe breaks the trail. Funds go into one shared vault, and from there they move as sealed notes that say
                nothing about who owns them. The chain still checks every rule. It just cannot remember who you were.
              </p>
            </div>
          </div>
        </section>

        <section className="l-sec" id="crossing">
          <div className="l-wrap">
            <header className="l-head">
              <h2><Mist lines={['The crossing']} /></h2>
              <p className="l-sub" data-reveal>Four steps, from a public wallet to a private balance and back.</p>
            </header>
            <Crossing />
          </div>
        </section>

        <section className="l-sec" id="machine">
          <div className="l-wrap">
            <header className="l-head">
              <h2><Mist lines={['Inside the machine']} /></h2>
              <p className="l-sub" data-reveal>
                What actually happens when you use Lethe, piece by piece. Nothing here is a trusted server: it is a
                circuit, a vault contract on Elysium, and code that runs in your browser.
              </p>
            </header>
            <div className="l-machine">
              {MACHINE.map((m, i) => (
                <article key={m.t} className="l-card" data-reveal style={{ ['--i' as string]: i % 2 }}>
                  <h3>{m.t}</h3>
                  {m.d.map((p, i) => <p key={i}>{p}</p>)}
                </article>
              ))}
            </div>
            <dl className="l-specs" data-reveal>
              <div><dt>Circuit</dt><dd>Noir, 3 in / 3 out, 91,187 gates</dd></div>
              <div><dt>Proofs</dt><dd>UltraHonk (Barretenberg), built in the browser</dd></div>
              <div><dt>Setup</dt><dd>Universal, from Aztec’s public Ignition ceremony</dd></div>
              <div><dt>Hash</dt><dd>Poseidon2 over BN254</dd></div>
              <div><dt>Tree</dt><dd>Depth 24, 16.7M notes</dd></div>
              <div><dt>Encryption</dt><dd>X25519 · HKDF-SHA256 · ChaCha20-Poly1305</dd></div>
              <div><dt>Gas</dt><dd>ERC-4337 EntryPoint v0.8, paid from private HYPE</dd></div>
              <div><dt>Network</dt><dd>Elysium, chain 99901, gas in HYPE</dd></div>
              <div><dt>Trading</dt><dd>Uniswap v4 · Ramses · Uniswap v3</dd></div>
              <div><dt>Bridge</dt><dd>Elysium’s canonical bridge to HyperEVM</dd></div>
              <div><dt>Exits</dt><dd>Over 1,000 HYPE wait 24 hours</dd></div>
              <div><dt>Admin</dt><dd>Upgradeable in beta, multisig next</dd></div>
            </dl>
          </div>
        </section>

        <section className="l-sec" id="seen">
          <div className="l-wrap">
            <header className="l-head">
              <h2><Mist lines={['What the chain sees, and what it forgets']} /></h2>
            </header>
            <div className="l-stream-wrap" data-reveal><ForgetStream /></div>
            <div className="l-table" role="table" aria-label="What is public and what is private" data-reveal>
              <div className="l-tr l-th" role="row"><span role="columnheader">Public on Elysium</span><span role="columnheader">Forgotten by Lethe</span></div>
              {SEEN.map(([a, b], i) => (
                <div className="l-tr" role="row" key={a} data-reveal style={{ ['--i' as string]: i }}><span role="cell">{a}</span><span role="cell">{b}</span></div>
              ))}
            </div>
          </div>
        </section>

        <section className="l-sec l-terminal">
          <div className="l-wrap l-split">
            <div>
              <h2><Mist lines={['A private terminal for Elysium']} /></h2>
              <p className="l-prose-p" data-reveal>
                Buy and sell Elysium tokens from your private HYPE. Live charts and markets, quick sizes and your own
                profit and loss, worked out on your device. On-chain, the buyer is the vault. Nobody can see which
                wallets are buying.
              </p>
              <a className="btn" href="/terminal">Open the terminal</a>
            </div>
            <ul className="l-list" data-reveal>
              <li>Any token with a HYPE pool on Uniswap v4, Ramses or Uniswap v3, including fresh launchpad tokens and their hooked pools.</li>
              <li>Tokens are listed automatically the first time someone buys them.</li>
              <li>Quotes come from the pool itself, hooks and taxes included, before you sign anything.</li>
            </ul>
          </div>
        </section>

        <section className="l-sec" id="fees">
          <div className="l-wrap">
            <header className="l-head"><h2><Mist lines={['The ferryman’s fee']} /></h2><p className="l-sub" data-reveal>Charon took one coin. Lethe takes as little.</p></header>
            <div className="l-fees" data-reveal>
              <div><span>Shield</span><strong>0%</strong></div>
              <div><span>Send and payment links</span><strong>0%</strong></div>
              <div><span>Private trades</span><strong>0.3%</strong><em>plus the pool’s own fee</em></div>
              <div><span>Withdraw or bridge out</span><strong>1%</strong></div>
            </div>
            <p className="l-note">Gas is paid in HYPE, from your private balance when private gas is on.</p>
          </div>
        </section>

        <section className="l-sec l-token" id="token">
          <div className="l-wrap l-split">
            <div>
              <h2><Mist lines={['$LETHE']} /></h2>
              <p className="l-prose-p" data-reveal>The main token of Lethe, live on Elysium. This is the only official contract address. Check it before you buy anything that claims to be LETHE.</p>
            </div>
            <div className="l-token-box" data-reveal>
              <p className="l-token-label">Contract address on Elysium</p>
              <TokenCA />
              <a className="l-token-link" href={TOKEN.explorer} target="_blank" rel="noreferrer">View on the Elysium explorer</a>
            </div>
          </div>
        </section>

        <section className="l-sec" id="faq">
          <div className="l-wrap l-split">
            <h2><Mist lines={['Questions at the riverbank']} /></h2>
            <div className="l-faq" data-reveal>
              {FAQ.map(([q, a]) => (
                <details key={q}>
                  <summary>{q}</summary>
                  <p>{a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        <section className="l-final">
          <Ferry />
          <div className="l-wrap">
            <p className="l-greek" aria-hidden="true" data-reveal>ΛΗΘΗ</p>
            <h2><Mist lines={['Cross the river.']} /></h2>
            <p className="l-lede" data-reveal style={{ ['--i' as string]: 2 }}>One signature turns it on. No new seed phrase, no account, nothing to trust but math.</p>
            <a className="btn" href="/app">Enter Lethe</a>
          </div>
        </section>
      </main>

      <footer className="l-foot">
        <div className="l-wrap l-foot-row">
          <Brand />
          <nav aria-label="Footer">
            <a href="/app">App</a>
            <a href="/terminal">Terminal</a>
            <a href="/receipt">Check a receipt</a>
          </nav>
          <p>Private money on Elysium. Unaudited beta: use small amounts. Not affiliated with Kinetiq or Hyperliquid.</p>
        </div>
      </footer>
    </div>
  );
}
