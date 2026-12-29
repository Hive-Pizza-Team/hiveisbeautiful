import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_IGNORE,
  DEFAULT_MIN_COUNT,
  MAX_CONCURRENCY,
  appendEntries,
  applyStubs,
  buildNewStubs,
  buildProposedEntries,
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
  loadIgnore,
  loadMap,
  normalizeMetadataApp,
  parseArgs,
  mergeNormalize,
  relatedForMerge,
  relatedHiveApp,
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
  assert.equal(isCommentAppCovered(data, "needfulapp"), false);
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
  assert.equal(isHeSymbolCovered(data, "UNMAPPEDTOKEN"), false);
});

test("tallies compact and AppBase operations", () => {
  const blocks = [
    {
      transactions: [
        {
          operations: [
            {
              type: "comment_operation",
              value: { json_metadata: JSON.stringify({ app: "needfulapp/1.0" }) },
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
                  contractPayload: { symbol: "UNMAPPEDTOKEN" },
                }),
              },
            ],
          ],
        },
      ],
    },
  ];

  const tallies = tallyBlocks(blocks);
  assert.equal(tallies.commentApps.get("needfulapp"), 1);
  assert.equal(tallies.customJsonIds.get("totally-unknown-dapp-xyz"), 1);
  assert.equal(tallies.heSymbols.get("UNMAPPEDTOKEN"), 1);

  const uncovered = findUncovered(data, tallies, 1);
  assert.deepEqual(
    uncovered.commentApps.map((r) => r.id),
    ["needfulapp"]
  );
  assert.deepEqual(
    uncovered.customJsonIds.map((r) => r.id),
    ["totally-unknown-dapp-xyz"]
  );
  assert.deepEqual(
    uncovered.heSymbols.map((r) => r.id),
    ["UNMAPPEDTOKEN"]
  );
});

test("apply appends stubs, preserves original text, and is idempotent", () => {
  const dir = mkdtempSync(join(tmpdir(), "hib-dapps-"));
  const file = join(dir, "hive-dapps.json");
  writeFileSync(file, ORIGINAL_TEXT);

  const tallies = {
    customJsonIds: new Map([["totally-unknown-dapp-xyz", 4]]),
    commentApps: new Map([["needfulapp", 3]]),
    heSymbols: new Map([["UNMAPPEDTOKEN", 2]]),
  };
  const uncovered = findUncovered(data, tallies, 1);
  const first = applyStubs(ORIGINAL_TEXT, data, uncovered);
  assert.equal(first.changed, true);
  const originalBody = ORIGINAL_TEXT.replace(/\s*$/, "").slice(0, -1).replace(/\s*$/, "");
  assert.ok(first.text.startsWith(originalBody + ",\n"));
  assert.match(first.text, /"MagnetBank","magnetbank"/);
  assert.match(first.text, /"customJsonPrefixes": \["totally-unknown-dapp-xyz"\]/);
  assert.match(first.text, /"appNames": \["needfulapp"\]/);
  assert.match(first.text, /"hiveEngineSymbols": \["UNMAPPEDTOKEN"\]/);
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

test("keeps character-prefix tokens such as STAR/STARBITS and LEN/LENS separate", () => {
  assert.equal(relatedForMerge("hivegrove", "hivegrove_action"), true);
  assert.equal(relatedForMerge("Hive-Grove", "hive_grove"), true);
  assert.equal(relatedForMerge("STAR", "STARBITS"), false);
  assert.equal(relatedForMerge("PEPE", "PEPECASH"), false);
  assert.equal(relatedForMerge("peak", "peakd"), false);
  assert.equal(relatedForMerge("LEN", "LENS"), false);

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
        { id: "LEN", count: 4 },
        { id: "LENS", count: 3 },
      ],
    },
    {}
  );
  assert.equal(separate.length, 6);
});

