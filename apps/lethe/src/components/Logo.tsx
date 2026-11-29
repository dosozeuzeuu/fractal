/**
 * The Lethe mark: a Greek meander, the unbroken trail every public wallet leaves, whose last turn
 * dissolves into three drops. The chain forgets where it went.
 */
export function LogoMark({ size = 28 }: { size?: number }) {
  return (
    <svg className="brand-mark" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" fill="none">
      <path
        d="M3 27V5h20v16H11V11h8v6"
        stroke="currentColor"
        strokeWidth="2.6"
        strokeLinecap="square"
        strokeLinejoin="miter"
      />
      <circle cx="25" cy="17" r="1.6" fill="var(--lethe)" />
      <circle cx="28" cy="21" r="1.25" fill="var(--lethe)" opacity="0.7" />
      <circle cx="29.5" cy="25.5" r="0.9" fill="var(--lethe)" opacity="0.4" />
    </svg>
  );
}

export function Brand() {
  return (
    <a className="brand" href="/" aria-label="Lethe home">
      <LogoMark />
      <span className="brand-word">Lethe</span>
    </a>
  );
}
