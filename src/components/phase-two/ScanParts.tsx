import { useEffect, useState, type ReactNode } from 'react';
import { Icon } from './Icons';
import { ALL_MEMBER_FIELDS, memberName } from '../../lib/phase-two';
import { DOCUMENT_TYPE_LABELS } from '../../lib/phase-two-doc-parser';
import type { Decision, PersonRow, ReviewItem } from '../../lib/scan/link';
import type { PageView, ScanSession } from '../../lib/scan/session';

const FIELD_NAMES: Record<string, string> = Object.fromEntries(ALL_MEMBER_FIELDS.map(f => [f.key, f.english]));
/** Worked out from another field, or the same for nearly everyone: not worth a line. */
const QUIET_FIELDS = new Set(['nationality', 'drivingLicence']);

export const relationOf = (person: PersonRow) => (person.member.isHead ? 'Head' : person.member.fields.relationToHead?.split(' / ')[0] || '');

/** Decrypts and shows one picture, and forgets it when it leaves the screen. */
export function PagePicture({ session, pageId, docId, turned, className = '' }: {
  session: ScanSession; pageId: string; docId?: string; turned?: boolean; className?: string;
}) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    let live = true; let made = '';
    void session.picture(pageId, docId).then(blob => {
      if (!live || !blob) return;
      made = URL.createObjectURL(blob);
      setUrl(made);
    }).catch(() => undefined);
    return () => { live = false; if (made) URL.revokeObjectURL(made); };
  }, [session, pageId, docId]);
  if (!url) return <div className={`flex items-center justify-center bg-[var(--color-surface-2)] text-[var(--color-ink-tertiary)] ${className}`}><Icon name="file" size={20} /></div>;
  return <img src={url} alt="Scanned paper" className={`${turned ? 'rotate-180' : ''} ${className}`} />;
}

export function Choice({ children, onClick, main = false, danger = false }: { children: ReactNode; onClick: () => void; main?: boolean; danger?: boolean }) {
  const look = main
    ? 'border-[var(--color-accent)] bg-[var(--color-accent)] text-white'
    : danger ? 'border-[var(--color-hairline)] text-[var(--color-danger)]' : 'border-[var(--color-hairline)] bg-[var(--color-surface)] text-[var(--color-ink)]';
  return <button type="button" onClick={onClick} className={`min-h-11 rounded-full border px-4 text-sm font-bold ${look}`}>{children}</button>;
}

/** One question about one page, with its picture above. */
export function ReviewCard({ session, item, page, people, onZoom, onRetake }: {
  session: ScanSession; item: ReviewItem; page: PageView; people: PersonRow[]; onZoom: (docId: string) => void; onRetake: () => void;
}) {
  const [more, setMore] = useState(false);
  const doc = page.docs.find(d => d.id === item.docId);
  const answer = (decision: Decision) => void session.decide(item.key, decision);
  const suggested = item.suggestions.map(s => ({ ...s, person: people.find(p => p.id === s.personId) })).filter(s => s.person);
  const others = people.filter(p => !suggested.some(s => s.personId === p.id));
  const remove = <Choice danger onClick={() => { if (window.confirm('Delete this photo from the phone?')) void session.removePage(page.id); }}>Delete photo</Choice>;

  return (
    <li className="overflow-hidden rounded-[var(--radius-lg)] border border-amber-300 bg-[var(--color-surface)]">
      {page.hasPhoto && (
        <button type="button" onClick={() => onZoom(item.docId)} className="block w-full bg-[var(--color-surface-2)]" aria-label="Show the photo larger">
          <PagePicture session={session} pageId={page.id} docId={item.docId} turned={doc?.turned} className="mx-auto h-40 w-full object-contain" />
        </button>
      )}
      <div className="space-y-3 p-3">
        <div>
          <p className="text-base font-bold text-[var(--color-ink)]">{item.question}</p>
          <p className="text-sm text-[var(--color-ink-secondary)]">{item.detail}{doc?.documentNumber && item.kind !== 'listed' && item.kind !== 'unreadable' ? ` · ${doc.documentNumber}` : ''}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {item.kind === 'same-person' && suggested[0] && (
            <>
              <Choice main onClick={() => answer({ kind: 'person', ref: suggested[0].person!.ref })}>Yes, same person</Choice>
              <Choice onClick={() => answer({ kind: 'new', move: true })}>No, different</Choice>
            </>
          )}
          {item.kind === 'listed' && (
            <>
              <Choice main onClick={() => answer({ kind: 'new' })}>Add</Choice>
              <Choice onClick={() => answer({ kind: 'skip' })}>Not needed</Choice>
            </>
          )}
          {(item.kind === 'whose' || item.kind === 'unreadable') && (
            <>
              {item.kind === 'unreadable' && page.hasPhoto && <Choice main onClick={onRetake}>Take again</Choice>}
              {suggested.map((s, i) => (
                <Choice key={s.personId} main={i === 0 && item.kind === 'whose' && Boolean(s.why)} onClick={() => answer({ kind: 'person', ref: s.person!.ref })}>{memberName(s.person!.member)}</Choice>
              ))}
              {(more || suggested.length === 0) && others.map(p => (
                <Choice key={p.id} onClick={() => answer({ kind: 'person', ref: p.ref })}>{memberName(p.member)}</Choice>
              ))}
              {more && (
                <>
                  <Choice onClick={() => answer({ kind: 'household' })}>Whole family</Choice>
                  {item.kind === 'whose' && <Choice onClick={() => answer({ kind: 'new' })}>Someone new</Choice>}
                  {remove}
                </>
              )}
              {!more && <Choice onClick={() => setMore(true)}>More…</Choice>}
            </>
          )}
          {item.kind === 'too-many' && remove}
        </div>
      </div>
    </li>
  );
}

