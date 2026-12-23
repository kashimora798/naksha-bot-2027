import { describe, expect, it } from 'vitest';
import {
  buildAgeWiseFamilyTree,
  compareMembersByAgeDesc,
  formatMemberAge,
  KINSHIP_LABELS,
  memberAgeNumber,
  parseKinshipRole,
  previewHeadSwap,
  reduceKinshipSteps,
  selectFallbackHead,
  swapHouseholdHead,
} from '../family-tree';
import {
  createFamily,
  createMember,
  createSampleFamily,
  memberAge,
  sortMembers,
  type FamilyMember,
  type FamilyRecord,
} from '../phase-two';

function makeMember(
  id: string,
  overrides: Record<string, string>,
  isHead = false,
): FamilyMember {
  const m = createMember(isHead, 'manual');
  return {
    ...m,
    id,
    isHead,
    fields: { ...m.fields, ...overrides },
  };
}

function buildJointFamily(): FamilyRecord {
  const ramua = makeMember('ramua', {
    name: 'रामुआ / Ramua',
    relationToHead: KINSHIP_LABELS.head,
    gender: 'Male',
    age: '38',
    maritalStatus: 'Currently married',
    spouseName: 'सीता / Sita',
    fatherDetails: 'राम लाल / Ram Lal',
    motherDetails: 'कमला देवी / Kamla',
  }, true);

  const sita = makeMember('sita', {
    name: 'सीता / Sita',
    relationToHead: KINSHIP_LABELS.spouse,
    gender: 'Female',
    age: '34',
    maritalStatus: 'Currently married',
    spouseName: 'रामुआ / Ramua',
  });

  const ramLal = makeMember('ramlal', {
    name: 'राम लाल / Ram Lal',
    relationToHead: KINSHIP_LABELS.father,
    gender: 'Male',
    age: '65',
    maritalStatus: 'Currently married',
    spouseName: 'कमला देवी / Kamla',
  });

  const kamla = makeMember('kamla', {
    name: 'कमला देवी / Kamla',
    relationToHead: KINSHIP_LABELS.mother,
    gender: 'Female',
    age: '60',
    maritalStatus: 'Currently married',
    spouseName: 'राम लाल / Ram Lal',
  });

  const rohan = makeMember('rohan', {
    name: 'रोहन / Rohan',
    relationToHead: KINSHIP_LABELS.son,
    gender: 'Male',
    age: '24',
    maritalStatus: 'Currently married',
    spouseName: 'मीरा / Meera',
    fatherDetails: 'रामुआ / Ramua',
    motherDetails: 'सीता / Sita',
  });

  const meera = makeMember('meera', {
    name: 'मीरा / Meera',
    relationToHead: KINSHIP_LABELS.daughter_in_law,
    gender: 'Female',
    age: '22',
    maritalStatus: 'Currently married',
    spouseName: 'रोहन / Rohan',
  });

  const arnav = makeMember('arnav', {
    name: 'अर्णव / Arnav',
    relationToHead: KINSHIP_LABELS.son,
    gender: 'Male',
    age: '8',
    maritalStatus: 'Unmarried',
  });

  const aarav = makeMember('aarav', {
    name: 'आरव / Aarav',
    relationToHead: KINSHIP_LABELS.grandson,
    gender: 'Male',
    age: '0',
    maritalStatus: 'Unmarried',
    fatherDetails: 'रोहन / Rohan',
    motherDetails: 'मीरा / Meera',
  });

  const base = createFamily('0042', ramua);
  return {
    ...base,
    members: [ramua, sita, ramLal, kamla, rohan, meera, arnav, aarav],
    headMemberId: ramua.id,
  };
}

