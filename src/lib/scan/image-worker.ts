/// <reference lib="webworker" />
import { prepareWith, type PrepareOptions } from './image-task';

interface Request { id: number; photo: Blob; options: PrepareOptions }

const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = async (event: MessageEvent<Request>) => {
  const { id, photo, options } = event.data;
  try {
    const result = await prepareWith(photo, options);
    scope.postMessage({ id, result }, result.cards.map(c => c.gray.data.buffer));
  } catch (err) {
    const { name, message } = err instanceof Error ? err : new Error(String(err));
    scope.postMessage({ id, error: { name, message } });
  }
};