test("normalizes version suffixes so hive_grove_v1 matches hivegrove", () => {
  assert.equal(mergeNormalize("hive_grove_v1"), "hivegrove");
  assert.equal(mergeNormalize("Hive-Grove"), "hivegrove");
  assert.equal(relatedForMerge("hivegrove", "hive_grove_v1"), true);
  assert.equal(relatedForMerge("elixir_ledger_v1", "ELIXIR"), true);

  const proposed = buildProposedEntries(
    {
      commentApps: [{ id: "hivegrove", count: 757 }],
      customJsonIds: [{ id: "hive_grove_v1", count: 1634 }],
      heSymbols: [],
    },
    {}
  );
  assert.equal(proposed.length, 1);
  assert.equal(proposed[0].key, "hivegrove");
  assert.deepEqual(proposed[0].appNames, [{ value: "hivegrove", count: 757 }]);
  assert.deepEqual(proposed[0].customJsonPrefixes, [
    { value: "hive_grove_v1", count: 1634 },
  ]);

  const elixir = buildNewStubs(
    {
      commentApps: [],
      customJsonIds: [{ id: "elixir_ledger_v1", count: 20 }],
      heSymbols: [{ id: "ELIXIR", count: 15 }],
    },
    {}
  );
  assert.equal(elixir.length, 1);
  assert.deepEqual(elixir[0][1].customJsonPrefixes, ["elixir_ledger_v1"]);
  assert.deepEqual(elixir[0][1].hiveEngineSymbols, ["ELIXIR"]);
});

test("mixed separators collapse to the bare segment prefix", () => {
  const proposed = buildProposedEntries(
    {
      commentApps: [],
      customJsonIds: [
        { id: "syndicate_join", count: 20 },
        { id: "syndicate_vote", count: 15 },
        { id: "syndicate-farming", count: 12 },
      ],
      heSymbols: [],
    },
    {}
  );
  assert.equal(proposed.length, 1);
  assert.equal(proposed[0].key, "syndicate");
  assert.deepEqual(proposed[0].customJsonPrefixes, [
    { value: "syndicate", count: 47 },
  ]);
});

test("bare segment prefix is skipped when it would overlap an existing app", () => {
  const proposed = buildProposedEntries(
    {
      commentApps: [],
      customJsonIds: [
        { id: "syndicate_join", count: 20 },
        { id: "syndicate-farming", count: 12 },
      ],
      heSymbols: [],
    },
    { other: { customJsonPrefixes: ["syndicatex"], label: "Other" } }
  );
  const prefixes = proposed.flatMap((p) => p.customJsonPrefixes.map((r) => r.value));
  assert.ok(!prefixes.includes("syndicate"));
});

test("groups custom json ids that share a distinctive first segment", () => {
  const proposed = buildProposedEntries(
    {
      commentApps: [],
      customJsonIds: [
        { id: "hivepredict_place_prediction", count: 13 },
        { id: "hivepredict_void_market", count: 12 },
        { id: "hivepredict_create_market", count: 11 },
      ],
      heSymbols: [],
    },
    {}
  );
  assert.equal(proposed.length, 1);
  assert.equal(proposed[0].key, "hivepredict");
  assert.deepEqual(proposed[0].customJsonPrefixes, [
    { value: "hivepredict_", count: 36 },
  ]);
  assert.deepEqual(
    proposed[0].matchedCustomJsonIds.map((row) => row.value).sort(),
    [
      "hivepredict_create_market",
      "hivepredict_place_prediction",
      "hivepredict_void_market",
    ]
  );

  const generic = buildNewStubs(
    {
      commentApps: [],
      customJsonIds: [
        { id: "hive_alpha_one", count: 20 },
        { id: "hive_beta_two", count: 19 },
        { id: "game_start", count: 18 },
        { id: "game_end", count: 17 },
        { id: "nft_mint", count: 16 },
        { id: "nft_burn", count: 15 },
      ],
      heSymbols: [],
    },
    {}
  );
  assert.equal(generic.length, 6);

  const short = buildNewStubs(
    {
      commentApps: [],
      customJsonIds: [
        { id: "abcd_one", count: 12 },
        { id: "abcd_two", count: 11 },
      ],
      heSymbols: [],
    },
    {}
  );
  assert.equal(short.length, 2);

  const single = buildNewStubs(
    {
      commentApps: [],
      customJsonIds: [{ id: "hivepredict_place_prediction", count: 13 }],
      heSymbols: [],
    },
    {}
  );
  assert.equal(single.length, 1);
  assert.deepEqual(single[0][1].customJsonPrefixes, [
    "hivepredict_place_prediction",
  ]);

  const uncovered = {
    commentApps: [],
    customJsonIds: [
      { id: "hivepredict_place_prediction", count: 13 },
      { id: "hivepredict_void_market", count: 12 },
      { id: "hivepredict_create_market", count: 11 },
    ],
    heSymbols: [],
  };
  const first = applyStubs(ORIGINAL_TEXT, data, uncovered);
  assert.equal(first.changed, true);
  assert.match(first.text, /"customJsonPrefixes": \["hivepredict_"\]/);
  const reloaded = JSON.parse(first.text);
  const tallies = {
    customJsonIds: new Map([
      ["hivepredict_place_prediction", 13],
      ["hivepredict_void_market", 12],
      ["hivepredict_create_market", 11],
    ]),
    commentApps: new Map(),
    heSymbols: new Map(),
  };
  const secondUncovered = findUncovered(reloaded, tallies, 1);
  assert.equal(secondUncovered.customJsonIds.length, 0);
  const second = applyStubs(first.text, reloaded, secondUncovered);
  assert.equal(second.changed, false);
});

