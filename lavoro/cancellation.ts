/** Settle on abort even when a capability ignores its signal; only the caller may persist the result. */
export function untilCancelled<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    function cancel() {
      signal.removeEventListener('abort', cancel);
      reject(signal.reason);
    }
    signal.addEventListener('abort', cancel, { once: true });
    void Promise.resolve()
      .then(() => {
        signal.throwIfAborted();
        return work();
      })
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', cancel));
  });
}
