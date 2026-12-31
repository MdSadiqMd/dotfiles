/** Runs inside the page's isolated world and returns everything the page has stored, as JSON text. */
async function collectPageState({ includesDatabases, rowLimit }) {
  const toPlain = (value) => {
    if (typeof value === "bigint") return `${value}n`;
    if (value instanceof Map) return { Map: [...value] };
    if (value instanceof Set) return { Set: [...value] };
    if (value instanceof Blob) return `Blob(${value.size} bytes, ${value.type})`;
    if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return `${value.constructor.name}(${value.byteLength} bytes)`;
    if (globalThis.CryptoKey && value instanceof CryptoKey) return `CryptoKey(${value.algorithm.name}, ${value.type})`;
    return value;
  };
  /** Unlike page JSON, stored values can contain themselves. Compares originals, because a Map is rewritten on every visit. */
  const toJson = (root) => {
    const ancestors = [];
    return JSON.stringify(root, function (key, value) {
      while (ancestors.length && ancestors.at(-1).plain !== this) ancestors.pop();
      if (ancestors.some(({ original }) => original === value)) return "[Circular]";
      const plain = toPlain(value);
      if (typeof plain === "object" && plain !== null) ancestors.push({ original: value, plain });
      return plain;
    });
  };
  // Encoded inside the attempt, so one value that cannot be read costs that value's database, not the snapshot.
  const attempt = async (read) => { try { return JSON.parse(toJson(await read())); } catch (error) { return { unavailable: String(error) }; } };
  const answered = (request) => new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

  async function readDatabase({ name, version }) {
    const request = indexedDB.open(name);
    // Only fires if the database was deleted meanwhile; aborting avoids recreating it.
    request.onupgradeneeded = () => request.transaction.abort();
    const database = await answered(request);
    database.onversionchange = () => database.close();
    try {
      const stores = {};
      for (const storeName of database.objectStoreNames) {
        const store = database.transaction(storeName).objectStore(storeName);
        const [rowCount, keys, values] = await Promise.all([answered(store.count()), answered(store.getAllKeys(null, rowLimit)), answered(store.getAll(null, rowLimit))]);
        stores[storeName] = { rowCount, isTruncated: rowCount > values.length, rows: values.map((value, index) => ({ key: keys[index], value })) };
      }
      return { name, version, stores };
    } finally {
      database.close();
    }
  }
  const readDatabases = async () => {
    const databases = [];
    for (const database of await indexedDB.databases()) databases.push(await attempt(() => readDatabase(database)));
    return databases;
  };
  const readCaches = async () => {
    const contents = {};
    for (const name of await caches.keys()) contents[name] = (await (await caches.open(name)).keys()).slice(0, rowLimit).map(({ method, url }) => `${method} ${url}`);
    return contents;
  };
  const readServiceWorkers = async () => (await navigator.serviceWorker.getRegistrations())
    .map(({ scope, active }) => ({ scope, script: active?.scriptURL, state: active?.state }));

  return JSON.stringify({
    url: location.href, title: document.title, visibility: document.visibilityState,
    html: `<!doctype html>\n${document.documentElement?.outerHTML ?? ""}`,
    storage: {
      localStorage: await attempt(() => ({ ...localStorage })),
      sessionStorage: await attempt(() => ({ ...sessionStorage })),
      ...(includesDatabases ? { indexedDB: await attempt(readDatabases), cacheStorage: await attempt(readCaches), serviceWorkers: await attempt(readServiceWorkers) } : {}),
    },
  });
}

export const collectPageStateExpression = (options) => `(${collectPageState})(${JSON.stringify(options)})`;
