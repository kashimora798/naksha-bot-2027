export interface OcrProgress {
  status: string;
  progress: number;
}

/**
 * Run Tesseract in the browser. The image is not uploaded to our API. The
 * engine may need to fetch its language/worker assets on the first use; after
 * that the recognition itself happens locally in the browser.
 */
export async function recogniseDocument(
  file: File,
  onProgress?: (progress: OcrProgress) => void,
): Promise<string> {
  const { createWorker } = await import('tesseract.js');
  let worker: Awaited<ReturnType<typeof createWorker>> | undefined;
  try {
    worker = await createWorker('eng+hin', 1, {
      logger: (message: { status?: string; progress?: number }) => {
        onProgress?.({
          status: message.status || 'Reading document',
          progress: typeof message.progress === 'number' ? message.progress : 0,
        });
      },
    });
    const result = await worker.recognize(file);
    return result.data.text || '';
  } finally {
    if (worker) await worker.terminate();
  }
}

export function documentNumberFromText(text: string): string {
  const match = text.match(/(?:document\s*(?:number|no\.?)|document\s*number|दस्तावेज़\s*संख्या)\s*[:\-#]?\s*([A-Z0-9][A-Z0-9/_-]{2,})/i);
  return match?.[1]?.trim() || '';
}
