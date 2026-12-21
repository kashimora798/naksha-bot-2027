import { useEffect, useRef, useState } from 'react';
import { Button, Sheet } from '../ui';
import { Icon } from './Icons';
import {
  organiseRawDetails,
  sampleDocumentText,
  type DetailSuggestion,
} from '../../lib/phase-two';
import { documentNumberFromText, recogniseDocument, type OcrProgress } from '../../lib/phase-two-ocr';

export interface ExtractedDraft {
  fields: Record<string, string>;
  suggestions: DetailSuggestion[];
  documentNumber: string;
  extractedText: string;
  fileName: string;
  source: 'ocr' | 'manual';
}

interface DocumentScannerProps {
  open: boolean;
  hlb: string;
  onClose: () => void;
  onUseDraft: (draft: ExtractedDraft) => void;
}

export default function DocumentScanner({ open, hlb, onClose, onUseDraft }: DocumentScannerProps) {
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState('');
  const [text, setText] = useState('');
  const [documentNumber, setDocumentNumber] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<OcrProgress | null>(null);
  const [error, setError] = useState('');
  const [showRaw, setShowRaw] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) {
      setFile(null);
      setText('');
      setDocumentNumber('');
      setError('');
      setProgress(null);
      setBusy(false);
      setShowRaw(false);
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      setPreviewUrl('');
    }
  }, [open]);

  useEffect(() => () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
  }, [previewUrl]);

  const chooseFile = (selected?: File) => {
    setError('');
    if (!selected) return;
    if (!selected.type.startsWith('image/')) {
      setError('Please choose a JPG, PNG or other image of the document.');
      return;
    }
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setFile(selected);
    setPreviewUrl(URL.createObjectURL(selected));
    setText('');
    setDocumentNumber('');
  };

  const runOcr = async () => {
    if (!file) {
      setError('Choose a document image first, or paste the document text below.');
      return;
    }
    setBusy(true);
    setError('');
    setProgress({ status: 'Preparing on-device OCR', progress: 0 });
    try {
      const recognised = await recogniseDocument(file, setProgress);
      if (!recognised.trim()) throw new Error('No readable text was found. Try a sharper, well-lit photo or paste the text.');
      setText(recognised);
      setDocumentNumber(documentNumberFromText(recognised));
      setShowRaw(true);
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : 'OCR could not read this image.';
      setError(`${message} You can still paste the text below.`);
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const useDraft = (source: 'ocr' | 'manual') => {
    if (!text.trim()) {
      setError('Add document text before creating a draft.');
      return;
    }
    const parsed = organiseRawDetails(text);
    onUseDraft({
      fields: parsed.fields,
      suggestions: parsed.suggestions,
      documentNumber: documentNumber || documentNumberFromText(text),
      extractedText: text,
      fileName: file?.name || 'Pasted document text',
      source,
    });
  };

  const loadSample = () => {
    setText(sampleDocumentText());
    setDocumentNumber('DOC-0042-001');
    setFile(null);
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl('');
    setError('');
    setShowRaw(true);
  };

  return (
    <Sheet open={open} onClose={onClose} title="Scan a family document" maxWidth="lg" className="phase2-sheet" panelClassName="phase2-sheet-panel" closeIcon={<Icon name="close" size={18} />}>
      <div className="phase2-sheet-content space-y-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-sm font-bold text-[var(--color-ink)]">HLB {hlb}</p>
            <p className="mt-1 text-xs text-[var(--color-ink-secondary)]">Choose one document image at a time. You will review every suggestion.</p>
          </div>
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-[10px] font-bold text-emerald-700">
            <Icon name="shield" size={12} /> On-device OCR
          </span>
        </div>

        <input
          ref={inputRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={event => chooseFile(event.target.files?.[0])}
        />

        {previewUrl ? (
          <div className="overflow-hidden rounded-[var(--radius-lg)] border border-[var(--color-hairline)] bg-[var(--color-surface-2)]">
            <img src={previewUrl} alt="Selected document preview" className="max-h-64 w-full object-contain" />
            <div className="flex items-center justify-between gap-3 border-t border-[var(--color-hairline)] px-3 py-2.5">
              <span className="truncate text-xs text-[var(--color-ink-secondary)]">{file?.name}</span>
              <button type="button" onClick={() => inputRef.current?.click()} className="shrink-0 text-xs font-bold text-[var(--color-accent)]">Change image</button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            className="phase2-upload-zone flex w-full flex-col items-center justify-center px-5 py-7 text-center transition-colors"
          >
            <span className="flex h-11 w-11 items-center justify-center rounded-full bg-white text-[var(--color-accent)] shadow-sm"><Icon name="camera" size={23} /></span>
            <span className="mt-3 text-sm font-bold text-[var(--color-ink)]">Take a photo or choose an image</span>
            <span className="mt-1 text-xs text-[var(--color-ink-secondary)]">JPG or PNG · keep all four corners visible</span>
          </button>
        )}

        <Button variant="tinted" fullWidth onClick={runOcr} disabled={busy || !file} icon={<Icon name="scan" size={18} />}>
          {busy ? 'Reading on this device…' : 'Extract details on this device'}
        </Button>

        {progress && (
          <div className="rounded-[var(--radius-md)] bg-[var(--color-surface-2)] p-3">
            <div className="flex justify-between text-xs font-semibold text-[var(--color-ink-secondary)]"><span>{progress.status}</span><span>{Math.round(progress.progress * 100)}%</span></div>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white"><div className="h-full rounded-full bg-[var(--color-accent)] transition-all" style={{ width: `${Math.max(4, progress.progress * 100)}%` }} /></div>
          </div>
        )}

        {error && <p role="alert" className="rounded-[var(--radius-md)] bg-rose-50 p-3 text-xs leading-relaxed text-[var(--color-danger)]">{error}</p>}

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label htmlFor="document-text" className="text-xs font-bold text-[var(--color-ink)]">Document text</label>
            <button type="button" onClick={loadSample} className="text-xs font-bold text-[var(--color-accent)]">Use sample text</button>
          </div>
          <textarea
            id="document-text"
            value={text}
            onChange={event => { setText(event.target.value); setDocumentNumber(documentNumberFromText(event.target.value)); }}
            placeholder="Paste OCR text or type the document details here…"
            rows={6}
            className="phase2-field w-full resize-y rounded-[var(--radius-md)] border bg-[var(--color-surface)] p-3 text-sm leading-relaxed text-[var(--color-ink)] outline-none placeholder:text-[var(--color-ink-tertiary)] focus:ring-2 focus:ring-[var(--color-accent)]"
          />
          <p className="text-[11px] leading-relaxed text-[var(--color-ink-tertiary)]">OCR can misread handwriting. Always compare the text with the original image.</p>
        </div>

        {text && (
          <div className="rounded-[var(--radius-lg)] border border-[var(--color-hairline)] p-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-xs font-bold text-[var(--color-ink)]">Draft extraction</p>
                <p className="mt-0.5 text-[11px] text-[var(--color-ink-secondary)]">{documentNumber ? `Document no. ${documentNumber}` : 'Document number not found — you can add it later'}</p>
              </div>
              <button type="button" onClick={() => setShowRaw(value => !value)} className="text-xs font-bold text-[var(--color-accent)]">{showRaw ? 'Hide' : 'View'} text</button>
            </div>
            {showRaw && <pre className="mt-3 max-h-40 overflow-auto whitespace-pre-wrap rounded-[var(--radius-md)] bg-[var(--color-surface-2)] p-3 font-sans text-xs leading-relaxed text-[var(--color-ink-secondary)]">{text}</pre>}
          </div>
        )}

        <div className="flex flex-col gap-2 sm:flex-row">
          <Button variant="plain" fullWidth onClick={onClose}>Cancel</Button>
          <Button fullWidth onClick={() => useDraft(file ? 'ocr' : 'manual')} disabled={!text.trim()} icon={<Icon name="edit" size={17} />}>
            Review extracted details
          </Button>
        </div>
      </div>
    </Sheet>
  );
}
