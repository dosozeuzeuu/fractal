import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPublicClient, formatUnits, http, isAddress, type Address, type Hex, type PublicClient } from 'viem';
import { Brand } from './components/Logo';
import { chainOf, loadConfig, parseAmount, type AppConfig, type TokenInfo } from './lib/config';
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
} from './lib/pq/wallet';

type Step = 'start' | 'create' | 'confirm' | 'restore' | 'password' | 'unlock' | 'home';

const LETHE_TOKEN: TokenInfo = { address: '0x4dc6fb57cd7af23d928b2ab29bd4f43b300ea402', symbol: 'LETHE', decimals: 18 };
// Gas a send needs: a deployed wallet (~1.4M, mostly the ML-DSA check) or the first send, which also
// creates the key blob and the wallet (~7M). Used for the first fee guess; the relayer quotes the rest.
const GAS_SEND = 1_700_000n;
const GAS_FIRST = 8_000_000n;

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const fmtUnits = (v: bigint, d: number, max = 6) => Number(formatUnits(v, d)).toLocaleString(undefined, { maximumFractionDigits: max });

interface Activity {
  hash: Hex;
  what: string;
  at: number;
}
const ACTIVITY = 'lethe.vault.activity';
const loadActivity = (): Activity[] => {
  try {
    return JSON.parse(localStorage.getItem(ACTIVITY) || '[]');
  } catch {
    return [];
  }
};

export default function Wallet() {
  const [config, setConfig] = useState<AppConfig>();
  const [step, setStep] = useState<Step>(() => (hasSaved() ? 'unlock' : 'start'));
  const [phrase, setPhrase] = useState('');
  const [keys, setKeys] = useState<Keys>();
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    loadConfig('elysium').then(setConfig, (e) => setErr(String(e?.message ?? e)));
  }, []);

  const client = useMemo(
    () => (config ? (createPublicClient({ chain: chainOf(config), transport: http(config.rpc) }) as PublicClient) : undefined),
    [config],
  );
  const vault = config?.qwallet;

  const unlockWith = async (p: string) => {
    // ML-DSA key generation and blob building take a moment; let the button state paint first
    await new Promise((r) => setTimeout(r, 30));
    setKeys(keysFromPhrase(p));
    setPhrase('');
    setStep('home');
  };

  return (
    <div className="app-shell app vault">
      <header className="app-top">
        <Brand />
        <span className="spacer" />
        <span className="tag">Lethe Wallet</span>
        {config && <span className="tag on">{config.name}</span>}
        {step === 'home' && (
          <button className="btn ghost" onClick={() => { setKeys(undefined); setStep('unlock'); }}>Lock</button>
        )}
      </header>

      <div className="vault-note" role="note">
        Beta. The wallet and the post-quantum verifier it uses have not been audited yet. Keep only small amounts here.
      </div>

      {config && !vault && (
        <div className="panel tone">
          <h1>Lethe Wallet is not live on {config.name} yet</h1>
          <p>The post-quantum wallet contracts are not deployed on this network. Check back soon.</p>
        </div>
      )}

      {vault && step === 'start' && (
        <div className="panel tone">
          <p className="vault-kicker">Post-quantum wallet</p>
          <h1>A wallet a quantum computer can’t open.</h1>
          <p>
            Your funds sit in a smart wallet that only moves when it sees a signature from your ML-DSA key, the post-quantum
            standard NIST published in 2024. A quantum computer that breaks normal wallets can’t forge it.
          </p>
          <div className="vault-actions">
            <button className="btn wide" onClick={() => { setPhrase(newPhrase()); setStep('create'); }}>Create a new wallet</button>
            <button className="btn ghost wide" onClick={() => { setPhrase(''); setStep('restore'); }}>I have a recovery phrase</button>
          </div>
        </div>
      )}

      {vault && step === 'create' && (
        <Phrase phrase={phrase} onBack={() => setStep('start')} onNext={() => setStep('confirm')} />
      )}

      {vault && step === 'confirm' && (
        <Confirm phrase={phrase} onBack={() => setStep('create')} onNext={() => setStep('password')} />
      )}

      {vault && step === 'restore' && (
        <div className="panel">
          <h2>Restore your wallet</h2>
          <p>Type your 24-word recovery phrase, separated by spaces.</p>
          <label className="field">
            <span>Recovery phrase</span>
            <textarea className="vault-phrase-input" rows={4} value={phrase} onChange={(e) => setPhrase(e.target.value)} spellCheck={false} autoComplete="off" />
          </label>
          {phrase.trim() && !isPhrase(phrase) && <p className="vault-hint">That isn’t a valid 24-word phrase yet. Check each word.</p>}
          <div className="vault-actions">
            <button className="btn ghost" onClick={() => setStep('start')}>Back</button>
            <button className="btn" disabled={!isPhrase(phrase) || normalizePhrase(phrase).split(' ').length !== 24} onClick={() => setStep('password')}>Continue</button>
          </div>
        </div>
      )}

      {vault && step === 'password' && (
        <SetPassword
          busy={busy}
          onBack={() => setStep('start')}
          onSave={async (pw) => {
            setBusy(true);
            setErr('');
            try {
              await savePhrase(phrase, pw);
              await unlockWith(phrase);
            } catch (e) {
              setErr(String((e as Error)?.message ?? e));
            } finally {
              setBusy(false);
            }
          }}
        />
      )}

      {vault && step === 'unlock' && (
        <Unlock
          busy={busy}
          onUnlock={async (pw) => {
            setBusy(true);
            setErr('');
            try {
              await unlockWith(await openPhrase(pw));
            } catch (e) {
              setErr(String((e as Error)?.message ?? e));
            } finally {
              setBusy(false);
            }
          }}
          onForget={() => {
            if (confirm('Remove this wallet from this device? You can only get it back with your recovery phrase.')) {
              forgetDevice();
              setStep('start');
            }
          }}
        />
      )}

      {vault && step === 'home' && keys && client && config && <Home config={config} client={client} keys={keys} />}

      {err && <p className="status error" role="alert">{err}</p>}
    </div>
  );
}

