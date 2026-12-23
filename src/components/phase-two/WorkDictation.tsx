import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '../ui';
import { Icon } from './Icons';
import {
  createLocalSpeechSession,
  isSpeechRecognitionSupported,
  type LocalSpeechController,
  type SpeechLocale,
} from '../../lib/local-work-parser';
import { QUESTION_BY_KEY } from '../../lib/questions-schema';
import {
  classifyWorkDescription,
  MAX_WORK_TEXT_CHARS,
  WORK_FIELD_KEYS,
  type WorkClassification,
} from '../../lib/work-classifier';

export interface WorkDictationProps {
  initialText?: string;
  onApply: (fields: Record<string, string>, rawText: string) => void;
  onCancel?: () => void;
}

interface ResultRow {
  key: string;
  hindi: string;
  english: string;
  value: string;
  valueHindi?: string;
}

/** Drop the long "(…)" tail some schema labels carry, e.g. "(short-term, … non-workers)". */
const shortLabel = (label: string) => label.replace(/\s*\([^)]*\)\s*$/, '').trim();

function toRows(fields: Record<string, string>): ResultRow[] {
  return WORK_FIELD_KEYS.filter(key => fields[key]).map(key => {
    const question = QUESTION_BY_KEY[key];
    const value = fields[key];
    const chip = question?.codeChips?.find(option => option.value === value);
    return {
      key,
      hindi: shortLabel(question?.hindi || ''),
      english: shortLabel(question?.english || key),
      value,
      valueHindi: chip && chip.hindi !== value ? chip.hindi : undefined,
    };
  });
}

function Spinner() {
  return (
    <span
      className="inline-block h-5 w-5 animate-spin rounded-full border-2 border-current border-t-transparent"
      aria-hidden="true"
    />
  );
}

