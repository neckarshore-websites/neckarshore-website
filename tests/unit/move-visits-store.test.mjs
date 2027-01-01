/**
 * The one-off move of the visit data to Frankfurt (scripts/move-visits-store.mjs,
 * planning#2875). Not covered: the real Upstash API; the dry run against both
 * stores shows that.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { missingEntries, moveVisits } from "../../scripts/move-visits-store.mjs";

const NOW = 100; // seconds
const at = { now: () => NOW * 1000 };

/** A small Redis in memory: lists, sets and expiry times, EXPIREAT with LT. */
function memory(data = {}) {
  const values = new Map(Object.entries(data).map(([k, v]) => [k, [...v.values]]));
  const expiry = new Map(Object.entries(data).filter(([, v]) => v.at).map(([k, v]) => [k, v.at]));
  const read = async (key) => [...(values.get(key) ?? [])];
  const ops = {
    rpush: (key, ...v) => values.set(key, [...(values.get(key) ?? []), ...v]),
    sadd: (key, ...v) => values.set(key, [...new Set([...(values.get(key) ?? []), ...v])]),
    expireat: (key, at, option) => {
      assert.equal(option, "LT");
      if (!expiry.has(key) || at < expiry.get(key)) expiry.set(key, at);
    },
  };
  return {
    values,
    expiry,
    scan: async () => ["0", [...values.keys()]],
    ttl: async (key) => (values.has(key) ? expiry.has(key) ? expiry.get(key) - NOW : -1 : -2),
    lrange: read,
    smembers: read,
    multi() {
      const queue = [];
      const tx = { exec: async () => queue.forEach((run) => run()) };
      for (const name of Object.keys(ops)) tx[name] = (...args) => (queue.push(() => ops[name](...args)), tx);
      return tx;
    },
  };
}

const old = () =>
  memory({
    "events:2026-12-30": { values: ["a", "b", "a"], at: 1000 },
    "visitors:2026-12-30": { values: ["v1", "v2"], at: 1001 },
    "events:2026-12-31": { values: ["c"] }, // no expiry
    "salt:2026-12-31": { values: ["s:secret"], at: 900 },
  });

test("missingEntries counts equal entries instead of merging them", () => {
  assert.deepEqual(missingEntries(["a", "b", "a"], ["a"]), ["b", "a"]);
  assert.deepEqual(missingEntries(["a"], ["a", "x"]), []);
});

test("a dry run writes nothing", async () => {
  const to = memory();
  const r = await moveVisits(old(), to, { apply: false, ...at });
  assert.equal(r.copied, 5);
  assert.equal(to.values.size, 0);
});

test("events and visitors arrive with the old expiry; salt and keys without expiry stay", async () => {
  const from = old();
  const to = memory();
  const r = await moveVisits(from, to, { apply: true, ...at });
  assert.deepEqual([...to.values.keys()].sort(), ["events:2026-12-30", "visitors:2026-12-30"]);
  assert.deepEqual(to.values.get("events:2026-12-30"), ["a", "b", "a"]);
  assert.equal(to.expiry.get("events:2026-12-30"), 1000);
  assert.equal(to.expiry.get("visitors:2026-12-30"), 1001);
  assert.deepEqual([r.source, r.copied, r.skipped, r.noExpiry, r.stillMissing], [5, 5, 1, 1, 0]);
  assert.equal(from.values.size, 4, "the old store must stay as it was");
});

test("the day of the switch keeps its new events, and its expiry gets shorter, not longer", async () => {
  const to = memory({ "events:2026-12-30": { values: ["new"], at: 5000 }, "visitors:2026-12-30": { values: ["v1"], at: 500 } });
  await moveVisits(old(), to, { apply: true, ...at });
  assert.deepEqual(to.values.get("events:2026-12-30"), ["new", "a", "b", "a"]);
  assert.equal(to.expiry.get("events:2026-12-30"), 1000);
  assert.equal(to.expiry.get("visitors:2026-12-30"), 500);
});

test("a second run copies nothing", async () => {
  const from = old();
  const to = memory();
  await moveVisits(from, to, { apply: true, ...at });
  assert.equal((await moveVisits(from, to, { apply: true, ...at })).copied, 0);
  assert.equal(to.values.get("events:2026-12-30").length, 3);
});

test("more entries than one batch all arrive", async () => {
  const many = Array.from({ length: 450 }, (_, i) => `e${i}`);
  const to = memory();
  const r = await moveVisits(memory({ "events:2026-12-29": { values: many, at: 900 } }), to, { apply: true, ...at });
  assert.equal(to.values.get("events:2026-12-29").length, 450);
  assert.equal(r.stillMissing, 0);
});

test("a slow answer never lengthens the expiry", async () => {
  let clock = NOW * 1000;
  const from = memory({ "events:2026-12-30": { values: ["a"], at: 1000 } });
  const ttl = from.ttl;
  from.ttl = async (key) => {
    const left = await ttl(key);
    clock += 5000;
    return left;
  };
  const to = memory();
  await moveVisits(from, to, { apply: true, now: () => clock });
  assert.equal(to.expiry.get("events:2026-12-30"), 1000);
});