test("groups three custom json ids that share a short distinctive segment", () => {
  const proposed = buildProposedEntries(
    {
      commentApps: [],
      customJsonIds: [
        { id: "smw_action", count: 20 },
        { id: "smw_reveal", count: 15 },
        { id: "smw_state", count: 12 },
      ],
      heSymbols: [],
    },
    {}
  );
  assert.equal(proposed.length, 1);
  assert.equal(proposed[0].key, "smw");
  assert.deepEqual(proposed[0].customJsonPrefixes, [
    { value: "smw_", count: 47 },
  ]);
});

test("does not group two custom json ids that share a 3-character segment", () => {
  const stubs = buildNewStubs(
    {
      commentApps: [],
      customJsonIds: [
        { id: "smw_action", count: 20 },
        { id: "smw_reveal", count: 15 },
      ],
      heSymbols: [],
    },
    {}
  );
  assert.equal(stubs.length, 2);
  assert.deepEqual(
    stubs.map((row) => row[1].customJsonPrefixes).sort(),
    [["smw_action"], ["smw_reveal"]].sort()
  );
});

test("never groups custom json ids that share a generic short segment", () => {
  const stubs = buildNewStubs(
    {
      commentApps: [],
      customJsonIds: [
        { id: "sm_foo", count: 20 },
        { id: "sm_bar", count: 19 },
        { id: "sm_baz", count: 18 },
        { id: "ssc_one", count: 17 },
        { id: "ssc_two", count: 16 },
        { id: "ssc_three", count: 15 },
      ],
      heSymbols: [],
    },
    {}
  );
  assert.equal(stubs.length, 6);
});

test("does not propose a shared prefix that would swallow covered or foreign ids", () => {
  const overlappingMap = {
    other: { customJsonPrefixes: ["hivepredict_secret"] },
  };
  const blockedByMap = buildNewStubs(
    {
      commentApps: [],
      customJsonIds: [
        { id: "hivepredict_place_prediction", count: 13 },
        { id: "hivepredict_void_market", count: 12 },
      ],
      heSymbols: [],
    },
    overlappingMap
  );
  assert.equal(blockedByMap.length, 1);
  assert.deepEqual(blockedByMap[0][1].customJsonPrefixes, [
    "hivepredict_place_prediction",
    "hivepredict_void_market",
  ]);

  const tallies = {
    customJsonIds: new Map([
      ["hivepredict_place_prediction", 13],
      ["hivepredict_void_market", 12],
      ["hivepredict_secret", 40],
    ]),
    customJsonUncovered: new Map([
      ["hivepredict_place_prediction", 13],
      ["hivepredict_void_market", 12],
    ]),
  };
  const blockedByCovered = buildNewStubs(
    {
      commentApps: [],
      customJsonIds: [
        { id: "hivepredict_place_prediction", count: 13 },
        { id: "hivepredict_void_market", count: 12 },
      ],
      heSymbols: [],
    },
    {},
    tallies
  );
  assert.deepEqual(blockedByCovered[0][1].customJsonPrefixes, [
    "hivepredict_place_prediction",
    "hivepredict_void_market",
  ]);
});

test("matches hive-prefixed custom json ids to app names only when clean", () => {
  assert.equal(relatedHiveApp("hive_scrobble_ai", "scrobble.life"), true);
  assert.equal(relatedHiveApp("hive_scrobble_ai", "scrobblelife"), true);
  assert.equal(relatedHiveApp("hive_elite", "eliteclub"), false);
  assert.equal(relatedHiveApp("hive_elite_rank", "elitefoo"), false);
  assert.equal(relatedHiveApp("hive_len_claim", "lens"), false);
  assert.equal(relatedForMerge("STAR", "STARBITS"), false);
  assert.equal(relatedForMerge("LEN", "LENS"), false);

  const proposed = buildProposedEntries(
    {
      commentApps: [{ id: "scrobble.life", count: 40 }],
      customJsonIds: [{ id: "hive_scrobble_ai", count: 22 }],
      heSymbols: [],
    },
    {}
  );
  assert.equal(proposed.length, 1);
  assert.equal(proposed[0].key, "scrobble.life");
  assert.deepEqual(proposed[0].appNames, [{ value: "scrobble.life", count: 40 }]);
  assert.deepEqual(proposed[0].customJsonPrefixes, [
    { value: "hive_scrobble_ai", count: 22 },
  ]);

  const separate = buildNewStubs(
    {
      commentApps: [
        { id: "eliteclub", count: 30 },
        { id: "lens", count: 12 },
      ],
      customJsonIds: [
        { id: "hive_elite", count: 18 },
        { id: "hive_len_claim", count: 11 },
      ],
      heSymbols: [],
    },
    {}
  );
  assert.equal(separate.length, 4);
});

