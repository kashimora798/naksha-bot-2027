import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import PhaseTwoDashboard from '../../screens/PhaseTwoDashboard';
import FamilyWorkspace from '../../components/phase-two/FamilyWorkspace';
import { createSampleFamily, getEntitlement, emptyPhaseTwoState } from '../phase-two';

describe('Phase 2 rendering', () => {
  it('renders the dashboard without a browser runtime', () => {
    const html = renderToString(<MemoryRouter><PhaseTwoDashboard /></MemoryRouter>);
    expect(html).toContain('Family data, finally in order.');
    expect(html).toContain('Phase 1 · HLB maps');
  });

  it('renders a sample household and its member cards', () => {
    const sample = createSampleFamily('0042');
    const state = emptyPhaseTwoState();
    const html = renderToString(
      <FamilyWorkspace
        hlb="0042"
        families={[sample]}
        entitlement={getEntitlement(state, '0042')}
        onBack={() => {}}
        onSaveFamily={() => ({ ok: true })}
        onRequestPayment={() => {}}
        onExport={() => {}}
      />,
    );
    expect(html).toContain('Households');
    expect(html).toContain('रामुआ');
  });
});
