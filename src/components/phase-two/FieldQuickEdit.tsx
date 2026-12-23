import { useEffect, useState } from 'react';
import { Button, Sheet } from '../ui';
import { Icon } from './Icons';
import type { FamilyMember } from '../../lib/phase-two';
import { QUESTION_BY_KEY } from '../../lib/questions-schema';
import { shortLabel } from '../../lib/member-labels';

interface FieldQuickEditProps {
  member: FamilyMember | null;
  fieldKey: string | null;
  onClose: () => void;
  onSave: (fieldKey: string, value: string) => void;
}

/** One question at a time: big buttons for choices, one box for text. */
export default function FieldQuickEdit({ member, fieldKey, onClose, onSave }: FieldQuickEditProps) {
  const question = fieldKey ? QUESTION_BY_KEY[fieldKey] : undefined;
  const [value, setValue] = useState('');

  useEffect(() => {
    if (member && fieldKey) setValue(member.fields[fieldKey] || '');
  }, [member, fieldKey]);

  if (!member || !fieldKey || !question) return null;

  const choices = question.codeChips?.length
    ? question.codeChips.map(chip => ({ value: chip.value, label: chip.english, hint: chip.hindi }))
    : question.type === 'select' && question.options?.length
      ? question.options.map(option => ({ value: option, label: option.split(' / ')[0], hint: option.split(' / ')[1] || '' }))
      : [];
  const save = (next: string) => {
    onSave(fieldKey, next.trim());
    onClose();
  };
  const fieldClass = 'phase2-field w-full rounded-[var(--radius-md)] border bg-[var(--color-surface)] px-4 text-lg outline-none focus:ring-2 focus:ring-[var(--color-accent)]';

  return (
    <Sheet open onClose={onClose} title={shortLabel(question)} maxWidth="sm" className="phase2-sheet" panelClassName="phase2-sheet-panel" closeIcon={<Icon name="close" size={18} />}>
      <div className="space-y-4">
        <p className="text-sm text-[var(--color-ink-secondary)]">{question.hindi}</p>
        {choices.length > 0 ? (
          <div className="grid grid-cols-2 gap-2">
            {choices.map(choice => {
              const selected = value === choice.value;
              return (
                <button
                  key={`${choice.value}-${choice.label}`}
                  type="button"
                  onClick={() => save(choice.value)}
                  className={`min-h-14 rounded-[var(--radius-lg)] border px-3 py-2 text-left transition-colors ${selected ? 'border-[var(--color-accent)] bg-[var(--color-accent-tint)]' : 'border-[var(--color-hairline)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-2)]'}`}
                >
                  <span className="block text-[15px] font-bold">{choice.label}</span>
                  {choice.hint && <span className="block text-xs text-[var(--color-ink-secondary)]">{choice.hint}</span>}
                </button>
              );
            })}
          </div>
        ) : (
          <>
            {question.type === 'textarea' ? (
              <textarea value={value} onChange={e => setValue(e.target.value)} rows={3} autoFocus className={`${fieldClass} py-3`} placeholder={question.placeholder} />
            ) : (
              <input
                value={value}
                onChange={e => setValue(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') save(value); }}
                type={question.type === 'date' ? 'date' : 'text'}
                inputMode={question.type === 'number' || fieldKey === 'age' ? 'numeric' : undefined}
                autoFocus
                placeholder={question.placeholder}
                className={`${fieldClass} min-h-14`}
              />
            )}
            <Button fullWidth size="lg" onClick={() => save(value)} icon={<Icon name="check" size={18} />}>Save</Button>
          </>
        )}
        {value && (
          <button type="button" onClick={() => save('')} className="w-full text-center text-sm font-semibold text-[var(--color-ink-secondary)]">
            Clear answer
          </button>
        )}
      </div>
    </Sheet>
  );
}