test("still merges slothbuzz app names with the matching token", () => {
  const merged = buildNewStubs(
    {
      commentApps: [{ id: "slothbuzz", count: 9 }],
      customJsonIds: [],
      heSymbols: [{ id: "SLOTHBUZZ", count: 8 }],
    },
    {}
  );
  assert.equal(merged.length, 1);
  assert.deepEqual(merged[0][1].appNames, ["slothbuzz"]);
  assert.deepEqual(merged[0][1].hiveEngineSymbols, ["SLOTHBUZZ"]);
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

test("does not propose an ignored custom_json id", () => {
  const ignore = {
    appNames: [],
    customJsonPrefixes: ["node_stats"],
    hiveEngineSymbols: [],
  };
  const tallies = {
    customJsonIds: new Map([
      ["node_stats", 20],
      ["node_stats_extra", 15],
      ["totally-unknown-dapp-xyz", 12],
    ]),
    commentApps: new Map(),
    heSymbols: new Map(),
  };
  const uncovered = findUncovered({}, tallies, 1, ignore);
  assert.deepEqual(
    uncovered.customJsonIds.map((row) => row.id),
    ["totally-unknown-dapp-xyz"]
  );
  const proposed = buildProposedEntries(uncovered, {}, tallies, ignore);
  const prefixes = proposed.flatMap((entry) =>
    (entry.customJsonPrefixes || []).map((row) => row.value)
  );
  assert.ok(!prefixes.includes("node_stats"));
  assert.ok(!prefixes.includes("node_stats_extra"));
  assert.ok(prefixes.includes("totally-unknown-dapp-xyz"));
  assert.equal(isCustomJsonCovered({}, "node_stats", null, ignore), true);
});

test("does not propose an ignored app name", () => {
  const ignore = {
    appNames: ["burnbot"],
    customJsonPrefixes: [],
    hiveEngineSymbols: [],
  };
  const tallies = {
    customJsonIds: new Map(),
    commentApps: new Map([
      ["burnbot", 18],
      ["hivegrove", 11],
    ]),
    heSymbols: new Map(),
  };
  const uncovered = findUncovered({}, tallies, 1, ignore);
  assert.deepEqual(
    uncovered.commentApps.map((row) => row.id),
    ["hivegrove"]
  );
  const proposed = buildProposedEntries(uncovered, {}, tallies, ignore);
  const names = proposed.flatMap((entry) =>
    (entry.appNames || []).map((row) => row.value)
  );
  assert.ok(!names.includes("burnbot"));
  assert.ok(names.includes("hivegrove"));
  assert.equal(isCommentAppCovered({}, "burnbot", ignore), true);
});

test("does not propose an ignored Hive Engine symbol", () => {
  const ignore = {
    appNames: [],
    customJsonPrefixes: [],
    hiveEngineSymbols: ["DROPTOKEN"],
  };
  const tallies = {
    customJsonIds: new Map(),
    commentApps: new Map(),
    heSymbols: new Map([
      ["DROPTOKEN", 14],
      ["SLOTHBUZZ", 9],
    ]),
  };
  const uncovered = findUncovered({}, tallies, 1, ignore);
  assert.deepEqual(
    uncovered.heSymbols.map((row) => row.id),
    ["SLOTHBUZZ"]
  );
  const proposed = buildProposedEntries(uncovered, {}, tallies, ignore);
  const symbols = proposed.flatMap((entry) =>
    (entry.hiveEngineSymbols || []).map((row) => row.value)
  );
  assert.ok(!symbols.includes("DROPTOKEN"));
  assert.ok(symbols.includes("SLOTHBUZZ"));
  assert.equal(isHeSymbolCovered({}, "DROPTOKEN", ignore), true);
  assert.equal(isHeSymbolCovered({}, "DROPTOKENX", ignore), false);
});

test("still proposes identifiers that are not on the ignore list", () => {
  const ignore = loadIgnore(DEFAULT_IGNORE);
  const tallies = {
    customJsonIds: new Map([
      ["node_stats", 20],
      ["totally-unknown-dapp-xyz", 12],
    ]),
    commentApps: new Map([
      ["burnbot", 18],
      ["needfulapp", 11],
    ]),
    heSymbols: new Map([["UNMAPPEDTOKEN", 9]]),
  };
  const uncovered = findUncovered(data, tallies, 1, ignore);
  assert.deepEqual(
    uncovered.customJsonIds.map((row) => row.id),
    ["totally-unknown-dapp-xyz"]
  );
  assert.deepEqual(
    uncovered.commentApps.map((row) => row.id),
    ["needfulapp"]
  );
  assert.deepEqual(
    uncovered.heSymbols.map((row) => row.id),
    ["UNMAPPEDTOKEN"]
  );

  const result = applyStubs(ORIGINAL_TEXT, data, uncovered, tallies, ignore);
  assert.equal(result.changed, true);
  const proposedText = JSON.stringify(result.proposed);
  assert.doesNotMatch(proposedText, /node_stats/);
  assert.doesNotMatch(proposedText, /burnbot/);
  assert.match(proposedText, /totally-unknown-dapp-xyz/);
  assert.match(proposedText, /needfulapp/);
  assert.match(proposedText, /UNMAPPEDTOKEN/);
});

test("counts ignored operations and prints the dry-run total", () => {
  const ignore = {
    appNames: ["burnbot"],
    customJsonPrefixes: ["node_stats"],
    hiveEngineSymbols: ["DROPTOKEN"],
  };
  const blocks = [
    {
      transactions: [
        {
          operations: [
            ["comment", { json_metadata: JSON.stringify({ app: "burnbot/1.0" }) }],
            ["comment", { json_metadata: JSON.stringify({ app: "hivegrove/1.0" }) }],
            ["custom_json", { id: "node_stats", json: "{}" }],
            ["custom_json", { id: "totally-unknown-dapp-xyz", json: "{}" }],
            [
              "custom_json",
              {
                id: "ssc-mainnet-hive",
                json: JSON.stringify({
                  contractPayload: { symbol: "DROPTOKEN" },
                }),
              },
            ],
          ],
        },
      ],
    },
  ];
  const tallies = tallyBlocks(blocks, data, ignore);
  assert.equal(tallies.ignoredOps, 3);
  assert.equal(tallies.customJsonUncovered.get("node_stats"), undefined);
  assert.equal(tallies.customJsonUncovered.get("totally-unknown-dapp-xyz"), 1);

  const uncovered = findUncovered(data, tallies, 1, ignore);
  const text = formatStdoutReport({
    startBlock: 1,
    endBlock: 1,
    tallies,
    uncovered,
    minCount: 1,
    apply: false,
    stubs: [],
    proposed: [],
  });
  assert.match(text, /^Ignored ops: 3$/m);
});

test("loads the default ignore file and accepts --ignore", () => {
  assert.equal(parseArgs([]).ignore, DEFAULT_IGNORE);
  const ignore = loadIgnore(DEFAULT_IGNORE);
  assert.ok(ignore.appNames.includes("burnbot"));
  assert.ok(ignore.customJsonPrefixes.includes("node_stats"));
  assert.deepEqual(ignore.hiveEngineSymbols, []);
  assert.match(helpText(), /--ignore <path>/);

  const dir = mkdtempSync(join(tmpdir(), "hib-ignore-"));
  const file = join(dir, "custom-ignore.json");
  writeFileSync(
    file,
    JSON.stringify({
      appNames: ["only-this"],
      customJsonPrefixes: [],
      hiveEngineSymbols: [],
    })
  );
  assert.equal(parseArgs(["--ignore", file]).ignore, file);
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

test("new stubs get the least-used palette color, never gray", async () => {
  const { assignStubColors, STUB_PALETTE } = await import("./update-dapps.mjs");
  const data = {};
  for (const c of STUB_PALETTE) data[`a_${c}`] = { color: c };
  data.extra = { color: "blue" };
  data.g = { color: "gray" };
  const entries = assignStubColors([{}, {}, {}], data);
  assert.deepEqual(entries.map((e) => e.color), ["bluegreen", "gold", "green"]);
  assert.ok(entries.every((e) => e.color !== "gray"));
});
