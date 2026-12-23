import { describe, expect, it } from 'vitest';
import {
  ALL_MEMBER_FIELDS,
  allocateHousehold,
  canAddMember,
  createSampleFamily,
  emptyPhaseTwoState,
  entitlementFromServer,
  formatInrFromPaise,
  getEntitlement,
  householdCount,
  normalizeHlb,
  organiseRawDetails,
  PHASE_TWO_PLAN,
  planFromServer,
  safeReturnPath,
  sortMembers,
} from '../phase-two';

describe('Phase 2 family records', () => {
  it('includes every requested member question area', () => {
    const keys = ALL_MEMBER_FIELDS.map(field => field.key);
    expect(keys).toEqual(expect.arrayContaining([
      'name', 'relationToHead', 'gender', 'dateOfBirth', 'age', 'maritalStatus',
      'spouseName', 'nationality', 'religion', 'caste', 'fatherDetails', 'motherDetails',
      'disability', 'languages', 'literacy', 'digitalLiteracy', 'educationStatus',
      'highestEducation', 'educationStream', 'workedLastYear', 'economicCategory',
      'occupation', 'industry', 'workerClass', 'nonEconomicActivity', 'seekingWork',
      'commute', 'birthPlace', 'previousResidence', 'migrationReason', 'residenceDuration',
      'permanentAddress', 'currentLivingChildren', 'everBornChildren', 'childrenLastYear',
      'covidVaccinationPlace', 'bankAccounts', 'mobileNumber', 'aadhaarNumber',
      'voterIdNumber', 'passportNumber', 'drivingLicence',
    ]));
  });

  it('puts the head first and orders children by age', () => {
    const family = createSampleFamily('0042');
    const older = { ...family.members[2], id: 'older', fields: { ...family.members[2].fields, name: 'Older', age: '12' } };
    const ordered = sortMembers([...family.members, older]);
    expect(ordered[0].id).toBe(family.headMemberId);
    expect(ordered.findIndex(member => member.id === 'older')).toBeLessThan(ordered.findIndex(member => member.id === family.members[2].id));
  });

  it('turns rough work notes into reviewable suggestions', () => {
    const result = organiseRawDetails('Ramua works as a private worker in a factory. He is 38 years old.');
    expect(result.fields.name).toBe('Ramua');
    expect(result.fields.occupation).toBe('Private worker');
    expect(result.fields.industry).toBe('Factory / manufacturing');
    expect(result.fields.age).toBe('38');
    expect(result.suggestions.length).toBeGreaterThan(0);
  });

  it('uses the trial before paid credits and stops at the limit', () => {
    const state = emptyPhaseTwoState();
    const initial = getEntitlement(state, '0042');
    const first = allocateHousehold(initial);
    expect(first?.method).toBe('trial');
    expect(first?.entitlement.trialUsed).toBe(1);
    const withBoth = allocateHousehold({ ...initial, paidCredits: 2 });
    expect(withBoth?.method).toBe('trial');
    expect(withBoth?.entitlement.paidCredits).toBe(2);
    const exhausted = { ...initial, trialUsed: initial.trialLimit, paidCredits: 1 };
    const paid = allocateHousehold(exhausted);
    expect(paid?.method).toBe('paid');
    expect(paid?.entitlement.paidCredits).toBe(0);
    expect(allocateHousehold({ ...exhausted, paidCredits: 0 })).toBeNull();
  });

  it('does not count fictional samples as real households', () => {
    const sample = createSampleFamily('0042');
    expect(householdCount([sample], '0042')).toBe(0);
    expect(householdCount([{ ...sample, isSample: false }], '0042')).toBe(1);
  });

  it('allows ten free households with up to ten members in each household', () => {
    const sample = createSampleFamily('0042');
    expect(PHASE_TWO_PLAN.trialHouseholdsPerHlb).toBe(10);
    expect(PHASE_TWO_PLAN.membersPerHousehold).toBe(10);
    expect(canAddMember(sample)).toBe(true);
    const fullHousehold = {
      ...sample,
      members: Array.from({ length: PHASE_TWO_PLAN.membersPerHousehold }, (_, index) => ({
        ...sample.members[0],
        id: `member-${index}`,
      })),
    };
    expect(canAddMember(fullHousehold)).toBe(false);
  });
});

