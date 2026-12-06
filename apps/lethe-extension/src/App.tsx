import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPublicClient, formatUnits, http, isAddress, parseUnits, type Address, type Hex, type PublicClient } from 'viem';
import {
  erc20Abi,
  forgetDevice,
  hasSaved,
  isPhrase,
  keysFromPhrase,
  newPhrase,
  normalizePhrase,
  openPhrase,
  savePhrase,
  send,
  transferCall,
  walletState,
  ZERO,
  type Keys,
  type WalletState,
} from '../../lethe/src/lib/pq/wallet.ts';
import { chain, NET, TOKENS, type Token } from './config';
import { AUTO_LOCK_MIN, inPopup, lockNow, openTab, recall, remember } from './session';

type Step = 'loading' | 'start' | 'create' | 'confirm' | 'restore' | 'password' | 'unlock' | 'home';

// Gas a send needs: a deployed wallet (~1.4M, mostly the ML-DSA check) or the first send, which also
// creates the key blob and the wallet (~7M). Used for the first fee guess; the relayer quotes the rest.
const GAS_SEND = 1_700_000n;
const GAS_FIRST = 8_000_000n;

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const fmt = (v: bigint, d: number, max = 6) => Number(formatUnits(v, d)).toLocaleString(undefined, { maximumFractionDigits: max });
const errText = (e: unknown) => String((e as Error)?.message ?? e).split('\n')[0];
const txUrl = (h: string) => `${NET.explorer}/tx/${h}`;
const parseAmount = (s: string, t: Token) => {
  try {
    const v = parseUnits(s.trim().replace(/\s/g, '').replace(',', '.') as `${number}`, t.decimals);
    return v > 0n ? v : null;
  } catch {
    return null;
  }
};

interface Activity { hash: Hex; what: string; at: number }
const ACTIVITY = 'lethe.vault.activity';
const loadActivity = (): Activity[] => {
  try {
    return JSON.parse(localStorage.getItem(ACTIVITY) || '[]');
  } catch {
    return [];
  }
};

// ML-DSA key generation and blob building take a moment: let the busy state paint first.
const paint = () => new Promise((r) => setTimeout(r, 30));

