export const $ = (id) => document.getElementById(id);
// GitHub Pages shares origin storage with other projects on the account.
// On quota pressure reclaim only expired, reproducible TrueCast responses.
// Never clear preferences, saved places, user history or another app’s data.
function removeExpiredResponses(storage, except) {
  const now = Date.now();
  const ages = [
    [/^truecast-forecast-v\d+-/, 86400000],
    [/^truecast-(conditions|air|observation)-v\d+-/, 3600000],
    [/^truecast-(qpe|rrfs|alerts)-v\d+-/, 5400000],
    [/^truecast-(nws-hours-v\d+|stations|nws-point|past-v\d+)-/, 21600000],
    [/^truecast-(radar-pin|models-v6)-/, 900000],
  ];
  let reclaimed = false;
  for (let i = storage.length - 1; i >= 0; i--) {
    const key = storage.key(i);
    if (!key || key === except) continue;
    const limit = ages.find(([pattern]) => pattern.test(key))?.[1];
    if (!limit) continue;
    let at;
    try {
      at = JSON.parse(storage.getItem(key))?.at;
    } catch {
      continue;
    }
    if (Number.isFinite(at) && now - at > limit) {
      storage.removeItem(key);
      reclaimed = true;
    }
  }
  return reclaimed;
}
export const store = {
  get(key, fallback) {
    try {
      return JSON.parse(localStorage.getItem(key)) ?? fallback;
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      const payload = JSON.stringify(value);
      try {
        localStorage.setItem(key, payload);
      } catch (error) {
        if (
          error?.name !== "QuotaExceededError" ||
          !removeExpiredResponses(localStorage, key)
        )
          return false;
        localStorage.setItem(key, payload);
      }
      return true;
    } catch {
      return false;
    }
  },
};
export function node(tag, text, cls) {
  const n = document.createElement(tag);
  if (text != null) n.textContent = text;
  if (cls) n.className = cls;
  return n;
}
export async function json(url, options = 18000) {
  const settings =
    typeof options === "number" ? { timeoutMs: options } : options;
  const controller = new AbortController(),
    abort = () => controller.abort();
  if (settings.signal?.aborted) controller.abort();
  else settings.signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, settings.timeoutMs || 18000);
  try {
    const r = await fetch(url, {
      signal: controller.signal,
      cache: settings.cache || "default",
    });
    if (!r.ok) {
      const e = new Error(`Source returned ${r.status}`);
      e.status = r.status;
      const retry = r.headers.get("retry-after");
      if (retry) {
        const seconds = Number(retry);
        e.retryAt = Number.isFinite(seconds)
          ? Date.now() + seconds * 1000
          : Date.parse(retry) || 0;
      }
      throw e;
    }
    const d = await r.json();
    if (d.error)
      throw new Error(d.reason || d.error.message || "Source unavailable");
    const maxAge = Number(
      /(?:^|,)\s*max-age=(\d+)/i.exec(
        r.headers.get("cache-control") || "",
      )?.[1],
    );
    const age = Number(r.headers.get("age") || 0),
      expires = Date.parse(r.headers.get("expires") || "");
    const expiresAt = Number.isFinite(expires)
      ? expires
      : maxAge > 0
        ? Date.now() + Math.max(0, maxAge - age) * 1000
        : null;
    return settings.metadata ? { body: d, expiresAt } : d;
  } finally {
    clearTimeout(timer);
    settings.signal?.removeEventListener("abort", abort);
  }
}
export function reducedMotion() {
  return (
    document.body?.dataset.motion === "reduced" ||
    matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}
