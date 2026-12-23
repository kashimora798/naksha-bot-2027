import { useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { Icon } from './Icons';
import { memberName, type FamilyMember } from '../../lib/phase-two';
import { isSensitiveIdField, maskSensitiveIdentifier } from '../../lib/phase-two-privacy';
import { memberCardRows, memberSubtitle, type MemberCardRow } from '../../lib/member-labels';

interface MemberFlashcardProps {
  member: FamilyMember;
  /** A scanned person that is not saved yet. The tick saves it. */
  isDraft?: boolean;
  /** Labels of merged source documents (e.g. ['Aadhaar Card', 'Voter ID (EPIC)']). */
  sourceDocLabels?: string[];
  onCorrect: () => void;
  onSkip: () => void;
  onEditField: (key: string) => void;
  onDescribeWork: () => void;
  onMore: () => void;
}

const SWIPE_DONE = 110;

/**
 * One person on one card: name on top, every answer as a row below.
 * Swipe right (or press the tick) when everything is correct.
 */
export default function MemberFlashcard({ member, isDraft = false, sourceDocLabels = [], onCorrect, onSkip, onEditField, onDescribeWork, onMore }: MemberFlashcardProps) {
  const [offset, setOffset] = useState(0);
  const [leaving, setLeaving] = useState<'right' | 'left' | null>(null);
  const drag = useRef<{ x: number; y: number; active: boolean; horizontal: boolean | null; moved: boolean }>({ x: 0, y: 0, active: false, horizontal: null, moved: false });

  const rows = memberCardRows(member);
  const workRows = rows.filter(row => row.isWork);
  const firstWorkIndex = rows.findIndex(row => row.isWork);
  const checked = Boolean(member.reviewedAt) && !isDraft;

  const finish = (direction: 'right' | 'left') => {
    setLeaving(direction);
    window.setTimeout(() => {
      setLeaving(null);
      setOffset(0);
      if (direction === 'right') onCorrect();
      else onSkip();
    }, 180);
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    drag.current = { x: event.clientX, y: event.clientY, active: true, horizontal: null, moved: false };
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const state = drag.current;
    if (!state.active) return;
    const dx = event.clientX - state.x;
    const dy = event.clientY - state.y;
    if (state.horizontal === null && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) {
      state.horizontal = Math.abs(dx) > Math.abs(dy);
      if (state.horizontal) {
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          // The pointer may already be released; the swipe still works without capture.
        }
      }
    }
    if (!state.horizontal) return;
    state.moved = true;
    setOffset(Math.max(-160, Math.min(160, dx)));
  };
  const onPointerEnd = () => {
    const state = drag.current;
    if (!state.active) return;
    state.active = false;
    if (!state.horizontal) return;
    if (offset >= SWIPE_DONE) finish('right');
    else if (offset <= -SWIPE_DONE) finish('left');
    else setOffset(0);
  };
  const swallowClickAfterDrag = (event: ReactMouseEvent) => {
    if (drag.current.moved) {
      event.stopPropagation();
      event.preventDefault();
      drag.current.moved = false;
    }
  };

  const translate = leaving === 'right' ? 480 : leaving === 'left' ? -480 : offset;
  const tint = offset > 30 ? Math.min(1, offset / SWIPE_DONE) : 0;

  return (
    <div className="relative">
      {/* What a swipe means, shown under the card while dragging */}
      <div className="pointer-events-none absolute inset-0 flex items-center justify-between rounded-[var(--radius-xl)] px-6" aria-hidden="true">
        <span className="flex items-center gap-2 text-sm font-black text-[var(--color-ink-tertiary)]" style={{ opacity: offset < -30 ? 1 : 0 }}><Icon name="arrow-left" size={18} /> Later</span>
        <span className="flex items-center gap-2 text-sm font-black text-[var(--color-success)]" style={{ opacity: tint }}>Correct <Icon name="check" size={20} /></span>
      </div>

      <div
        className="phase2-flashcard relative touch-pan-y select-none rounded-[var(--radius-xl)] border bg-[var(--color-surface)] shadow-[0_8px_28px_rgba(17,17,40,0.08)]"
        style={{
          transform: `translateX(${translate}px) rotate(${translate / 40}deg)`,
          transition: drag.current.active && !leaving ? 'none' : 'transform 180ms ease-out',
          borderColor: tint > 0 ? `rgba(29,138,78,${0.25 + tint * 0.6})` : checked ? 'rgba(29,138,78,0.45)' : 'var(--color-hairline)',
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onClickCapture={swallowClickAfterDrag}
      >
        <div className="flex items-start gap-3 border-b border-[var(--color-hairline)] p-4 sm:p-5">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              {isDraft && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-bold text-amber-800">New · not saved</span>}
              {checked && <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-700"><Icon name="check" size={12} /> Checked</span>}
              {sourceDocLabels.length > 0 && (
                <span className="rounded-full bg-[var(--color-surface-2)] px-2 py-0.5 text-[11px] font-semibold text-[var(--color-ink-secondary)]">
                  {sourceDocLabels.length} doc{sourceDocLabels.length === 1 ? '' : 's'}: {sourceDocLabels.join(' · ')}
                </span>
              )}
            </div>
            <button type="button" onClick={() => onEditField('name')} className="mt-1 block max-w-full text-left">
              <h2 className="truncate text-2xl font-black tracking-tight text-[var(--color-ink)]">{memberName(member)}</h2>
            </button>
            <p className="mt-0.5 text-sm font-semibold text-[var(--color-ink-secondary)]">{memberSubtitle(member)}</p>
          </div>
          <button type="button" onClick={onMore} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[var(--color-ink-secondary)] hover:bg-[var(--color-surface-2)]" aria-label="More options for this person">
            <Icon name="more" size={20} />
          </button>
        </div>

        <table className="w-full border-collapse text-left">
          <caption className="sr-only">Details of {memberName(member)}. Tap a row to change it.</caption>
          <tbody>
            {rows.map((row, index) => (
              <FragmentRow
                key={row.key}
                row={row}
                showWorkHeader={index === firstWorkIndex && workRows.length > 0}
                onEdit={() => onEditField(row.key)}
                onDescribeWork={onDescribeWork}
              />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function FragmentRow({ row, showWorkHeader, onEdit, onDescribeWork }: { row: MemberCardRow; showWorkHeader: boolean; onEdit: () => void; onDescribeWork: () => void }) {
  const value = row.value && isSensitiveIdField(row.key) ? maskSensitiveIdentifier(row.key, row.value) : row.value;
  return (
    <>
      {showWorkHeader && (
        <tr>
          <td colSpan={2} className="border-t border-[var(--color-hairline)] bg-[var(--color-accent-tint)] px-4 py-2.5 sm:px-5">
            <button type="button" onClick={onDescribeWork} className="flex w-full items-center justify-between gap-3 text-left">
              <span className="flex items-center gap-2 text-sm font-bold text-[var(--color-accent)]"><Icon name="work" size={17} /> Work · काम</span>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--color-accent)] px-3 py-1.5 text-xs font-bold text-white"><Icon name="mic" size={14} /> Describe work</span>
            </button>
          </td>
        </tr>
      )}
      <tr className="border-t border-[var(--color-hairline)]">
        <th scope="row" className={`w-[42%] px-4 py-0 align-middle text-[13px] font-semibold text-[var(--color-ink-secondary)] sm:px-5 ${row.isWork ? 'bg-[var(--color-accent-tint)]/40' : ''}`}>
          {row.label}
        </th>
        <td className={`p-0 ${row.isWork ? 'bg-[var(--color-accent-tint)]/40' : ''}`}>
          <button type="button" onClick={onEdit} className="flex min-h-12 w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-[var(--color-surface-2)]">
            <span className={value ? 'text-[15px] font-bold text-[var(--color-ink)]' : 'text-sm text-[var(--color-ink-tertiary)]'}>{value || '—'}</span>
            <Icon name="edit" size={14} className="shrink-0 text-[var(--color-ink-tertiary)]" />
          </button>
        </td>
      </tr>
    </>
  );
}
