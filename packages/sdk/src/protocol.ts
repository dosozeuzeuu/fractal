/**
 * Product identity baked into keys, note encryption, private addresses and the EIP-712 domain.
 * fractal and Lethe run the same circuit and contracts; these labels keep their keys, notes and
 * signatures fully separate. Set it once, before activating a client.
 */
export interface Protocol {
  /** EIP-712 domain name: must equal the name the vault was deployed with. */
  name: string;
  /** Domain-separation tag for key derivation and note encryption. */
  tag: string;
  /** Prefix of shareable private addresses. */
  addressPrefix: string;
}

export const FRACTAL: Protocol = { name: 'fractal', tag: 'fractal', addressPrefix: 'fx1' };
export const LETHE: Protocol = { name: 'Lethe', tag: 'lethe', addressPrefix: 'lth1' };

let current: Protocol = FRACTAL;
export function setProtocol(p: Protocol): void {
  current = p;
}
export function protocol(): Protocol {
  return current;
}
