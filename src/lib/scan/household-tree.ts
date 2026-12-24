/**
 * Works out the head of the family and everyone's relation to the head, using only
 * what the documents (or already saved members) say. Anyone without a printed link
 * stays blank for the user to fill in.
 */
import { memberName, type FamilyMember } from '../phase-two';
import {
  inferEffectiveGender,
  KINSHIP_LABELS,
  memberAgeNumber,
  orderMembersForRegister,
  parseKinshipRole,
  reduceKinshipSteps,
  roleFromReducedSteps,
  type KinshipStep,
} from '../family-tree';
import { compareNames, nameLength, SAME_NAME } from './names';

interface Edge { to: string; steps: KinshipStep[] }

/** Fewest years between a parent and a child. */
const PARENT_GAP = 13;

export function inferHouseholdTree(
  members: FamilyMember[],
  options: { existingHeadId?: string; keepExistingRelations?: ReadonlySet<string> } = {},
): { members: FamilyMember[]; headMemberId: string } {
  if (members.length === 0) return { members: [], headMemberId: '' };

  const graph = new Map<string, Edge[]>(members.map(m => [m.id, []]));
  const link = (from: string, to: string, forward: KinshipStep[], back: KinshipStep[]) => {
    const add = (a: string, b: string, steps: KinshipStep[]) => {
      const list = graph.get(a);
      if (list && !list.some(e => e.to === b)) list.push({ to: b, steps });
    };
    if (from === to) return;
    add(from, to, forward);
    add(to, from, back);
  };

  const parentsOf = new Map<string, Set<string>>();
  const setParent = (parentId: string, childId: string) => {
    parentsOf.set(childId, (parentsOf.get(childId) || new Set()).add(parentId));
    link(parentId, childId, ['C'], ['P']);
  };

  const ageGap = (older: FamilyMember, younger: FamilyMember): number | null => {
    const a = memberAgeNumber(older); const b = memberAgeNumber(younger);
    return a === null || b === null ? null : a - b;
  };
  const named = (hint: string | undefined, who: FamilyMember) => compareNames(hint, who.fields.name) >= SAME_NAME;
  const canBeParent = (parent: FamilyMember, child: FamilyMember) => (ageGap(parent, child) ?? PARENT_GAP) >= PARENT_GAP;
  const sameKnownGender = (a: FamilyMember, b: FamilyMember) => {
    const x = inferEffectiveGender(a);
    return x !== 'Unknown' && x === inferEffectiveGender(b);
  };

  // 1. Names printed on the documents: father, mother, husband or wife.
  for (const m of members) {
    for (const other of members) {
      if (m.id === other.id) continue;
      if ((named(m.fields.fatherDetails, other) && inferEffectiveGender(other) !== 'Female'
        || named(m.fields.motherDetails, other) && inferEffectiveGender(other) !== 'Male') && canBeParent(other, m)) {
        setParent(other.id, m.id);
      }
      if (named(m.fields.spouseName, other) && !sameKnownGender(m, other)) link(m.id, other.id, ['S'], ['S']);
    }
  }

  // 2. "W/O Saleem Parvez" and "S/O Saleem Parvez" in one home, a generation apart: mother and child.
  for (const wife of members) {
    if (nameLength(wife.fields.spouseName) < 2) continue;
    for (const child of members) {
      if (child.id === wife.id || !child.fields.fatherDetails) continue;
      const gap = ageGap(wife, child);
      if (gap !== null && gap >= PARENT_GAP && inferEffectiveGender(wife) !== 'Male'
        && compareNames(wife.fields.spouseName, child.fields.fatherDetails) >= SAME_NAME) {
        setParent(wife.id, child.id);
      }
    }
  }

  // 3. Two people named as parents of the same child are a couple.
  for (const parents of parentsOf.values()) {
    const list = [...parents].map(id => members.find(m => m.id === id)!);
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        if (!sameKnownGender(list[i], list[j])) link(list[i].id, list[j].id, ['S'], ['S']);
      }
    }
  }

  // 4. Brothers and sisters: a shared parent here, or the same father's name on their documents.
  for (let i = 0; i < members.length; i += 1) {
    for (let j = i + 1; j < members.length; j += 1) {
      const a = members[i]; const b = members[j];
      const shared = [...(parentsOf.get(a.id) || [])].some(p => parentsOf.get(b.id)?.has(p));
      const sameFather = nameLength(a.fields.fatherDetails) >= 2
        && compareNames(a.fields.fatherDetails, b.fields.fatherDetails) >= 0.92
        && Math.abs(ageGap(a, b) ?? 0) < 35;
      if (shared || sameFather) link(a.id, b.id, ['B'], ['B']);
    }
  }

  // Head: the saved one, else one a document names, else the adult with the most family links.
  let headId = members.find(m => m.id === options.existingHeadId)?.id ?? '';
  if (!headId) {
    headId = members.find(m => m.isHead || parseKinshipRole(m.fields.relationToHead, false) === 'head')?.id ?? '';
  }
  if (!headId) {
    const rank = (m: FamilyMember) => {
      const age = memberAgeNumber(m) ?? -1;
      return { adult: age >= 18 ? 1 : 0, links: graph.get(m.id)?.length ?? 0, age };
    };
    headId = [...members].sort((a, b) => {
      const x = rank(a); const y = rank(b);
      return y.adult - x.adult || y.links - x.links || y.age - x.age || memberName(a).localeCompare(memberName(b));
    })[0].id;
  }

  // 5. Relations already known to this head (saved members, or a ration card's member table).
  for (const m of members) {
    if (m.id === headId || !options.keepExistingRelations?.has(m.id)) continue;
    const role = parseKinshipRole(m.fields.relationToHead, false);
    if (role === 'spouse') link(headId, m.id, ['S'], ['S']);
    else if (role === 'son' || role === 'daughter') link(headId, m.id, ['C'], ['P']);
    else if (role === 'father' || role === 'mother') link(headId, m.id, ['P'], ['C']);
    else if (role === 'brother' || role === 'sister') link(headId, m.id, ['B'], ['B']);
  }

  // Shortest path from the head to everyone.
  const best = new Map<string, KinshipStep[]>([[headId, []]]);
  const queue = [headId];
  while (queue.length > 0) {
    const id = queue.shift()!;
    const steps = best.get(id)!;
    if (steps.length >= 4) continue;
    for (const edge of graph.get(id) || []) {
      if (best.has(edge.to)) continue;
      best.set(edge.to, reduceKinshipSteps([...steps, ...edge.steps]));
      queue.push(edge.to);
    }
  }

  const updated = members.map(member => {
    if (member.id === headId) {
      return { ...member, isHead: true, fields: { ...member.fields, relationToHead: KINSHIP_LABELS.head } };
    }
    if (options.keepExistingRelations?.has(member.id) && member.fields.relationToHead?.trim()) {
      return { ...member, isHead: false };
    }
    const steps = best.get(member.id);
    const role = steps?.length ? roleFromReducedSteps(steps, inferEffectiveGender(member)) : null;
    const known = role && role !== 'other_relative' && role !== 'not_related';
    const saved = member.fields.relationToHead || '';
    return {
      ...member,
      isHead: false,
      fields: {
        ...member.fields,
        // A "Head" label left on someone who is not the head would be wrong.
        relationToHead: known ? KINSHIP_LABELS[role] : parseKinshipRole(saved, false) === 'head' ? '' : saved,
      },
    };
  });

  return { members: orderMembersForRegister(updated, { headMemberId: headId }), headMemberId: headId };
}
