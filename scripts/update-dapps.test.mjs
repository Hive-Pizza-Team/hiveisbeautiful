import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_MIN_COUNT,
  MAX_CONCURRENCY,
  appendEntries,
  applyStubs,
  buildNewStubs,
  fetchBlockRange,
  fetchHeadBlock,
  findAppId,
  findAppIdFromAppName,
  findAppIdFromCustomJsonId,
  findAppIdFromHESymbol,
  findUncovered,
  formatJsonReport,
  formatStdoutReport,
  helpText,
  isCommentAppCovered,
  isCustomJsonCovered,
  isHeSymbolCovered,
  loadMap,
  normalizeMetadataApp,
  parseArgs,
  relatedForMerge,
  tallyBlocks,
  uniqueKey,
  validateBlockRangeResult,
} from "./update-dapps.mjs";

const MAP_PATH = fileURLToPath(new URL("../hive-dapps.json", import.meta.url));
const { text: ORIGINAL_TEXT, data } = loadMap(MAP_PATH);

function jsonResponse(result) {
  return {
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ jsonrpc: "2.0", id: 1, result }),
  };
}

async function withMockFetch(handler, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = handler;
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
  }
}

test("normalizes comment app names like index.js", () => {
  assert.equal(normalizeMetadataApp("peakd/2026.12.10"), "peakd");
  assert.equal(normalizeMetadataApp("liketu-mobile-1.0.0-2d3f547"), "liketu");
  assert.equal(normalizeMetadataApp({ name: "ecency" }), "ecency");
});

test("matches app names with startsWith(app.toLowerCase())", () => {
  assert.equal(findAppIdFromAppName(data, "PeakD"), "peakd");
  assert.equal(findAppIdFromAppName(data, "HiveDiscoMod"), "hivediscomod");
  assert.equal(
    findAppId(data, ["comment", { json_metadata: JSON.stringify({ app: "peakd/2026.12.10" }) }]),
    "peakd"
  );
  // config value must start with the observed app, not the other way around
  assert.equal(findAppIdFromAppName(data, "peakd-extra"), null);
  assert.equal(isCommentAppCovered(data, "hivegrove"), false);
});

test("iterates string appNames character by character", () => {
  // the real map now uses an array, so the full name matches
  assert.equal(findAppIdFromAppName(data, "la-colmena"), "lacolmena");
  const quirkOnly = { lacolmena: { appNames: "la-colmena" } };
  assert.equal(findAppIdFromAppName(quirkOnly, "la-colmena"), null);
  assert.equal(findAppIdFromAppName(quirkOnly, "l"), "lacolmena");
  assert.equal(findAppIdFromAppName(quirkOnly, "-"), "lacolmena");
});

test("matches custom json prefixes, including vsc string quirk", () => {
  assert.equal(findAppIdFromCustomJsonId(data, "sm_claim_rewards"), "splinterlands");
  assert.equal(findAppIdFromCustomJsonId(data, "vsc.produce_block"), "vsc");
  // the real map uses ["vsc."]; a plain string would be iterated as v,s,c,.
  assert.equal(findAppIdFromCustomJsonId(data, "cool-dapp"), null);
  const quirkOnly = { vsc: { customJsonPrefixes: "vsc." } };
  assert.equal(findAppIdFromCustomJsonId(quirkOnly, "cool-dapp"), "vsc");
  assert.equal(isCustomJsonCovered(data, "notify"), true);
  assert.equal(isCustomJsonCovered(data, "follow"), true);
  assert.equal(isCustomJsonCovered(data, "totally-unknown-dapp-xyz"), false);
});

test("findAppId prefers metadata app names over custom json prefixes", () => {
  const op = [
    "custom_json",
    {
      id: "totally-unknown-dapp-xyz",
      json_metadata: JSON.stringify({ app: "peakd/1.0" }),
    },
  ];
  assert.equal(findAppId(data, op), "peakd");
});

test("matches Hive Engine symbols with includes()", () => {
  assert.equal(findAppIdFromHESymbol(data, "PIZZA"), "PIZZA");
  assert.equal(findAppIdFromHESymbol(data, "WOOALPHA"), "WOO");
  assert.equal(isHeSymbolCovered(data, "SLOTHBUZZ"), false);
});

