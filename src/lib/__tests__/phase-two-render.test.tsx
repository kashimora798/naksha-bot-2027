import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import PhaseTwoDashboard from '../../screens/PhaseTwoDashboard';
import FamilyWorkspace from '../../components/phase-two/FamilyWorkspace';
import ExtractedDebugPanel from '../../components/phase-two/ExtractedDebugPanel';
import { createSampleFamily, getEntitlement, emptyPhaseTwoState } from '../phase-two';

describe('Phase 2 rendering', () => {
  it('renders the dashboard without a browser runtime', () => {
    const html = renderToString(<MemoryRouter><PhaseTwoDashboard /></MemoryRouter>);
    expect(html).toContain('Namaste');
    expect(html).toContain('Your HLBs will appear here');
    // No technical safety banners on the home screen.
    expect(html).not.toContain('Safeguards active');
  });

  it('renders the family list for an HLB', () => {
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
    expect(html).toContain('HLB 0042');
    expect(html).toContain('New family');
    expect(html).toContain('रामुआ');
  });

  it('renders formatted extracted debug info including QR/barcode chips and timing', () => {
    const html = renderToString(
      <ExtractedDebugPanel
        open
        onToggle={() => {}}
        entries={[
          {
            id: 'dbg-1',
            fileName: 'card.jpg',
            status: 'done',
            elapsedMs: 420,
            outcome: 'created_person',
            personLabel: 'Meena Devi',
            reason: 'Person 1 of 10',
            uniqueFieldsAdded: ['name', 'aadhaarNumber'],
            result: {
              documentType: 'aadhaar',
              documentTypeConfidence: 'high',
              tier: 'tier1_qr',
              documentNumber: 'XXXX XXXX 4321',
              fields: { name: 'Meena Devi', aadhaarNumber: 'XXXX XXXX 4321' },
              suggestions: [],
              detectedCodes: [{ format: 'qr_code', rawValue: 'XXXX XXXX 4321' }],
              extractedText: 'Name: Meena Devi',
              warnings: [],
            },
          },
        ]}
      />,
    );
    const plain = html.replace(/<!--\s*-->/g, '');
    expect(plain).toContain('Debug: Extracted info (1)');
    expect(plain).toContain('420 ms');
    expect(plain).toContain('Aadhaar Card');
    expect(plain).toContain('qr_code');
    expect(plain).toContain('Name of the person');
    expect(plain).toContain('Meena Devi');
    expect(plain).toContain('XXXX XXXX 4321');
    expect(plain).toContain('Raw extracted text');
  });
});
