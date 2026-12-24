import { describe, expect, it } from 'vitest';
import {
  accountTrialRemaining,
  accountTrialUsed,
  allocateHouseholdForAccount,
  canStartHouseholdForAccount,
  emptyPhaseTwoState,
  getEntitlement,
  hlbAccountTrialRemaining,
  PHASE_TWO_PLAN,
} from '../phase-two';

describe('Account-wide 10 free household credits across all 3 HLBs', () => {
  it('shares ONE pool of 10 free households across HLB 0001, 0002, and 0003', () => {
    let state = emptyPhaseTwoState();

    // Spend 4 free households on HLB 0001
    for (let i = 0; i < 4; i += 1) {
      const alloc = allocateHouseholdForAccount(state, '0001', PHASE_TWO_PLAN);
      expect(alloc?.method).toBe('trial');
      state = {
        ...state,
        entitlements: { ...state.entitlements, '0001': alloc!.entitlement },
      };
    }
    expect(accountTrialUsed(state)).toBe(4);
    expect(accountTrialRemaining(state, PHASE_TWO_PLAN)).toBe(6);

    // Spend 4 free households on HLB 0002
    for (let i = 0; i < 4; i += 1) {
      const alloc = allocateHouseholdForAccount(state, '0002', PHASE_TWO_PLAN);
      expect(alloc?.method).toBe('trial');
      state = {
        ...state,
        entitlements: { ...state.entitlements, '0002': alloc!.entitlement },
      };
    }
    expect(accountTrialUsed(state)).toBe(8);
    expect(accountTrialRemaining(state, PHASE_TWO_PLAN)).toBe(2);

    // Spend last 2 free households on HLB 0003
    for (let i = 0; i < 2; i += 1) {
      const alloc = allocateHouseholdForAccount(state, '0003', PHASE_TWO_PLAN);
      expect(alloc?.method).toBe('trial');
      state = {
        ...state,
        entitlements: { ...state.entitlements, '0003': alloc!.entitlement },
      };
    }
    expect(accountTrialUsed(state)).toBe(10);
    expect(accountTrialRemaining(state, PHASE_TWO_PLAN)).toBe(0);

    // ALL 3 HLBs must now be blocked until purchased
    expect(canStartHouseholdForAccount(state, '0001', PHASE_TWO_PLAN)).toBe(false);
    expect(canStartHouseholdForAccount(state, '0002', PHASE_TWO_PLAN)).toBe(false);
    expect(canStartHouseholdForAccount(state, '0003', PHASE_TWO_PLAN)).toBe(false);
    expect(allocateHouseholdForAccount(state, '0001', PHASE_TWO_PLAN)).toBeNull();
    expect(allocateHouseholdForAccount(state, '0003', PHASE_TWO_PLAN)).toBeNull();

    // Buying a paid pack on HLB 0003 unlocks HLB 0003 only
    const paidHlb3 = {
      ...getEntitlement(state, '0003', PHASE_TWO_PLAN),
      paid: true,
      paidCredits: 100,
      packsPurchased: 1,
    };
    state = { ...state, entitlements: { ...state.entitlements, '0003': paidHlb3 } };
    expect(canStartHouseholdForAccount(state, '0003', PHASE_TWO_PLAN)).toBe(true);
    expect(canStartHouseholdForAccount(state, '0001', PHASE_TWO_PLAN)).toBe(false);
    const paidAlloc = allocateHouseholdForAccount(state, '0003', PHASE_TWO_PLAN);
    expect(paidAlloc?.method).toBe('paid');
    expect(paidAlloc?.entitlement.paidCredits).toBe(99);
    expect(paidAlloc?.entitlement.paidCreditsUsed).toBe(1);
  });

  it('blocks free credits on any HLB whose trialLimit is 0 (4th+ HLB cap)', () => {
    const state = {
      ...emptyPhaseTwoState(),
      entitlements: {
        '0004': {
          trialUsed: 0,
          trialLimit: 0,
          paidCredits: 0,
          paid: false,
          updatedAt: new Date().toISOString(),
        },
      },
    };
    expect(hlbAccountTrialRemaining(state, '0004', PHASE_TWO_PLAN)).toBe(0);
    expect(canStartHouseholdForAccount(state, '0004', PHASE_TWO_PLAN)).toBe(false);
    expect(allocateHouseholdForAccount(state, '0004', PHASE_TWO_PLAN)).toBeNull();
  });
});