test("tallies compact and AppBase operations", () => {
  const blocks = [
    {
      transactions: [
        {
          operations: [
            {
              type: "comment_operation",
              value: { json_metadata: JSON.stringify({ app: "hivegrove/1.0" }) },
            },
            {
              type: "custom_json_operation",
              value: {
                id: "totally-unknown-dapp-xyz",
                json: "{}",
              },
            },
            [
              "custom_json",
              {
                id: "ssc-mainnet-hive",
                json: JSON.stringify({
                  contractName: "tokens",
                  contractAction: "transfer",
                  contractPayload: { symbol: "SLOTHBUZZ" },
                }),
              },
            ],
          ],
        },
      ],
    },
  ];

  const tallies = tallyBlocks(blocks);
  assert.equal(tallies.commentApps.get("hivegrove"), 1);
  assert.equal(tallies.customJsonIds.get("totally-unknown-dapp-xyz"), 1);
  assert.equal(tallies.heSymbols.get("SLOTHBUZZ"), 1);

  const uncovered = findUncovered(data, tallies, 1);
  assert.deepEqual(
    uncovered.commentApps.map((r) => r.id),
    ["hivegrove"]
  );
  assert.deepEqual(
    uncovered.customJsonIds.map((r) => r.id),
    ["totally-unknown-dapp-xyz"]
  );
  assert.deepEqual(
    uncovered.heSymbols.map((r) => r.id),
    ["SLOTHBUZZ"]
  );
});

test("apply appends stubs, preserves original text, and is idempotent", () => {
  const dir = mkdtempSync(join(tmpdir(), "hib-dapps-"));
  const file = join(dir, "hive-dapps.json");
  writeFileSync(file, ORIGINAL_TEXT);

  const tallies = {
    customJsonIds: new Map([["totally-unknown-dapp-xyz", 4]]),
    commentApps: new Map([["hivegrove", 3]]),
    heSymbols: new Map([["SLOTHBUZZ", 2]]),
  };
  const uncovered = findUncovered(data, tallies, 1);
  const first = applyStubs(ORIGINAL_TEXT, data, uncovered);
  assert.equal(first.changed, true);
  const originalBody = ORIGINAL_TEXT.replace(/\s*$/, "").slice(0, -1).replace(/\s*$/, "");
  assert.ok(first.text.startsWith(originalBody + ",\n"));
  assert.match(first.text, /"MagnetBank","magnetbank"/);
  assert.match(first.text, /"customJsonPrefixes": \["totally-unknown-dapp-xyz"\]/);
  assert.match(first.text, /"appNames": \["hivegrove"\]/);
  assert.match(first.text, /"hiveEngineSymbols": \["SLOTHBUZZ"\]/);
  assert.equal(JSON.parse(first.text).hiveengine.customJsonPrefixes[0], "ssc-mainnet");

  writeFileSync(file, first.text);
  const reloaded = loadMap(file);
  const secondUncovered = findUncovered(reloaded.data, tallies, 1);
  assert.equal(secondUncovered.customJsonIds.length, 0);
  assert.equal(secondUncovered.commentApps.length, 0);
  assert.equal(secondUncovered.heSymbols.length, 0);

  const second = applyStubs(reloaded.text, reloaded.data, secondUncovered);
  assert.equal(second.changed, false);
  assert.equal(second.text, reloaded.text);
});

test("does not create an entry for generic ssc-mainnet", () => {
  const uncovered = {
    customJsonIds: [{ id: "ssc-mainnet", count: 9 }],
    commentApps: [],
    heSymbols: [],
  };
  const result = applyStubs(ORIGINAL_TEXT, data, uncovered);
  assert.equal(result.changed, false);
});

test("appendEntries keeps the original object body intact", () => {
  const next = appendEntries(ORIGINAL_TEXT, [
    [
      "demo",
      {
        color: "gray",
        label: "demo",
        appNames: ["demo"],
      },
    ],
  ]);
  const originalBody = ORIGINAL_TEXT.replace(/\s*$/, "").slice(0, -1).replace(/\s*$/, "");
  assert.ok(next.startsWith(originalBody + ",\n"));
  assert.ok(next.endsWith("}\n"));
});

