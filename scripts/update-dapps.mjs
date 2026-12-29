#!/usr/bin/env node
/**
 * Repeatable scanner/updater for hive-dapps.json.
 *
 * Matching mirrors index.js, including quirks:
 * - findAppId uses appName.startsWith(app.toLowerCase())
 * - app strings are split on "/" then "-mobile-"
 * - string config values (if any remain)
 *   are iterated character-by-character by for...of
 * - first match in file order wins
 *
 * Custom JSON coverage counts operations the site findAppId leaves
 * unlabeled, grouped by id. Most custom_json ops have no json_metadata,
 * so this usually matches prefix coverage. An op labeled via
 * json_metadata.app is not counted. A stub prefix for the full id
 * covers remaining operations with that id.
 */

import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, extname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, "..");
const DEFAULT_MAP = resolve(REPO_ROOT, "hive-dapps.json");
export const DEFAULT_IGNORE = resolve(SCRIPT_DIR, "dapps-ignore.json");

export const DEFAULT_BLOCKS = 28800;
export const DEFAULT_MIN_COUNT = 10;
export const BLOCK_RANGE_LIMIT = 1000;
export const DEFAULT_CONCURRENCY = 3;
export const MAX_CONCURRENCY = 8;
export const DEFAULT_TIMEOUT_MS = 30000;
export const DEFAULT_RETRIES = 3;
export const BELOW_THRESHOLD_PREVIEW = 10;

export const API_NODES = [
  "https://api.hive.blog",
  "https://api.deathwing.me",
  "https://techcoderx.com",
  "https://rpc.mahdiyari.info",
];

export const HARDCODED_CUSTOM_JSON_IDS = new Set([
  "notify",
  "follow",
  "reblog",
  "community",
  "rc",
]);

const RESERVED_KEYS = new Set(["__proto__", "constructor", "prototype"]);
// Palette classes from style.css, minus gray (used for generic ops).
export const STUB_PALETTE = [
  "blue",
  "bluegreen",
  "gold",
  "green",
  "hotpink",
  "lightgreen",
  "navyblue",
  "orange",
  "purple",
  "red",
  "yellow",
  "yellow-orange",
];

/** Pick colors for new stubs: each takes the least-used palette color. */
export function assignStubColors(entries, data) {
  const use = new Map(STUB_PALETTE.map((c) => [c, 0]));
  for (const value of Object.values(data || {})) {
    const color = String(value?.color ?? "");
    if (use.has(color)) use.set(color, use.get(color) + 1);
  }
  for (const entry of entries) {
    let best = STUB_PALETTE[0];
    for (const c of STUB_PALETTE) if (use.get(c) < use.get(best)) best = c;
    entry.color = best;
    use.set(best, use.get(best) + 1);
  }
  return entries;
}
const MERGE_SEPARATORS = new Set(["_", "-", ".", "/"]);
const SEGMENT_SEPARATORS = /[_./-]/;
const HIVE_PREFIX_RE = /^hive[_.-]/i;
const VERSION_SUFFIX_RE = /[_.-]?v\d+$/;
const REPORT_EXTENSIONS = new Set([".json", ".md", ".markdown"]);
const MIN_SEGMENT_LENGTH = 5;
const MIN_SHORT_SEGMENT_LENGTH = 3;
const MIN_SHORT_SEGMENT_SHARED_IDS = 3;
const MIN_HIVE_REMAINDER_LENGTH = 6;

/** First custom_json segments that are too generic to group on. */
export const GENERIC_CUSTOM_JSON_SEGMENTS = new Set([
  "hive",
  "ssc",
  "sm",
  "app",
  "test",
  "game",
  "nft",
  "token",
  "bot",
  "dapp",
  "main",
  "mainnet",
  "comment",
  "follow",
  "notify",
]);

