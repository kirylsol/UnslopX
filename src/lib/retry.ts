/** Each tab can retry a missing tweet twice. A permanent failure waits for a configuration change or reload. */
export function nextRetry(attempts: number, transient: boolean): number | null {
  if (!transient || attempts >= 2) return null;
  return 30_000 * 2 ** attempts;
}

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const TRANSIENT = [
  'TimeoutError',
  'APIConnectionError',
  'APIConnectionTimeoutError',
  // Chrome's built-in model, for example when its process restarts.
  'AbortError',
  'InvalidStateError',
  'OperationError',
  'UnknownError',
];

export function isTransient(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if ('status' in error && typeof error.status === 'number')
    return [408, 409, 429].includes(error.status) || error.status >= 500;
  return TRANSIENT.includes(error.name);
}