test("defaults min-count to 10 and documents at-or-above matching", () => {
  assert.equal(DEFAULT_MIN_COUNT, 10);
  assert.equal(parseArgs([]).minCount, 10);
  assert.match(helpText(), /at or above --min-count/);
  assert.match(helpText(), /default: 10/);
});

test("treats --apply=false as a dry run", () => {
  assert.equal(parseArgs(["--apply"]).apply, true);
  assert.equal(parseArgs(["--apply=false"]).apply, false);
  assert.equal(parseArgs(["--apply=true"]).apply, true);
});

test("rejects a report path that is the map file and bad extensions before scanning", () => {
  assert.throws(() => parseArgs(["--report", MAP_PATH]), /same file as the map/);
  assert.throws(() => parseArgs(["--report", "out.txt"]), /Unsupported report extension/);
});

test("caps concurrency at the configured maximum", () => {
  assert.equal(parseArgs(["--concurrency", "3"]).concurrency, 3);
  assert.equal(parseArgs(["--concurrency", "99"]).concurrency, MAX_CONCURRENCY);
});

test("merges stubs only on normalized equality or separator prefixes", () => {
  assert.equal(relatedForMerge("hivegrove", "hivegrove_action"), true);
  assert.equal(relatedForMerge("Hive-Grove", "hive_grove"), true);
  assert.equal(relatedForMerge("STAR", "STARBITS"), false);
  assert.equal(relatedForMerge("PEPE", "PEPECASH"), false);
  assert.equal(relatedForMerge("peak", "peakd"), false);

  const merged = buildNewStubs(
    {
      commentApps: [{ id: "hivegrove", count: 5 }],
      customJsonIds: [{ id: "hivegrove_action", count: 4 }],
      heSymbols: [],
    },
    {}
  );
  assert.equal(merged.length, 1);
  assert.deepEqual(merged[0][1].appNames, ["hivegrove"]);
  assert.deepEqual(merged[0][1].customJsonPrefixes, ["hivegrove_action"]);

  const separate = buildNewStubs(
    {
      commentApps: [],
      customJsonIds: [],
      heSymbols: [
        { id: "STAR", count: 8 },
        { id: "STARBITS", count: 7 },
        { id: "PEPE", count: 6 },
        { id: "PEPECASH", count: 5 },
      ],
    },
    {}
  );
  assert.equal(separate.length, 4);
});

test("prefixes canonical array-index keys with dapp-", () => {
  assert.equal(uniqueKey("123", {}), "dapp-123");
  const stubs = buildNewStubs(
    {
      commentApps: [{ id: "42", count: 3 }],
      customJsonIds: [],
      heSymbols: [],
    },
    {}
  );
  assert.equal(stubs[0][0], "dapp-42");
});

test("lowercases comment app tallies and counts only unlabeled custom_json ops", () => {
  const blocks = [
    {
      transactions: [
        {
          operations: [
            ["comment", { json_metadata: JSON.stringify({ app: "PeakD/1.0" }) }],
            ["comment", { json_metadata: JSON.stringify({ app: "peakd/2.0" }) }],
            [
              "custom_json",
              {
                id: "totally-unknown-dapp-xyz",
                json_metadata: JSON.stringify({ app: "peakd/1.0" }),
                json: "{}",
              },
            ],
            ["custom_json", { id: "totally-unknown-dapp-xyz", json: "{}" }],
          ],
        },
      ],
    },
  ];
  const tallies = tallyBlocks(blocks, data);
  assert.equal(tallies.commentApps.get("peakd"), 2);
  assert.equal(tallies.commentApps.get("PeakD"), undefined);
  assert.equal(tallies.customJsonIds.get("totally-unknown-dapp-xyz"), 2);
  assert.equal(tallies.customJsonUncovered.get("totally-unknown-dapp-xyz"), 1);

  const uncovered = findUncovered(data, tallies, 1);
  assert.equal(uncovered.commentApps.length, 0);
  assert.deepEqual(uncovered.customJsonIds, [
    { id: "totally-unknown-dapp-xyz", count: 1 },
  ]);

  const stubs = applyStubs(ORIGINAL_TEXT, data, uncovered);
  const reloaded = JSON.parse(stubs.text);
  const after = tallyBlocks(blocks, reloaded);
  assert.equal(after.customJsonUncovered.get("totally-unknown-dapp-xyz"), undefined);
});

