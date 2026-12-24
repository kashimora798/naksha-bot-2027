interface PhaseToggleProps {
  active: 'phase1' | 'phase2';
  onSwitch: (phase: 'phase1' | 'phase2') => void;
}

/** One-tap toggle between the map maker (phase1) and family data (phase2). */
export default function PhaseToggle({ active, onSwitch }: PhaseToggleProps) {
  const pill = (isActive: boolean) =>
    `min-h-8 rounded-full px-3 py-1 text-xs font-bold transition-colors whitespace-nowrap ${
      isActive
        ? 'bg-[var(--color-accent)] text-white shadow-sm'
        : 'text-[var(--color-ink-secondary)] hover:text-[var(--color-ink)]'
    }`;

  return (
    <div
      role="tablist"
      aria-label="Choose maps or family data"
      className="inline-flex shrink-0 items-center rounded-full border border-[var(--color-hairline)] bg-[var(--color-surface)] p-0.5 shadow-xs"
    >
      <button
        type="button"
        role="tab"
        aria-selected={active === 'phase1'}
        onClick={() => onSwitch('phase1')}
        className={pill(active === 'phase1')}
      >
        Maps
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={active === 'phase2'}
        onClick={() => onSwitch('phase2')}
        className={pill(active === 'phase2')}
      >
        Family
      </button>
    </div>
  );
}
