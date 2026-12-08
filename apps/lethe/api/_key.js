// Reads a relayer's private key from the environment, forgiving the usual paste slips: spaces or
// line breaks around it, quotes, a missing 0x, upper-case hex. Returns null when the variable is
// empty, and throws a message that never contains the key when it isn't a 32-byte hex key.
export function relayerKey(name) {
  const raw = process.env[name];
  if (!raw || !raw.trim()) return null;
  let k = raw.trim().replace(/^['"]|['"]$/g, '').trim();
  if (/^[0-9a-fA-F]{64}$/.test(k)) k = `0x${k}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(k)) {
    throw new Error(`the relayer key (${name}) is not a 64-character hex private key: re-enter it in Vercel, then redeploy`);
  }
  return k.toLowerCase();
}
