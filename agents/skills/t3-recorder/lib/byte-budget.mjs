/** Lets work through while its combined size fits the limit; the rest waits in order. One oversized item may run alone. */
export function createByteBudget(limitBytes) {
  const waiting = [];
  let usedBytes = 0;

  function admit() {
    while (waiting.length && (usedBytes === 0 || usedBytes + waiting[0].sizeBytes <= limitBytes)) {
      const { sizeBytes, start } = waiting.shift();
      usedBytes += sizeBytes;
      start();
    }
  }

  return async function withinBudget(sizeBytes, work) {
    await new Promise((start) => { waiting.push({ sizeBytes, start }); admit(); });
    try {
      return await work();
    } finally {
      usedBytes -= sizeBytes;
      admit();
    }
  };
}
