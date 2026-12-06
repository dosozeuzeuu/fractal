// Stays unlocked between popup openings for a short while, then locks itself.
//
// The recovery phrase is stored at rest only encrypted with the user's password (localStorage, see
// lib/pq/wallet.ts). While unlocked, the phrase is held in chrome.storage.session: kept in memory
// only, never written to disk, cleared when the browser closes, and readable only by this
// extension's own pages. Every opening pushes the auto-lock back.
const KEY = 'lethe.unlocked';
export const AUTO_LOCK_MIN = 15;

interface Unlocked { phrase: string; until: number }
const area = (): chrome.storage.StorageArea | undefined => (globalThis as { chrome?: typeof chrome }).chrome?.storage?.session;

export async function remember(phrase: string) {
  await area()?.set({ [KEY]: { phrase, until: Date.now() + AUTO_LOCK_MIN * 60_000 } satisfies Unlocked });
}

export async function recall(): Promise<string | undefined> {
  const a = area();
  if (!a) return undefined;
  const u = (await a.get(KEY))[KEY] as Unlocked | undefined;
  if (!u || u.until < Date.now()) {
    await a.remove(KEY);
    return undefined;
  }
  await a.set({ [KEY]: { ...u, until: Date.now() + AUTO_LOCK_MIN * 60_000 } });
  return u.phrase;
}

export async function lockNow() {
  await area()?.remove(KEY);
}

/** True in the toolbar popup, false in a full tab. */
export const inPopup = () => new URLSearchParams(location.search).get('view') !== 'tab';

/** Opens the wallet in a full tab (setup is done there, so closing the popup can't lose the phrase). */
export function openTab(hash = '') {
  const c = (globalThis as { chrome?: typeof chrome }).chrome;
  const url = (c?.runtime?.getURL?.('index.html') ?? 'index.html') + '?view=tab' + hash;
  if (c?.tabs?.create) {
    c.tabs.create({ url });
    window.close();
  } else location.href = url;
}