/** One row of the person table. Opens to show every detail and the cards it came from. */
export function PersonCard({ session, person, number, pages, onZoom }: {
  session: ScanSession; person: PersonRow; number: number; pages: PageView[]; onZoom: (page: PageView, docId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const { fields } = person.member;
  const docs = person.docIds.flatMap(id => pages.flatMap(p => p.docs.filter(d => d.id === id).map(doc => ({ page: p, doc }))));
  const relation = relationOf(person);
  const shown = Object.entries(fields).filter(([key, value]) => value?.trim() && key !== 'name' && key !== 'relationToHead' && !QUIET_FIELDS.has(key));
  const checks = new Map(person.checks.map(c => [c.field as string, c.reason]));
  const age = fields.age ? `${fields.age} yrs` : '';
  const docCount = docs.length > 0 ? `${docs.length} doc${docs.length === 1 ? '' : 's'}` : person.isExisting ? 'Saved' : '';

  return (
    <li className="overflow-hidden rounded-[var(--radius-lg)] border border-[var(--color-hairline)] bg-[var(--color-surface)]">
      <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open} className="flex min-h-14 w-full items-center gap-3 px-3 py-2.5 text-left">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--color-accent-tint)] text-sm font-black text-[var(--color-accent)]">{number}</span>
        <span className="min-w-0 flex-1">
          <span className="block break-words text-base font-bold text-[var(--color-ink)]">{memberName(person.member)}</span>
          <span className="block text-sm text-[var(--color-ink-secondary)]">
            {[relation || 'Relation not known', fields.gender, age, docCount].filter(Boolean).join(' · ')}
          </span>
        </span>
        {checks.size > 0 && <span className="shrink-0 rounded-full bg-amber-100 px-2.5 py-1 text-xs font-bold text-amber-900">Check {checks.size}</span>}
        <Icon name="chevron" size={18} className={`shrink-0 text-[var(--color-ink-tertiary)] transition-transform ${open ? 'rotate-90' : ''}`} />
      </button>
      {open && (
        <div className="space-y-3 border-t border-[var(--color-hairline)] p-3">
          {docs.length > 0 && (
            <div className="flex gap-2 overflow-x-auto pb-1">
              {docs.map(({ page, doc }) => (
                <button key={doc.id} type="button" onClick={() => onZoom(page, doc.id)} className="w-28 shrink-0 text-left">
                  {page.hasPhoto
                    ? <PagePicture session={session} pageId={page.id} docId={doc.id} turned={doc.turned} className="h-[72px] w-28 rounded-[var(--radius-sm)] border border-[var(--color-hairline)] object-cover" />
                    : <div className="flex h-[72px] w-28 items-center justify-center rounded-[var(--radius-sm)] bg-[var(--color-surface-2)] text-[var(--color-ink-tertiary)]"><Icon name="file" size={20} /></div>}
                  <span className="mt-1 block truncate text-xs font-semibold text-[var(--color-ink-secondary)]">{DOCUMENT_TYPE_LABELS[doc.type]}</span>
                </button>
              ))}
            </div>
          )}
          <dl className="divide-y divide-[var(--color-hairline)] text-sm">
            {shown.map(([key, value]) => (
              <div key={key} className="grid grid-cols-[38%_1fr] gap-2 py-2">
                <dt className="text-[var(--color-ink-secondary)]">{FIELD_NAMES[key] || key}</dt>
                <dd className="min-w-0 break-words font-semibold text-[var(--color-ink)]">
                  {value}
                  {checks.has(key) && <span className="mt-0.5 block text-xs font-bold text-amber-800">{checks.get(key)}</span>}
                </dd>
              </div>
            ))}
          </dl>
          {person.checks.filter(c => !shown.some(([key]) => key === c.field)).map(c => <p key={c.field} className="text-xs font-bold text-amber-800">{c.reason}</p>)}
          {person.notes.map(note => <p key={note} className="text-xs text-[var(--color-ink-secondary)]">{note}</p>)}
          {person.because.length > 0 && docs.length > 1 && <p className="text-xs text-[var(--color-ink-tertiary)]">Put together because: {person.because.join(', ').toLowerCase()}</p>}
        </div>
      )}
    </li>
  );
}
