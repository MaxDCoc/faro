/** The mark: a tower, a lit lamp room and two beams. Colours come from the theme tokens. */
export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg className="logo" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="8" style={{ fill: 'var(--ink)' }} />
      <path d="M12.5 27.5l2-12h3l2 12z" style={{ fill: 'var(--bg)' }} />
      <rect x="13.5" y="9.5" width="5" height="6" rx="1.2" style={{ fill: 'var(--up)' }} />
      <path
        d="M3.5 8.5l9 3.2v1.8l-9-1.4zM28.5 8.5l-9 3.2v1.8l9-1.4z"
        style={{ fill: 'var(--up)', opacity: 0.75 }}
      />
    </svg>
  );
}
