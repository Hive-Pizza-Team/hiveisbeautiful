# HiveIsBeautiful

A Vite site that visualizes Hive dapp activity from recent blocks. App labels, colors, and match rules live in `hive-dapps.json`.

## Update the dapps map

`scripts/update-dapps.mjs` scans recent Hive blocks, reports identifiers that the current map does not match, and can append conservative stub entries. It has no npm dependencies and runs on Node 20+ or Bun.

```bash
npm run update-dapps -- --blocks 300
# or
node scripts/update-dapps.mjs --blocks 300
bun scripts/update-dapps.mjs --blocks 300
```

Dry-run is the default: the map is not written. The dry-run report includes a **Proposed entries** section with the exact stubs `--apply` would append (key, label, and each `appNames` / `customJsonPrefixes` / `hiveEngineSymbols` value with its count). It also lists the top uncovered identifiers below `--min-count`. Matching follows the site logic in `index.js`, including quirks such as `appName.startsWith(app.toLowerCase())`, splitting app strings on `/` and `-mobile-`, and iterating string config values (`vsc.customJsonPrefixes`, `lacolmena.appNames`) character by character.

Custom JSON coverage counts operations that the site `findAppId` leaves unlabeled, grouped by id. Most `custom_json` operations have no `json_metadata`, so this usually matches prefix coverage. An operation labeled through `json_metadata.app` is not treated as uncovered. A stub that uses the full observed id as a prefix covers the remaining unlabeled operations with that id.

### Flags

| Flag | Meaning |
| --- | --- |
| `--blocks N` | Number of recent blocks to scan (default `28800`, about one day) |
| `--end-block N` | Inclusive end of the window, so repeated runs can compare the same blocks |
| `--min-count N` | Ignore identifiers seen fewer than `N` times (default `10`). Pass `--min-count 1` for small windows |
| `--report <path>` | Write a report; `.md` / `.markdown` or `.json` from the extension. JSON reports include proposed entries and below-threshold items. The path must not be the map file |
| `--apply` | Append stub entries for uncovered items at or above `--min-count` |
| `--file <path>` | Map file to read, and to write when `--apply` is set |
| `--concurrency N` | Parallel `block_api.get_block_range` requests (default `3`, maximum `8`) |
| `--timeout MS` | Per-request timeout in milliseconds (default `30000`) |
| `-h`, `--help` | Show usage |

New stubs are appended at the end of the file, sorted among themselves, so existing entries keep their order and first-match-wins behavior. Existing entries are never removed or rewritten. Custom JSON stubs use the full observed id. The generic `ssc-mainnet` id is not given its own entry. Hardcoded site labels (`notify`, `follow`, `reblog`, `community`, `rc`) are treated as already covered.

New stubs merge only when identifiers are equal after ignoring case and separators, or when one identifier plus `_`, `-`, `.`, or `/` is a prefix of the other (`hivegrove` + `hivegrove_action`). Character prefixes such as `STAR`/`STARBITS` stay separate. If a generated key is a canonical array index such as `123`, it is prefixed with `dapp-` so object key order stays insertion order.

Use `--file` to operate on a copy:

```bash
cp hive-dapps.json /tmp/hive-dapps.json
node scripts/update-dapps.mjs --blocks 300 --end-block 90000000 --file /tmp/hive-dapps.json --apply
```

If a block-range chunk cannot be fetched after retries across the public nodes, the script exits without writing the map. A node that returns a JSON-RPC success with a missing or malformed result is treated as a failure and the next node is tried.

### After changing the map

`dist/` is the committed production build. Editing `hive-dapps.json` does not update `dist/` by itself. Rebuild with Vite so the site serves the new map:

```bash
npm run build
```

Local preview: `npm run dev`.