describe('Phase 2 Step 1 payment & entitlement helpers', () => {
  it('normalizes HLB identifiers consistently across formats', () => {
    expect(normalizeHlb('0042')).toBe('0042');
    expect(normalizeHlb('  HLB 0042  ')).toBe('0042');
    expect(normalizeHlb('hlb-0042 a')).toBe('0042A');
    expect(normalizeHlb('HLB: 12_b')).toBe('12_B');
    expect(normalizeHlb('')).toBe('');
    expect(normalizeHlb(null)).toBe('');
  });

  it('formats paise into INR labels cleanly', () => {
    expect(formatInrFromPaise(29900)).toBe('₹299');
    expect(formatInrFromPaise(49900)).toBe('₹499');
    expect(formatInrFromPaise(29950)).toBe('₹299.50');
  });

  it('hydrates DB plan pricing and falls back safely on invalid rows', () => {
    const dbPlan = planFromServer({
      plan_code: 'pack_100',
      display_name: 'Festive 150 Pack',
      price_paise: 34900,
      currency: 'INR',
      households_per_pack: 150,
      trial_households_per_hlb: 12,
      members_per_household: 10,
    });
    expect(dbPlan.pricePaise).toBe(34900);
    expect(dbPlan.priceInr).toBe(349);
    expect(dbPlan.householdScans).toBe(150);
    expect(dbPlan.trialHouseholdsPerHlb).toBe(12);
    expect(dbPlan.displayName).toBe('Festive 150 Pack');

    expect(planFromServer(null)).toEqual(PHASE_TWO_PLAN);
    expect(planFromServer({ price_paise: -10, households_per_pack: 0 })).toEqual(PHASE_TWO_PLAN);
  });

  it('looks up entitlements using normalized HLB keys and DB trial defaults', () => {
    const state = emptyPhaseTwoState();
    const customPlan = { ...PHASE_TWO_PLAN, trialHouseholdsPerHlb: 15 };
    const created = getEntitlement(state, 'HLB 0099', customPlan);
    expect(created.trialLimit).toBe(15);

    const withExisting = {
      ...state,
      entitlements: {
        '0099': { ...created, paid: true, paidCredits: 100, packsPurchased: 1 },
      },
    };
    const found = getEntitlement(withExisting, 'hlb-0099');
    expect(found.paid).toBe(true);
    expect(found.paidCredits).toBe(100);
  });

  it('tracks paidCreditsUsed when allocating from paid credits', () => {
    const state = emptyPhaseTwoState();
    const base = {
      ...getEntitlement(state, '0042'),
      trialUsed: 10,
      trialLimit: 10,
      paid: true,
      paidCredits: 2,
      paidCreditsUsed: 5,
      packsPurchased: 1,
    };
    const next = allocateHousehold(base);
    expect(next?.method).toBe('paid');
    expect(next?.entitlement.paidCredits).toBe(1);
    expect(next?.entitlement.paidCreditsUsed).toBe(6);
  });

  it('merges server entitlement snapshots including top-up packs without lowering local trial usage', () => {
    const local = {
      ...getEntitlement(emptyPhaseTwoState(), '0042'),
      trialUsed: 4,
      paidCredits: 0,
      paid: false,
    };
    const merged = entitlementFromServer({
      id: 'srv-uuid',
      trial_used: 2,
      trial_limit: 10,
      paid_credits: 200,
      paid_credits_used: 12,
      packs_purchased: 2,
      paid: true,
      payment_status: 'paid',
      updated_at: '2026-12-21T10:00:00.000Z',
    }, local);
    expect(merged.id).toBe('srv-uuid');
    expect(merged.trialUsed).toBe(4);
    expect(merged.paidCredits).toBe(200);
    expect(merged.paidCreditsUsed).toBe(12);
    expect(merged.packsPurchased).toBe(2);
    expect(merged.paid).toBe(true);
    expect(merged.paymentStatus).toBe('paid');
  });

  it('validates sign-in returnTo paths against open redirects', () => {
    expect(safeReturnPath('/phase-two?payment=return&kind=phase2&order_id=p2_123')).toBe(
      '/phase-two?payment=return&kind=phase2&order_id=p2_123',
    );
    expect(safeReturnPath('/app')).toBe('/app');
    expect(safeReturnPath('//evil.example/phish')).toBe('/app');
    expect(safeReturnPath('https://evil.example/phish')).toBe('/app');
    expect(safeReturnPath('/\\evil.example')).toBe('/app');
    expect(safeReturnPath(null, '/phase-two')).toBe('/phase-two');
    expect(safeReturnPath('', '/phase-two')).toBe('/phase-two');
  });
});