test("dry-run preview lists proposed fields with counts", () => {
  const uncovered = {
    customJsonIds: [{ id: "totally-unknown-dapp-xyz", count: 4 }],
    commentApps: [{ id: "hivegrove", count: 3 }],
    heSymbols: [{ id: "SLOTHBUZZ", count: 2 }],
  };
  const result = applyStubs(ORIGINAL_TEXT, data, uncovered);
  const text = formatStdoutReport({
    startBlock: 1,
    endBlock: 2,
    tallies: {
      customJsonIds: new Map([["totally-unknown-dapp-xyz", 4]]),
      commentApps: new Map([["hivegrove", 3]]),
      heSymbols: new Map([["SLOTHBUZZ", 2]]),
    },
    uncovered,
    belowThreshold: {
      customJsonIds: [{ id: "rare-id", count: 2 }],
      commentApps: [],
      heSymbols: [],
    },
    minCount: 10,
    apply: false,
    stubs: result.stubs,
    proposed: result.proposed,
  });
  assert.match(text, /Proposed entries \(3\)/);
  assert.match(text, /appNames:/);
  assert.match(text, /hivegrove {2}3/);
  assert.match(text, /customJsonPrefixes:/);
  assert.match(text, /totally-unknown-dapp-xyz {2}4/);
  assert.match(text, /hiveEngineSymbols:/);
  assert.match(text, /SLOTHBUZZ {2}2/);
  assert.match(text, /Below threshold/);
  assert.match(text, /rare-id/);

  const json = JSON.parse(
    formatJsonReport({
      startBlock: 1,
      endBlock: 2,
      tallies: {
        customJsonIds: new Map(),
        commentApps: new Map(),
        heSymbols: new Map(),
      },
      uncovered,
      belowThreshold: {
        customJsonIds: [{ id: "rare-id", count: 2 }],
        commentApps: [],
        heSymbols: [],
      },
      minCount: 10,
      proposed: result.proposed,
    })
  );
  assert.equal(json.proposed.length, 3);
  assert.equal(json.belowThreshold.customJsonIds[0].id, "rare-id");
  assert.ok(json.proposed.some((entry) => entry.appNames?.[0]?.value === "hivegrove"));
});

test("invalid head or block payloads fall through to the next node", async () => {
  const nodes = ["https://bad.example", "https://good.example"];
  await withMockFetch(async (url) => {
    if (String(url).includes("bad.example")) return jsonResponse({});
    return jsonResponse({ head_block_number: 42 });
  }, async () => {
    const head = await fetchHeadBlock({ nodes, retries: 1, timeoutMs: 1000 });
    assert.equal(head, 42);
  });

  const goodBlock = {
    block_id: "0000002a" + "0".repeat(32),
    previous: "0".repeat(40),
    timestamp: "2016-03-24T17:00:00",
  };
  assert.equal(validateBlockRangeResult({ blocks: [goodBlock] }, 42, 1), null);
  assert.match(
    validateBlockRangeResult({ blocks: [{}] }, 42, 1),
    /malformed block/
  );

  await withMockFetch(async (url, init) => {
    const body = JSON.parse(init.body);
    if (body.method !== "block_api.get_block_range") {
      return jsonResponse({ head_block_number: 42 });
    }
    if (String(url).includes("bad.example")) {
      return jsonResponse({ blocks: [{}] });
    }
    return jsonResponse({
      blocks: [
        {
          ...goodBlock,
          transactions: [],
        },
      ],
    });
  }, async () => {
    const blocks = await fetchBlockRange(42, 1, { nodes, retries: 1, timeoutMs: 1000 });
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0].block_id.startsWith("0000002a"), true);
  });
});