describe('Step 6 — Infant age-0 handling and age-wise sorting', () => {
  const refDate = new Date('2026-12-22T00:00:00');

  it('treats infant age 0 as a valid numeric age from DOB or manual age field', () => {
    const infantByDob = makeMember('inf-dob', { name: 'Baby A', dateOfBirth: '2026-06-10' });
    const infantByAge = makeMember('inf-age', { name: 'Baby B', age: '0' });
    const unknown = makeMember('unk', { name: 'Unknown', age: '' });

    expect(memberAgeNumber(infantByDob, refDate)).toBe(0);
    expect(memberAgeNumber(infantByAge, refDate)).toBe(0);
    expect(memberAgeNumber(unknown, refDate)).toBeNull();

    expect(formatMemberAge(infantByDob, { referenceDate: refDate })).toBe('0 yr (Infant)');
    expect(formatMemberAge(infantByAge, { compact: true, referenceDate: refDate })).toBe('0 (Infant)');
    expect(formatMemberAge(unknown, { referenceDate: refDate })).toBe('—');
    expect(memberAge(infantByAge)).toBe('0');
  });

  it('sorts infant age 0 after 1+ years and strictly before unknown age in both compareMembersByAgeDesc and sortMembers', () => {
    const head = makeMember('h', { name: 'Head', relationToHead: KINSHIP_LABELS.head, age: '35' }, true);
    const child5 = makeMember('c5', { name: 'Child 5', relationToHead: KINSHIP_LABELS.son, age: '5' });
    const infant = makeMember('c0', { name: 'Zara Infant', relationToHead: KINSHIP_LABELS.daughter, age: '0' });
    const unknownChild = makeMember('cu', { name: 'Asha Unknown', relationToHead: KINSHIP_LABELS.daughter, age: '' });

    const byAge = [unknownChild, infant, child5, head].sort((a, b) => compareMembersByAgeDesc(a, b, refDate));
    expect(byAge.map(m => m.id)).toEqual(['h', 'c5', 'c0', 'cu']);

    // Even though "Asha Unknown" sorts alphabetically before "Zara Infant", age 0 MUST come before unknown
    const sorted = sortMembers([unknownChild, infant, child5, head]);
    expect(sorted.map(m => m.id)).toEqual(['h', 'c5', 'c0', 'cu']);
  });
});

