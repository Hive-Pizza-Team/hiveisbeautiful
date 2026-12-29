import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  LEGEND_SIZE,
  bubbleRadius,
  findAppId,
  findAppIdFromHESymbol,
  getLabel,
  getNodeColor,
  pickLabelLayout,
  tallyLegend,
  topLegend,
} from "../lib.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const data = JSON.parse(readFileSync(join(ROOT, "hive-dapps.json"), "utf8"));

function customJson({ id = "unknown-id", json = "{}", json_metadata } = {}) {
  const op = ["custom_json", { id, json }];
  if (json_metadata !== undefined) op[1].json_metadata = json_metadata;
  return op;
}

function measureAt17(charWidth = 8) {
  return (text) => String(text).length * charWidth;
}

function estimatedLineWidth(label, line, fontSize, fullWidth) {
  return fullWidth * (line.length / label.length) * (fontSize / 17);
}

test("custom_json app names split on / and -mobile-", () => {
  assert.equal(
    findAppId(
      data,
      customJson({
        id: "totally-unknown-dapp-xyz",
        json_metadata: JSON.stringify({ app: "peakd/2026.12.10" }),
      })
    ),
    "peakd"
  );
  assert.equal(
    findAppId(
      data,
      customJson({
        id: "totally-unknown-dapp-xyz",
        json_metadata: JSON.stringify({ app: "liketu-mobile-1.0.0-2d3f547" }),
      })
    ),
    "liketu"
  );
  assert.equal(
    getLabel(
      data,
      customJson({
        id: "totally-unknown-dapp-xyz",
        json: { app: "peakd/1.0.0" },
      })
    ),
    "PeakD"
  );
  assert.equal(
    getLabel(
      data,
      customJson({
        id: "totally-unknown-dapp-xyz",
        json: { app: "liketu-mobile-1.0.0-2d3f547" },
      })
    ),
    "liketu"
  );
});

test("custom_json id prefix matching", () => {
  assert.equal(findAppId(data, customJson({ id: "sm_claim_rewards" })), "splinterlands");
  assert.equal(getLabel(data, customJson({ id: "sm_claim_rewards" })), "SL");
  assert.equal(findAppId(data, customJson({ id: "vsc.produce_block" })), "vsc");
  assert.equal(getLabel(data, customJson({ id: "vsc.produce_block" })), "VSC");
  assert.equal(findAppId(data, customJson({ id: "ssc-cortex-testnet007" })), "ssc-cortex-testnet007");
  assert.equal(getLabel(data, customJson({ id: "cool-dapp" })), "Other");
});

test("Hive Engine symbol lookup", () => {
  assert.equal(findAppIdFromHESymbol(data, "PIZZA"), "PIZZA");
  assert.equal(findAppIdFromHESymbol(data, "WOOALPHA"), "WOO");
  assert.equal(findAppIdFromHESymbol(data, "AFITX"), "actifit");
  assert.equal(findAppIdFromHESymbol(data, "UNMAPPEDTOKEN"), undefined);
});

test("hardcoded notify/follow/reblog/community/rc labels", () => {
  assert.equal(getLabel(data, customJson({ id: "notify" })), "Notify");
  assert.equal(getLabel(data, customJson({ id: "follow" })), "Follow");
  assert.equal(getLabel(data, customJson({ id: "reblog" })), "Reblog");
  assert.equal(getLabel(data, customJson({ id: "community" })), "Community");
  assert.equal(getLabel(data, customJson({ id: "rc" })), "RC");
});

test("color fallback to gray and array colors like [\"gold\"]", () => {
  assert.equal(getNodeColor(data, "peakd"), "lightgreen");
  assert.equal(getNodeColor(data, "missing-app"), "gray");
  assert.equal(getNodeColor(data, "Other"), "gray");
  assert.deepEqual(getNodeColor(data, "CommentRewarder"), ["gold"]);
  assert.equal(String(getNodeColor(data, "CommentRewarder")), "gold");
});

test("label-fit leaves a short label unchanged", () => {
  const label = "Up";
  const layout = pickLabelLayout(label, bubbleRadius(label), measureAt17());
  assert.deepEqual(layout.lines, ["Up"]);
  assert.equal(layout.fontSize, 17);
});

test("label-fit wraps Cortex testnet to 2 lines at 17px", () => {
  const label = "Cortex testnet";
  const layout = pickLabelLayout(label, bubbleRadius(label), measureAt17());
  assert.deepEqual(layout.lines, ["Cortex", "testnet"]);
  assert.equal(layout.fontSize, 17);
});

test("label-fit shrinks very long labels but stays >= 8px and fits", () => {
  const label = "Threshold Guardian Gaming";
  const radius = bubbleRadius(label);
  const measure = measureAt17(11);
  const fullWidth = measure(label);
  const layout = pickLabelLayout(label, radius, measure);
  assert.ok(layout.lines.length > 1);
  assert.ok(layout.fontSize < 17);
  assert.ok(layout.fontSize >= 8);
  const longest = layout.lines.reduce((a, b) => (a.length >= b.length ? a : b));
  assert.ok(estimatedLineWidth(label, longest, layout.fontSize, fullWidth) <= 2 * radius - 10);
  const blockHeight = 1.15 * layout.lines.length * layout.fontSize;
  assert.ok(blockHeight <= 2 * radius - 12);
});

test("legend top-N ordering", () => {
  const counts = new Map();
  tallyLegend(counts, [
    { label: "SL", color: "green" },
    { label: "Up", color: "gray" },
    { label: "SL", color: "green" },
    { label: "PeakD", color: "lightgreen" },
    { label: "SL", color: "green" },
    { label: "Up", color: "gray" },
    { label: "RC", color: "gray" },
  ]);
  const top = topLegend(counts, 2);
  assert.deepEqual(
    top.map(([label, entry]) => [label, entry.count]),
    [
      ["SL", 3],
      ["Up", 2],
    ]
  );

  const many = new Map();
  const nodes = [];
  for (let i = 0; i < LEGEND_SIZE + 3; i++) {
    for (let n = 0; n <= i; n++) {
      nodes.push({ label: `L${i}`, color: "blue" });
    }
  }
  tallyLegend(many, nodes);
  const topN = topLegend(many);
  assert.equal(topN.length, LEGEND_SIZE);
  assert.deepEqual(
    topN.map(([label]) => label),
    Array.from({ length: LEGEND_SIZE }, (_, i) => `L${LEGEND_SIZE + 2 - i}`)
  );
});

test("legend spells out short labels and generic ops", async () => {
  const { buildLegendNames, legendName } = await import("../lib.js");
  const names = buildLegendNames({
    splinterlands: { label: "SL", name: "Splinterlands" },
    peakd: { label: "PeakD" },
  });
  assert.equal(legendName(names, "SL"), "Splinterlands");
  assert.equal(legendName(names, "PeakD"), "PeakD");
  assert.equal(legendName(names, "Up"), "Upvote");
  assert.equal(legendName(names, "Com Opts"), "Comment options");
});
