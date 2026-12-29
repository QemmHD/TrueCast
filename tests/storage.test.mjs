import test from "node:test";
import assert from "node:assert/strict";
import { store } from "../api.js";

test("Storage pressure only drops expired, replaceable local weather responses", (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else delete globalThis.localStorage;
  });
  const expired = JSON.stringify({ at: Date.now() - 86400001 });
  const old = "truecast-forecast-v3-test";
  const entries = new Map([
    [old, expired],
    ["truecast-models-v6-expired", expired],
    ["other-project-forecast", expired],
    ["truecast-places", "[]"],
    ["truecast-history-v1-city", expired],
    ["truecast-forecast-v6-valid", JSON.stringify({ at: Date.now() })],
  ]);
  const storage = {
    get length() {
      return entries.size;
    },
    key: (i) => [...entries.keys()][i],
    removeItem: (k) => entries.delete(k),
    getItem: (k) => entries.get(k),
    setItem(k, v) {
      if (entries.size >= 5)
        throw new DOMException("Full", "QuotaExceededError");
      entries.set(k, v);
    },
  };
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: storage,
  });
  assert.equal(store.set("truecast-forecast-v6-new", { at: Date.now() }), true);
  assert.equal(entries.has(old), false);
  assert.equal(entries.has("truecast-models-v6-expired"), false);
  assert.equal(
    store.set("truecast-forecast-v6-other", { at: Date.now() }),
    false,
  );
  assert.deepEqual(
    [...entries.keys()],
    [
      "other-project-forecast",
      "truecast-places",
      "truecast-history-v1-city",
      "truecast-forecast-v6-valid",
      "truecast-forecast-v6-new",
    ],
  );
  assert.deepEqual(store.get("truecast-places", null), []);
});
