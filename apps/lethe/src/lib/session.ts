import type { GasSettings, PrivacyClient, ProverLike, SubmitMode } from '@fractal/sdk';
import { CALL_GAS_EXIT } from '@fractal/sdk/src/client';
import type { Account, Chain, Transport, WalletClient } from 'viem';
import { loadCrs } from './crs';
import type { AppConfig, TokenInfo } from './config';
import { publicClientFor } from './wallet';
import { report } from './report';

/**
 * TEST BUILDS ONLY (VITE_TEST_PROVER_URL set at build time; absent from normal builds): proves on a
 * local native prover so the UI can be tested where browser proving cannot run. It sends the
 * witness inputs over HTTP, so it accepts nothing but a localhost URL.
 */
function testProver(url: string): ProverLike {
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+\/?$/.test(url)) throw new Error('test prover must be on localhost');
  return {
    async prove(inputs) {
      const r = await fetch(url, { method: 'POST', body: JSON.stringify(inputs) });
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
  };
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${what} took too long.`)), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

let proverPromise: Promise<ProverLike> | undefined;

/** Asks the vault's own verifier contract whether a proof is valid: the check that actually matters. */
type ProofCheck = (p: { proof: `0x${string}`; publicInputs: string[] }) => Promise<boolean>;
let chainCheck: ProofCheck | undefined;
function setChainCheck(c: AppConfig, pub: ReturnType<typeof publicClientFor>) {
  let verifier: Promise<`0x${string}`> | undefined;
  chainCheck = async ({ proof, publicInputs }) => {
    verifier ??= pub.readContract({ address: c.vault, abi: [{ type: 'function', name: 'verifier', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] }] as const, functionName: 'verifier' });
    return pub.readContract({
      address: await verifier,
      abi: [{ type: 'function', name: 'verify', stateMutability: 'view', inputs: [{ type: 'bytes' }, { type: 'bytes32[]' }], outputs: [{ type: 'bool' }] }] as const,
      functionName: 'verify', args: [proof, publicInputs as `0x${string}`[]],
    }).catch((e: unknown) => {
      // The verifier reverts on a bad proof; an RPC that could not answer is not a verdict.
      const m = String((e as { shortMessage?: string; message?: string })?.shortMessage ?? (e as Error)?.message ?? e);
      if (/revert/i.test(m)) return false;
      throw e;
    });
  };
}
async function prover(): Promise<ProverLike> {
  proverPromise ??= (async () => {
    if (import.meta.env.VITE_TEST_PROVER_URL) return testProver(import.meta.env.VITE_TEST_PROVER_URL);
    const [{ Prover }, circuit, srs] = await Promise.all([
      import('@fractal/sdk'),
      fetch('/circuit/transact.json').then((r) => r.json()),
      loadCrs(),
    ]);
    // Threads need a cross-origin isolated page (the wallet pages); elsewhere (the terminal, which
    // embeds a chart) bb.js proves on one thread. Some browsers and devices stall or run out of
    // memory with many threads, so a multi-threaded proof that fails or stalls is retried once on a
    // single thread, and the app stays on one thread after that.
    type Engine = InstanceType<typeof Prover>;
    const make = (n: number, backend: 'worker' | 'main') => {
      const t0 = performance.now();
      return new Prover(circuit, {
        threads: n, srs, backend,
        onStage: (stage) => report('proof', `${backend}:${stage}`, { threads: n, ms: performance.now() - t0 }),
      });
    };
    const pageThread = () => new Promise((r) => setTimeout(r, 60)); // let the status text paint first
    let forced: string | null = null;
    try { forced = localStorage.getItem('lethe-prover'); } catch { /* storage blocked */ }
    // Ways to run the engine, best first. Some browsers never start bb.js's Web Worker (seen on
    // Chrome for macOS): then the engine runs on the page's own thread, which always works but
    // freezes the page while it proves.
    const plans: { threads: number; backend: 'worker' | 'main' }[] = forced === 'main'
      ? [{ threads: 1, backend: 'main' }]
      : [
          ...(globalThis.crossOriginIsolated ? [{ threads: Math.min(navigator.hardwareConcurrency || 4, 4), backend: 'worker' as const }] : []),
          { threads: 1, backend: 'worker' },
          { threads: 1, backend: 'main' },
        ];
    report('proof', 'device', { message: `cores ${navigator.hardwareConcurrency ?? '?'} mem ${(navigator as { deviceMemory?: number }).deviceMemory ?? '?'} plans ${plans.map((p) => `${p.backend}${p.threads}`).join(',')}` });
    let engine: Engine | undefined;
    let plan = 0;

    /** An engine that has started, trying each plan in turn. The choice sticks for the session. */
    async function startedEngine(): Promise<Engine> {
      for (; plan < plans.length; plan++) {
        const { threads, backend } = plans[plan];
        engine ??= make(threads, backend);
        if (backend === 'main') await pageThread();
        try {
          await withTimeout(engine.ready(), backend === 'main' ? 120_000 : plan === 0 ? 20_000 : 10_000, 'Starting the proof engine');
          // Remember a browser that needs the page-thread engine, so later visits skip the wait.
          if (backend === 'main' && plans.length > 1) { try { localStorage.setItem('lethe-prover', 'main'); } catch { /* storage blocked */ } }
          return engine;
        } catch (e) {
          report('proof', 'engine-failed', { threads, message: `${backend}: ${(e as Error)?.message ?? e}` });
          engine.destroy().catch(() => undefined);
          engine = undefined;
        }
      }
      plan = plans.length - 1; // keep trying the last resort next time
      throw new Error('This browser could not start the proof engine. Try Chrome or Brave with extensions turned off.');
    }

    return {
      async prove(inputs) {
        const t0 = performance.now();
        report('proof', 'start');
        let e1: Engine;
        try {
          e1 = await startedEngine();
        } catch (e) {
          report('proof', 'failed', { ms: performance.now() - t0, message: e });
          throw e;
        }
        const { threads, backend } = plans[plan];
        if (backend === 'main') await pageThread();
        try {
          const out = await withTimeout(e1.prove(inputs), backend === 'main' || threads === 1 ? 300_000 : 90_000, 'Building the proof');
          report('proof', 'done', { threads, ms: performance.now() - t0, message: backend });
          // Check the proof with the vault's own verifier contract before it is sent (a free read).
          // Some engines build proofs that pass their own check but not the contract's (seen with
          // 4 threads in iOS WebKit): then the next engine (one thread, then the page thread) builds
          // it again, and the app keeps that engine for the session.
          // The public inputs the vault will compute, in its order (PrivateVault._publicInputs). The
          // proof is checked against these, not against the engine's own copy: an engine that proves
          // a different value (seen on iOS) passes its own check but fails on-chain.
          const I = inputs as Record<string, string | string[]>;
          const expected = [I.root, ...(I.nullifiers as string[]), ...(I.out_commitments as string[]), I.token, I.exit_amount, I.swap_amount,
            I.swap_out_stub, I.gas_fee, I.ext_data_hash, I.domain_hi, I.domain_lo].map((x) => `0x${BigInt(x as string).toString(16).padStart(64, '0')}`);
          const check = async (e: Engine, p: Awaited<ReturnType<Engine['prove']>>, label: string) => {
            const t1 = performance.now();
            const differ = expected.map((x, i) => (p.publicInputs[i] !== undefined && BigInt(p.publicInputs[i]) === BigInt(x) ? -1 : i)).filter((i) => i >= 0);
            if (differ.length) report('proof', 'inputs-differ', { message: `${label}: ${differ.join(',')} of ${p.publicInputs.length}` });
            const q = { proof: p.proof, publicInputs: expected };
            let ok: boolean;
            try { ok = chainCheck ? await withTimeout(chainCheck(q), 60_000, 'Checking the proof') : await e.verify(q as typeof p); }
            catch { ok = !differ.length && await withTimeout(e.verify(p), 120_000, 'Checking the proof'); label += ' (local)'; }
            report('proof', ok ? 'verified' : 'check-failed', { ms: performance.now() - t1, message: label });
            return ok;
          };
          if (await check(e1, out, `${backend}${threads}`)) return out;
          for (;;) {
            const next = plans.findIndex((q, i) => i > plan && (q.threads < threads || q.backend !== backend));
            if (next < 0) break;
            e1.destroy().catch(() => undefined);
            engine = undefined;
            plan = next;
            const e2 = await startedEngine();
            const q = plans[plan];
            const again = await withTimeout(e2.prove(inputs), 300_000, 'Building the proof');
            if (await check(e2, again, `${q.backend}${q.threads} retry`)) return again;
          }
          throw new Error('This device built a proof the vault’s verifier rejects, so nothing was sent and nothing was spent. Please try in Chrome or Brave on a computer.');
        } catch (e) {
          report('proof', 'failed', { threads, ms: performance.now() - t0, message: `${backend}: ${(e as Error)?.message ?? e}` });
          throw e;
        }
      },
    };
  })();
  proverPromise.catch(() => (proverPromise = undefined));
  return proverPromise;
}

export function vaultConfig(c: AppConfig) {
  return {
    chainId: c.chainId,
    vault: c.vault,
    entryPoint: c.entryPoint,
    startBlock: BigInt(c.startBlock),
    domain: window.location.host,
    // HyperEVM: the transport splits big ranges into cached pages and 1,000-block RPC reads.
    // Elysium makes ~9 blocks a second and its RPC answers wide eth_getLogs ranges at once, so read
    // in 5M-block windows (the SDK narrows them if the RPC refuses). HyperEVM pages through logsUrl.
    logRange: c.logsUrl ? 1_000_000n : 5_000_000n,
  };
}

export async function createClient(c: AppConfig, wallet: WalletClient<Transport, Chain, Account>): Promise<PrivacyClient> {
  const { PrivacyClient } = await import('@fractal/sdk');
  const pub = publicClientFor(c);
  setChainCheck(c, pub);
  return PrivacyClient.create(vaultConfig(c), pub, wallet, await prover());
}

export async function createLinkClient(c: AppConfig, wallet: WalletClient<Transport, Chain, Account>, seed: Uint8Array) {
  const { PrivacyClient } = await import('@fractal/sdk');
  const pub = publicClientFor(c);
  setChainCheck(c, pub);
  return PrivacyClient.forLink(vaultConfig(c), pub, wallet, await prover(), seed);
}

export const HYPEREVM_VERIFICATION_GAS = 28_500_000n;

async function gasSettings(c: AppConfig, client: PrivacyClient, callGasLimit: bigint): Promise<GasSettings> {
  if (c.bigBlocks) {
    // HyperEVM big blocks: the relayer pays eth_bigBlockGasPrice (a legacy price, no tip) and the
    // EntryPoint repays it at the operation's price. The notes pay the full limit at this price (gas
    // the operation leaves unused goes to the fee collector), so keep the margin small: +25%.
    const big = BigInt((await client.publicClient.request({ method: 'eth_bigBlockGasPrice' as 'eth_gasPrice' })) as string);
    const price = big + big / 4n;
    // HyperEVM prices the precompiles the proof verifier uses far above Ethereum (measured on chain
    // 999: modexp ~41,300 gas per inversion vs ~1,350, ecMul 60,906 vs 6,000, pairing 454,905 +
    // 342,136 per pair). One proof check costs 25.4M gas there (3.97M at Ethereum prices), so the
    // vault's validation needs ~26.9M. Big blocks hold 30M: 28.5M leaves ~1.6M of margin and keeps
    // the relayer's transaction under the block limit. The notes pay it (~0.0045 HYPE).
    return { verificationGasLimit: HYPEREVM_VERIFICATION_GAS, callGasLimit, preVerificationGas: 300_000n, maxFeePerGas: price, maxPriorityFeePerGas: price };
  }
  const fees = await client.publicClient.estimateFeesPerGas();
  return {
    verificationGasLimit: 8_000_000n,
    callGasLimit,
    preVerificationGas: 300_000n,
    maxFeePerGas: ((fees.maxFeePerGas ?? 0n) * 3n) / 2n + 1n,
    maxPriorityFeePerGas: fees.maxPriorityFeePerGas ?? 0n,
  };
}

/** Bundler (private gas) when configured and chosen; otherwise the wallet submits. */
export async function submitMode(c: AppConfig, client: PrivacyClient, privateGas: boolean, callGas = CALL_GAS_EXIT): Promise<SubmitMode> {
  // On HyperEVM a private transaction is too big for a wallet's normal blocks, so it always goes
  // through the relayer.
  if (c.bundlerUrl && (privateGas || c.bigBlocks)) return { kind: 'bundler', bundlerUrl: c.bundlerUrl, gas: await gasSettings(c, client, callGas) };
  return { kind: 'direct' };
}

export const tokenBy = (c: AppConfig, address: string): TokenInfo =>
  c.tokens.find((t) => t.address.toLowerCase() === address.toLowerCase()) ?? { address: address as `0x${string}`, symbol: `${address.slice(0, 6)}…`, decimals: 18 };

export function errorText(e: unknown): string {
  const err = e as { shortMessage?: string; message?: string };
  const msg = err.shortMessage ?? err.message ?? String(e);
  if (/user rejected|denied/i.test(msg)) return 'You declined the request in your wallet.';
  if (/Invalid parameters were provided to the RPC method|must provide (a permitted |an )?Ethereum address/i.test(msg)) {
    return 'Your wallet refused to sign for this account on this network. In MetaMask Mobile this means the site isn’t allowed to use your account on the network Lethe added: in MetaMask, tap the site icon at the top of the browser, allow your account on Elysium and HyperEVM (or disconnect the site and connect again), then reload this page.';
  }
  if (/insufficient private balance/i.test(msg)) return 'Your private balance is too low for this amount plus gas.';
  const gas = /private gas needs one ETH note of at least (\d+) wei \((split|short)\)/.exec(msg);
  if (gas) {
    const need = (Number(gas[1]) / 1e18).toFixed(4);
    return gas[2] === 'split'
      ? `Gas for this private transaction is about ${need} HYPE and has to come from one private HYPE note. Send yourself some private HYPE to combine your notes, or shield 0.02 HYPE, then try again.`
      : `Gas for this private transaction is about ${need} HYPE, paid from your private HYPE, and you have less than that. Shield a little HYPE (0.02 is plenty for several transactions), then try again.`;
  }
  if (/private gas needs an ETH note/i.test(msg)) return 'Gas for private transactions comes from your private HYPE. Shield a little HYPE first.';
  if (/too many notes/i.test(msg)) return 'Your balance is spread over many small notes. Send yourself a payment to combine them, then try again.';
  if (/has not registered/i.test(msg)) return 'That address has not turned on private payments. Ask for their lth1 private address instead.';
  if (/insufficient funds/i.test(msg)) return 'Your wallet does not have enough HYPE for this amount plus gas.';
  if (/not a (fractal|Lethe) private address|malformed private address/i.test(msg)) return 'That private address is not valid. Check it was copied in full.';
  return msg.split('\n')[0];
}
