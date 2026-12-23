import { useEffect, useState } from 'react';
import { Button, Input, Sheet } from '../ui';

interface GeoPdfMapSheetProps {
  open: boolean;
  /** Pre-filled HLB (the user can only make maps for their own HLBs). */
  hlb?: string;
  onClose: () => void;
  onExtracted: (initialData: {
    hlbNumber: string;
    boundaryPins: { lat: number; lng: number }[];
    boundaryClosed: true;
    center: { lat: number; lng: number };
    isAutoFetched: true;
    mode: 'sat-extractor';
  }) => void;
}

/** Upload an official GeoPDF + HLB code → boundary is extracted automatically. */
export default function GeoPdfMapSheet({ open, hlb = '', onClose, onExtracted }: GeoPdfMapSheetProps) {
  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [hlbCode, setHlbCode] = useState(hlb);
  const [status, setStatus] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setHlbCode(hlb);
    setError(null);
    setStatus('');
  }, [open, hlb]);

  const handleExtract = async () => {
    if (!pdfFile || !hlbCode.trim()) {
      setError('Choose the GeoPDF file and enter the HLB number.');
      return;
    }
    setError(null);
    setStatus('Reading the map… this can take a minute');
    try {
      const formData = new FormData();
      formData.append('file', pdfFile);
      formData.append('hlb', hlbCode.trim());
      const apiUrl = import.meta.env.VITE_EXTRACTOR_API_URL || 'https://naksha-bot-2027.onrender.com';
      const res = await fetch(`${apiUrl}/api/extract`, { method: 'POST', body: formData });
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(errorData.detail || `Server returned error status ${res.status}`);
      }
      const geojson = await res.json();
      const coords = geojson.geometry?.coordinates?.[0];
      if (!coords || coords.length < 3) throw new Error('Could not find this HLB boundary in the PDF.');
      const boundaryPins = coords.map(([lng, lat]: [number, number]) => ({ lat, lng }));
      const center = {
        lat: boundaryPins.reduce((sum: number, p: { lat: number }) => sum + p.lat, 0) / boundaryPins.length,
        lng: boundaryPins.reduce((sum: number, p: { lng: number }) => sum + p.lng, 0) / boundaryPins.length,
      };
      setPdfFile(null);
      setStatus('');
      onExtracted({
        hlbNumber: hlbCode.trim(),
        boundaryPins,
        boundaryClosed: true,
        center,
        isAutoFetched: true,
        mode: 'sat-extractor',
      });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Connection failed.');
      setStatus('');
    }
  };

  return (
    <Sheet open={open} onClose={onClose} title="Map from GeoPDF" maxWidth="md">
      <div className="space-y-4">
        <p className="text-sm text-[var(--color-ink-secondary)]">
          Upload the official GeoPDF. The HLB boundary is drawn for you.
        </p>
        <a
          href="https://youtube.com/shorts/xr5ordg1r-k?feature=share"
          target="_blank"
          rel="noopener noreferrer"
          className="block text-sm font-semibold text-[var(--color-accent)]"
        >
          Watch: how to download the GeoPDF ↗
        </a>
        <Input
          label="HLB number"
          placeholder="e.g. 0042"
          value={hlbCode}
          onChange={e => setHlbCode(e.target.value)}
          disabled={Boolean(hlb)}
        />
        <div className="flex flex-col gap-1.5">
          <label className="text-xs font-semibold text-[var(--color-ink-secondary)]">GeoPDF file</label>
          <input
            type="file"
            accept=".pdf"
            onChange={e => setPdfFile(e.target.files?.[0] || null)}
            className="text-sm text-[var(--color-ink)]"
          />
        </div>
        {error && <p className="text-sm font-semibold text-[var(--color-danger)]">{error}</p>}
        {status && <p className="text-sm text-[var(--color-accent)] animate-pulse">{status}</p>}
        <Button onClick={() => void handleExtract()} fullWidth size="lg" disabled={Boolean(status)}>
          Make map
        </Button>
      </div>
    </Sheet>
  );
}