describe('Step 6 — Kinship reduction & dynamic Head-of-Household swap', () => {
  it('reduces compound kinship paths cleanly', () => {
    expect(reduceKinshipSteps(['P', 'C'])).toEqual(['B']);
    expect(reduceKinshipSteps(['C', 'P'])).toEqual(['S']);
    expect(reduceKinshipSteps(['S', 'S'])).toEqual([]);
    expect(reduceKinshipSteps(['S', 'C'])).toEqual(['C']);
    expect(reduceKinshipSteps(['P', 'S'])).toEqual(['P']);
    expect(reduceKinshipSteps(['B', 'P'])).toEqual(['P']);
    expect(reduceKinshipSteps(['C', 'B'])).toEqual(['C']);
    expect(reduceKinshipSteps(['S', 'P'])).toEqual(['S', 'P']); // Father/Mother-in-law stays distinct
  });

  it('parses compound bilingual relations without substring collisions', () => {
    expect(parseKinshipRole(KINSHIP_LABELS.daughter_in_law)).toBe('daughter_in_law');
    expect(parseKinshipRole(KINSHIP_LABELS.son_in_law)).toBe('son_in_law');
    expect(parseKinshipRole(KINSHIP_LABELS.father_in_law)).toBe('father_in_law');
    expect(parseKinshipRole(KINSHIP_LABELS.mother_in_law)).toBe('mother_in_law');
    expect(parseKinshipRole(KINSHIP_LABELS.grandfather)).toBe('grandfather');
    expect(parseKinshipRole(KINSHIP_LABELS.granddaughter)).toBe('granddaughter');
    expect(parseKinshipRole(KINSHIP_LABELS.not_related)).toBe('not_related');
  });

  it('recalculates a 3-generation joint family accurately when swapping Head to Spouse, Son, Daughter-in-law, Father, and back', () => {
    const initial = buildJointFamily();

    // 1. Preview is non-mutating
    const previewToSita = previewHeadSwap(initial, 'sita');
    expect(initial.headMemberId).toBe('ramua');
    expect(previewToSita.find(r => r.memberId === 'ramlal')?.nextRelation).toBe(KINSHIP_LABELS.father_in_law);

    // 2. Swap Head -> Sita (Spouse)
    const sitaHead = swapHouseholdHead(initial, 'sita');
    const relOf = (fam: FamilyRecord, id: string) => fam.members.find(m => m.id === id)?.fields.relationToHead;
    expect(sitaHead.headMemberId).toBe('sita');
    expect(sitaHead.members.filter(m => m.isHead).map(m => m.id)).toEqual(['sita']);
    expect(relOf(sitaHead, 'sita')).toBe(KINSHIP_LABELS.head);
    expect(relOf(sitaHead, 'ramua')).toBe(KINSHIP_LABELS.spouse);
    expect(relOf(sitaHead, 'ramlal')).toBe(KINSHIP_LABELS.father_in_law);
    expect(relOf(sitaHead, 'kamla')).toBe(KINSHIP_LABELS.mother_in_law);
    expect(relOf(sitaHead, 'rohan')).toBe(KINSHIP_LABELS.son);
    expect(relOf(sitaHead, 'arnav')).toBe(KINSHIP_LABELS.son);
    expect(relOf(sitaHead, 'meera')).toBe(KINSHIP_LABELS.daughter_in_law);
    expect(relOf(sitaHead, 'aarav')).toBe(KINSHIP_LABELS.grandson);

    // 3. Swap Head -> Rohan (Married Son)
    const rohanHead = swapHouseholdHead(sitaHead, 'rohan');
    expect(rohanHead.headMemberId).toBe('rohan');
    expect(relOf(rohanHead, 'rohan')).toBe(KINSHIP_LABELS.head);
    expect(relOf(rohanHead, 'meera')).toBe(KINSHIP_LABELS.spouse);
    expect(relOf(rohanHead, 'aarav')).toBe(KINSHIP_LABELS.son);
    expect(relOf(rohanHead, 'ramua')).toBe(KINSHIP_LABELS.father);
    expect(relOf(rohanHead, 'sita')).toBe(KINSHIP_LABELS.mother);
    expect(relOf(rohanHead, 'arnav')).toBe(KINSHIP_LABELS.brother);
    expect(relOf(rohanHead, 'ramlal')).toBe(KINSHIP_LABELS.grandfather);
    expect(relOf(rohanHead, 'kamla')).toBe(KINSHIP_LABELS.grandmother);

    // 4. Swap Head -> Meera (Daughter-in-law, now Spouse of Rohan)
    const meeraHead = swapHouseholdHead(rohanHead, 'meera');
    expect(meeraHead.headMemberId).toBe('meera');
    expect(relOf(meeraHead, 'meera')).toBe(KINSHIP_LABELS.head);
    expect(relOf(meeraHead, 'rohan')).toBe(KINSHIP_LABELS.spouse);
    expect(relOf(meeraHead, 'aarav')).toBe(KINSHIP_LABELS.son);
    expect(relOf(meeraHead, 'ramua')).toBe(KINSHIP_LABELS.father_in_law);
    expect(relOf(meeraHead, 'sita')).toBe(KINSHIP_LABELS.mother_in_law);
    expect(relOf(meeraHead, 'arnav')).toBe(KINSHIP_LABELS.brother_in_law);

    // 5. Round-trip back to Ramua (even though Arnav has no fatherDetails!)
    const backToRamua = swapHouseholdHead(meeraHead, 'ramua');
    expect(backToRamua.headMemberId).toBe('ramua');
    expect(relOf(backToRamua, 'ramua')).toBe(KINSHIP_LABELS.head);
    expect(relOf(backToRamua, 'sita')).toBe(KINSHIP_LABELS.spouse);
    expect(relOf(backToRamua, 'rohan')).toBe(KINSHIP_LABELS.son);
    expect(relOf(backToRamua, 'arnav')).toBe(KINSHIP_LABELS.son);
    expect(relOf(backToRamua, 'meera')).toBe(KINSHIP_LABELS.daughter_in_law);
    expect(relOf(backToRamua, 'aarav')).toBe(KINSHIP_LABELS.grandson);

    // 6. Swap Head -> Ram Lal (Eldest Father)
    const ramLalHead = swapHouseholdHead(initial, 'ramlal');
    expect(relOf(ramLalHead, 'ramlal')).toBe(KINSHIP_LABELS.head);
    expect(relOf(ramLalHead, 'kamla')).toBe(KINSHIP_LABELS.spouse);
    expect(relOf(ramLalHead, 'ramua')).toBe(KINSHIP_LABELS.son);
    expect(relOf(ramLalHead, 'sita')).toBe(KINSHIP_LABELS.daughter_in_law);
    expect(relOf(ramLalHead, 'rohan')).toBe(KINSHIP_LABELS.grandson);
    expect(relOf(ramLalHead, 'arnav')).toBe(KINSHIP_LABELS.grandson);
  });

  it('preserves sample marker in household name and logs an audit entry on Head swap', () => {
    const sample = createSampleFamily('0042');
    const spouseId = sample.members[1].id;
    const swapped = swapHouseholdHead(sample, spouseId);

    expect(swapped.isSample).toBe(true);
    expect(swapped.name).toContain('· sample');
    expect(swapped.name).toContain('सीता / Sita');
    expect(swapped.audit.length).toBe(sample.audit.length + 1);
    expect(swapped.audit[swapped.audit.length - 1].note).toContain('Changed head of household');
  });

  it('keeps unrelated household members as Not related across Head swaps', () => {
    const sample = createSampleFamily('0042');
    const tenant = makeMember('helper', {
      name: 'Ramesh Helper',
      relationToHead: KINSHIP_LABELS.not_related,
      gender: 'Male',
      age: '29',
    });
    const fam = { ...sample, members: [...sample.members, tenant] };
    const swapped = swapHouseholdHead(fam, sample.members[1].id);
    expect(swapped.members.find(m => m.id === 'helper')?.fields.relationToHead).toBe(KINSHIP_LABELS.not_related);
  });
});

