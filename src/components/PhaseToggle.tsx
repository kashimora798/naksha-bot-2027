interface PhaseToggleProps {
  active: 'phase1' | 'phase2';
  onSwitch: (phase: 'phase1' | 'phase2') => void;
}

/** Simple one-tap toggle between Phase 1 (Maps) and Phase 2 (Families). */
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
      aria-label="Dashboard phase"
      className="inline-flex shrink-0 items-center rounded-full border border-[var(--color-hairline)] bg-[var(--color-surface)] p-0.5 shadow-xs"
    >
      <button
        type="button"
        role="tab"
        aria-selected={active === 'phase1'}
        onClick={() => onSwitch('phase1')}
        className={pill(active === 'phase1')}
      >
        Phase 1
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={active === 'phase2'}
        onClick={() => onSwitch('phase2')}
        className={pill(active === 'phase2')}
      >
        Phase 2
      </button>
    </div>
  );
}