export default function App() {
  const [step, setStep] = useState<Step>('loading');
  const [phrase, setPhrase] = useState('');
  const [keys, setKeys] = useState<Keys>();
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const popup = inPopup();
  const client = useMemo(() => createPublicClient({ chain, transport: http(NET.rpc) }) as PublicClient, []);

  const open = async (p: string) => {
    await paint();
    setKeys(keysFromPhrase(p));
    await remember(normalizePhrase(p));
    setPhrase('');
    setStep('home');
  };

  useEffect(() => {
    (async () => {
      if (!hasSaved()) {
        const h = location.hash.slice(1);
        if (!popup && h === 'create') { setPhrase(newPhrase()); setStep('create'); }
        else if (!popup && h === 'restore') setStep('restore');
        else setStep('start');
        return;
      }
      const p = await recall().catch(() => undefined);
      if (p) {
        try {
          await open(p);
          return;
        } catch { /* fall through to the password */ }
      }
      setStep('unlock');
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const lock = async () => {
    await lockNow();
    setKeys(undefined);
    setStep('unlock');
  };

  const begin = (kind: 'create' | 'restore') => {
    // In the popup, setup moves to a full tab: a popup closes on any click outside it, and that
    // must never lose a phrase that hasn't been written down and saved yet.
    if (popup) return openTab('#' + kind);
    setErr('');
    if (kind === 'create') { setPhrase(newPhrase()); setStep('create'); }
    else { setPhrase(''); setStep('restore'); }
  };

  return (
    <div className="shell">
      <header className="top">
        <Mark />
        <span className="word">Lethe Wallet</span>
        <span className="spacer" />
        <span className="net"><i />{NET.name}</span>
        {step === 'home' && <button className="ghost small" onClick={lock}>Lock</button>}
      </header>

      <main className="main">
        {step === 'loading' && <p className="muted center pad">Opening…</p>}

        {step === 'start' && (
          <section className="card hero">
            <p className="kicker">Post-quantum wallet</p>
            <h1>A wallet a quantum computer can’t open.</h1>
            <p>
              Your funds sit in a smart wallet that only moves for a signature from your ML-DSA key, the post-quantum standard NIST
              published in 2024 (FIPS 204). Your key is made and kept on this device.
            </p>
            <div className="stack">
              <button className="primary" onClick={() => begin('create')}>Create a new wallet</button>
              <button className="ghost" onClick={() => begin('restore')}>I have a recovery phrase</button>
            </div>
            {popup && <p className="muted small">Setup opens in a new tab.</p>}
          </section>
        )}

        {step === 'create' && <PhraseView phrase={phrase} onBack={() => setStep('start')} onNext={() => setStep('confirm')} />}
        {step === 'confirm' && <Confirm phrase={phrase} onBack={() => setStep('create')} onNext={() => setStep('password')} />}

        {step === 'restore' && (
          <section className="card">
            <h2>Restore your wallet</h2>
            <p>Type your 24-word recovery phrase, separated by spaces.</p>
            <label className="field">
              <span>Recovery phrase</span>
              <textarea rows={4} value={phrase} onChange={(e) => setPhrase(e.target.value)} spellCheck={false} autoComplete="off" />
            </label>
            {phrase.trim() && !isPhrase(phrase) && <p className="hint">That isn’t a valid 24-word phrase yet. Check each word.</p>}
            <div className="row">
              <button className="ghost" onClick={() => setStep('start')}>Back</button>
              <button className="primary" disabled={!isPhrase(phrase) || normalizePhrase(phrase).split(' ').length !== 24} onClick={() => setStep('password')}>Continue</button>
            </div>
          </section>
        )}

        {step === 'password' && (
          <SetPassword
            busy={busy}
            onBack={() => setStep('start')}
            onSave={async (pw) => {
              setBusy(true);
              setErr('');
              try {
                await savePhrase(phrase, pw);
                await open(phrase);
              } catch (e) {
                setErr(errText(e));
              } finally {
                setBusy(false);
              }
            }}
          />
        )}

        {step === 'unlock' && (
          <Unlock
            busy={busy}
            onUnlock={async (pw) => {
              setBusy(true);
              setErr('');
              try {
                await open(await openPhrase(pw));
              } catch (e) {
                setErr(errText(e));
              } finally {
                setBusy(false);
              }
            }}
            onForget={async () => {
              forgetDevice();
              await lockNow();
              setStep('start');
            }}
          />
        )}

        {step === 'home' && keys && <Home client={client} keys={keys} onForget={async () => { forgetDevice(); await lockNow(); setKeys(undefined); setStep('start'); }} />}

        {err && <p className="status error" role="alert">{err}</p>}
      </main>
    </div>
  );
}

function Mark({ size = 22 }: { size?: number }) {
  return (
    <svg className="mark" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" fill="none">
      <path d="M3 27V5h20v16H11V11h8v6" stroke="currentColor" strokeWidth="2.6" strokeLinecap="square" />
      <circle cx="25" cy="17" r="1.6" fill="var(--aqua)" />
      <circle cx="28" cy="21" r="1.25" fill="var(--aqua)" opacity="0.7" />
      <circle cx="29.5" cy="25.5" r="0.9" fill="var(--aqua)" opacity="0.4" />
    </svg>
  );
}

function PhraseView({ phrase, onBack, onNext }: { phrase: string; onBack: () => void; onNext: () => void }) {
  const [saved, setSaved] = useState(false);
  return (
    <section className="card">
      <h2>Your recovery phrase</h2>
      <p>
        These 24 words are your wallet. Write them down on paper, in order, and keep them somewhere safe. Anyone with them can take
        your funds, and without them a lost wallet can’t be recovered. Lethe never sees them.
      </p>
      <ol className="words">
        {phrase.split(' ').map((w, i) => <li key={i}><span>{i + 1}</span>{w}</li>)}
      </ol>
      <label className="check">
        <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
        I wrote all 24 words down, in order.
      </label>
      <div className="row">
        <button className="ghost" onClick={onBack}>Back</button>
        <button className="primary" disabled={!saved} onClick={onNext}>Continue</button>
      </div>
    </section>
  );
}

function Confirm({ phrase, onBack, onNext }: { phrase: string; onBack: () => void; onNext: () => void }) {
  const words = phrase.split(' ');
  const picks = useMemo(() => {
    const s = new Set<number>();
    while (s.size < 3) s.add(crypto.getRandomValues(new Uint32Array(1))[0] % 24);
    return [...s].sort((a, b) => a - b);
  }, [phrase]);
  const [answers, setAnswers] = useState(['', '', '']);
  const ok = picks.every((p, i) => answers[i].trim().toLowerCase() === words[p]);
  return (
    <section className="card">
      <h2>Check your phrase</h2>
      <p>Type these words from your paper copy.</p>
      {picks.map((p, i) => (
        <label className="field" key={p}>
          <span>Word {p + 1}</span>
          <input className="mono" value={answers[i]} autoComplete="off" spellCheck={false}
            onChange={(e) => setAnswers((a) => a.map((x, j) => (j === i ? e.target.value : x)))} />
        </label>
      ))}
      <div className="row">
        <button className="ghost" onClick={onBack}>Show the words again</button>
        <button className="primary" disabled={!ok} onClick={onNext}>Continue</button>
      </div>
    </section>
  );
}

function SetPassword({ busy, onBack, onSave }: { busy: boolean; onBack: () => void; onSave: (pw: string) => void }) {
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const ok = pw.length >= 10 && pw === pw2;
  return (
    <form className="card" onSubmit={(e) => { e.preventDefault(); if (ok) onSave(pw); }}>
      <h2>Set a password for this browser</h2>
      <p>Your phrase is stored in this browser only, encrypted with this password. You’ll use it to unlock the wallet.</p>
      <label className="field">
        <span>Password (at least 10 characters)</span>
        <input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" />
      </label>
      <label className="field">
        <span>Type it again</span>
        <input type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} autoComplete="new-password" />
      </label>
      {pw2 && pw !== pw2 && <p className="hint">The passwords don’t match.</p>}
      <div className="row">
        <button type="button" className="ghost" onClick={onBack}>Cancel</button>
        <button className="primary" disabled={!ok || busy}>{busy ? 'Building your quantum key…' : 'Save and open wallet'}</button>
      </div>
    </form>
  );
}

function Unlock({ busy, onUnlock, onForget }: { busy: boolean; onUnlock: (pw: string) => void; onForget: () => void }) {
  const [pw, setPw] = useState('');
  const [asking, setAsking] = useState(false);
  return (
    <form className="card hero" onSubmit={(e) => { e.preventDefault(); if (pw) onUnlock(pw); }}>
      <h1>Unlock</h1>
      <label className="field">
        <span>Password</span>
        <input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" autoFocus />
      </label>
      <button className="primary" disabled={!pw || busy}>{busy ? 'Unlocking…' : 'Unlock'}</button>
      {!asking ? (
        <p className="muted small">
          Forgot it? <button type="button" className="link" onClick={() => setAsking(true)}>Remove the wallet from this browser</button> and restore it with your recovery phrase.
        </p>
      ) : (
        <ForgetConfirm onCancel={() => setAsking(false)} onConfirm={onForget} />
      )}
    </form>
  );
}

function ForgetConfirm({ onCancel, onConfirm }: { onCancel: () => void; onConfirm: () => void }) {
  return (
    <div className="danger">
      <p>Remove this wallet from this browser? Your funds stay on-chain, but you can only get back in with your 24-word recovery phrase.</p>
      <div className="row">
        <button type="button" className="ghost" onClick={onCancel}>Keep it</button>
        <button type="button" className="warn" onClick={onConfirm}>Remove</button>
      </div>
    </div>
  );
}

type Tab = 'send' | 'receive' | 'activity' | 'about';

function Home({ client, keys, onForget }: { client: PublicClient; keys: Keys; onForget: () => void }) {
  const [state, setState] = useState<WalletState>();
  const [balances, setBalances] = useState<Record<string, bigint>>({});
  const [gasPrice, setGasPrice] = useState<bigint>();
  const [loadErr, setLoadErr] = useState('');
  const [copied, setCopied] = useState(false);
  const [tab, setTab] = useState<Tab>('receive');
  const [activity, setActivity] = useState<Activity[]>(loadActivity);

  const refresh = useCallback(async () => {
    try {
      const s = await walletState(client, NET.factory, keys);
      const bals: Record<string, bigint> = {};
      await Promise.all(
        TOKENS.map(async (t) => {
          bals[t.address] = t.address === ZERO
            ? await client.getBalance({ address: s.address })
            : ((await client.readContract({ address: t.address, abi: erc20Abi, functionName: 'balanceOf', args: [s.address] })) as bigint);
        }),
      );
      setState(s);
      setBalances(bals);
      setGasPrice(await client.getGasPrice());
      setLoadErr('');
    } catch (e) {
      setLoadErr(`Couldn’t reach ${NET.name}: ${errText(e)}`);
    }
  }, [client, keys]);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 15_000);
    return () => clearInterval(t);
  }, [refresh]);

  const copy = async () => {
    if (!state) return;
    await navigator.clipboard.writeText(state.address);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const feeGuess = gasPrice && state ? (gasPrice * (state.deployed ? GAS_SEND : GAS_FIRST) * 13n) / 10n : undefined;

  return (
    <>
      <section className="card balance">
        <p className="kicker">{!state ? 'Loading' : state.deployed ? 'Active' : 'Ready to receive'}</p>
        <p className="big">{state ? fmt(balances[ZERO] ?? 0n, 18) : '…'}<small>HYPE</small></p>
        {TOKENS.filter((t) => t.address !== ZERO).map((t) => (
          <div className="line" key={t.address}><span>{t.symbol}</span><span>{state ? fmt(balances[t.address] ?? 0n, t.decimals) : '…'}</span></div>
        ))}
        {state && (
          <button className="addr" onClick={copy} title={state.address}>
            <code>{short(state.address)}</code><span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
        )}
        {state?.mismatch && <p className="status error" role="alert">{state.mismatch} Sending is turned off for safety.</p>}
        {loadErr && <p className="status error">{loadErr}</p>}
      </section>

      <nav className="tabs" role="tablist">
        {(['receive', 'send', 'activity', 'about'] as Tab[]).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
            {t === 'receive' ? 'Receive' : t === 'send' ? 'Send' : t === 'activity' ? 'Activity' : 'Settings'}
          </button>
        ))}
      </nav>

      {tab === 'receive' && state && (
        <section className="card">
          <p>Send HYPE or tokens to this address, on {NET.name} only.</p>
          <code className="full">{state.address}</code>
          <button className="primary" onClick={copy}>{copied ? 'Copied' : 'Copy address'}</button>
          {!state.deployed && <p className="muted small">It already works for receiving. The wallet itself is created on-chain with your first send.</p>}
        </section>
      )}

      {tab === 'send' && state && !state.mismatch && (
        <SendPanel
          keys={keys}
          state={state}
          balances={balances}
          feeGuess={feeGuess}
          onSent={(a) => {
            const next = [a, ...activity].slice(0, 30);
            setActivity(next);
            localStorage.setItem(ACTIVITY, JSON.stringify(next));
            client.waitForTransactionReceipt({ hash: a.hash, timeout: 120_000 }).finally(refresh);
          }}
        />
      )}

      {tab === 'activity' && (
        <section className="card">
          {activity.length === 0 ? (
            <p className="muted">Nothing sent from this browser yet.</p>
          ) : (
            <ul className="history">
              {activity.map((a) => (
                <li key={a.hash}>
                  <span>{a.what}</span>
                  <a href={txUrl(a.hash)} target="_blank" rel="noreferrer">{new Date(a.at).toLocaleDateString()}</a>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {tab === 'about' && <Settings onForget={onForget} />}
    </>
  );
}

function Settings({ onForget }: { onForget: () => void }) {
  const [asking, setAsking] = useState(false);
  return (
    <section className="card">
      <ul className="summary">
        <li><span>Signature</span><strong>ML-DSA-44 (FIPS 204)</strong></li>
        <li><span>Checked by</span><strong>an on-chain verifier</strong></li>
        <li><span>Your key</span><strong>made and kept in this browser</strong></li>
        <li><span>Network fees</span><strong>paid from the wallet in HYPE</strong></li>
        <li><span>Auto-lock</span><strong>after {AUTO_LOCK_MIN} minutes</strong></li>
      </ul>
      <p className="muted small">
        Every send is signed with your post-quantum key, and the wallet contract refuses anything else. Lethe’s relayer pays the gas and
        is repaid from your wallet with a fee you sign. Beta: the wallet and its verifier have not been audited yet, so keep amounts small.
      </p>
      <div className="row">
        {inPopup() && <button className="ghost" onClick={() => openTab()}>Open in a tab</button>}
        <a className="ghost button" href="https://www.letheprivacy.xyz/wallet" target="_blank" rel="noreferrer">Web wallet</a>
      </div>
      {!asking ? (
        <button className="link danger-link" onClick={() => setAsking(true)}>Remove wallet from this browser</button>
      ) : (
        <ForgetConfirm onCancel={() => setAsking(false)} onConfirm={onForget} />
      )}
    </section>
  );
}

function SendPanel({ keys, state, balances, feeGuess, onSent }: {
  keys: Keys;
  state: WalletState;
  balances: Record<string, bigint>;
  feeGuess?: bigint;
  onSent: (a: Activity) => void;
}) {
  const [tokenAddr, setTokenAddr] = useState<Address>(ZERO);
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'busy' | 'ok' | 'error'; text: string; hash?: Hex }>();
  const token = TOKENS.find((t) => t.address === tokenAddr)!;
  const value = parseAmount(amount, token);
  const native = balances[ZERO] ?? 0n;
  const fee = feeGuess ?? 0n;
  const maxFee = fee * 3n;

  const problem = (() => {
    if (!to) return '';
    if (!isAddress(to)) return 'That isn’t a valid address.';
    if (to.toLowerCase() === state.address.toLowerCase()) return 'That’s this wallet’s own address.';
    if (!amount) return '';
    if (!value) return 'Enter an amount above zero.';
    const bal = balances[tokenAddr] ?? 0n;
    if (tokenAddr === ZERO ? value + maxFee > native : value > bal) return 'Not enough balance for this amount plus the network fee.';
    if (tokenAddr !== ZERO && maxFee > native) return 'You need a little HYPE in the wallet to pay the network fee.';
    return '';
  })();
  const ready = isAddress(to) && !!value && !problem && !!feeGuess;

  const setMax = () => {
    const bal = balances[tokenAddr] ?? 0n;
    setAmount(formatUnits(tokenAddr === ZERO ? (bal > maxFee ? bal - maxFee : 0n) : bal, token.decimals));
  };

  const go = async () => {
    if (!value || !isAddress(to)) return;
    setBusy(true);
    setMsg({ kind: 'busy', text: 'Signing with your post-quantum key and sending. Keep this window open.' });
    try {
      const { hash, fee: paid } = await send(NET.relayUrl, keys, NET.chainId, state, [transferCall(token.address, to as Address, value)], fee, maxFee);
      setMsg({ kind: 'ok', text: `Sent. Network fee: ${fmt(paid, 18, 8)} HYPE.`, hash });
      onSent({ hash, what: `Sent ${amount} ${token.symbol} to ${short(to)}`, at: Date.now() });
      setAmount('');
      setReview(false);
    } catch (e) {
      setMsg({ kind: 'error', text: errText(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card">
      {!review ? (
        <form onSubmit={(e) => { e.preventDefault(); if (ready) setReview(true); }}>
          <div className="pair">
            <label className="field">
              <span>Token</span>
              <select value={tokenAddr} onChange={(e) => setTokenAddr(e.target.value as Address)}>
                {TOKENS.map((t) => <option key={t.address} value={t.address}>{t.symbol}</option>)}
              </select>
            </label>
            <label className="field">
              <span>Amount <button type="button" className="link" onClick={setMax}>Max</button></span>
              <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.0" />
            </label>
          </div>
          <label className="field">
            <span>To ({NET.name} address)</span>
            <input className="mono" value={to} onChange={(e) => setTo(e.target.value.trim())} placeholder="0x…" autoComplete="off" spellCheck={false} />
          </label>
          {problem && <p className="hint">{problem}</p>}
          <button className="primary" disabled={!ready}>Review</button>
        </form>
      ) : (
        <>
          <ul className="summary">
            <li><span>Send</span><strong>{amount} {token.symbol}</strong></li>
            <li><span>To</span><strong className="mono">{short(to)}</strong></li>
            <li><span>Network fee (about)</span><strong>{fmt(fee, 18, 8)} HYPE</strong></li>
            {!state.deployed && <li><span>First send</span><strong>also creates your wallet</strong></li>}
            <li><span>Signed with</span><strong>ML-DSA-44</strong></li>
          </ul>
          <div className="row">
            <button className="ghost" onClick={() => setReview(false)} disabled={busy}>Edit</button>
            <button className="primary" onClick={go} disabled={busy}>{busy ? 'Sending…' : 'Sign and send'}</button>
          </div>
        </>
      )}
      {msg && (
        <p className={`status ${msg.kind}`} role={msg.kind === 'error' ? 'alert' : 'status'}>
          {msg.text}{' '}
          {msg.hash && <a href={txUrl(msg.hash)} target="_blank" rel="noreferrer">View transaction</a>}
        </p>
      )}
    </section>
  );
}
