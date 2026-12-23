import { useEffect, useRef, useState } from 'react';
import { Button, Sheet } from '../ui';
import { Icon } from './Icons';
import type { DetailSuggestion } from '../../lib/phase-two';
import {
  createLocalSpeechSession,
  isSpeechRecognitionSupported,
  parseLocalWorkAndDetails,
  type LocalSpeechController,
  type SpeechLocale,
} from '../../lib/local-work-parser';

interface SmartFillSheetProps {
  open: boolean;
  sensitiveIdRetentionAuthorized?: boolean;
  onClose: () => void;
  onApply: (fields: Record<string, string>, suggestions: DetailSuggestion[]) => void;
}

const EXAMPLE_EN =
  'Ramua is 38 years old, Hindu, married to Sita at age 24. He works as a private worker in a factory, goes by bicycle 5 km in 20 minutes, speaks Hindi and English, and has 1 bank account.';
const EXAMPLE_HI =
  'मेरा नाम सीता देवी है, मुखिया की पत्नी, उम्र 34 साल, विवाहित, हिंदी बोलती हैं, गृहिणी हैं, 2 जीवित बच्चे, दूसरी खुराक टीकाकरण पूरा।';

export default function SmartFillSheet({
  open,
  sensitiveIdRetentionAuthorized = false,
  onClose,
  onApply,
}: SmartFillSheetProps) {
  const [raw, setRaw] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [suggestions, setSuggestions] = useState<DetailSuggestion[]>([]);
  const [workOptions, setWorkOptions] = useState<string[]>([]);
  const [redactedCount, setRedactedCount] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [workOption, setWorkOption] = useState('');
  const [ran, setRan] = useState(false);

  // Local Web Speech API dictation state
  const speechSupported = isSpeechRecognitionSupported();
  const [speechLocale, setSpeechLocale] = useState<SpeechLocale>('hi-IN');
  const [listening, setListening] = useState(false);
  const [interimText, setInterimText] = useState('');
  const [speechError, setSpeechError] = useState('');
  const speechRef = useRef<LocalSpeechController | null>(null);

  const stopSpeech = () => {
    speechRef.current?.stop();
    speechRef.current = null;
    setListening(false);
    setInterimText('');
  };

  useEffect(() => {
    if (!open) {
      stopSpeech();
      setRaw('');
      setFields({});
      setSuggestions([]);
      setWorkOptions([]);
      setRedactedCount(0);
      setSelected(new Set());
      setWorkOption('');
      setRan(false);
      setSpeechError('');
    }
    return () => {
      speechRef.current?.abort();
      speechRef.current = null;
    };
  }, [open]);

  const toggleDictation = () => {
    if (listening) {
      stopSpeech();
      return;
    }
    setSpeechError('');
    const controller = createLocalSpeechSession(
      speechLocale,
      {
        onInterim: text => setInterimText(text),
        onFinal: text => {
          setInterimText('');
          setRaw(previous => (previous.trim() ? `${previous.trim()} ${text}` : text));
        },
        onError: msg => {
          setSpeechError(msg);
          setListening(false);
          setInterimText('');
        },
        onEnd: () => {
          setListening(false);
          setInterimText('');
        },
      },
      true,
    );
    if (!controller) {
      setSpeechError('Voice dictation is not supported in this browser. Type notes below instead.');
      return;
    }
    speechRef.current = controller;
    setListening(true);
    controller.start();
  };

  const organise = () => {
    const combined = interimText.trim() ? `${raw.trim()} ${interimText.trim()}`.trim() : raw.trim();
    if (!combined) return;
    if (listening) stopSpeech();
    if (combined !== raw) setRaw(combined);

    const result = parseLocalWorkAndDetails(combined, { sensitiveIdRetentionAuthorized });
    setFields(result.fields);
    setSuggestions(result.suggestions);
    setWorkOptions(result.workOptions);
    setRedactedCount(result.sensitiveIdsRedacted);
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
      return [
        ...withoutOccupation,
        { key: 'occupation', label: 'Q20 · Occupation', value: option, confidence: 'medium' },
      ];
    });
  };

  const apply = () => {
    const applied = Object.fromEntries(
      Object.entries(fields).filter(([key]) => selected.has(key)),
    );
    if (workOption && selected.has('occupation')) applied.occupation = workOption;
    onApply(applied, suggestions.filter(suggestion => selected.has(suggestion.key)));
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Local speech & smart fill"
      maxWidth="lg"
      className="phase2-sheet"
      panelClassName="phase2-sheet-panel"
      closeIcon={<Icon name="close" size={18} />}
    >
      <div className="phase2-sheet-content space-y-5">
        <div className="phase2-soft-panel flex items-start gap-3 p-4">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white text-[var(--color-accent)]">
            <Icon name="sparkles" size={19} />
          </span>
          <div>
            <h3 className="text-sm font-bold text-[var(--color-ink)]">On-device Hindi &amp; English smart fill</h3>
            <p className="mt-1 text-xs leading-relaxed text-[var(--color-ink-secondary)]">
              Speak or type rough household notes in Hindi, English, or Hinglish. Parsing runs locally in your browser with zero cloud AI calls — review every Q1–Q40 suggestion before applying.
            </p>
          </div>
        </div>

        {/* Local Web Speech API dictation bar */}
        <div className="rounded-[var(--radius-lg)] border border-[var(--color-hairline)] bg-[var(--color-surface)] p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold text-[var(--color-ink)]">Voice dictation</span>
              <div className="inline-flex rounded-full border border-[var(--color-hairline)] bg-[var(--color-surface-2)] p-0.5 text-[11px] font-bold">
                <button
                  type="button"
                  onClick={() => {
                    if (listening) stopSpeech();
                    setSpeechLocale('hi-IN');
                  }}
                  className={`rounded-full px-2.5 py-1 transition-colors ${speechLocale === 'hi-IN' ? 'bg-white text-[var(--color-accent)] shadow-xs' : 'text-[var(--color-ink-secondary)]'}`}
                >
                  हिंदी (hi-IN)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (listening) stopSpeech();
                    setSpeechLocale('en-IN');
                  }}
                  className={`rounded-full px-2.5 py-1 transition-colors ${speechLocale === 'en-IN' ? 'bg-white text-[var(--color-accent)] shadow-xs' : 'text-[var(--color-ink-secondary)]'}`}
                >
                  English (en-IN)
                </button>
              </div>
            </div>

            {speechSupported ? (
              <Button
                size="sm"
                variant={listening ? 'filled' : 'tinted'}
                onClick={toggleDictation}
                icon={<Icon name="mic" size={15} />}
              >
                {listening ? 'Stop mic' : 'Start speaking'}
              </Button>
            ) : (
              <span className="rounded-full bg-[var(--color-surface-2)] px-2.5 py-1 text-[10px] font-semibold text-[var(--color-ink-tertiary)]">
                Mic unavailable in this browser — type below
              </span>
            )}
          </div>

          {listening && (
            <p className="mt-2 flex items-center gap-2 text-xs font-semibold text-[var(--color-accent)]">
              <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-rose-500" />
              Listening ({speechLocale})… {interimText ? `“${interimText}”` : 'Speak name, age, relation, work, commute…'}
            </p>
          )}
          {speechError && (
            <p className="mt-2 text-xs text-amber-700">{speechError}</p>
          )}
        </div>

        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="raw-details" className="text-xs font-bold text-[var(--color-ink)]">
              Raw spoken or typed notes
            </label>
            <div className="flex items-center gap-3">
              <button type="button" className="text-xs font-bold text-[var(--color-accent)]" onClick={() => setRaw(EXAMPLE_HI)}>
                हिंदी उदाहरण
              </button>
              <button type="button" className="text-xs font-bold text-[var(--color-accent)]" onClick={() => setRaw(EXAMPLE_EN)}>
                English example
              </button>
            </div>
          </div>
          <textarea
            id="raw-details"
            value={raw}
            onChange={event => setRaw(event.target.value)}
            rows={5}
            placeholder="e.g. रामुआ, उम्र 38 साल, फैक्ट्री में प्राइवेट काम, साइकिल से 5 किमी, हिंदी और अंग्रेजी…"
            className="phase2-field w-full resize-y rounded-[var(--radius-md)] border bg-[var(--color-surface)] p-3 text-sm leading-relaxed text-[var(--color-ink)] outline-none placeholder:text-[var(--color-ink-tertiary)] focus:ring-2 focus:ring-[var(--color-accent)]"
          />
        </div>

        <Button
          fullWidth
          variant="tinted"
          onClick={organise}
          disabled={!raw.trim() && !interimText.trim()}
          icon={<Icon name="sparkles" size={17} />}
        >
          {ran ? 'Parse locally again' : 'Extract Q1–Q40 suggestions locally'}
        </Button>

        {ran && (
          <div className="space-y-4 animate-fade-in">
            {redactedCount > 0 && (
              <div className="flex items-center gap-2 rounded-[var(--radius-md)] bg-amber-50 px-3 py-2 text-xs text-amber-800">
                <Icon name="shield" size={15} className="shrink-0" />
                {redactedCount} sensitive identifier{redactedCount === 1 ? ' was' : 's were'} masked automatically per privacy policy.
              </div>
            )}

            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-[var(--color-ink)]">Review extracted Q1–Q40 fields</h3>
                <p className="mt-0.5 text-[11px] text-[var(--color-ink-secondary)]">Uncheck anything that should not be copied into the draft.</p>
              </div>
              <span className="rounded-full bg-[var(--color-surface-2)] px-2.5 py-1 text-[10px] font-bold text-[var(--color-ink-secondary)]">
                {selected.size} selected
              </span>
            </div>

            {suggestions.length === 0 ? (
              <div className="rounded-[var(--radius-lg)] border border-dashed border-[var(--color-hairline)] p-5 text-center text-xs leading-relaxed text-[var(--color-ink-secondary)]">
                No fields could be identified yet. Include a name, age, relation, occupation, commute, or address and try again.
              </div>
            ) : (
              <div className="space-y-2">
                {suggestions.map(suggestion => (
                  <label
                    key={suggestion.key}
                    className="flex cursor-pointer items-start gap-3 rounded-[var(--radius-md)] border border-[var(--color-hairline)] p-3 hover:bg-[var(--color-surface-2)]"
                  >
                    <input
                      type="checkbox"
                      checked={selected.has(suggestion.key)}
                      onChange={() => toggle(suggestion.key)}
                      className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-accent)]"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-[var(--color-ink)]">{suggestion.label}</span>
                        <span
                          className={`shrink-0 rounded-full px-2 py-0.5 text-[9px] font-bold ${
                            suggestion.confidence === 'high'
                              ? 'bg-emerald-50 text-emerald-700'
                              : 'bg-amber-50 text-amber-700'
                          }`}
                        >
                          {suggestion.confidence === 'high' ? 'Clear match' : 'Please check'}
                        </span>
                      </span>
                      <span className="mt-1 block break-words text-sm text-[var(--color-ink-secondary)]">
                        {suggestion.value}
                      </span>
                    </span>
                  </label>
                ))}
              </div>
            )}

            <div className="space-y-2 rounded-[var(--radius-lg)] bg-[var(--color-surface-2)] p-4">
              <p className="text-xs font-bold text-[var(--color-ink)]">Q20 · Work category quick-pick</p>
              <p className="text-[11px] text-[var(--color-ink-secondary)]">Choose the closest option; you can refine exact details in the member card editor.</p>
              <div className="flex flex-wrap gap-2">
                {workOptions.map(option => (
                  <button
                    type="button"
                    key={option}
                    onClick={() => chooseWork(option)}
                    className={`rounded-full border px-3 py-2 text-xs font-semibold transition-colors ${
                      workOption === option
                        ? 'border-[var(--color-accent)] bg-[var(--color-accent)] text-white'
                        : 'border-[var(--color-hairline)] bg-white text-[var(--color-ink-secondary)] hover:border-[var(--color-accent)]'
                    }`}
                  >
                    {option}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button variant="plain" onClick={onClose}>Cancel</Button>
              <Button
                onClick={apply}
                disabled={selected.size === 0}
                icon={<Icon name="edit" size={16} />}
              >
                Fill draft for review
              </Button>
            </div>
          </div>
        )}
      </div>
    </Sheet>
  );
}
