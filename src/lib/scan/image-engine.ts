/** Sends photos to the image worker; falls back to the page itself on older browsers. */
import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';
import type { PreparedPhoto } from './image-task';

export interface ImageEngine {
  prepare(photo: Blob, whole?: boolean): Promise<PreparedPhoto>;
  stop(): void;
}

interface Reply { id: number; result?: PreparedPhoto; error?: { name: string; message: string } }

export function createImageEngine(): ImageEngine {
  const wasm = () => new URL(wasmUrl, self.location.href).href;
  let worker: Worker | null = null;
  let next = 1;
  const waiting = new Map<number, { resolve: (p: PreparedPhoto) => void; reject: (e: Error) => void }>();

  const failAll = (error: Error) => {
    for (const w of waiting.values()) w.reject(error);
    waiting.clear();
  };

  const canUseWorker = typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined';

  const start = (): Worker => {
    if (worker) return worker;
    const created = new Worker(new URL('./image-worker.ts', import.meta.url), { type: 'module' });
    created.onmessage = (event: MessageEvent<Reply>) => {
      const { id, result, error } = event.data;
      const job = waiting.get(id);
      if (!job) return;
      waiting.delete(id);
      if (result) job.resolve(result);
      else job.reject(Object.assign(new Error(error?.message || 'Could not process the photo.'), { name: error?.name || 'Error' }));
    };
    created.onerror = event => {
      event.preventDefault();
      if (worker === created) worker = null;
      created.terminate();
      failAll(new Error('Could not process the photo. Please try again.'));
    };
    worker = created;
    return created;
  };

  return {
    async prepare(photo, whole = false) {
      const options = { whole, wasmUrl: wasm() };
      if (!canUseWorker) return (await import('./image-task')).prepareWith(photo, options);
      return new Promise((resolve, reject) => {
        const id = next; next += 1;
        waiting.set(id, { resolve, reject });
        start().postMessage({ id, photo, options });
      });
    },
    stop() {
      worker?.terminate();
      worker = null;
      failAll(new Error('Stopped'));
    },
  };
}
