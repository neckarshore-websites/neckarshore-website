/**
 * The read tokens of the estate, one per organisation (planning #4961).
 *
 * A GitHub App token reaches only the organisation it was issued for, so every script that reads
 * across the estate asks this module for the right one. STATS_TOKENS is the JSON map built by
 * .github/actions/estate-read-tokens. Its values never go into a message.
 */

/** Pure. Parses the map; throws when it is missing, unreadable or lacks one of `orgs`. */
export function parseTokens(raw, orgs = []) {
  if (!raw) throw new Error("STATS_TOKENS fehlt");
  let map;
  try {
    map = JSON.parse(raw);
  } catch {
    // The parser's own message quotes its input, and the input is a set of tokens.
    throw new Error("STATS_TOKENS ist kein lesbares JSON");
  }
  if (map === null || typeof map !== "object" || Array.isArray(map)) {
    throw new Error("STATS_TOKENS ist keine Zuordnung von Organisation zu Token");
  }
  const missing = orgs.filter((org) => typeof map[org] !== "string" || map[org] === "");
  if (missing.length) throw new Error(`STATS_TOKENS hat kein Token fuer: ${missing.join(", ")}`);
  return map;
}

/**
 * Pure. The token for one owner. GitHub compares owner names without regard to case. Throws for an
 * owner outside the map: a request without a token would answer 404 for a private repo, and that
 * reads like "repository gone".
 */
export function tokenFor(tokens, owner) {
  const key = Object.keys(tokens).find((k) => k.toLowerCase() === owner.toLowerCase());
  if (!key || !tokens[key]) throw new Error(`kein Token fuer die Organisation ${owner}`);
  return tokens[key];
}