function cmpStr(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function parseArgs(argv) {
  const opts = {
    blocks: DEFAULT_BLOCKS,
    endBlock: null,
    minCount: DEFAULT_MIN_COUNT,
    report: null,
    apply: false,
    file: DEFAULT_MAP,
    ignore: DEFAULT_IGNORE,
    help: false,
    concurrency: DEFAULT_CONCURRENCY,
    timeoutMs: DEFAULT_TIMEOUT_MS,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const eq = arg.indexOf("=");
    const flag = eq === -1 ? arg : arg.slice(0, eq);
    const inline = eq === -1 ? null : arg.slice(eq + 1);

    const take = () => {
      if (inline !== null) return inline;
      const next = argv[++i];
      if (next === undefined) throw new Error(`Missing value for ${flag}`);
      return next;
    };

    switch (flag) {
      case "-h":
      case "--help":
        opts.help = true;
        break;
      case "--blocks":
        opts.blocks = parsePositiveInt(take(), "--blocks");
        break;
      case "--end-block":
        opts.endBlock = parsePositiveInt(take(), "--end-block");
        break;
      case "--min-count":
        opts.minCount = parseNonNegInt(take(), "--min-count");
        break;
      case "--report":
        opts.report = take();
        break;
      case "--apply":
        opts.apply = parseApplyFlag(inline);
        break;
      case "--file":
        opts.file = resolve(take());
        break;
      case "--ignore":
        opts.ignore = resolve(take());
        break;
      case "--concurrency":
        opts.concurrency = Math.min(
          parsePositiveInt(take(), "--concurrency"),
          MAX_CONCURRENCY
        );
        break;
      case "--timeout":
        opts.timeoutMs = parsePositiveInt(take(), "--timeout");
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (opts.report) {
    validateReportPath(opts.report, opts.file);
    opts.report = resolve(opts.report);
  }

  return opts;
}

function parseApplyFlag(inline) {
  if (inline === null) return true;
  const value = String(inline).toLowerCase();
  if (value === "true" || value === "1" || value === "yes") return true;
  if (value === "false" || value === "0" || value === "no" || value === "") {
    return false;
  }
  throw new Error(`--apply must be true or false, got "${inline}"`);
}

export function validateReportPath(reportPath, mapPath) {
  const ext = extname(reportPath).toLowerCase();
  if (!REPORT_EXTENSIONS.has(ext)) {
    throw new Error(`Unsupported report extension "${ext}". Use .md or .json`);
  }
  if (sameResolvedPath(reportPath, mapPath)) {
    throw new Error("--report must not be the same file as the map");
  }
}

export function sameResolvedPath(a, b) {
  const left = resolve(a);
  const right = resolve(b);
  if (left === right) return true;
  try {
    return realpathSync(left) === realpathSync(right);
  } catch {
    return false;
  }
}

function parsePositiveInt(value, name) {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return n;
}

function parseNonNegInt(value, name) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) {
    throw new Error(`${name} must be a non-negative integer`);
  }
  return n;
}

export function helpText() {
  return `Usage: node scripts/update-dapps.mjs [options]
       bun scripts/update-dapps.mjs [options]
       npm run update-dapps -- [options]

Scan recent Hive blocks and report dapp identifiers that hive-dapps.json
does not already match. Dry-run by default (the map is not written).

Options:
  --blocks N         Number of recent blocks to scan (default: ${DEFAULT_BLOCKS}, ~1 day)
  --end-block N      Inclusive end of the scan window (default: current head)
  --min-count N      Ignore identifiers seen fewer than N times (default: ${DEFAULT_MIN_COUNT})
  --report <path>    Write a report; format from extension (.md or .json)
  --apply            Append stub entries for uncovered items at or above --min-count
  --file <path>      Map file to read (and write with --apply). Default: hive-dapps.json
  --ignore <path>    Ignore list of dropped ids. Default: scripts/dapps-ignore.json
  --concurrency N    Parallel block-range requests (default: ${DEFAULT_CONCURRENCY}, max: ${MAX_CONCURRENCY})
  --timeout MS       Per-request timeout in milliseconds (default: ${DEFAULT_TIMEOUT_MS})
  -h, --help         Show this help

Matching mirrors the site (index.js), including its quirks. Existing map
entries are never reordered or rewritten. New stubs are appended, sorted
among themselves, so current first-match-wins order stays the same.
Identifiers on the ignore list are treated as covered and are not proposed.
`;
}

export function loadMap(filePath) {
  const text = readFileSync(filePath, "utf8");
  let data;
  try {
    data = JSON.parse(text);
  } catch (err) {
    throw new Error(`Failed to parse ${filePath}: ${err.message}`);
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error(`${filePath} must contain a JSON object`);
  }
  return { text, data };
}

function normalizeIgnoreList(value, field, filePath) {
  if (value == null) return [];
  if (!Array.isArray(value)) {
    throw new Error(`${filePath} field ${field} must be an array`);
  }
  return value.filter((item) => typeof item === "string" && item.length > 0);
}

export function emptyIgnore() {
  return { appNames: [], customJsonPrefixes: [], hiveEngineSymbols: [] };
}

export function loadIgnore(filePath) {
  const { data } = loadMap(filePath);
  return {
    appNames: normalizeIgnoreList(data.appNames, "appNames", filePath),
    customJsonPrefixes: normalizeIgnoreList(
      data.customJsonPrefixes,
      "customJsonPrefixes",
      filePath
    ),
    hiveEngineSymbols: normalizeIgnoreList(
      data.hiveEngineSymbols,
      "hiveEngineSymbols",
      filePath
    ),
  };
}

/**
 * Normalize json_metadata.app the same way findAppId does.
 * Returns the raw normalized value (before toLowerCase used at match time).
 */
export function normalizeMetadataApp(app) {
  if (typeof app === "string") {
    return app.split("/")[0].split("-mobile-")[0];
  }
  if (app && typeof app === "object" && app.name) {
    return app.name;
  }
  return app;
}

function parseJsonMetadata(raw) {
  if (!raw) return null;
  if (typeof raw === "object") return raw;
  if (typeof raw !== "string") return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function appFromMetadata(operationValue) {
  const json = parseJsonMetadata(operationValue?.json_metadata);
  if (!(json && json.app)) return undefined;
  let app = json.app;
  if (typeof app === "string") {
    app = app.split("/")[0];
    app = app.split("-mobile-")[0];
  } else if (app.name) {
    app = app.name;
  }
  return app;
}

/**
 * Iterate a match list the way index.js does: for...of on arrays or strings.
 * Strings yield individual characters.
 */
export function iterateMatchList(value) {
  if (value == null) return [];
  if (typeof value === "string" || Array.isArray(value)) {
    return value;
  }
  return [];
}

export function findAppIdFromAppName(data, app) {
  if (!app) return null;
  const needle = String(app).toLowerCase();
  for (const [appId, appData] of Object.entries(data)) {
    if (appData && appData.appNames) {
      for (const appName of appData.appNames) {
        if (typeof appName === "string" && appName.startsWith(needle)) {
          return appId;
        }
      }
    }
  }
  return null;
}

export function findAppIdFromCustomJsonId(data, id) {
  if (id == null) return null;
  const ident = String(id);
  for (const [appId, app] of Object.entries(data)) {
    if (app && app.customJsonPrefixes) {
      for (const prefix of app.customJsonPrefixes) {
        if (typeof prefix === "string" && ident.startsWith(prefix)) {
          return appId;
        }
      }
    }
  }
  return null;
}

/**
 * Mirror findAppId(operation) from index.js.
 * operation is hive-js compact form: [opname, opValue]
 */
export function findAppId(data, operation) {
  const opname = operation[0];
  const opValue = operation[1] || {};
  const app = appFromMetadata(opValue);

  if (app) {
    const fromName = findAppIdFromAppName(data, app);
    if (fromName) return fromName;
  }

  if (opname === "custom_json") {
    return findAppIdFromCustomJsonId(data, opValue.id);
  }
  return null;
}

export function findAppIdFromHESymbol(data, symbol) {
  for (const [appId, appData] of Object.entries(data)) {
    if (appData && appData.hiveEngineSymbols) {
      // includes() on a string is substring search; keep that quirk if present
      if (typeof appData.hiveEngineSymbols.includes === "function") {
        if (appData.hiveEngineSymbols.includes(symbol)) {
          return appId;
        }
      }
    }
  }
  return null;
}

/**
 * Ignore-list matching uses the same rules as hive-dapps.json:
 * appNames: ignoreName.startsWith(app.toLowerCase())
 * customJsonPrefixes: id.startsWith(prefix)
 * hiveEngineSymbols: exact match
 */
export function isIgnoredAppName(ignore, app) {
  if (!ignore || !app) return false;
  const needle = String(app).toLowerCase();
  for (const appName of ignore.appNames || []) {
    if (typeof appName === "string" && appName.startsWith(needle)) {
      return true;
    }
  }
  return false;
}

export function isIgnoredCustomJsonId(ignore, id) {
  if (!ignore || id == null) return false;
  const ident = String(id);
  for (const prefix of ignore.customJsonPrefixes || []) {
    if (typeof prefix === "string" && ident.startsWith(prefix)) {
      return true;
    }
  }
  return false;
}

export function isIgnoredHeSymbol(ignore, symbol) {
  if (!ignore || symbol == null) return false;
  return (ignore.hiveEngineSymbols || []).includes(symbol);
}

export function isHardcodedCustomJsonId(id) {
  return HARDCODED_CUSTOM_JSON_IDS.has(id);
}

export function isCustomJsonCovered(data, id, operationValue = null, ignore = null) {
  if (isHardcodedCustomJsonId(id)) return true;
  if (isIgnoredCustomJsonId(ignore, id)) return true;
  const value = operationValue || { id };
  const app = appFromMetadata(value);
  if (app && isIgnoredAppName(ignore, app)) return true;
  const op = ["custom_json", value];
  return Boolean(findAppId(data, op));
}

export function isCommentAppCovered(data, app, ignore = null) {
  return Boolean(findAppIdFromAppName(data, app)) || isIgnoredAppName(ignore, app);
}

export function isHeSymbolCovered(data, symbol, ignore = null) {
  return Boolean(findAppIdFromHESymbol(data, symbol)) || isIgnoredHeSymbol(ignore, symbol);
}

export function normalizeOperation(op) {
  if (Array.isArray(op) && op.length >= 2) {
    return [op[0], op[1] || {}];
  }
  if (op && typeof op === "object" && typeof op.type === "string") {
    const name = op.type.replace(/_operation$/, "");
    return [name, op.value || {}];
  }
  return null;
}

export function extractHeSymbols(customJsonValue) {
  const symbols = [];
  let json = customJsonValue?.json;
  if (typeof json === "string") {
    try {
      json = JSON.parse(json);
    } catch {
      return symbols;
    }
  }
  if (!json) return symbols;

  const consider = (heOp) => {
    const symbol = heOp?.contractPayload?.symbol;
    if (typeof symbol === "string" && symbol.length > 0) {
      symbols.push(symbol);
    }
  };

  if (Array.isArray(json)) {
    for (const heOp of json) consider(heOp);
  } else if (json.contractPayload) {
    consider(json);
  }
  return symbols;
}

function bump(map, key) {
  map.set(key, (map.get(key) || 0) + 1);
}

export function tallyBlocks(blocks, data = null, ignore = null) {
  const customJsonIds = new Map();
  const customJsonUncovered = data ? new Map() : null;
  const commentApps = new Map();
  const heSymbols = new Map();
  let ignoredOps = 0;

  for (const block of blocks) {
    const txs = Array.isArray(block?.transactions) ? block.transactions : [];
    for (const tx of txs) {
      const ops = tx?.operations || [];
      for (const rawOp of ops) {
        const operation = normalizeOperation(rawOp);
        if (!operation) continue;
        const [opname, value] = operation;

        if (opname === "comment") {
          const app = appFromMetadata(value);
          if (app) {
            bump(commentApps, String(app).toLowerCase());
            if (isIgnoredAppName(ignore, app)) ignoredOps += 1;
          }
        } else if (opname === "custom_json") {
          const id = value?.id;
          if (typeof id === "string" && id.length > 0) {
            bump(customJsonIds, id);
            if (customJsonUncovered && !isCustomJsonCovered(data, id, value, ignore)) {
              bump(customJsonUncovered, id);
            }
            let ignoredHe = false;
            if (id.startsWith("ssc-mainnet-hive") || id.startsWith("ssc-mainnet")) {
              for (const symbol of extractHeSymbols(value)) {
                bump(heSymbols, symbol);
                if (isIgnoredHeSymbol(ignore, symbol)) ignoredHe = true;
              }
            }
            const metaApp = appFromMetadata(value);
            if (
              isIgnoredCustomJsonId(ignore, id) ||
              (metaApp && isIgnoredAppName(ignore, metaApp)) ||
              ignoredHe
            ) {
              ignoredOps += 1;
            }
          }
        }
      }
    }
  }

  const tallies = { customJsonIds, commentApps, heSymbols, ignoredOps };
  if (customJsonUncovered) tallies.customJsonUncovered = customJsonUncovered;
  return tallies;
}

function rankedUncovered(counts, isCovered, minCount, below = false) {
  const rows = [];
  for (const [id, count] of counts.entries()) {
    if (below) {
      if (count <= 0 || count >= minCount) continue;
    } else if (count < minCount) {
      continue;
    }
    if (isCovered(id)) continue;
    rows.push({ id, count });
  }
  rows.sort((a, b) => b.count - a.count || cmpStr(a.id, b.id));
  return rows;
}

function customJsonCoverage(data, tallies, ignore = null) {
  if (tallies.customJsonUncovered) {
    return {
      counts: tallies.customJsonUncovered,
      isCovered: (id) => isIgnoredCustomJsonId(ignore, id),
    };
  }
  return {
    counts: tallies.customJsonIds,
    isCovered: (id) => isCustomJsonCovered(data, id, null, ignore),
  };
}

export function findUncovered(data, tallies, minCount = DEFAULT_MIN_COUNT, ignore = null) {
  const custom = customJsonCoverage(data, tallies, ignore);
  return {
    customJsonIds: rankedUncovered(custom.counts, custom.isCovered, minCount),
    commentApps: rankedUncovered(
      tallies.commentApps,
      (app) => isCommentAppCovered(data, app, ignore),
      minCount
    ),
    heSymbols: rankedUncovered(
      tallies.heSymbols,
      (symbol) => isHeSymbolCovered(data, symbol, ignore),
      minCount
    ),
  };
}

export function findBelowThreshold(data, tallies, minCount = DEFAULT_MIN_COUNT, ignore = null) {
  const custom = customJsonCoverage(data, tallies, ignore);
  return {
    customJsonIds: rankedUncovered(custom.counts, custom.isCovered, minCount, true),
    commentApps: rankedUncovered(
      tallies.commentApps,
      (app) => isCommentAppCovered(data, app, ignore),
      minCount,
      true
    ),
    heSymbols: rankedUncovered(
      tallies.heSymbols,
      (symbol) => isHeSymbolCovered(data, symbol, ignore),
      minCount,
      true
    ),
  };
}

export function topBelowThreshold(below, limit = BELOW_THRESHOLD_PREVIEW) {
  const rows = [];
  for (const row of below.customJsonIds) {
    rows.push({ ...row, category: "custom_json" });
  }
  for (const row of below.commentApps) {
    rows.push({ ...row, category: "comment_app" });
  }
  for (const row of below.heSymbols) {
    rows.push({ ...row, category: "hive_engine" });
  }
  rows.sort((a, b) => b.count - a.count || cmpStr(a.category, b.category) || cmpStr(a.id, b.id));
  return rows.slice(0, limit);
}

export function isCanonicalArrayIndex(key) {
  if (typeof key !== "string" || key.length === 0) return false;
  const n = Number(key);
  return (
    Number.isInteger(n) &&
    n >= 0 &&
    n < 0xffffffff &&
    String(n) === key
  );
}

export function slugKey(raw) {
  let key = String(raw).trim();
  if (!key) key = "dapp";
  key = key.replace(/\s+/g, "-");
  if (RESERVED_KEYS.has(key) || RESERVED_KEYS.has(key.toLowerCase())) {
    key = `dapp-${key.replace(/^_+/, "") || "reserved"}`;
  }
  if (isCanonicalArrayIndex(key)) {
    key = `dapp-${key}`;
  }
  return key;
}

function existingKeySet(data) {
  const exact = new Set(Object.keys(data));
  const lower = new Map();
  for (const key of exact) {
    lower.set(key.toLowerCase(), key);
  }
  return { exact, lower };
}

export function uniqueKey(preferred, data, reservedNew = new Set()) {
  const { exact, lower } = existingKeySet(data);
  let base = slugKey(preferred);
  if (RESERVED_KEYS.has(base) || RESERVED_KEYS.has(base.toLowerCase())) {
    base = `dapp-${base}`;
  }
  if (isCanonicalArrayIndex(base)) {
    base = `dapp-${base}`;
  }

  const taken = (key) =>
    exact.has(key) ||
    lower.has(key.toLowerCase()) ||
    reservedNew.has(key) ||
    [...reservedNew].some((k) => k.toLowerCase() === key.toLowerCase()) ||
    RESERVED_KEYS.has(key) ||
    RESERVED_KEYS.has(key.toLowerCase());

  if (!taken(base)) return base;
  for (let i = 2; i < 10000; i++) {
    const candidate = `${base}-${i}`;
    if (!taken(candidate)) return candidate;
  }
  throw new Error(`Unable to allocate a unique key for ${preferred}`);
}

/**
 * Compare identifiers after lowercasing, dropping a trailing version suffix
 * such as `_v1`, and removing `_`, `-`, `.`, spaces, and other separators.
 */
export function mergeNormalize(value) {
  let s = String(value).toLowerCase();
  s = s.replace(VERSION_SUFFIX_RE, "");
  return s.replace(/[^a-z0-9]+/g, "");
}

function prefixWithSeparator(shorter, longer) {
  const a = String(shorter).toLowerCase();
  const b = String(longer).toLowerCase();
  if (!a || a.length >= b.length) return false;
  if (!b.startsWith(a)) return false;
  return MERGE_SEPARATORS.has(b[a.length]);
}

export function relatedForMerge(a, b) {
  const ta = mergeNormalize(a);
  const tb = mergeNormalize(b);
  if (!ta || !tb) return false;
  if (ta === tb) return true;
  return prefixWithSeparator(a, b) || prefixWithSeparator(b, a);
}

export function firstSegment(id) {
  const s = String(id);
  const idx = s.search(SEGMENT_SEPARATORS);
  return idx === -1 ? s : s.slice(0, idx);
}

function firstSegmentSeparator(id) {
  const s = String(id);
  const idx = s.search(SEGMENT_SEPARATORS);
  return idx === -1 ? null : s[idx];
}

/**
 * A first segment is distinctive enough to group custom_json ids when it is
 * alphanumeric, not on the generic deny-list, and either:
 * - at least MIN_SEGMENT_LENGTH characters, or
 * - 3–4 characters and shared by at least 3 distinct uncovered ids.
 */
export function isDistinctiveSegment(segment, sharedIdCount = 0) {
  const s = String(segment).toLowerCase();
  if (GENERIC_CUSTOM_JSON_SEGMENTS.has(s)) return false;
  if (!/^[a-z0-9]+$/.test(s)) return false;
  if (s.length >= MIN_SEGMENT_LENGTH) return true;
  return (
    s.length >= MIN_SHORT_SEGMENT_LENGTH &&
    sharedIdCount >= MIN_SHORT_SEGMENT_SHARED_IDS
  );
}

function stripLeadingHive(id) {
  const s = String(id);
  if (!HIVE_PREFIX_RE.test(s)) return null;
  return s.replace(HIVE_PREFIX_RE, "");
}

function normalizedPrefixRelated(a, b, minLen) {
  const na = mergeNormalize(a);
  const nb = mergeNormalize(b);
  if (!na || !nb || na.length < minLen || nb.length < minLen) return false;
  return na === nb || na.startsWith(nb) || nb.startsWith(na);
}

/**
 * hive_scrobble_ai → scrobble / scrobbleai vs app names such as scrobble.life.
 * Requires a hive + separator prefix and a remainder of length ≥ 6.
 */
export function relatedHiveApp(customJsonId, appName) {
  const remainder = stripLeadingHive(customJsonId);
  if (remainder == null) return false;
  if (mergeNormalize(remainder).length < MIN_HIVE_REMAINDER_LENGTH) return false;
  if (normalizedPrefixRelated(remainder, appName, MIN_HIVE_REMAINDER_LENGTH)) {
    return true;
  }
  const segment = firstSegment(remainder);
  if (segment !== remainder) {
    return normalizedPrefixRelated(segment, appName, MIN_HIVE_REMAINDER_LENGTH);
  }
  return false;
}

function prefixesOverlap(a, b) {
  const left = String(a);
  const right = String(b);
  if (!left || !right) return false;
  return left.startsWith(right) || right.startsWith(left);
}

function mapCustomJsonPrefixes(data) {
  const prefixes = [];
  for (const app of Object.values(data || {})) {
    if (!app || app.customJsonPrefixes == null) continue;
    for (const prefix of iterateMatchList(app.customJsonPrefixes)) {
      if (typeof prefix === "string" && prefix.length > 0) prefixes.push(prefix);
    }
  }
  return prefixes;
}

function coveredCustomJsonIds(data, tallies, ignore = null) {
  if (!tallies?.customJsonIds) return [];
  const uncovered = tallies.customJsonUncovered;
  const covered = [];
  for (const id of tallies.customJsonIds.keys()) {
    if (isIgnoredCustomJsonId(ignore, id)) {
      covered.push(id);
      continue;
    }
    if (uncovered) {
      if (!uncovered.has(id)) covered.push(id);
    } else if (isCustomJsonCovered(data, id, null, ignore)) {
      covered.push(id);
    }
  }
  return covered;
}

function itemsRelated(a, b, segmentBuckets) {
  if (relatedForMerge(a.id, b.id)) return true;
  if (a.kind === "custom_json" && b.kind === "app" && relatedHiveApp(a.id, b.id)) {
    return true;
  }
  if (b.kind === "custom_json" && a.kind === "app" && relatedHiveApp(b.id, a.id)) {
    return true;
  }
  if (a.kind === "custom_json" && b.kind === "custom_json") {
    const sa = firstSegment(a.id).toLowerCase();
    const sb = firstSegment(b.id).toLowerCase();
    if (sa && sa === sb) {
      const bucket = segmentBuckets.get(sa);
      const sharedIdCount = bucket ? bucket.length : 0;
      if (sharedIdCount >= 2 && isDistinctiveSegment(sa, sharedIdCount)) {
        return true;
      }
    }
  }
  return false;
}

function emptyGroup() {
  return {
    ids: [],
    items: [],
    appNames: [],
    customJsonPrefixes: [],
    hiveEngineSymbols: [],
    count: 0,
    keyHint: null,
  };
}

function addItemToGroup(group, item) {
  group.ids.push(item.id);
  group.items.push(item);
  group.count += item.count;
  if (item.kind === "app") {
    const name = String(item.id).toLowerCase();
    if (!group.appNames.some((row) => row.value === name)) {
      group.appNames.push({ value: name, count: item.count });
    }
  } else if (item.kind === "custom_json") {
    if (!group.customJsonPrefixes.some((row) => row.value === item.id)) {
      group.customJsonPrefixes.push({ value: item.id, count: item.count });
    }
  } else if (item.kind === "he") {
    if (!group.hiveEngineSymbols.some((row) => row.value === item.id)) {
      group.hiveEngineSymbols.push({ value: item.id, count: item.count });
    }
  }
}

function mergeGroups(target, source) {
  for (const item of source.items) addItemToGroup(target, item);
}

function identifierCleanliness(value) {
  const lower = String(value).toLowerCase();
  const noVersion = lower.replace(VERSION_SUFFIX_RE, "");
  return {
    versioned: noVersion !== lower,
    separators: (lower.match(/[_\-.\s]/g) || []).length,
    rawLength: String(value).length,
  };
}

function comparePreferred(a, b) {
  const ra = identifierCleanliness(a.value);
  const rb = identifierCleanliness(b.value);
  if (ra.versioned !== rb.versioned) return ra.versioned ? 1 : -1;
  if (ra.separators !== rb.separators) return ra.separators - rb.separators;
  if (a.kind === "app" && b.kind !== "app") return -1;
  if (b.kind === "app" && a.kind !== "app") return 1;
  if (a.count !== b.count) return b.count - a.count;
  if (ra.rawLength !== rb.rawLength) return ra.rawLength - rb.rawLength;
  return cmpStr(String(a.value), String(b.value));
}

function preferredIdentifier(group) {
  if (group.keyHint) return group.keyHint;
  const rows = [];
  for (const row of group.appNames) {
    rows.push({ value: row.value, count: row.count, kind: "app" });
  }
  for (const row of group.customJsonPrefixes) {
    rows.push({ value: row.value, count: row.count, kind: "custom_json" });
  }
  for (const row of group.hiveEngineSymbols) {
    rows.push({ value: row.value, count: row.count, kind: "he" });
  }
  if (!rows.length) return "dapp";
  rows.sort(comparePreferred);
  return rows[0].value;
}

function proposedPrefixIsSafe(prefix, group, context) {
  for (const existing of context.mapPrefixes) {
    if (prefixesOverlap(prefix, existing)) return false;
  }
  for (const id of context.coveredIds) {
    if (String(id).startsWith(prefix)) return false;
  }
  for (const other of context.groups) {
    if (other === group) continue;
    for (const row of other.customJsonPrefixes) {
      if (String(row.value).startsWith(prefix) || prefixesOverlap(prefix, row.value)) {
        return false;
      }
    }
  }
  for (const id of context.uncoveredCustomIds) {
    const inGroup = group.customJsonPrefixes.some((row) => row.value === id);
    if (!inGroup && String(id).startsWith(prefix)) return false;
  }
  return true;
}

function collapseSegmentPrefixes(groups, context) {
  for (const group of groups) {
    const buckets = new Map();
    for (const row of group.customJsonPrefixes) {
      const segment = firstSegment(row.value);
      const key = segment.toLowerCase();
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(row);
    }

    let collapsed = false;
    for (const [segmentKey, rows] of buckets) {
      if (rows.length < 2 || !isDistinctiveSegment(segmentKey, rows.length)) {
        continue;
      }
      const seps = new Set(
        rows.map((row) => firstSegmentSeparator(row.value)).filter(Boolean)
      );
      const observed = rows
        .map((row) => firstSegment(row.value))
        .find((segment) => segment.length > 0);
      // Mixed separators (syndicate_x, syndicate-y) fall back to the bare
      // segment; proposedPrefixIsSafe still rejects it if it overlaps anything.
      const sep = seps.size === 1 ? [...seps][0] : "";
      const prefix = `${observed}${sep}`;
      if (!rows.every((row) => row.value.startsWith(prefix) || row.value === observed)) {
        continue;
      }
      if (!proposedPrefixIsSafe(prefix, group, context)) continue;

      const kept = [];
      let collapsedCount = 0;
      for (const row of group.customJsonPrefixes) {
        if (row.value.startsWith(prefix)) {
          collapsedCount += row.count;
        } else {
          kept.push(row);
        }
      }
      if (collapsedCount <= 0) continue;
      kept.push({ value: prefix, count: collapsedCount });
      group.customJsonPrefixes = kept;
      group.matchedCustomJsonIds = rows.map((row) => ({
        value: row.value,
        count: row.count,
      }));
      if (!group.keyHint) group.keyHint = observed;
      collapsed = true;
      break;
    }

    if (!collapsed && !group.keyHint) {
      for (const [segmentKey, rows] of buckets) {
        if (rows.length >= 2 && isDistinctiveSegment(segmentKey, rows.length)) {
          const observed = firstSegment(rows[0].value);
          group.keyHint = observed;
          break;
        }
      }
    }
  }
}

function groupUncoveredItems(uncovered, data, tallies, ignore = null) {
  const items = [];
  for (const row of uncovered.commentApps) {
    items.push({ kind: "app", id: row.id, count: row.count });
  }
  const uncoveredCustomIds = [];
  for (const row of uncovered.customJsonIds) {
    if (row.id === "ssc-mainnet" || row.id.startsWith("ssc-mainnet-")) {
      // hiveengine already owns the generic ssc-mainnet prefix; skip creating
      // an entry for the generic id itself. Specific other ssc-* ids that are
      // uncovered can still get a full-id prefix stub.
      if (row.id === "ssc-mainnet" || row.id === "ssc-mainnet-hive") continue;
    }
    items.push({ kind: "custom_json", id: row.id, count: row.count });
    uncoveredCustomIds.push(row.id);
  }
  for (const row of uncovered.heSymbols) {
    items.push({ kind: "he", id: row.id, count: row.count });
  }

  const segmentBuckets = new Map();
  for (const id of uncoveredCustomIds) {
    const key = firstSegment(id).toLowerCase();
    if (!segmentBuckets.has(key)) segmentBuckets.set(key, []);
    segmentBuckets.get(key).push(id);
  }

  // Highest counts first so grouping is stable; keys are chosen later.
  items.sort((a, b) => b.count - a.count || cmpStr(a.id, b.id));

  const groups = [];
  for (const item of items) {
    const matching = groups.filter((g) =>
      g.items.some((other) => itemsRelated(other, item, segmentBuckets))
    );
    let group = matching[0];
    if (!group) {
      group = emptyGroup();
      groups.push(group);
    } else {
      for (let i = 1; i < matching.length; i++) {
        mergeGroups(group, matching[i]);
        const idx = groups.indexOf(matching[i]);
        if (idx !== -1) groups.splice(idx, 1);
      }
    }
    addItemToGroup(group, item);
  }

  collapseSegmentPrefixes(groups, {
    mapPrefixes: mapCustomJsonPrefixes(data),
    coveredIds: coveredCustomJsonIds(data, tallies, ignore),
    uncoveredCustomIds,
    groups,
  });
  return groups;
}

function fieldValues(rows) {
  return rows.map((row) => row.value).sort(cmpStr);
}

function sortFieldRows(rows) {
  return [...rows].sort((a, b) => cmpStr(a.value, b.value));
}

export function buildProposedEntries(uncovered, data, tallies = null, ignore = null) {
  const groups = groupUncoveredItems(uncovered, data, tallies, ignore);
  const reservedNew = new Set();
  const proposed = [];
  for (const group of groups) {
    const preferred = preferredIdentifier(group);
    const key = uniqueKey(preferred, data, reservedNew);
    reservedNew.add(key);

    const entry = {
      key,
      color: null,
      label: deriveLabel(preferred),
    };
    if (group.appNames.length) entry.appNames = sortFieldRows(group.appNames);
    if (group.customJsonPrefixes.length) {
      entry.customJsonPrefixes = sortFieldRows(group.customJsonPrefixes);
    }
    if (group.hiveEngineSymbols.length) {
      entry.hiveEngineSymbols = sortFieldRows(group.hiveEngineSymbols);
    }
    if (group.matchedCustomJsonIds?.length) {
      entry.matchedCustomJsonIds = sortFieldRows(group.matchedCustomJsonIds);
    }
    proposed.push(entry);
  }

  proposed.sort((a, b) => cmpStr(a.key, b.key));
  assignStubColors(proposed, data);
  return proposed;
}

export function proposedToStubs(proposed) {
  return proposed.map((entry) => {
    const stub = { color: entry.color, label: entry.label };
    if (entry.appNames?.length) stub.appNames = fieldValues(entry.appNames);
    if (entry.customJsonPrefixes?.length) {
      stub.customJsonPrefixes = fieldValues(entry.customJsonPrefixes);
    }
    if (entry.hiveEngineSymbols?.length) {
      stub.hiveEngineSymbols = fieldValues(entry.hiveEngineSymbols);
    }
    return [entry.key, stub];
  });
}

export function buildNewStubs(uncovered, data, tallies = null, ignore = null) {
  return proposedToStubs(buildProposedEntries(uncovered, data, tallies, ignore));
}

export function deriveLabel(id) {
  const s = String(id);
  return s.length > 18 ? s.slice(0, 18) : s;
}

function formatJsonValue(value) {
  if (Array.isArray(value)) {
    return `[${value.map((v) => JSON.stringify(v)).join(", ")}]`;
  }
  return JSON.stringify(value);
}

export function formatEntry(key, entry) {
  const fields = Object.keys(entry);
  const lines = [`  ${JSON.stringify(key)}: {`];
  fields.forEach((field, idx) => {
    const comma = idx < fields.length - 1 ? "," : "";
    lines.push(`    ${JSON.stringify(field)}: ${formatJsonValue(entry[field])}${comma}`);
  });
  lines.push("  }");
  return lines.join("\n");
}

/**
 * Append new entries without rewriting existing text.
 * Existing entries keep order and original formatting; a comma is added
 * after the previous last entry.
 */
export function appendEntries(originalText, stubs) {
  if (!stubs.length) return originalText;
  let text = originalText.replace(/\s*$/, "");
  if (!text.endsWith("}")) {
    throw new Error("Map file does not end with a closing brace");
  }
  const body = text.slice(0, -1).replace(/\s*$/, "");
  const serialized = stubs.map(([key, entry]) => formatEntry(key, entry)).join(",\n");
  return `${body},\n${serialized}\n}\n`;
}

export function applyStubs(originalText, data, uncovered, tallies = null, ignore = null) {
  const proposed = buildProposedEntries(uncovered, data, tallies, ignore);
  const stubs = proposedToStubs(proposed);
  if (!stubs.length) {
    return { text: originalText, stubs, proposed, changed: false };
  }
  return { text: appendEntries(originalText, stubs), stubs, proposed, changed: true };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function rpcCall(url, method, params, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": "hiveisbeautiful-update-dapps/1.0",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: controller.signal,
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} from ${url}: ${text.slice(0, 200)}`);
    }
    let payload;
    try {
      payload = JSON.parse(text);
    } catch {
      throw new Error(`Invalid JSON from ${url}`);
    }
    if (payload.error) {
      const message = payload.error.message || JSON.stringify(payload.error);
      throw new Error(`RPC error from ${url}: ${message}`);
    }
    return payload.result;
  } finally {
    clearTimeout(timer);
  }
}

async function rpcWithFallback(method, params, opts, validate) {
  const nodes = opts.nodes || API_NODES;
  const retries = opts.retries ?? DEFAULT_RETRIES;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const errors = [];
  const lastAttempt = retries - 1;

  for (let attempt = 0; attempt < retries; attempt++) {
    for (let n = 0; n < nodes.length; n++) {
      const node = nodes[n];
      const lastNode = n === nodes.length - 1;
      try {
        const result = await rpcCall(node, method, params, timeoutMs);
        if (validate) {
          const problem = validate(result);
          if (problem) throw new Error(problem);
        }
        return result;
      } catch (err) {
        errors.push(`${node} attempt ${attempt + 1}: ${err.message}`);
        const lastTry = attempt === lastAttempt && lastNode;
        if (!lastTry) await sleep(150 * (attempt + 1));
      }
    }
  }

  throw new Error(
    `All nodes failed for ${method}:\n${errors.slice(-nodes.length * retries).join("\n")}`
  );
}

function validateHeadResult(props) {
  const head = props?.head_block_number;
  if (!Number.isInteger(head) || head <= 0) {
    return "missing or invalid head_block_number";
  }
  return null;
}

export function blockNumberFromId(blockId) {
  if (typeof blockId !== "string" || blockId.length < 8) return null;
  if (!/^[0-9a-fA-F]{8}/.test(blockId)) return null;
  const n = Number.parseInt(blockId.slice(0, 8), 16);
  return Number.isInteger(n) ? n : null;
}

function looksLikeBlock(block) {
  return Boolean(
    block &&
      typeof block === "object" &&
      !Array.isArray(block) &&
      (block.block_id != null ||
        block.previous != null ||
        block.timestamp != null ||
        block.transactions != null ||
        block.transaction_ids != null)
  );
}

export function validateBlockRangeResult(result, startingBlock, count) {
  const blocks = result?.blocks;
  if (!Array.isArray(blocks)) {
    return `get_block_range returned no blocks array for ${startingBlock}+${count}`;
  }
  if (blocks.length !== count) {
    return `Incomplete range ${startingBlock}..${startingBlock + count - 1}: got ${blocks.length} of ${count}`;
  }
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    const expected = startingBlock + i;
    if (!looksLikeBlock(block)) {
      return `get_block_range returned a malformed block at ${expected}`;
    }
    if (block.transactions != null && !Array.isArray(block.transactions)) {
      return `get_block_range block ${expected} has a non-array transactions field`;
    }
    const numbered =
      block.block_num ?? block.block_number ?? block.number ?? null;
    if (numbered != null && Number(numbered) !== expected) {
      return `get_block_range block number ${numbered} does not match ${expected}`;
    }
    if (block.block_id != null) {
      const fromId = blockNumberFromId(block.block_id);
      if (fromId != null && fromId !== expected) {
        return `get_block_range block_id ${block.block_id} does not match ${expected}`;
      }
    }
  }
  return null;
}

export async function fetchHeadBlock(opts = {}) {
  const props = await rpcWithFallback(
    "condenser_api.get_dynamic_global_properties",
    [],
    opts,
    validateHeadResult
  );
  return props.head_block_number;
}

export async function fetchBlockRange(startingBlock, count, opts) {
  const result = await rpcWithFallback(
    "block_api.get_block_range",
    { starting_block_num: startingBlock, count },
    opts,
    (payload) => validateBlockRangeResult(payload, startingBlock, count)
  );
  return result.blocks;
}

async function mapPool(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  async function run() {
    while (next < items.length) {
      const idx = next++;
      results[idx] = await worker(items[idx], idx);
    }
  }
  const n = Math.max(1, Math.min(limit, items.length || 1));
  await Promise.all(Array.from({ length: n }, run));
  return results;
}

export async function fetchWindow(startBlock, endBlock, opts = {}) {
  if (endBlock < startBlock) {
    throw new Error(`Invalid window ${startBlock}..${endBlock}`);
  }
  const chunks = [];
  for (let start = startBlock; start <= endBlock; start += BLOCK_RANGE_LIMIT) {
    const count = Math.min(BLOCK_RANGE_LIMIT, endBlock - start + 1);
    chunks.push({ start, count });
  }

  const log = opts.log || (() => {});
  log(`Fetching ${endBlock - startBlock + 1} blocks in ${chunks.length} chunk(s)...`);

  const parts = await mapPool(chunks, opts.concurrency ?? DEFAULT_CONCURRENCY, async (chunk, idx) => {
    const blocks = await fetchBlockRange(chunk.start, chunk.count, opts);
    log(`  chunk ${idx + 1}/${chunks.length}: blocks ${chunk.start}..${chunk.start + chunk.count - 1}`);
    return blocks;
  });

  return parts.flat();
}

function proposedFromCtx(ctx) {
  if (ctx.proposed) return ctx.proposed;
  if (ctx.stubs && ctx.uncovered) {
    return ctx.stubs.map(([key, entry]) => ({ key, ...entry }));
  }
  return [];
}

export function formatStdoutReport(ctx) {
  const {
    startBlock,
    endBlock,
    tallies,
    uncovered,
    minCount,
    apply,
    stubs,
    belowThreshold,
  } = ctx;
  const proposed = proposedFromCtx(ctx);
  const lines = [];
  lines.push(`Window: blocks ${startBlock}..${endBlock} (${endBlock - startBlock + 1} blocks)`);
  lines.push(
    `Tallies: ${tallies.customJsonIds.size} custom_json ids, ${tallies.commentApps.size} comment apps, ${tallies.heSymbols.size} Hive Engine symbols`
  );
  lines.push(`Ignored ops: ${tallies.ignoredOps ?? 0}`);
  lines.push(`Uncovered (count >= ${minCount}):`);
  lines.push("");
  lines.push(formatSection("Custom JSON ids", uncovered.customJsonIds));
  lines.push(formatSection("Comment app names", uncovered.commentApps));
  lines.push(formatSection("Hive Engine symbols", uncovered.heSymbols));
  if (belowThreshold) {
    lines.push(formatBelowThresholdSection(belowThreshold, minCount));
  }
  lines.push(formatProposedSection(proposed));
  if (apply) {
    if (stubs && stubs.length) {
      lines.push(`Added ${stubs.length} new map entr${stubs.length === 1 ? "y" : "ies"}:`);
      for (const [key] of stubs) lines.push(`  - ${key}`);
    } else {
      lines.push("No new map entries.");
    }
  } else {
    lines.push("Dry run: hive-dapps map was not modified. Re-run with --apply to append stubs.");
  }
  return lines.join("\n") + "\n";
}

function formatSection(title, rows) {
  const lines = [`${title} (${rows.length})`];
  if (!rows.length) {
    lines.push("  (none)");
  } else {
    for (const row of rows) {
      lines.push(`  ${String(row.count).padStart(6, " ")}  ${row.id}`);
    }
  }
  lines.push("");
  return lines.join("\n");
}

function formatBelowThresholdSection(below, minCount) {
  const top = topBelowThreshold(below);
  const lines = [
    `Below threshold (count < ${minCount}), top ${BELOW_THRESHOLD_PREVIEW} across categories (${top.length})`,
  ];
  if (!top.length) {
    lines.push("  (none)");
  } else {
    for (const row of top) {
      lines.push(`  ${String(row.count).padStart(6, " ")}  ${row.category}  ${row.id}`);
    }
  }
  lines.push("");
  return lines.join("\n");
}

function formatProposedSection(proposed) {
  const lines = [`Proposed entries (${proposed.length})`];
  if (!proposed.length) {
    lines.push("  (none)");
    lines.push("");
    return lines.join("\n");
  }
  for (const entry of proposed) {
    lines.push(`  ${entry.key}`);
    lines.push(`    label: ${entry.label}`);
    for (const field of ["appNames", "customJsonPrefixes", "hiveEngineSymbols"]) {
      const rows = entry[field];
      if (!rows || !rows.length) continue;
      lines.push(`    ${field}:`);
      for (const row of rows) {
        const value = row && typeof row === "object" ? row.value : row;
        const count = row && typeof row === "object" && row.count != null ? row.count : "";
        const countText = count === "" ? "" : `  ${count}`;
        lines.push(`      ${value}${countText}`);
      }
    }
    if (entry.matchedCustomJsonIds?.length) {
      lines.push("    matched custom_json ids:");
      for (const row of entry.matchedCustomJsonIds) {
        lines.push(`      ${row.value}  ${row.count}`);
      }
    }
  }
  lines.push("");
  return lines.join("\n");
}

export function formatMarkdownReport(ctx) {
  const { startBlock, endBlock, tallies, uncovered, minCount, belowThreshold } = ctx;
  const proposed = proposedFromCtx(ctx);
  const lines = [];
  lines.push("# Hive dapps coverage report");
  lines.push("");
  lines.push(`- Window: blocks ${startBlock}..${endBlock} (${endBlock - startBlock + 1} blocks)`);
  lines.push(`- Min count: ${minCount}`);
  lines.push(
    `- Tallies: ${tallies.customJsonIds.size} custom_json ids, ${tallies.commentApps.size} comment apps, ${tallies.heSymbols.size} Hive Engine symbols`
  );
  lines.push(`- Ignored ops: ${tallies.ignoredOps ?? 0}`);
  lines.push("");
  mdTable(lines, "Custom JSON ids", uncovered.customJsonIds);
  mdTable(lines, "Comment app names", uncovered.commentApps);
  mdTable(lines, "Hive Engine symbols", uncovered.heSymbols);
  if (belowThreshold) {
    mdTable(lines, "Below threshold custom JSON ids", belowThreshold.customJsonIds);
    mdTable(lines, "Below threshold comment app names", belowThreshold.commentApps);
    mdTable(lines, "Below threshold Hive Engine symbols", belowThreshold.heSymbols);
  }
  mdProposed(lines, proposed);
  return lines.join("\n") + "\n";
}

function mdTable(lines, title, rows) {
  lines.push(`## ${title}`);
  lines.push("");
  if (!rows.length) {
    lines.push("None.");
    lines.push("");
    return;
  }
  lines.push("| Count | Id |");
  lines.push("| ---: | --- |");
  for (const row of rows) {
    lines.push(`| ${row.count} | \`${escapeMd(row.id)}\` |`);
  }
  lines.push("");
}

function mdProposed(lines, proposed) {
  lines.push("## Proposed entries");
  lines.push("");
  if (!proposed.length) {
    lines.push("None.");
    lines.push("");
    return;
  }
  for (const entry of proposed) {
    lines.push(`### ${escapeMd(entry.key)}`);
    lines.push("");
    lines.push(`- label: \`${escapeMd(entry.label)}\``);
    for (const field of ["appNames", "customJsonPrefixes", "hiveEngineSymbols"]) {
      const rows = entry[field];
      if (!rows || !rows.length) continue;
      lines.push(`- ${field}:`);
      for (const row of rows) {
        const value = row && typeof row === "object" ? row.value : row;
        const count = row && typeof row === "object" ? row.count : null;
        const countText = count == null ? "" : ` (${count})`;
        lines.push(`  - \`${escapeMd(value)}\`${countText}`);
      }
    }
    if (entry.matchedCustomJsonIds?.length) {
      lines.push("- matched custom_json ids:");
      for (const row of entry.matchedCustomJsonIds) {
        lines.push(`  - \`${escapeMd(row.value)}\` (${row.count})`);
      }
    }
    lines.push("");
  }
}

function escapeMd(value) {
  return String(value).replace(/\|/g, "\\|");
}

export function formatJsonReport(ctx) {
  const { startBlock, endBlock, tallies, uncovered, minCount, belowThreshold } = ctx;
  const proposed = proposedFromCtx(ctx);
  return (
    JSON.stringify(
      {
        startBlock,
        endBlock,
        blocks: endBlock - startBlock + 1,
        minCount,
        tallies: {
          customJsonIds: tallies.customJsonIds.size,
          commentApps: tallies.commentApps.size,
          heSymbols: tallies.heSymbols.size,
        },
        ignoredOps: tallies.ignoredOps ?? 0,
        uncovered,
        belowThreshold: belowThreshold || {
          customJsonIds: [],
          commentApps: [],
          heSymbols: [],
        },
        proposed,
      },
      null,
      2
    ) + "\n"
  );
}

export function writeReport(path, ctx) {
  const ext = extname(path).toLowerCase();
  let body;
  if (ext === ".json") body = formatJsonReport(ctx);
  else if (ext === ".md" || ext === ".markdown") body = formatMarkdownReport(ctx);
  else {
    throw new Error(`Unsupported report extension "${ext}". Use .md or .json`);
  }
  writeFileSync(path, body, "utf8");
}

export async function run(opts) {
  if (opts.report) {
    validateReportPath(opts.report, opts.file);
  }

  const { text, data } = loadMap(opts.file);
  const ignore = loadIgnore(opts.ignore || DEFAULT_IGNORE);
  const currentHead = await fetchHeadBlock(opts);
  const endBlock = opts.endBlock == null ? currentHead : opts.endBlock;
  if (endBlock > currentHead) {
    throw new Error(`--end-block ${endBlock} is past current head ${currentHead}`);
  }

  const startBlock = Math.max(1, endBlock - opts.blocks + 1);
  const blocks = await fetchWindow(startBlock, endBlock, {
    ...opts,
    log: (msg) => process.stderr.write(msg + "\n"),
  });
  const tallies = tallyBlocks(blocks, data, ignore);
  const uncovered = findUncovered(data, tallies, opts.minCount, ignore);
  const belowThreshold = findBelowThreshold(data, tallies, opts.minCount, ignore);

  const result = applyStubs(text, data, uncovered, tallies, ignore);
  const stubs = result.stubs;
  const proposed = result.proposed;
  if (opts.apply) {
    if (result.changed) {
      writeFileSync(opts.file, result.text, "utf8");
      process.stderr.write(`Wrote ${stubs.length} new entr${stubs.length === 1 ? "y" : "ies"} to ${opts.file}\n`);
    } else {
      process.stderr.write("No new entries; map left unchanged.\n");
    }
  }

  const ctx = {
    startBlock,
    endBlock,
    tallies,
    uncovered,
    belowThreshold,
    minCount: opts.minCount,
    apply: opts.apply,
    stubs,
    proposed,
  };

  process.stdout.write(formatStdoutReport(ctx));
  if (opts.report) {
    writeReport(opts.report, ctx);
    process.stderr.write(`Wrote report ${opts.report}\n`);
  }

  return ctx;
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(err.message + "\n\n" + helpText());
    process.exitCode = 1;
    return;
  }

  if (opts.help) {
    process.stdout.write(helpText());
    return;
  }

  try {
    await run(opts);
  } catch (err) {
    process.stderr.write((err && err.stack) || String(err));
    process.stderr.write("\n");
    process.exitCode = 1;
  }
}

export function isDirectRun(
  meta = import.meta,
  argv1 = process.argv[1]
) {
  // Bun sets import.meta.main; Node may too. Still compare realpaths so a
  // symlink or argv mismatch does not skip main() and exit 0.
  if (meta.main === true) return true;
  if (!argv1) return false;
  try {
    const self = realpathSync(fileURLToPath(meta.url));
    const invoked = realpathSync(resolve(argv1));
    return self === invoked;
  } catch {
    try {
      return meta.url === pathToFileURL(resolve(argv1)).href;
    } catch {
      return false;
    }
  }
}

if (isDirectRun()) {
  await main();
}