function Phrase({ phrase, onBack, onNext }: { phrase: string; onBack: () => void; onNext: () => void }) {
  const [saved, setSaved] = useState(false);
  const words = phrase.split(' ');
  return (
    <div className="panel">
      <h2>Your recovery phrase</h2>
      <p>
        These 24 words are your wallet. Write them down on paper, in order, and keep them somewhere safe. Anyone with them can
        take your funds, and without them a lost wallet can’t be recovered. Lethe never sees them.
      </p>
      <ol className="vault-words">
        {words.map((w, i) => (
          <li key={i}><span>{i + 1}</span>{w}</li>
        ))}
      </ol>
      <label className="toggle">
        <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
        I wrote all 24 words down, in order.
      </label>
      <div className="vault-actions">
        <button className="btn ghost" onClick={onBack}>Back</button>
        <button className="btn" disabled={!saved} onClick={onNext}>Continue</button>
      </div>
    </div>
  );
}

function Confirm({ phrase, onBack, onNext }: { phrase: string; onBack: () => void; onNext: () => void }) {
  const words = phrase.split(' ');
  const picks = useMemo(() => {
    const s = new Set<number>();
    while (s.size < 3) s.add(crypto.getRandomValues(new Uint32Array(1))[0] % 24);
    return [...s].sort((a, b) => a - b);
  }, [phrase]);
  const [answers, setAnswers] = useState<string[]>(['', '', '']);
  const ok = picks.every((p, i) => answers[i].trim().toLowerCase() === words[p]);
  return (
    <div className="panel">
      <h2>Check your phrase</h2>
      <p>Type these words from your paper copy.</p>
      {picks.map((p, i) => (
        <label className="field" key={p}>
          <span>Word {p + 1}</span>
          <input className="mono" value={answers[i]} autoComplete="off" spellCheck={false}
            onChange={(e) => setAnswers((a) => a.map((x, j) => (j === i ? e.target.value : x)))} />
        </label>
      ))}
      <div className="vault-actions">
        <button className="btn ghost" onClick={onBack}>Show the words again</button>
        <button className="btn" disabled={!ok} onClick={onNext}>Continue</button>
      </div>
    </div>
  );
}

function SetPassword({ busy, onBack, onSave }: { busy: boolean; onBack: () => void; onSave: (pw: string) => void }) {
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const ok = pw.length >= 10 && pw === pw2;
  return (
    <form className="panel" onSubmit={(e) => { e.preventDefault(); if (ok) onSave(pw); }}>
      <h2>Set a password for this device</h2>
      <p>Your phrase is stored on this device only, encrypted with this password. You’ll use it to unlock the wallet here.</p>
      <label className="field">
        <span>Password (at least 10 characters)</span>
        <input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" />
      </label>
      <label className="field">
        <span>Type it again</span>
        <input type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} autoComplete="new-password" />
      </label>
      {pw2 && pw !== pw2 && <p className="vault-hint">The passwords don’t match.</p>}
      <div className="vault-actions">
        <button type="button" className="btn ghost" onClick={onBack}>Cancel</button>
        <button className="btn" disabled={!ok || busy}>{busy ? 'Building your quantum key…' : 'Save and open wallet'}</button>
      </div>
    </form>
  );
}