describe('Step 6 — Age-wise generation family tree & fallback Head selection', () => {
  it('groups members into generation tiers sorted age-wise descending and counts infants', () => {
    const joint = buildJointFamily();
    const tree = buildAgeWiseFamilyTree(joint.members, joint.headMemberId);

    expect(tree.totalMembers).toBe(8);
    expect(tree.infantCount).toBe(1);
    expect(tree.tiers.map(t => t.id)).toEqual(['parents', 'head-gen', 'children', 'grandchildren']);

    const parentsTier = tree.tiers.find(t => t.id === 'parents')!;
    expect(parentsTier.nodes.map(n => n.member.id)).toEqual(['ramlal', 'kamla']);

    const headTier = tree.tiers.find(t => t.id === 'head-gen')!;
    expect(headTier.nodes.map(n => n.member.id)).toEqual(['ramua', 'sita']);

    const childrenTier = tree.tiers.find(t => t.id === 'children')!;
    expect(childrenTier.nodes.map(n => n.member.id)).toEqual(['rohan', 'meera', 'arnav']);

    const grandchildrenTier = tree.tiers.find(t => t.id === 'grandchildren')!;
    expect(grandchildrenTier.nodes[0].member.id).toBe('aarav');
    expect(grandchildrenTier.nodes[0].isInfant).toBe(true);
    expect(grandchildrenTier.nodes[0].ageLabel).toBe('0 yr (Infant)');

    // Age-wise flat ladder: 65 -> 60 -> 38 -> 34 -> 24 -> 22 -> 8 -> 0
    expect(tree.ageWiseNodes.map(n => n.member.id)).toEqual([
      'ramlal', 'kamla', 'ramua', 'sita', 'rohan', 'meera', 'arnav', 'aarav',
    ]);
    expect(tree.ageWiseNodes[0].ageRank).toBe(1);
    expect(tree.ageWiseNodes[7].ageRank).toBe(8);
  });

  it('selects Spouse first as fallback Head, otherwise eldest remaining member (including infant over unknown)', () => {
    const sample = createSampleFamily('0042');
    const fallbackWithSpouse = selectFallbackHead(sample.members, sample.headMemberId);
    expect(fallbackWithSpouse?.id).toBe(sample.members[1].id);

    const infant = makeMember('inf', { name: 'Baby', age: '0' });
    const unknown = makeMember('unk', { name: 'Unknown', age: '' });
    const fallbackInfant = selectFallbackHead([unknown, infant]);
    expect(fallbackInfant?.id).toBe('inf');
  });
});
