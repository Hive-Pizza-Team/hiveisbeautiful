import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MAP_PATH = join(ROOT, "hive-dapps.json");
const CSS_PATH = join(ROOT, "style.css");
const IGNORE_PATH = join(ROOT, "scripts/dapps-ignore.json");

function colorTokens(color) {
  if (Array.isArray(color)) return color.map((c) => String(c));
  return [String(color)];
}

function cssFillClasses(css) {
  const classes = new Set();
  for (const match of css.matchAll(/\.([A-Za-z0-9_-]+)\s*\{[^}]*\bfill\s*:/g)) {
    classes.add(match[1]);
  }
  return classes;
}

function identifiersOf(entry) {
  const ids = [];
  for (const field of ["appNames", "customJsonPrefixes", "hiveEngineSymbols"]) {
    const value = entry[field];
    if (value == null) continue;
    const items = Array.isArray(value) ? value : [value];
    for (const id of items) {
      if (id === "" || id == null) continue;
      ids.push({ field, id: String(id) });
    }
  }
  return ids;
}

test("hive-dapps.json is valid JSON and every entry has a label", () => {
  const raw = readFileSync(MAP_PATH, "utf8");
  const data = JSON.parse(raw);
  assert.equal(typeof data, "object");
  assert.ok(data && !Array.isArray(data));
  for (const [key, entry] of Object.entries(data)) {
    assert.equal(typeof entry, "object", `${key} should be an object`);
    assert.equal(typeof entry.label, "string", `${key} is missing a label`);
    assert.ok(entry.label.length > 0, `${key} has an empty label`);
  }
});

test("every hive-dapps.json color is a class defined in style.css", () => {
  const data = JSON.parse(readFileSync(MAP_PATH, "utf8"));
  const classes = cssFillClasses(readFileSync(CSS_PATH, "utf8"));
  assert.ok(classes.has("gray"));
  assert.ok(classes.has("gold"));
  for (const [key, entry] of Object.entries(data)) {
    assert.ok(entry.color != null, `${key} is missing a color`);
    for (const token of colorTokens(entry.color)) {
      assert.ok(classes.has(token), `${key} color ${JSON.stringify(entry.color)} is not a style.css class`);
    }
  }
});

test("no appName, customJsonPrefix, or HE symbol appears in two entries", () => {
  const data = JSON.parse(readFileSync(MAP_PATH, "utf8"));
  const seen = new Map();
  for (const [key, entry] of Object.entries(data)) {
    const idsInEntry = new Set();
    for (const { field, id } of identifiersOf(entry)) {
      if (idsInEntry.has(id)) continue;
      idsInEntry.add(id);
      const prev = seen.get(id);
      assert.equal(
        prev,
        undefined,
        `${field} ${JSON.stringify(id)} appears in ${prev} and ${key}`
      );
      seen.set(id, key);
    }
  }
});

test("nothing in scripts/dapps-ignore.json is also in the map", () => {
  const data = JSON.parse(readFileSync(MAP_PATH, "utf8"));
  const ignore = JSON.parse(readFileSync(IGNORE_PATH, "utf8"));
  const mapIds = {
    appNames: new Set(),
    customJsonPrefixes: new Set(),
    hiveEngineSymbols: new Set(),
  };
  for (const entry of Object.values(data)) {
    for (const { field, id } of identifiersOf(entry)) {
      mapIds[field].add(id);
    }
  }
  for (const field of ["appNames", "customJsonPrefixes", "hiveEngineSymbols"]) {
    for (const id of ignore[field] || []) {
      assert.equal(
        mapIds[field].has(id),
        false,
        `ignore ${field} ${JSON.stringify(id)} is also in hive-dapps.json`
      );
    }
  }
});