function Unlock({ busy, onUnlock, onForget }: { busy: boolean; onUnlock: (pw: string) => void; onForget: () => void }) {
  const [pw, setPw] = useState('');
  return (
    <form className="panel tone" onSubmit={(e) => { e.preventDefault(); if (pw) onUnlock(pw); }}>
      <h1>Unlock Lethe Wallet</h1>
      <label className="field">
        <span>Password</span>
        <input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" autoFocus />
      </label>
      <button className="btn wide" disabled={!pw || busy}>{busy ? 'Unlocking…' : 'Unlock'}</button>
      <p className="vault-small">
        Forgot it? <button type="button" className="linkish" onClick={onForget}>Remove the wallet from this device</button> and restore it with your recovery phrase.
      </p>
    </form>
  );
}

function Home({ config, client, keys }: { config: AppConfig; client: PublicClient; keys: Keys }) {
  const vault = config.qwallet!;
  const tokens = useMemo<TokenInfo[]>(() => {
    const native = config.tokens.find((t) => t.address === ZERO) ?? { address: ZERO, symbol: 'HYPE', decimals: 18 };
    return config.chainId === 99901 ? [native, LETHE_TOKEN] : [native];
  }, [config]);
  const [state, setState] = useState<WalletState>();
  const [balances, setBalances] = useState<Record<string, bigint>>({});
  const [gasPrice, setGasPrice] = useState<bigint>();
  const [loadErr, setLoadErr] = useState('');
  const [copied, setCopied] = useState(false);
  const [activity, setActivity] = useState<Activity[]>(loadActivity);

  const refresh = useCallback(async () => {
    try {
      const s = await walletState(client, vault.factory, keys);
      const bals: Record<string, bigint> = {};
      await Promise.all(
        tokens.map(async (t) => {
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
      setLoadErr(`Couldn’t reach ${config.name}: ${String((e as Error)?.message ?? e).split('\n')[0]}`);
    }
  }, [client, vault.factory, keys, tokens, config.name]);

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

  const native = balances[ZERO] ?? 0n;
  const feeGuess = gasPrice && state ? (gasPrice * (state.deployed ? GAS_SEND : GAS_FIRST) * 13n) / 10n : undefined;

  return (
    <>
      <div className="panel tone">
        <p className="vault-kicker">{state?.deployed ? 'Active' : 'Ready to receive'}</p>
        <p className="balance-main">
          {state ? fmtUnits(native, 18) : '…'}<small>HYPE</small>
        </p>
        <div className="balances">
          {tokens.filter((t) => t.address !== ZERO).map((t) => (
            <div className="balance-row" key={t.address}><span>{t.symbol}</span><span>{fmtUnits(balances[t.address] ?? 0n, t.decimals)}</span></div>
          ))}
        </div>
        {state && (
          <>
            <div className="copy-row">
              <code title={state.address}>{state.address}</code>
              <button className="btn" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
            </div>
            <p className="vault-small">
              Send HYPE or tokens to this address on {config.name} only.{' '}
              {!state.deployed && 'It already works for receiving. The wallet itself is created on-chain with your first send.'}
            </p>
          </>
        )}
        {state?.mismatch && <p className="status error" role="alert">{state.mismatch} Sending is turned off for safety.</p>}
        {loadErr && <p className="status error">{loadErr}</p>}
      </div>

      {state && !state.mismatch && (
        <SendPanel
          config={config}
          keys={keys}
          state={state}
          tokens={tokens}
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

      <div className="panel">
        <h2>Activity</h2>
        {activity.length === 0 ? (
          <p className="empty">Nothing sent from this device yet.</p>
        ) : (
          <ul className="history">
            {activity.map((a) => (
              <li key={a.hash}>
                <span className="what">{a.what}</span>
                <span className="amt">{new Date(a.at).toLocaleDateString()}</span>
                <span className="sub">
                  {config.explorer ? <a href={`${config.explorer}/tx/${a.hash}`} target="_blank" rel="noreferrer">{short(a.hash)}</a> : short(a.hash)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="panel">
        <h2>How your funds are protected</h2>
        <ul className="summary">
          <li><span>Signature</span><strong>ML-DSA-44 (FIPS 204)</strong></li>
          <li><span>Checked by</span><strong>an on-chain verifier contract</strong></li>
          <li><span>Your key</span><strong>made and kept in this browser</strong></li>
          <li><span>Network fees</span><strong>paid from the wallet in HYPE</strong></li>
        </ul>
        <p className="vault-small">
          Every send is signed with your post-quantum key, and the wallet contract refuses anything else. Gas is paid by Lethe’s relayer
          and repaid from your wallet, with a fee you sign. Each send costs more gas than a normal transfer because the signature check
          runs on-chain. Only funds inside this wallet are protected; your other wallets aren’t.
        </p>
      </div>
    </>
  );
}

function SendPanel({
  config, keys, state, tokens, balances, feeGuess, onSent,
}: {
  config: AppConfig;
  keys: Keys;
  state: WalletState;
  tokens: TokenInfo[];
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
  const token = tokens.find((t) => t.address === tokenAddr)!;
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
    const m = tokenAddr === ZERO ? (bal > maxFee ? bal - maxFee : 0n) : bal;
    setAmount(formatUnits(m, token.decimals));
  };

  const go = async () => {
    if (!value || !isAddress(to)) return;
    setBusy(true);
    setMsg({ kind: 'busy', text: 'Signing with your post-quantum key and sending…' });
    try {
      const { hash, fee: paid } = await send(vault(config).relayUrl, keys, config.chainId, state, [transferCall(token.address, to as Address, value)], fee, maxFee);
      setMsg({ kind: 'ok', text: `Sent. Network fee: ${fmtUnits(paid, 18, 8)} HYPE.`, hash });
      onSent({ hash, what: `Sent ${amount} ${token.symbol} to ${short(to)}`, at: Date.now() });
      setAmount('');
      setReview(false);
    } catch (e) {
      setMsg({ kind: 'error', text: String((e as Error)?.message ?? e).split('\n')[0] });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="panel">
      <h2>Send</h2>
      {!review ? (
        <form onSubmit={(e) => { e.preventDefault(); if (ready) setReview(true); }}>
          <div className="row2">
            <label className="field">
              <span>Token</span>
              <select value={tokenAddr} onChange={(e) => setTokenAddr(e.target.value as Address)}>
                {tokens.map((t) => <option key={t.address} value={t.address}>{t.symbol}</option>)}
              </select>
            </label>
            <label className="field">
              <span>Amount</span>
              <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.0" />
            </label>
          </div>
          <div className="chips"><button type="button" className="chip" onClick={setMax}>Max</button></div>
          <label className="field">
            <span>To ({config.name} address)</span>
            <input className="mono" value={to} onChange={(e) => setTo(e.target.value.trim())} placeholder="0x…" autoComplete="off" spellCheck={false} />
          </label>
          {problem && <p className="vault-hint">{problem}</p>}
          <button className="btn wide" disabled={!ready}>Review</button>
        </form>
      ) : (
        <>
          <ul className="summary">
            <li><span>Send</span><strong>{amount} {token.symbol}</strong></li>
            <li><span>To</span><strong className="mono">{short(to)}</strong></li>
            <li><span>Network fee (about)</span><strong>{fmtUnits(fee, 18, 8)} HYPE</strong></li>
            {!state.deployed && <li><span>First send</span><strong>also creates your wallet on-chain</strong></li>}
            <li><span>Signed with</span><strong>ML-DSA-44</strong></li>
          </ul>
          <div className="vault-actions">
            <button className="btn ghost" onClick={() => setReview(false)} disabled={busy}>Edit</button>
            <button className="btn" onClick={go} disabled={busy}>{busy ? 'Sending…' : 'Sign and send'}</button>
          </div>
        </>
      )}
      {msg && (
        <p className={`status ${msg.kind}`} role={msg.kind === 'error' ? 'alert' : 'status'}>
          {msg.text}{' '}
          {msg.hash && config.explorer && <a href={`${config.explorer}/tx/${msg.hash}`} target="_blank" rel="noreferrer">View transaction</a>}
        </p>
      )}
    </div>
  );
}

const vault = (c: AppConfig) => c.qwallet!;
