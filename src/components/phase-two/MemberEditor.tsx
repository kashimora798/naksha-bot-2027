import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Button, Sheet } from '../ui';
import { Icon } from './Icons';
import {
  ALL_MEMBER_FIELDS,
  MEMBER_SECTIONS,
  memberAge,
  memberName,
  nowIso,
  type FieldDefinition,
  type FamilyMember,
} from '../../lib/phase-two';

interface MemberEditorProps {
  member: FamilyMember | null;
  open: boolean;
  onClose: () => void;
  onSave: (member: FamilyMember) => void;
  onDelete?: (member: FamilyMember) => void;
}

export default function MemberEditor({ member, open, onClose, onSave, onDelete }: MemberEditorProps) {
  const [draft, setDraft] = useState<FamilyMember | null>(member);
  const [openSections, setOpenSections] = useState<Set<string>>(() => new Set(['identity']));

  useEffect(() => {
    if (member) {
      setDraft({ ...member, fields: { ...member.fields } });
      if (open) setOpenSections(new Set(['identity']));
    }
  }, [member, open]);

  const filledCount = useMemo(() => {
    if (!draft) return 0;
    return ALL_MEMBER_FIELDS.filter(field => draft.fields[field.key]?.trim() && draft.fields[field.key] !== '—').length;
  }, [draft]);

  if (!draft) return null;

  const updateField = (key: string, value: string) => {
    setDraft(previous => {
      if (!previous) return previous;
      const fields = { ...previous.fields, [key]: value };
      if (key === 'dateOfBirth') {
        const aged = { ...previous, fields };
        fields.age = memberAge(aged);
      }
      if (key === 'gender' || key === 'maritalStatus') {
        const candidate = { ...previous, fields };
        ALL_MEMBER_FIELDS.forEach(field => {
          if (field.conditional && !isFieldVisible(field, candidate)) fields[field.key] = '';
        });
      }
      return { ...previous, fields };
    });
  };

  const save = () => {
    const age = memberAge(draft);
    onSave({
      ...draft,
      fields: { ...draft.fields, age: age === '—' ? draft.fields.age : age },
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

  return (
    <Sheet open={open} onClose={onClose} title={`Edit ${memberName(draft)}`} maxWidth="4xl" className="phase2-sheet" panelClassName="phase2-sheet-panel" closeIcon={<Icon name="close" size={18} />}>
      <div className="phase2-sheet-content space-y-5">
        <div className="phase2-soft-panel flex items-center gap-3 p-4">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white text-sm font-black text-[var(--color-accent)]">
            {initials(memberName(draft))}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="truncate text-sm font-bold text-[var(--color-ink)]">{memberName(draft)}</h3>
              {draft.isHead && <span className="rounded-full bg-white px-2 py-0.5 text-[10px] font-bold text-[var(--color-accent)]">Head of household</span>}
            </div>
            <p className="mt-1 text-xs text-[var(--color-ink-secondary)]">{filledCount} of {ALL_MEMBER_FIELDS.length} fields filled · review before saving</p>
          </div>
          <span className="hidden rounded-full bg-white px-2.5 py-1 text-[10px] font-bold capitalize text-[var(--color-ink-secondary)] sm:inline">{draft.source}</span>
        </div>

        <div className="flex items-center gap-2 rounded-[var(--radius-md)] bg-[var(--color-surface-2)] px-3 py-2 text-[11px] leading-relaxed text-[var(--color-ink-secondary)]">
          <Icon name="info" size={15} className="shrink-0" />
          Age is calculated in completed years from the date of birth. Fields marked as conditional appear only for the applicable family member.
        </div>

        <div className="space-y-2.5">
          {MEMBER_SECTIONS.map((section, sectionIndex) => {
            const isOpen = openSections.has(section.id);
            const sectionFilled = section.fields.filter(field => draft.fields[field.key]?.trim() && draft.fields[field.key] !== '—').length;
            return (
              <section key={section.id} className="overflow-hidden rounded-[var(--radius-lg)] border border-[var(--color-hairline)] bg-[var(--color-surface)]">
                <button
                  type="button"
                  onClick={() => toggleSection(section.id)}
                  className="flex w-full items-center gap-3 px-4 py-3.5 text-left transition-colors hover:bg-[var(--color-surface-2)]"
                  aria-expanded={isOpen}
                >
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--color-surface-2)] text-[11px] font-black text-[var(--color-accent)]">{sectionIndex + 1}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-bold text-[var(--color-ink)]">{section.title}</span>
                    <span className="mt-0.5 block text-[11px] text-[var(--color-ink-tertiary)]">{section.englishTitle} · {sectionFilled}/{section.fields.length}</span>
                  </span>
                  <Icon name="chevron" size={17} className={`shrink-0 text-[var(--color-ink-tertiary)] transition-transform ${isOpen ? 'rotate-90' : ''}`} />
                </button>
                {isOpen && (
                  <div className="border-t border-[var(--color-hairline)] px-4 py-4">
                    <p className="mb-4 text-xs leading-relaxed text-[var(--color-ink-secondary)]">{section.description}</p>
                    <div className="grid gap-4 sm:grid-cols-2">
                      {section.fields.map(field => (
                        <MemberField
                          key={field.key}
                          definition={field}
                          value={draft.fields[field.key] || ''}
                          visible={isFieldVisible(field, draft)}
                          onChange={value => updateField(field.key, value)}
                        />
                      ))}
                    </div>
                  </div>
                )}
              </section>
            );
          })}
        </div>

        <div className="rounded-[var(--radius-xl)] border border-[var(--color-hairline)] bg-[var(--color-surface-2)] p-4">
          <div className="mb-3 flex items-center justify-between gap-3">
            <div>
              <p className="text-sm font-bold text-[var(--color-ink)]">Save this member</p>
              <p className="mt-0.5 text-[11px] text-[var(--color-ink-secondary)]">Swipe the handle to the right, or tap Save.</p>
            </div>
            <Icon name="arrow-right" size={20} className="text-[var(--color-accent)]" />
          </div>
          <SwipeToSave onSave={save} />
          <div className="mt-3 flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
            <div>
              {onDelete && !draft.isHead && (
                <Button variant="plain" className="text-[var(--color-danger)]" onClick={() => onDelete(draft)} icon={<Icon name="trash" size={15} />}>Remove member</Button>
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

function MemberField({ definition, value, visible, onChange }: {
  definition: FieldDefinition;
  value: string;
  visible: boolean;
  onChange: (value: string) => void;
}) {
  if (!visible) {
    return (
      <div className="rounded-[var(--radius-md)] bg-[var(--color-surface-2)] px-3 py-2.5 text-[11px] leading-relaxed text-[var(--color-ink-tertiary)] sm:col-span-2">
        {definition.hindi} — not applicable for this member based on the gender and marital status above.
      </div>
    );
  }

  const id = `member-field-${definition.key}`;
  const label = (
    <label htmlFor={id} className="block text-xs font-semibold leading-relaxed text-[var(--color-ink-secondary)]">
      {definition.hindi}
      <span className="mt-0.5 block text-[10px] font-normal text-[var(--color-ink-tertiary)]">{definition.english}</span>
    </label>
  );
  const help = definition.help && <p className="text-[10px] leading-relaxed text-[var(--color-ink-tertiary)]">{definition.help}</p>;
  const common = `phase2-field w-full rounded-[var(--radius-md)] border bg-[var(--color-surface)] px-3 text-sm text-[var(--color-ink)] outline-none transition-shadow placeholder:text-[var(--color-ink-tertiary)] focus:ring-2 focus:ring-[var(--color-accent)]`;

  return (
    <div className={`flex min-w-0 flex-col gap-1.5 ${definition.type === 'textarea' ? 'sm:col-span-2' : ''}`}>
      {label}
      {definition.type === 'select' ? (
        <select id={id} value={value} onChange={event => onChange(event.target.value)} className={`${common} min-h-11 py-2.5`}>
          <option value="">Select an option</option>
          {withCurrentValue(definition.options || [], value).map(option => <option key={option} value={option}>{option}</option>)}
        </select>
      ) : definition.type === 'textarea' ? (
        <textarea id={id} value={value} onChange={event => onChange(event.target.value)} rows={2} placeholder={definition.placeholder} className={`${common} resize-y py-2.5 leading-relaxed`} />
      ) : (
        <input
          id={id}
          type={definition.type === 'date' ? 'date' : definition.type === 'number' ? 'number' : 'text'}
          inputMode={definition.type === 'number' ? 'numeric' : undefined}
          min={definition.type === 'number' ? 0 : undefined}
          max={definition.key === 'dateOfBirth' ? new Date().toISOString().slice(0, 10) : undefined}
          value={value}
          onChange={event => onChange(event.target.value)}
          placeholder={definition.placeholder}
          autoComplete="off"
          className={`${common} min-h-11 py-2.5`}
        />
      )}
      {help}
    </div>
  );
}

function withCurrentValue(options: string[], value: string): string[] {
  if (!value || options.includes(value)) return options;
  return [...options, value];
}

function isFieldVisible(field: FieldDefinition, member: FamilyMember): boolean {
  if (!field.conditional) return true;
  const isFemale = member.fields.gender === 'Female';
  const marital = member.fields.maritalStatus;
  if (field.conditional === 'married-woman') return isFemale && marital === 'Currently married';
  return isFemale && ['Currently married', 'Widowed', 'Divorced', 'Separated'].includes(marital);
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
      <div className="absolute inset-y-0 left-0 bg-[var(--color-accent-tint)] transition-[width] duration-100" style={{ width: `${Math.min(100, (offset / 180) * 100)}%` }} />
      <span className="absolute inset-0 flex items-center justify-center text-xs font-bold text-[var(--color-ink-secondary)]">Swipe right to save <Icon name="arrow-right" size={14} className="ml-2" /></span>
      <div
        className="absolute left-1 top-1 flex h-12 w-12 items-center justify-center rounded-full bg-[var(--color-accent)] text-white shadow-md transition-transform duration-100"
        style={{ transform: `translateX(${offset}px)` }}
      >
        <Icon name="check" size={21} />
      </div>
    </div>
  );
}
