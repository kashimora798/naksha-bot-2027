import { useEffect, useState } from 'react';
import { Button, Sheet } from '../ui';
import { Icon } from './Icons';
import { createMember, type FamilyMember } from '../../lib/phase-two';
import { QUESTION_BY_KEY } from '../../lib/questions-schema';
import { KINSHIP_LABELS } from '../../lib/family-tree';

interface QuickAddPersonProps {
  open: boolean;
  /** The first person of a new family is always the head. */
  asHead: boolean;
  onClose: () => void;
  onSave: (member: FamilyMember) => void;
}

const GENDERS = [
  { value: 'Male', label: 'Male', hint: 'पुरुष' },
  { value: 'Female', label: 'Female', hint: 'महिला' },
  { value: 'Other', label: 'Other', hint: 'अन्य' },
];

/** Four answers to add a person: name, relation, gender, age. Everything else is on their card. */
export default function QuickAddPerson({ open, asHead, onClose, onSave }: QuickAddPersonProps) {
  const [name, setName] = useState('');
  const [relation, setRelation] = useState('');
  const [gender, setGender] = useState('');
  const [age, setAge] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setName('');
    setRelation(asHead ? KINSHIP_LABELS.head : '');
    setGender('');
    setAge('');
    setError('');
  }, [open, asHead]);

  const relationChoices = (QUESTION_BY_KEY.relationToHead?.codeChips || [])
    .filter(chip => chip.english !== 'Head')
    .map(chip => ({ value: chip.value, label: chip.english, hint: chip.hindi }));

  const submit = () => {
    if (!name.trim()) {
      setError('Write the person’s name.');
      return;
    }
    if (!asHead && !relation) {
      setError('Choose how this person is related to the head.');
      return;
    }
    if (age && !/^\d{1,3}$/.test(age.trim())) {
      setError('Age should be a number in years (0 for a baby).');
      return;
    }
    const member = createMember(asHead, 'manual');
    member.fields = {
      ...member.fields,
      name: name.trim(),
      relationToHead: asHead ? KINSHIP_LABELS.head : relation,
      gender,
      age: age.trim(),
    };
    onSave(member);
  };

  const chip = (selected: boolean) =>
    `min-h-12 rounded-[var(--radius-lg)] border px-3 py-2 text-left transition-colors ${selected ? 'border-[var(--color-accent)] bg-[var(--color-accent-tint)]' : 'border-[var(--color-hairline)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-2)]'}`;

  return (
    <Sheet open={open} onClose={onClose} title={asHead ? 'Head of family · मुखिया' : 'Add person · सदस्य जोड़ें'} maxWidth="sm" className="phase2-sheet" panelClassName="phase2-sheet-panel" closeIcon={<Icon name="close" size={18} />}>
      <div className="space-y-5">
        <label className="block">
          <span className="text-sm font-bold">Name · नाम</span>
          <input
            value={name}
            onChange={e => { setName(e.target.value); setError(''); }}
            autoFocus
            className="phase2-field mt-1.5 min-h-14 w-full rounded-[var(--radius-md)] border bg-[var(--color-surface)] px-4 text-lg outline-none focus:ring-2 focus:ring-[var(--color-accent)]"
          />
        </label>

        {!asHead && (
          <div>
            <p className="text-sm font-bold">Relation to head · मुखिया से संबंध</p>
            <div className="mt-1.5 grid grid-cols-2 gap-2 sm:grid-cols-3">
              {relationChoices.map(choice => (
                <button key={`${choice.value}-${choice.label}`} type="button" onClick={() => { setRelation(choice.value); setError(''); }} className={chip(relation === choice.value)}>
                  <span className="block text-[15px] font-bold">{choice.label}</span>
                  <span className="block text-xs text-[var(--color-ink-secondary)]">{choice.hint}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="grid grid-cols-[1fr_auto] items-end gap-3">
          <div>
            <p className="text-sm font-bold">Gender · लिंग</p>
            <div className="mt-1.5 grid grid-cols-3 gap-2">
              {GENDERS.map(option => (
                <button key={option.value} type="button" onClick={() => setGender(option.value)} className={chip(gender === option.value)}>
                  <span className="block text-sm font-bold">{option.label}</span>
                  <span className="block text-xs text-[var(--color-ink-secondary)]">{option.hint}</span>
                </button>
              ))}
            </div>
          </div>
          <label className="block w-24">
            <span className="text-sm font-bold">Age · आयु</span>
            <input
              value={age}
              onChange={e => { setAge(e.target.value.replace(/[^\d]/g, '').slice(0, 3)); setError(''); }}
              inputMode="numeric"
              placeholder="yrs"
              className="phase2-field mt-1.5 min-h-12 w-full rounded-[var(--radius-md)] border bg-[var(--color-surface)] px-3 text-center text-lg outline-none focus:ring-2 focus:ring-[var(--color-accent)]"
            />
          </label>
        </div>

        {error && <p className="text-sm font-semibold text-[var(--color-danger)]">{error}</p>}
        <Button fullWidth size="lg" onClick={submit} icon={<Icon name="check" size={18} />}>Save</Button>
        <p className="text-center text-xs text-[var(--color-ink-tertiary)]">Other details can be added on the person’s card.</p>
      </div>
    </Sheet>
  );
}
