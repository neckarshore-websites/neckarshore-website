#!/usr/bin/env node
/**
 * One-off move of the visit data from the store in the USA to the one in
 * Frankfurt (planning#2875). Run it AFTER the deployment that writes to
 * Frankfurt is live; before that, the old store still gains events.
 *
 * DRY RUN BY DEFAULT. Prints counts, never a value, never an address or token.
 * It only reads the old store and deletes nothing. Deleting that store is the next
 * step and belongs to the same hour: until then the visits of the last 90 days
 * also lie in the USA, and the privacy page says Frankfurt.
 *
 * Safe to run again: an event is added only as often as the new store lacks it,
 * a set ignores what it already has, and an expiry is only ever shortened (LT),
 * so 90 days stay 90 days counted from the first event. A key without an expiry
 * is not copied: the new store must never hold one. The daily salt stays behind
 * on purpose: the new store makes its own, and the old one ends within 25 hours.
 * A visitor of the switch day may therefore count twice on that one day.
 *
 * Usage (both stores' credentials come from the production environment):
 *   vercel env run -e production -- node scripts/move-visits-store.mjs
 *   vercel env run -e production -- node scripts/move-visits-store.mjs --apply
 *
 * Tests: tests/unit/move-visits-store.test.mjs
 */

const KEY = /^(events|visitors):\d{4}-\d{2}-\d{2}$/;
const BATCH = 200;

/** What `have` lacks to hold every entry of `want` at least as often. */
export function missingEntries(want, have) {
  const left = new Map();
  for (const v of have) left.set(v, (left.get(v) ?? 0) + 1);
  const missing = [];
  for (const v of want) {
    const n = left.get(v) ?? 0;
    if (n > 0) left.set(v, n - 1);
    else missing.push(v);
  }
  return missing;
}

/** Both clients must return raw strings (automaticDeserialization: false). */
export async function moveVisits(from, to, { apply, now = Date.now }) {
  const keys = [];
  let cursor = "0";
  do {
    const [next, found] = await from.scan(cursor, { count: 500 });
    keys.push(...found);
    cursor = String(next);
  } while (cursor !== "0");

  const result = { days: { events: 0, visitors: 0 }, source: 0, copied: 0, skipped: 0, noExpiry: 0, stillMissing: 0 };
  for (const key of [...new Set(keys)].sort()) {
    const family = KEY.exec(key)?.[1];
    if (!family) {
      result.skipped++;
      continue;
    }
    // The client has no EXPIRETIME. The clock is read before the question, so a
    // slow answer makes the copy end earlier, never later than the original.
    const asked = now();
    const ttl = await from.ttl(key);
    if (ttl <= 0) {
      if (ttl === -1) result.noExpiry++; // -2: expired between the scan and now
      continue;
    }
    const at = Math.floor(asked / 1000) + ttl;
    const read = (store) => (family === "events" ? store.lrange(key, 0, -1) : store.smembers(key));
    const want = await read(from);
    const missing = missingEntries(want, await read(to));
    result.days[family]++;
    result.source += want.length;
    result.copied += missing.length;
    if (!apply) continue;

    for (let i = 0; i < missing.length; i += BATCH) {
      const tx = to.multi();
      const part = missing.slice(i, i + BATCH);
      if (family === "events") tx.rpush(key, ...part);
      else tx.sadd(key, ...part);
      tx.expireat(key, at, "LT");
      await tx.exec();
    }
    result.stillMissing += missingEntries(want, await read(to)).length;
  }
  return result;
}

async function main() {
  const apply = process.argv.includes("--apply");
  const { Redis } = await import("@upstash/redis");
  const client = (prefix) => {
    const url = process.env[`${prefix}KV_REST_API_URL`];
    const token = process.env[`${prefix}KV_REST_API_TOKEN`];
    if (!url || !token) throw new Error(`${prefix}KV_REST_API_URL or ${prefix}KV_REST_API_TOKEN is not set`);
    return { url, redis: new Redis({ url, token, automaticDeserialization: false }) };
  };
  const from = client("");
  const to = client("VISITS_");
  if (from.url === to.url) throw new Error("both names point to the same store");

  const r = await moveVisits(from.redis, to.redis, { apply });
  console.log(`=== visits to Frankfurt, ${apply ? "APPLY" : "dry run"} ===`);
  console.log(`days:                         events ${r.days.events}, visitors ${r.days.visitors}`);
  console.log(`entries in the old store:     ${r.source}`);
  console.log(`${apply ? "copied:                      " : "would be copied:             "} ${r.copied}`);
  console.log(`keys of another kind (left):  ${r.skipped}`);
  console.log(`keys without expiry (left):   ${r.noExpiry}`);
  if (!apply) return console.log("\nNothing was changed. Run again with --apply.");
  console.log(`still missing after the copy: ${r.stillMissing}`);
  if (r.stillMissing > 0) process.exitCode = 1;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(`FAIL: ${err.message}`);
    process.exit(1);
  });
}
