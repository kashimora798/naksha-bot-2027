import { describe, expect, it } from 'vitest';
import {
  ALL_MEMBER_FIELDS,
  allocateHousehold,
  canAddMember,
  createSampleFamily,
  getEntitlement,
  householdCount,
  organiseRawDetails,
  PHASE_TWO_PLAN,
  sortMembers,
  emptyPhaseTwoState,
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
