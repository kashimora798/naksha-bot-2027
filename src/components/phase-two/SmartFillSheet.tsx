import { useEffect, useState } from 'react';
import { Button, Sheet } from '../ui';
import { Icon } from './Icons';
import {
  organiseRawDetails,
  workOptionsForRawDetails,
  type DetailSuggestion,
} from '../../lib/phase-two';

interface SmartFillSheetProps {
  open: boolean;
  onClose: () => void;
  onApply: (fields: Record<string, string>, suggestions: DetailSuggestion[]) => void;
}

const EXAMPLE = 'Ramua works as a private worker in a factory. He is 38 years old, married to Sita, and lives in Sitapur.';

export default function SmartFillSheet({ open, onClose, onApply }: SmartFillSheetProps) {
  const [raw, setRaw] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [suggestions, setSuggestions] = useState<DetailSuggestion[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [workOption, setWorkOption] = useState('');
  const [ran, setRan] = useState(false);

  useEffect(() => {
    if (!open) {
      setRaw('');
      setFields({});
      setSuggestions([]);
      setSelected(new Set());
      setWorkOption('');
      setRan(false);
    }
  }, [open]);

  const organise = () => {
    if (!raw.trim()) return;
    const result = organiseRawDetails(raw);
    setFields(result.fields);
    setSuggestions(result.suggestions);
    setSelected(new Set(result.suggestions.map(suggestion => suggestion.key)));
    setWorkOption(result.fields.occupation || '');
    setRan(true);
  };

  const toggle = (key: string) => {
    setSelected(previous => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const chooseWork = (option: string) => {
    setWorkOption(option);
    setFields(previous => ({ ...previous, occupation: option }));
    setSelected(previous => new Set(previous).add('occupation'));
    setSuggestions(previous => {
      const withoutOccupation = previous.filter(suggestion => suggestion.key !== 'occupation');
      return [...withoutOccupation, { key: 'occupation', label: 'Occupation', value: option, confidence: 'medium' }];
    });
  };

  const apply = () => {
    const applied = Object.fromEntries(
      Object.entries(fields).filter(([key]) => selected.has(key)),
    );
    if (workOption) applied.occupation = workOption;
    onApply(applied, suggestions.filter(suggestion => selected.has(suggestion.key)));
  };

  return (
    <Sheet open={open} onClose={onClose} title="Organise raw details" maxWidth="lg" className="phase2-sheet" panelClassName="phase2-sheet-panel" closeIcon={<Icon name="close" size={18} />}>
      <div className="phase2-sheet-content space-y-5">
        <div className="phase2-soft-panel flex items-start gap-3 p-4">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white text-[var(--color-accent)]"><Icon name="sparkles" size={19} /></span>
          <div>
            <h3 className="text-sm font-bold text-[var(--color-ink)]">Say it the way you would say it</h3>
            <p className="mt-1 text-xs leading-relaxed text-[var(--color-ink-secondary)]">We turn rough notes into a reviewable draft. You choose what to keep before anything is saved.</p>
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label htmlFor="raw-details" className="text-xs font-bold text-[var(--color-ink)]">Raw family details</label>
            <button type="button" className="text-xs font-bold text-[var(--color-accent)]" onClick={() => setRaw(EXAMPLE)}>Try an example</button>
          </div>
          <textarea
            id="raw-details"
            value={raw}
            onChange={event => setRaw(event.target.value)}
            rows={5}
            placeholder="e.g. Ramua works as a private Worker in a factory…"
            className="phase2-field w-full resize-y rounded-[var(--radius-md)] border bg-[var(--color-surface)] p-3 text-sm leading-relaxed text-[var(--color-ink)] outline-none placeholder:text-[var(--color-ink-tertiary)] focus:ring-2 focus:ring-[var(--color-accent)]"
          />
        </div>

        <Button fullWidth variant="tinted" onClick={organise} disabled={!raw.trim()} icon={<Icon name="sparkles" size={17} />}>
          {ran ? 'Organise again' : 'Organise with smart fill'}
        </Button>

        {ran && (
          <div className="space-y-4 animate-fade-in">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-[var(--color-ink)]">Review the suggestions</h3>
                <p className="mt-0.5 text-[11px] text-[var(--color-ink-secondary)]">Uncheck anything that is not correct.</p>
              </div>
              <span className="rounded-full bg-[var(--color-surface-2)] px-2.5 py-1 text-[10px] font-bold text-[var(--color-ink-secondary)]">{selected.size} selected</span>
            </div>

            {suggestions.length === 0 ? (
              <div className="rounded-[var(--radius-lg)] border border-dashed border-[var(--color-hairline)] p-5 text-center text-xs leading-relaxed text-[var(--color-ink-secondary)]">
                No fields could be identified yet. Add a name, age, relationship or work detail and try again.
              </div>
            ) : (
              <div className="space-y-2">
                {suggestions.map(suggestion => (
                  <label key={suggestion.key} className="flex cursor-pointer items-start gap-3 rounded-[var(--radius-md)] border border-[var(--color-hairline)] p-3 hover:bg-[var(--color-surface-2)]">
                    <input type="checkbox" checked={selected.has(suggestion.key)} onChange={() => toggle(suggestion.key)} className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-accent)]" />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-[var(--color-ink)]">{suggestion.label}</span>
                        <span className={`shrink-0 rounded-full px-2 py-0.5 text-[9px] font-bold ${suggestion.confidence === 'high' ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>{suggestion.confidence === 'high' ? 'Clear match' : 'Please check'}</span>
                      </span>
                      <span className="mt-1 block break-words text-sm text-[var(--color-ink-secondary)]">{suggestion.value}</span>
                    </span>
                  </label>
                ))}
              </div>
            )}

            <div className="space-y-2 rounded-[var(--radius-lg)] bg-[var(--color-surface-2)] p-4">
              <p className="text-xs font-bold text-[var(--color-ink)]">Work category options</p>
              <p className="text-[11px] text-[var(--color-ink-secondary)]">Choose the closest option; you can edit the exact occupation next.</p>
              <div className="flex flex-wrap gap-2">
                {workOptionsForRawDetails(raw).map(option => (
                  <button
                    type="button"
                    key={option}
                    onClick={() => chooseWork(option)}
                    className={`rounded-full border px-3 py-2 text-xs font-semibold transition-colors ${workOption === option ? 'border-[var(--color-accent)] bg-[var(--color-accent)] text-white' : 'border-[var(--color-hairline)] bg-white text-[var(--color-ink-secondary)] hover:border-[var(--color-accent)]'}`}
                  >
                    {option}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button variant="plain" onClick={onClose}>Cancel</Button>
              <Button onClick={apply} disabled={selected.size === 0 && !workOption} icon={<Icon name="edit" size={16} />}>Fill a draft for review</Button>
            </div>
          </div>
        )}
      </div>
    </Sheet>
  );
}
