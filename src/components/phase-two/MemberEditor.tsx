import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Button, Sheet } from '../ui';
import { Icon } from './Icons';
import {
  memberAge,
  memberName,
  nowIso,
  type FamilyMember,
} from '../../lib/phase-two';
import {
  ALL_40_QUESTIONS,
  clearSkippedDependentFields,
  computeMemberCompletion,
  evaluateQuestionVisibility,
  QUESTION_SECTIONS,
  type QuestionDefinition,
} from '../../lib/questions-schema';
import {
  createLocalSpeechSession,
  isSpeechRecognitionSupported,
  type LocalSpeechController,
  type SpeechLocale,
} from '../../lib/local-work-parser';

interface MemberEditorProps {
  member: FamilyMember | null;
  open: boolean;
  sensitiveIdRetentionAuthorized?: boolean;
  canDelete?: boolean;
  onClose: () => void;
  onSave: (member: FamilyMember) => void;
  onDelete?: (member: FamilyMember) => void;
}

type EditorMode = 'cards' | 'sections';

export default function MemberEditor({
  member,
  open,
  sensitiveIdRetentionAuthorized = false,
  canDelete = true,
  onClose,
  onSave,
  onDelete,
}: MemberEditorProps) {
  const [draft, setDraft] = useState<FamilyMember | null>(member);
  const [mode, setMode] = useState<EditorMode>('cards');
  const [cardIndex, setCardIndex] = useState(0);
  const [showUnansweredOnly, setShowUnansweredOnly] = useState(false);
  const [openSections, setOpenSections] = useState<Set<string>>(() => new Set(['identity']));

  // Inline local dictation for active card field
  const speechSupported = isSpeechRecognitionSupported();
  const [speechLocale, setSpeechLocale] = useState<SpeechLocale>('hi-IN');
  const [dictatingKey, setDictatingKey] = useState<string | null>(null);
  const [dictationNotice, setDictationNotice] = useState('');
  const speechRef = useRef<LocalSpeechController | null>(null);

  const stopFieldDictation = () => {
    speechRef.current?.stop();
    speechRef.current = null;
    setDictatingKey(null);
  };

  useEffect(() => {
    if (member) {
      setDraft({ ...member, fields: { ...member.fields } });
      if (open) {
        setOpenSections(new Set(['identity']));
        setCardIndex(0);
        setShowUnansweredOnly(false);
        setDictationNotice('');
        stopFieldDictation();
      }
    }
    return () => {
      speechRef.current?.abort();
      speechRef.current = null;
    };
  }, [member, open]);

  const completion = useMemo(() => {
    if (!draft) return null;
    return computeMemberCompletion(draft);
  }, [draft]);

  const visibleCardQuestions = useMemo(() => {
    if (!draft) return [];
    const applicable = ALL_40_QUESTIONS.filter(q => evaluateQuestionVisibility(q, draft).visible);
    if (!showUnansweredOnly) return applicable;
    const unanswered = applicable.filter(q => {
      const val = draft.fields[q.key]?.trim();
      return !val || val === '—';
    });
    return unanswered.length > 0 ? unanswered : applicable;
  }, [draft, showUnansweredOnly]);

  const safeCardIndex = Math.min(cardIndex, Math.max(0, visibleCardQuestions.length - 1));
  const activeQuestion = visibleCardQuestions[safeCardIndex] || null;

  if (!draft || !completion) return null;

  const updateField = (key: string, value: string) => {
    setDraft(previous => {
      if (!previous) return previous;
      let fields = { ...previous.fields, [key]: value };
      if (key === 'dateOfBirth') {
        const aged = { ...previous, fields };
        if (!value.trim()) {
          fields.age = '';
        } else {
          const computed = memberAge(aged);
          fields.age = computed === '—' ? '' : computed;
        }
      }
      fields = clearSkippedDependentFields({ ...previous, fields }, key);
      return { ...previous, fields };
    });
  };

  const toggleFieldDictation = (fieldKey: string) => {
    if (dictatingKey === fieldKey) {
      stopFieldDictation();
      return;
    }
    stopFieldDictation();
    setDictationNotice('');

    const controller = createLocalSpeechSession(
      speechLocale,
      {
        onFinal: text => {
          setDraft(previous => {
            if (!previous) return previous;
            const current = (previous.fields[fieldKey] || '').trim();
            const merged = current ? `${current} ${text}` : text;
            return { ...previous, fields: { ...previous.fields, [fieldKey]: merged } };
          });
        },
        onError: msg => {
          setDictationNotice(msg);
          setDictatingKey(null);
        },
        onEnd: () => {
          setDictatingKey(null);
        },
      },
      false,
    );

    if (!controller) {
      setDictationNotice('Voice input is not supported in this browser.');
      return;
    }
    speechRef.current = controller;
    setDictatingKey(fieldKey);
    controller.start();
  };

  const save = () => {
    stopFieldDictation();
    const computedAge = memberAge(draft);
    const cleanedManualAge = draft.fields.age?.trim() === '—' ? '' : draft.fields.age?.trim() || '';
    onSave({
      ...draft,
      fields: {
        ...draft.fields,
        age: computedAge === '—' ? cleanedManualAge : computedAge,
      },
      updatedAt: nowIso(),
    });
  };

  const toggleSection = (id: string) => {
    setOpenSections(previous => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const jumpToSectionFirstCard = (sectionId: string) => {
    const idx = visibleCardQuestions.findIndex(q => q.sectionId === sectionId);
    if (idx >= 0) setCardIndex(idx);
  };

  return (
    <Sheet
      open={open}
      onClose={() => {
        stopFieldDictation();
        onClose();
      }}
      title={`Edit ${memberName(draft)}`}
      maxWidth="4xl"
      className="phase2-sheet"
      panelClassName="phase2-sheet-panel"
      closeIcon={<Icon name="close" size={18} />}
    >
      <div className="phase2-sheet-content space-y-5">
        {/* Member summary & Q1-Q40 progress */}
        <div className="phase2-soft-panel space-y-3 p-4">
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white text-sm font-black text-[var(--color-accent)]">
              {initials(memberName(draft))}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="truncate text-sm font-bold text-[var(--color-ink)]">{memberName(draft)}</h3>
                {draft.isHead && (
                  <span className="rounded-full bg-white px-2 py-0.5 text-[10px] font-bold text-[var(--color-accent)]">
                    Head of household
                  </span>
                )}
              </div>
              <p className="mt-1 text-xs text-[var(--color-ink-secondary)]">
                {completion.filledCount} of {completion.applicableCount} applicable Q1–Q40 fields filled ({completion.percent}%)
                {completion.skippedCount > 0 ? ` · ${completion.skippedCount} skipped by rules` : ''}
              </p>
            </div>
            <span className="hidden rounded-full bg-white px-2.5 py-1 text-[10px] font-bold capitalize text-[var(--color-ink-secondary)] sm:inline">
              {draft.source}
            </span>
          </div>

          <div className="h-2 overflow-hidden rounded-full bg-white/80">
            <div
              className="h-full rounded-full bg-[var(--color-accent)] transition-[width] duration-300"
              style={{ width: `${completion.percent}%` }}
            />
          </div>

          {/* Mode switch: Mobile Card Stepper vs Full Sections */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="inline-flex rounded-full border border-[var(--color-hairline)] bg-white p-0.5 text-xs font-bold">
              <button
                type="button"
                onClick={() => setMode('cards')}
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 transition-colors ${
                  mode === 'cards' ? 'bg-[var(--color-accent)] text-white' : 'text-[var(--color-ink-secondary)]'
                }`}
              >
                <Icon name="cards" size={14} />
                Card mode (Q1–Q40)
              </button>
              <button
                type="button"
                onClick={() => setMode('sections')}
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 transition-colors ${
                  mode === 'sections' ? 'bg-[var(--color-accent)] text-white' : 'text-[var(--color-ink-secondary)]'
                }`}
              >
                <Icon name="menu" size={14} />
                All sections
              </button>
            </div>

            {mode === 'cards' && (
              <div className="flex items-center gap-2">
                {speechSupported && (
                  <button
                    type="button"
                    onClick={() => {
                      stopFieldDictation();
                      setSpeechLocale(prev => (prev === 'hi-IN' ? 'en-IN' : 'hi-IN'));
                    }}
                    className="rounded-full border border-[var(--color-hairline)] bg-white px-2.5 py-1 text-[11px] font-bold text-[var(--color-ink-secondary)]"
                    title="Switch voice dictation language"
                  >
                    Mic: {speechLocale === 'hi-IN' ? 'हिंदी' : 'English'}
                  </button>
                )}
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-semibold text-[var(--color-ink-secondary)]">
                  <input
                    type="checkbox"
                    checked={showUnansweredOnly}
                    onChange={e => {
                      setShowUnansweredOnly(e.target.checked);
                      setCardIndex(0);
                    }}
                    className="h-3.5 w-3.5 accent-[var(--color-accent)]"
                  />
                  Unanswered only
                </label>
              </div>
            )}
          </div>
        </div>

        {/* ── MODE A: Guided Mobile Card Editor (Q1–Q40) ── */}
        {mode === 'cards' && activeQuestion && (
          <div className="space-y-3">
            {/* Section quick-jump pills */}
            <div className="flex gap-1.5 overflow-x-auto pb-1">
              {QUESTION_SECTIONS.map(sec => {
                const isActiveSec = sec.id === activeQuestion.sectionId;
                return (
                  <button
                    key={sec.id}
                    type="button"
                    onClick={() => jumpToSectionFirstCard(sec.id)}
                    className={`shrink-0 rounded-full border px-3 py-1 text-[11px] font-bold transition-colors ${
                      isActiveSec
                        ? 'border-[var(--color-accent)] bg-[var(--color-accent-tint)] text-[var(--color-accent)]'
                        : 'border-[var(--color-hairline)] bg-[var(--color-surface)] text-[var(--color-ink-secondary)] hover:bg-[var(--color-surface-2)]'
                    }`}
                  >
                    {sec.questionRange} · {sec.englishTitle}
                  </button>
                );
              })}
            </div>

            {/* Single focused mobile question card */}
            <div className="rounded-[var(--radius-xl)] border border-[var(--color-hairline)] bg-[var(--color-surface)] p-5 shadow-xs">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="rounded-full bg-[var(--color-accent)] px-2.5 py-0.5 text-[11px] font-black text-white">
                    {activeQuestion.qHindi} · {activeQuestion.qCode}
                  </span>
                  <span className="text-[11px] font-semibold text-[var(--color-ink-tertiary)]">
                    Page {activeQuestion.pdfPage}/2 · {activeQuestion.sectionEnglishTitle}
                  </span>
                </div>
                <span className="text-xs font-bold text-[var(--color-ink-secondary)]">
                  Card {safeCardIndex + 1} / {visibleCardQuestions.length}
                </span>
              </div>

              <MemberField
                definition={activeQuestion}
                value={draft.fields[activeQuestion.key] || ''}
                visible
                sensitiveIdRetentionAuthorized={sensitiveIdRetentionAuthorized}
                speechSupported={speechSupported && activeQuestion.sectionId === 'work'}
                isDictating={dictatingKey === activeQuestion.key}
                onToggleDictation={() => toggleFieldDictation(activeQuestion.key)}
                onChange={value => updateField(activeQuestion.key, value)}
              />

              {dictationNotice && (
                <p className="mt-2 text-xs text-amber-700">{dictationNotice}</p>
              )}

              <div className="mt-5 flex items-center justify-between gap-2 border-t border-[var(--color-hairline)] pt-4">
                <Button
                  size="sm"
                  variant="plain"
                  disabled={safeCardIndex === 0}
                  onClick={() => {
                    stopFieldDictation();
                    setCardIndex(i => Math.max(0, i - 1));
                  }}
                  icon={<Icon name="arrow-left" size={15} />}
                >
                  Previous
                </Button>
                <span className="text-[11px] text-[var(--color-ink-tertiary)]">
                  {draft.fields[activeQuestion.key]?.trim() ? 'Answered' : 'Optional / blank'}
                </span>
                <Button
                  size="sm"
                  variant={safeCardIndex < visibleCardQuestions.length - 1 ? 'filled' : 'tinted'}
                  disabled={safeCardIndex >= visibleCardQuestions.length - 1}
                  onClick={() => {
                    stopFieldDictation();
                    setCardIndex(i => Math.min(visibleCardQuestions.length - 1, i + 1));
                  }}
                  icon={<Icon name="arrow-right" size={15} />}
                >
                  Next card
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* ── MODE B: Full Accordion Sections View ── */}
        {mode === 'sections' && (
          <>
            <div className="flex items-center gap-2 rounded-[var(--radius-md)] bg-[var(--color-surface-2)] px-3 py-2 text-[11px] leading-relaxed text-[var(--color-ink-secondary)]">
              <Icon name="info" size={15} className="shrink-0" />
              Age is calculated in completed years from the date of birth (0 for infants under 1 year). Skip rules hide non-applicable questions automatically.
            </div>

            <div className="space-y-2.5">
              {QUESTION_SECTIONS.map((section, sectionIndex) => {
                const isOpen = openSections.has(section.id);
                const applicableInSec = section.questions.filter(q => evaluateQuestionVisibility(q, draft).visible);
                const sectionFilled = applicableInSec.filter(
                  q => draft.fields[q.key]?.trim() && draft.fields[q.key] !== '—',
                ).length;

                return (
                  <section
                    key={section.id}
                    className="overflow-hidden rounded-[var(--radius-lg)] border border-[var(--color-hairline)] bg-[var(--color-surface)]"
                  >
                    <button
                      type="button"
                      onClick={() => toggleSection(section.id)}
                      className="flex w-full items-center gap-3 px-4 py-3.5 text-left transition-colors hover:bg-[var(--color-surface-2)]"
                      aria-expanded={isOpen}
                    >
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--color-surface-2)] text-[11px] font-black text-[var(--color-accent)]">
                        {sectionIndex + 1}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-bold text-[var(--color-ink)]">
                          {section.title}{' '}
                          <span className="ml-1 text-[11px] font-semibold text-[var(--color-accent)]">
                            ({section.questionRange})
                          </span>
                        </span>
                        <span className="mt-0.5 block text-[11px] text-[var(--color-ink-tertiary)]">
                          {section.englishTitle} · {sectionFilled}/{applicableInSec.length}
                        </span>
                      </span>
                      <Icon
                        name="chevron"
                        size={17}
                        className={`shrink-0 text-[var(--color-ink-tertiary)] transition-transform ${isOpen ? 'rotate-90' : ''}`}
                      />
                    </button>
                    {isOpen && (
                      <div className="border-t border-[var(--color-hairline)] px-4 py-4">
                        <p className="mb-4 text-xs leading-relaxed text-[var(--color-ink-secondary)]">
                          {section.description}
                        </p>
                        <div className="grid gap-4 sm:grid-cols-2">
                          {section.questions.map(question => {
                            const vis = evaluateQuestionVisibility(question, draft);
                            return (
                              <MemberField
                                key={question.key}
                                definition={question}
                                value={draft.fields[question.key] || ''}
                                visible={vis.visible}
                                skipReason={vis.skipReason}
                                sensitiveIdRetentionAuthorized={sensitiveIdRetentionAuthorized}
                                speechSupported={speechSupported && question.sectionId === 'work'}
                                isDictating={dictatingKey === question.key}
                                onToggleDictation={() => toggleFieldDictation(question.key)}
                                onChange={value => updateField(question.key, value)}
                              />
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </section>
                );
              })}
            </div>
          </>
        )}

        {/* Save footer */}
        <div className="rounded-[var(--radius-xl)] border border-[var(--color-hairline)] bg-[var(--color-surface-2)] p-4">
          <div className="mb-3 flex items-center justify-between gap-3">
            <div>
              <p className="text-sm font-bold text-[var(--color-ink)]">Save this member</p>
              <p className="mt-0.5 text-[11px] text-[var(--color-ink-secondary)]">
                Swipe the handle to the right, or tap Save.
              </p>
            </div>
            <Icon name="arrow-right" size={20} className="text-[var(--color-accent)]" />
          </div>
          <SwipeToSave onSave={save} />
          <div className="mt-3 flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
            <div>
              {onDelete && canDelete && (
                <Button
                  variant="plain"
                  className="text-[var(--color-danger)]"
                  onClick={() => onDelete(draft)}
                  icon={<Icon name="trash" size={15} />}
                >
                  Remove member
                </Button>
              )}
            </div>
            <div className="flex gap-2">
              <Button variant="plain" onClick={onClose}>Cancel</Button>
              <Button onClick={save} icon={<Icon name="check" size={16} />}>Save member</Button>
            </div>
          </div>
        </div>
      </div>
    </Sheet>
  );
}

function MemberField({
  definition,
  value,
  visible,
  skipReason,
  sensitiveIdRetentionAuthorized,
  speechSupported,
  isDictating,
  onToggleDictation,
  onChange,
}: {
  definition: QuestionDefinition;
  value: string;
  visible: boolean;
  skipReason?: string;
  sensitiveIdRetentionAuthorized: boolean;
  speechSupported: boolean;
  isDictating: boolean;
  onToggleDictation: () => void;
  onChange: (value: string) => void;
}) {
  if (!visible) {
    return (
      <div className="rounded-[var(--radius-md)] bg-[var(--color-surface-2)] px-3 py-2.5 text-[11px] leading-relaxed text-[var(--color-ink-tertiary)] sm:col-span-2">
        <span className="font-bold">{definition.qHindi} ({definition.qCode}):</span> {definition.hindi} —{' '}
        {skipReason || 'not applicable for this member.'}
      </div>
    );
  }

  const id = `member-field-${definition.key}`;
  const supportsVoiceInput =
    speechSupported && definition.type !== 'select' && definition.type !== 'date' && !definition.sensitiveId;

  const common = `phase2-field w-full rounded-[var(--radius-md)] border bg-[var(--color-surface)] px-3 text-sm text-[var(--color-ink)] outline-none transition-shadow placeholder:text-[var(--color-ink-tertiary)] focus:ring-2 focus:ring-[var(--color-accent)]`;

  return (
    <div className={`flex min-w-0 flex-col gap-2 ${definition.type === 'textarea' ? 'sm:col-span-2' : ''}`}>
      <div className="flex items-start justify-between gap-2">
        <label htmlFor={id} className="block text-xs font-semibold leading-relaxed text-[var(--color-ink-secondary)]">
          <span className="mr-1.5 inline-block rounded bg-[var(--color-surface-2)] px-1.5 py-0.5 text-[10px] font-black text-[var(--color-accent)]">
            {definition.qHindi}
          </span>
          {definition.hindi}
          <span className="mt-0.5 block text-[10px] font-normal text-[var(--color-ink-tertiary)]">
            {definition.qCode} · {definition.english}
          </span>
        </label>

        {supportsVoiceInput && (
          <button
            type="button"
            onClick={onToggleDictation}
            className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-[10px] font-bold transition-colors ${
              isDictating
                ? 'border-rose-300 bg-rose-50 text-rose-700'
                : 'border-[var(--color-hairline)] bg-white text-[var(--color-ink-secondary)] hover:border-[var(--color-accent)]'
            }`}
            title="Dictate this field locally"
          >
            <Icon name="mic" size={12} />
            {isDictating ? 'Stop' : 'Speak'}
          </button>
        )}
      </div>

      {definition.sensitiveId && !sensitiveIdRetentionAuthorized && (
        <div className="flex items-center gap-1.5 rounded-[var(--radius-sm)] bg-amber-50 px-2.5 py-1.5 text-[10px] font-medium text-amber-800">
          <Icon name="shield" size={12} className="shrink-0" />
          Stored &amp; exported masked by default unless retention is explicitly authorized.
        </div>
      )}

      {definition.type === 'select' ? (
        <select
          id={id}
          value={value}
          onChange={event => onChange(event.target.value)}
          className={`${common} min-h-11 py-2.5`}
        >
          <option value="">Select an option</option>
          {withCurrentValue(definition.options || [], value).map(option => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      ) : definition.type === 'textarea' ? (
        <textarea
          id={id}
          value={value}
          onChange={event => onChange(event.target.value)}
          rows={2}
          placeholder={definition.voicePromptHint || definition.placeholder}
          className={`${common} resize-y py-2.5 leading-relaxed`}
        />
      ) : (
        <input
          id={id}
          type={definition.type === 'date' ? 'date' : definition.type === 'number' ? 'number' : 'text'}
          inputMode={definition.type === 'number' ? 'numeric' : undefined}
          min={definition.type === 'number' ? 0 : undefined}
          max={definition.key === 'dateOfBirth' ? new Date().toISOString().slice(0, 10) : undefined}
          value={value}
          onChange={event => onChange(event.target.value)}
          placeholder={definition.voicePromptHint || definition.placeholder}
          autoComplete="off"
          className={`${common} min-h-11 py-2.5`}
        />
      )}

      {/* Official Legal-size PDF numeric code quick-tap chips */}
      {definition.codeChips && definition.codeChips.length > 0 && (
        <div className="flex flex-wrap gap-1.5 pt-0.5">
          {definition.codeChips.map(chip => {
            const active = value === chip.value;
            return (
              <button
                key={`${chip.code}-${chip.value}`}
                type="button"
                onClick={() => onChange(chip.value)}
                className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                  active
                    ? 'border-[var(--color-accent)] bg-[var(--color-accent)] text-white'
                    : 'border-[var(--color-hairline)] bg-[var(--color-surface-2)] text-[var(--color-ink-secondary)] hover:border-[var(--color-accent)]'
                }`}
              >
                <span className="mr-1 opacity-75">{chip.code}</span>
                {chip.hindi}
              </button>
            );
          })}
        </div>
      )}

      {definition.help && (
        <p className="text-[10px] leading-relaxed text-[var(--color-ink-tertiary)]">{definition.help}</p>
      )}
    </div>
  );
}

function withCurrentValue(options: string[], value: string): string[] {
  if (!value || options.includes(value)) return options;
  return [...options, value];
}

function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase() || '—';
}

function SwipeToSave({ onSave }: { onSave: () => void }) {
  const [offset, setOffset] = useState(0);
  const [dragging, setDragging] = useState(false);
  const startX = useRef(0);
  const currentOffset = useRef(0);

  const begin = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    startX.current = event.clientX;
    currentOffset.current = 0;
    setDragging(true);
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const move = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    const next = Math.max(0, Math.min(180, event.clientX - startX.current));
    currentOffset.current = next;
    setOffset(next);
  };
  const end = () => {
    if (!dragging) return;
    setDragging(false);
    if (currentOffset.current >= 100) {
      setOffset(180);
      onSave();
    } else {
      setOffset(0);
    }
    currentOffset.current = 0;
  };

  return (
    <div
      className="swipe-save relative h-14 select-none overflow-hidden rounded-full border border-[var(--color-hairline)] bg-white"
      onPointerDown={begin}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      onPointerLeave={end}
      role="group"
      aria-label="Swipe right to save this member"
    >
      <div
        className="absolute inset-y-0 left-0 bg-[var(--color-accent-tint)] transition-[width] duration-100"
        style={{ width: `${Math.min(100, (offset / 180) * 100)}%` }}
      />
      <span className="absolute inset-0 flex items-center justify-center text-xs font-bold text-[var(--color-ink-secondary)]">
        Swipe right to save <Icon name="arrow-right" size={14} className="ml-2" />
      </span>
      <div
        className="absolute left-1 top-1 flex h-12 w-12 items-center justify-center rounded-full bg-[var(--color-accent)] text-white shadow-md transition-transform duration-100"
        style={{ transform: `translateX(${offset}px)` }}
      >
        <Icon name="check" size={21} />
      </div>
    </div>
  );
}
