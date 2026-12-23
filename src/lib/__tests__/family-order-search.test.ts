// NOTE: '../phase-two' is deliberately the FIRST import of this file so the
// phase-two -> family-tree -> (cycle) evaluation order is exercised; family-tree.test.ts
// covers the opposite order. See the module-cycle note at the top of family-tree.ts.
import { createMember, sortMembers, type FamilyMember, type FamilyRecord } from '../phase-two';
import { describe, expect, it, vi } from 'vitest';
import {
  KINSHIP_LABELS,
  REGISTER_ORDER_GROUPS,
  buildAgeWiseFamilyTree,
  kinshipRolesForQuery,
  matchKinshipRole,
  orderMembersForRegister,
  parseKinshipRole,
  registerOrderRank,
} from '../family-tree';
import { codeForAnswer, plainLabelForAnswer } from '../questions-schema';
import { memberMatchesQuery, scoreHouseholdMatch, searchHouseholds } from '../family-search';

function makeMember(id: string, overrides: Record<string, string>, isHead = false): FamilyMember {
  const base = createMember(isHead, 'manual');
  return { ...base, id, isHead, fields: { ...base.fields, ...overrides } };
}

function isoDaysAgo(days: number): string {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

describe('module load order (phase-two <-> family-tree cycle is evaluation-safe)', () => {
  it('works when phase-two is loaded first and when family-tree is loaded first', async () => {
    const members = [
      makeMember('c', { name: 'Child', relationToHead: 'बेटा', age: '5' }),
      makeMember('h', { name: 'Head', relationToHead: 'मुखिया', age: '40' }, true),
    ];

    vi.resetModules();
    const phaseTwoFirst = await import('../phase-two');
    const treeSecond = await import('../family-tree');
    expect(phaseTwoFirst.sortMembers(members).map(m => m.id)).toEqual(['h', 'c']);
    expect(treeSecond.KINSHIP_LABELS.head).toBe('Head / मुखिया');

    vi.resetModules();
    const treeFirst = await import('../family-tree');
    const phaseTwoSecond = await import('../phase-two');
    expect(treeFirst.orderMembersForRegister(members).map(m => m.id)).toEqual(['h', 'c']);
    expect(phaseTwoSecond.sortMembers(members).map(m => m.id)).toEqual(['h', 'c']);
    expect(phaseTwoSecond.ALL_MEMBER_FIELDS.length).toBeGreaterThan(40);

    vi.resetModules();
    const schemaFirst = await import('../questions-schema');
    expect(schemaFirst.codeForAnswer('relationToHead', 'बेटा')).toBe('3');
  });
});

describe('canonical relation parser (matchKinshipRole / parseKinshipRole)', () => {
  it('recognises Hindi, English and Hinglish relation words as whole words', () => {
    expect(matchKinshipRole('बेटा')).toBe('son');
    expect(matchKinshipRole('Son / बेटा')).toBe('son');
    expect(matchKinshipRole('beta')).toBe('son');
    expect(matchKinshipRole('बेटी')).toBe('daughter');
    expect(matchKinshipRole('पोती')).toBe('granddaughter');
    expect(matchKinshipRole('Granddaughter / पोत्री')).toBe('granddaughter'); // legacy spelling
    expect(matchKinshipRole('पोता/पोती')).toBe('grandchild');
    expect(matchKinshipRole('बहू')).toBe('daughter_in_law');
    expect(matchKinshipRole('माता')).toBe('mother');
    expect(matchKinshipRole('माँ')).toBe('mother');
    expect(matchKinshipRole('Wife / Husband (Spouse) / पति या पत्नी')).toBe('spouse');
    expect(matchKinshipRole('Adopted son')).toBe('son');
    expect(matchKinshipRole('Step-daughter')).toBe('daughter');
    expect(matchKinshipRole('सौतेली बेटी')).toBe('daughter');
    expect(matchKinshipRole('Head of household')).toBe('head');
  });

  it('never lets "son" match inside other words and keeps compound roles specific', () => {
    expect(matchKinshipRole('Person')).toBeNull();
    expect(matchKinshipRole('Grandson')).toBe('grandson');
    expect(matchKinshipRole('Son-in-law / दामाद')).toBe('son_in_law');
    expect(matchKinshipRole('पुत्रवधू')).toBe('daughter_in_law');
    // Previously parsed as "brother" because the label contains भाई
    expect(matchKinshipRole(KINSHIP_LABELS.cousin)).toBe('cousin');
    expect(parseKinshipRole('xyz')).toBe('other_relative');
    expect(matchKinshipRole('xyz')).toBeNull();
  });

  it('resolves possessive relation phrases through kinship algebra', () => {
    expect(matchKinshipRole('भाई का बेटा')).toBe('nephew');
    expect(matchKinshipRole("son's wife")).toBe('daughter_in_law');
    expect(matchKinshipRole('Daughter of son')).toBe('granddaughter');
    expect(matchKinshipRole('बेटे की पत्नी')).toBe('daughter_in_law');
    expect(matchKinshipRole('Son of Ramesh')).toBe('other_relative');
  });

  it('round-trips every bilingual relation label to its own role', () => {
    for (const [role, label] of Object.entries(KINSHIP_LABELS)) {
      expect(parseKinshipRole(label)).toBe(role);
    }
    expect(KINSHIP_LABELS.granddaughter).toBe('Granddaughter / पोती');
  });
});

describe('census register order (orderMembersForRegister / sortMembers)', () => {
  const members: FamilyMember[] = [
    makeMember('tenant', { name: 'Tenant', relationToHead: 'Not related / संबंधित नहीं', age: '30' }),
    makeMember('pooja', { name: 'Pooja', relationToHead: 'बहू', age: '24' }),
    makeMember('asha', { name: 'Asha', relationToHead: 'बेटी', age: '' }),
    makeMember('hari', { name: 'Hari', relationToHead: 'दादा', age: '95' }),
    makeMember('guest', { name: 'Guest', relationToHead: 'Person staying', age: '33' }),
    makeMember('kamla', { name: 'Kamla', relationToHead: 'माता', age: '75' }),
    makeMember('zoya', { name: 'Zoya', relationToHead: 'बेटी', dateOfBirth: isoDaysAgo(100), age: '' }),
    makeMember('aman', { name: 'Aman', relationToHead: 'पोता', age: '' }),
    makeMember('ravi', { name: 'Ravi', relationToHead: 'बेटा', age: '26' }),
    makeMember('suresh', { name: 'Suresh', relationToHead: 'भाई', age: '48' }),
    makeMember('tara', { name: 'Tara', relationToHead: 'Granddaughter / पोत्री', age: '0' }),
    makeMember('mohan', { name: 'Mohan', relationToHead: 'ससुर', age: '80' }),
    makeMember('riya', { name: 'Riya', relationToHead: 'पोती', age: '2' }),
    makeMember('kabir', { name: 'Kabir', relationToHead: 'Adopted son', age: '10' }),
    makeMember('ramesh', { name: 'Ramesh', relationToHead: 'चाचा', age: '70' }),
    makeMember('geeta', { name: 'Geeta', relationToHead: 'पत्नी', age: '45' }),
    makeMember('neha', { name: 'Neha', relationToHead: 'सौतेली बेटी', age: '12' }),
    makeMember('mahesh', { name: 'Mahesh', relationToHead: 'Head / मुखिया', age: '50' }, true),
  ];

  const EXPECTED = [
    'mahesh', // Head
    'geeta', // spouse
    'ravi', 'neha', 'kabir', 'zoya', 'asha', // children: 26, 12, 10, infant 0 (DOB), unknown
    'pooja', // children-in-law
    'riya', 'tara', 'aman', // grandchildren: 2, infant 0, unknown (legacy पोत्री accepted)
    'kamla', // parents
    'mohan', // parents-in-law
    'hari', // grandparents
    'suresh', // siblings
    'ramesh', 'guest', // other relatives by age ("Person" is NOT a son)
    'tenant', // not related
  ];

  it('orders Head -> spouse -> children -> in-laws -> grandchildren -> parents -> … -> not related', () => {
    expect(orderMembersForRegister(members).map(m => m.id)).toEqual(EXPECTED);
  });

  it('sortMembers delegates to the same ordering and does not mutate its input', () => {
    const before = members.map(m => m.id);
    expect(sortMembers(members).map(m => m.id)).toEqual(EXPECTED);
    expect(members.map(m => m.id)).toEqual(before);
  });

  it('puts infant age 0 before unknown age and breaks age ties by name', () => {
    const head = makeMember('h', { name: 'Head', age: '35' }, true);
    const unknown = makeMember('u', { name: 'Aaron', relationToHead: 'बेटा', age: '' });
    const infant = makeMember('i', { name: 'Zed', relationToHead: 'बेटा', age: '0' });
    const twinB = makeMember('tb', { name: 'Bina', relationToHead: 'बेटी', age: '7' });
    const twinA = makeMember('ta', { name: 'Anu', relationToHead: 'बेटी', age: '7' });
    expect(sortMembers([unknown, infant, twinB, head, twinA]).map(m => m.id)).toEqual(['h', 'ta', 'tb', 'i', 'u']);
  });

  it('exposes the rank table used for ordering', () => {
    expect(REGISTER_ORDER_GROUPS.map(g => g.id)).toEqual([
      'head', 'spouse', 'children', 'children-in-law', 'grandchildren', 'parents',
      'parents-in-law', 'grandparents', 'siblings', 'other-relatives', 'not-related',
    ]);
    expect(registerOrderRank('son')).toBe(registerOrderRank('daughter'));
    expect(registerOrderRank('brother_in_law')).toBe(registerOrderRank('sister'));
    expect(registerOrderRank('cousin')).toBe(registerOrderRank('other_relative'));
  });

  it('resolves the Head the same way in the register order and the family tree', () => {
    // No isHead flag anywhere: the member whose relation says मुखिया is the Head, not members[0]
    const son = makeMember('son', { name: 'Son', relationToHead: 'बेटा', age: '20' });
    const head = makeMember('head', { name: 'Head', relationToHead: 'मुखिया', age: '45' });
    expect(orderMembersForRegister([son, head]).map(m => m.id)).toEqual(['head', 'son']);
    const tree = buildAgeWiseFamilyTree([son, head]);
    expect(tree.head?.member.id).toBe('head');
    expect(tree.tiers.find(t => t.id === 'children')?.nodes.map(n => n.member.id)).toEqual(['son']);
  });

  it('builds tree tiers with the same Hindi relation parsing', () => {
    const tree = buildAgeWiseFamilyTree(members, 'mahesh');
    expect(tree.tiers.map(t => t.id)).toEqual(['grandparents', 'parents', 'head-gen', 'children', 'grandchildren', 'other']);
    const tier = (id: string) => tree.tiers.find(t => t.id === id)!.nodes.map(n => n.member.id);
    expect(tier('head-gen')).toEqual(['mahesh', 'geeta', 'suresh']);
    expect(tier('children')).toEqual(['ravi', 'pooja', 'neha', 'kabir', 'zoya', 'asha']);
    expect(tier('grandchildren')).toEqual(['riya', 'tara', 'aman']);
    expect(tier('other')).toEqual(['guest', 'tenant']);
    expect(tree.tiers.find(t => t.id === 'grandchildren')!.hindiLabel).toBe('पोता-पोती / नाती-नातिन');
    expect(tree.infantCount).toBe(2);
  });
});

describe('answer codes & plain labels (questions-schema helpers)', () => {
  it('maps stored answers to census codes robustly', () => {
    expect(codeForAnswer('relationToHead', 'Son / पुत्र')).toBe('3');
    expect(codeForAnswer('relationToHead', 'Son / बेटा')).toBe('3');
    expect(codeForAnswer('relationToHead', '  son  ')).toBe('3');
    expect(codeForAnswer('relationToHead', 'पत्नी')).toBe('2');
    expect(codeForAnswer('relationToHead', 'Head / मुखिया')).toBe('1');
    expect(codeForAnswer('relationToHead', 'Grandson / पोता')).toBe('6'); // other relative
    expect(codeForAnswer('relationToHead', 'Not related / संबंधित नहीं')).toBe('7');
    expect(codeForAnswer('relationToHead', 'xyz')).toBeNull();
    expect(codeForAnswer('gender', 'Male')).toBe('1');
    expect(codeForAnswer('gender', 'महिला')).toBe('2');
    expect(codeForAnswer('maritalStatus', 'currently   MARRIED')).toBe('2');
    expect(codeForAnswer('maritalStatus', 'वर्तमान में विवाहित')).toBe('2');
    expect(codeForAnswer('name', 'Ramesh')).toBeNull();
    expect(codeForAnswer('gender', '')).toBeNull();
  });

  it('returns short English words, never codes', () => {
    expect(plainLabelForAnswer('relationToHead', 'Son / पुत्र')).toBe('Son');
    expect(plainLabelForAnswer('relationToHead', 'Head / मुखिया')).toBe('Head');
    expect(plainLabelForAnswer('relationToHead', 'भाई')).toBe('Brother');
    expect(plainLabelForAnswer('relationToHead', 'पिता')).toBe('Father');
    expect(plainLabelForAnswer('relationToHead', 'Wife / Husband (Spouse) / पति या पत्नी')).toBe('Spouse');
    expect(plainLabelForAnswer('gender', 'पुरुष')).toBe('Male');
    expect(plainLabelForAnswer('maritalStatus', 'Currently married')).toBe('Currently married');
    expect(plainLabelForAnswer('name', 'रामुआ / Ramua')).toBe('Ramua');
    expect(plainLabelForAnswer('occupation', 'Tailor')).toBe('Tailor');
  });
});

describe('household & member search', () => {
  function household(
    id: string,
    name: string,
    updatedAt: string,
    hlb: string,
    people: Array<[string, string, Record<string, string>?]>,
  ): FamilyRecord {
    const members = people.map(([personName, relation, extra], index) =>
      makeMember(`${id}-${index}`, { name: personName, relationToHead: relation, ...(extra || {}) }, index === 0),
    );
    return {
      id,
      hlb,
      name,
      headMemberId: members[0].id,
      members,
      documents: [],
      status: 'draft',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt,
      audit: [],
    };
  }

  const verma = household('verma', 'Verma family', '2026-12-10T00:00:00.000Z', '0042', [
    ['Ramesh Verma', 'Head / मुखिया', {
      aadhaarNumber: '2345 6789 0123',
      mobileNumber: '9810011223',
      voterIdNumber: 'ABC1234567',
      passportNumber: 'P7654321',
      drivingLicence: 'DL0420110012345',
      bankAccounts: '3',
    }],
    ['सीता देवी', 'Spouse / पति/पत्नी'],
    ['Aarav', 'Son / पुत्र'],
  ]);
  const yadav = household('yadav', 'Yadav family', '2026-12-20T00:00:00.000Z', '0042', [
    ['Suresh Yadav', 'Head / मुखिया'],
    ['Mohit', 'Son / बेटा'],
  ]);
  const sonal = household('sonal', 'Sonal Gupta family', '2026-11-01T00:00:00.000Z', '0042', [
    ['Sonal Gupta', 'Head / मुखिया'],
  ]);
  const fernandes = household('fernandes', 'Fernandes family', '2026-12-15T00:00:00.000Z', '99', [
    ['Peter Anderson', 'Head / मुखिया'],
    ['José Fernandes', 'Brother / भाई'],
    ['चाँदनी', 'Wife'],
  ]);
  const khan = household('khan', 'Khan family', '2026-12-05T00:00:00.000Z', '0042', [
    ['Imran Khan', 'Head / मुखिया'],
    ['Zayd', 'Grandson / पोता'],
    ['ज़ैनब खान', 'Daughter / बेटी'],
    ['Noor', 'Granddaughter / पोत्री'],
  ]);
  const all = [verma, yadav, sonal, fernandes, khan];
  const ids = (results: FamilyRecord[]) => results.map(f => f.id);

  it('ranks name start > word start / relation word > substring, ties by updatedAt desc', () => {
    // sonal: household & member name start (3); yadav + verma: have a Son (2), yadav newer;
    // fernandes: "Anderson" substring (1); khan: only a Grandson -> no match
    expect(ids(searchHouseholds(all, 'son'))).toEqual(['sonal', 'yadav', 'verma', 'fernandes']);
    expect(scoreHouseholdMatch(sonal, 'son')).toBe(3);
    expect(scoreHouseholdMatch(verma, 'son')).toBe(2);
    expect(scoreHouseholdMatch(fernandes, 'son')).toBe(1);
    expect(scoreHouseholdMatch(khan, 'son')).toBe(0);
  });

  it('finds relations by Hindi words, including legacy spellings', () => {
    expect(ids(searchHouseholds(all, 'बेटा'))).toEqual(['yadav', 'verma']);
    expect(ids(searchHouseholds(all, 'बेटी'))).toEqual(['khan']);
    expect(ids(searchHouseholds(all, 'पोती'))).toEqual(['khan']);
    expect(ids(searchHouseholds(all, 'भाई'))).toEqual(['fernandes']);
  });

  it('is case/space/diacritic-insensitive and folds nukta and chandrabindu', () => {
    expect(ids(searchHouseholds(all, '  RAMESH    verma '))).toEqual(['verma']);
    expect(ids(searchHouseholds(all, 'jose'))).toEqual(['fernandes']);
    expect(ids(searchHouseholds(all, 'जैनब'))).toEqual(['khan']); // stored with nukta: ज़ैनब
    expect(ids(searchHouseholds(all, 'चांदनी'))).toEqual(['fernandes']); // stored with chandrabindu
    expect(ids(searchHouseholds(all, 'सीता'))).toEqual(['verma']);
    expect(ids(searchHouseholds(all, 'देवी'))).toEqual(['verma']);
  });

  it('matches HLB / house text (including normalised HLB codes)', () => {
    expect(ids(searchHouseholds(all, '0099'))).toEqual(['fernandes']);
    expect(ids(searchHouseholds(all, 'HLB-0099'))).toEqual(['fernandes']);
  });

  it('never matches sensitive ID fields', () => {
    for (const query of ['9810011223', '2345 6789 0123', '2345', 'ABC1234567', 'P7654321', 'DL0420110012345']) {
      expect(searchHouseholds(all, query)).toEqual([]);
    }
  });

  it('returns every household newest-first for a blank query without mutating input', () => {
    const before = ids(all);
    expect(ids(searchHouseholds(all, '   '))).toEqual(['yadav', 'fernandes', 'verma', 'khan', 'sonal']);
    expect(ids(all)).toEqual(before);
  });

  it('memberMatchesQuery matches names and relation words only', () => {
    const [, mohit] = yadav.members;
    const [, zayd] = khan.members;
    expect(memberMatchesQuery(mohit, 'बेटा')).toBe(true);
    expect(memberMatchesQuery(mohit, 'son')).toBe(true);
    expect(memberMatchesQuery(mohit, 'moh')).toBe(true);
    expect(memberMatchesQuery(zayd, 'son')).toBe(false);
    expect(memberMatchesQuery(verma.members[0], '9810011223')).toBe(false);
    expect(memberMatchesQuery(verma.members[0], '')).toBe(true);
  });

  it('treats a query as a relation only when it is made of relation words', () => {
    expect(kinshipRolesForQuery('बेटा')).toEqual(['son']);
    expect(kinshipRolesForQuery('daughter in law')).toEqual(['daughter_in_law']);
    expect(kinshipRolesForQuery('daugh')).toContain('daughter');
    expect(kinshipRolesForQuery('Verma son')).toEqual([]);
    expect(kinshipRolesForQuery('Sonu')).toEqual([]);
  });
});