export default function WorkDictation({ initialText = '', onApply, onCancel }: WorkDictationProps) {
  const textareaId = useId();
  const [text, setText] = useState(initialText);
  const [locale, setLocale] = useState<SpeechLocale>('hi-IN');
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState('');
  const [speechError, setSpeechError] = useState('');
  const [sorting, setSorting] = useState(false);
  const [result, setResult] = useState<(WorkClassification & { rawText: string }) | null>(null);

  const speechSupported = isSpeechRecognitionSupported();
  const speechRef = useRef<LocalSpeechController | null>(null);
  const requestRef = useRef<AbortController | null>(null);

  useEffect(() => () => {
    speechRef.current?.abort();
    speechRef.current = null;
    requestRef.current?.abort();
    requestRef.current = null;
  }, []);

  const stopMic = () => {
    speechRef.current?.stop();
    speechRef.current = null;
    setListening(false);
    setInterim('');
  };

  const updateText = (next: string) => {
    setText(next);
    setResult(null);
  };

  const toggleMic = () => {
    if (listening) {
      stopMic();
      return;
    }
    setSpeechError('');
    const controller = createLocalSpeechSession(locale, {
      onInterim: heard => setInterim(heard),
      onFinal: heard => {
        setInterim('');
        setResult(null);
        setText(previous => (previous.trim() ? `${previous.trim()} ${heard}` : heard));
      },
      onError: message => {
        setSpeechError(message);
        setListening(false);
        setInterim('');
      },
      onEnd: () => {
        setListening(false);
        setInterim('');
      },
    });
    if (!controller) {
      setSpeechError('Mic not available here — please type. / माइक उपलब्ध नहीं — टाइप करें।');
      return;
    }
    speechRef.current = controller;
    setListening(true);
    controller.start();
  };

  const chooseLocale = (next: SpeechLocale) => {
    if (listening) stopMic();
    setLocale(next);
  };

  const sort = async () => {
    const combined = (interim.trim() ? `${text.trim()} ${interim.trim()}` : text).trim();
    if (!combined || sorting) return;
    if (listening) stopMic();
    if (combined !== text) setText(combined);

    requestRef.current?.abort();
    const request = new AbortController();
    requestRef.current = request;
    setSorting(true);
    setResult(null);

    const classification = await classifyWorkDescription(combined, { locale, signal: request.signal });
    if (requestRef.current !== request) return; // superseded or unmounted
    requestRef.current = null;
    setSorting(false);
    setResult({ ...classification, rawText: combined });
  };

  const rows = result ? toRows(result.fields) : [];
  const hasText = Boolean(text.trim() || interim.trim());

  return (
    <div className="space-y-4">
      <label htmlFor={textareaId} className="block text-base font-bold text-[var(--color-ink)]">
        काम बताइए <span className="font-medium text-[var(--color-ink-secondary)]">/ Describe the work</span>
      </label>

      <textarea
        id={textareaId}
        value={listening && interim ? `${text}${text.trim() ? ' ' : ''}${interim}` : text}
        onChange={event => updateText(event.target.value)}
        readOnly={listening}
        rows={3}
        maxLength={MAX_WORK_TEXT_CHARS}
        placeholder="जैसे: सब्ज़ी का ठेला लगाते हैं / e.g. works in a brick kiln"
        className="phase2-field w-full resize-none rounded-[var(--radius-md)] border border-[var(--color-hairline)] bg-[var(--color-surface)] p-3 text-base leading-relaxed text-[var(--color-ink)] outline-none placeholder:text-[var(--color-ink-tertiary)] focus:ring-2 focus:ring-[var(--color-accent)]"
      />

      {speechSupported ? (
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={toggleMic}
            aria-pressed={listening}
            aria-label={listening ? 'Stop listening / रोकें' : 'Speak / बोलिए'}
            className={`relative flex h-16 w-16 shrink-0 items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] focus-visible:ring-offset-2 ${
              listening
                ? 'bg-[var(--color-accent)] text-white'
                : 'bg-[var(--color-accent-tint)] text-[var(--color-accent)]'
            }`}
          >
            {listening && (
              <span className="absolute inset-0 animate-ping rounded-full bg-[var(--color-accent)] opacity-20" aria-hidden="true" />
            )}
            <Icon name="mic" size={28} />
          </button>

          <div
            role="group"
            aria-label="Voice language / भाषा"
            className="inline-flex rounded-full border border-[var(--color-hairline)] bg-[var(--color-surface-2)] p-1"
          >
            {([
              ['hi-IN', 'हिंदी'],
              ['en-IN', 'English'],
            ] as const).map(([value, label]) => (
              <button
                key={value}
                type="button"
                onClick={() => chooseLocale(value)}
                aria-pressed={locale === value}
                className={`min-h-[44px] rounded-full px-4 text-sm font-semibold transition-colors ${
                  locale === value
                    ? 'bg-[var(--color-surface)] text-[var(--color-accent)] shadow-sm'
                    : 'text-[var(--color-ink-secondary)]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {listening && (
            <span className="flex items-center gap-1.5 text-sm font-semibold text-[var(--color-accent)]" role="status">
              <span className="h-2 w-2 animate-pulse rounded-full bg-[var(--color-danger)]" aria-hidden="true" />
              सुन रहे हैं…
            </span>
          )}
        </div>
      ) : (
        <p className="text-xs text-[var(--color-ink-tertiary)]">Mic not available — please type / टाइप करें</p>
      )}

      {speechError && <p className="text-sm text-[var(--color-warning)]">{speechError}</p>}

      <Button
        fullWidth
        size="lg"
        variant={result ? 'tinted' : 'filled'}
        onClick={sort}
        disabled={!hasText || sorting}
        aria-busy={sorting}
        icon={sorting ? <Spinner /> : <Icon name="sparkles" size={20} />}
      >
        {sorting ? 'छाँट रहे हैं… / Sorting…' : 'काम छाँटें / Sort work'}
      </Button>

      {result && (
        <div
          className="rounded-[var(--radius-md)] border border-[var(--color-hairline)] bg-[var(--color-surface-2)] p-4 animate-fade-in"
          aria-live="polite"
        >
          {rows.length === 0 ? (
            <p className="text-sm text-[var(--color-ink-secondary)]">
              समझ नहीं आया — थोड़ा और बताइए। / Couldn’t sort this — add a little more.
            </p>
          ) : (
            <>
              {result.summary && (
                <p className="mb-2 text-sm font-semibold text-[var(--color-ink)]">{result.summary}</p>
              )}
              <dl className="divide-y divide-[var(--color-hairline)]">
                {rows.map(row => (
                  <div key={row.key} className="flex items-start justify-between gap-3 py-2.5">
                    <dt className="min-w-0">
                      <span className="block text-sm text-[var(--color-ink)]">{row.hindi || row.english}</span>
                      {row.hindi && (
                        <span className="block text-xs text-[var(--color-ink-secondary)]">{row.english}</span>
                      )}
                    </dt>
                    <dd className="max-w-[55%] text-right">
                      <span className="block break-words text-sm font-bold text-[var(--color-ink)]">{row.value}</span>
                      {row.valueHindi && (
                        <span className="block text-xs text-[var(--color-ink-secondary)]">{row.valueHindi}</span>
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
            </>
          )}
          {result.source === 'local' && (
            <p className="mt-2 text-xs text-[var(--color-ink-tertiary)]">Sorted on this phone / इसी फ़ोन पर छाँटा</p>
          )}
        </div>
      )}

      {(onCancel || rows.length > 0) && (
        <div className="flex gap-3">
          {onCancel && (
            <Button variant="plain" size="lg" onClick={onCancel} className={rows.length > 0 ? '' : 'w-full'}>
              रद्द करें / Cancel
            </Button>
          )}
          {result && rows.length > 0 && (
            <Button
              size="lg"
              className="flex-1"
              onClick={() => onApply({ ...result.fields }, result.rawText)}
              icon={<Icon name="check" size={20} />}
            >
              यही भरें / Use this
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
