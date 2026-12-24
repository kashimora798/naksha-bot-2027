import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import PhaseTwoDashboard from '../../screens/PhaseTwoDashboard';
import FamilyWorkspace from '../../components/phase-two/FamilyWorkspace';
import FamilyTreePanel from '../../components/phase-two/FamilyTreePanel';
import { createSampleFamily, getEntitlement, emptyPhaseTwoState, memberName } from '../phase-two';

describe('Phase 2 rendering', () => {
  it('renders the dashboard without a browser runtime', () => {
    const html = renderToString(<MemoryRouter><PhaseTwoDashboard /></MemoryRouter>);
    expect(html).toContain('Namaste');
    expect(html).toContain('Sort your data. See your family tree.');
    expect(html).not.toMatch(/HLB|census|Phase \d/i);
    // No technical safety banners on the home screen.
    expect(html).not.toContain('Safeguards active');
  });

  it('renders the family list for a folder', () => {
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
    expect(html).toContain('Folder 0042');
    expect(html).toContain('New family');
    expect(html).toContain('रामुआ');
  });

  it('shows every person of a family in the tree', () => {
    const sample = createSampleFamily('0042');
    const html = renderToString(<FamilyTreePanel family={sample} onEditMember={() => {}} onSwapHead={() => {}} />);
    for (const member of sample.members) expect(html).toContain(memberName(member));
    expect(html).toContain('Generations');
  });
});
