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

Dry-run is the default: the map is not written. The dry-run report includes a **Proposed entries** section with the exact stubs `--apply` would append (key, label, and each `appNames` / `customJsonPrefixes` / `hiveEngineSymbols` value with its count). When several custom JSON ids collapse to one shared prefix, the report also lists those original ids and counts. It also lists the top uncovered identifiers below `--min-count`. Matching follows the site logic in `index.js`, including quirks such as `appName.startsWith(app.toLowerCase())`, splitting app strings on `/` and `-mobile-`, and iterating any string (non-array) config value character by character.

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
| `--ignore <path>` | Ignore list of deliberately dropped ids (default `scripts/dapps-ignore.json`) |
| `--concurrency N` | Parallel `block_api.get_block_range` requests (default `3`, maximum `8`) |
| `--timeout MS` | Per-request timeout in milliseconds (default `30000`) |
| `-h`, `--help` | Show usage |

Identifiers listed in `scripts/dapps-ignore.json` are treated as covered and are never proposed again. The file is shaped `{"appNames":[...],"customJsonPrefixes":[...],"hiveEngineSymbols":[...]}`. `appNames` and `customJsonPrefixes` use the same prefix matching as `hive-dapps.json` (`appName.startsWith(app.toLowerCase())` and `id.startsWith(prefix)`). Hive Engine symbols match exactly. Pass `--ignore <file>` to load a different list. The dry-run report prints a one-line `Ignored ops` count for operations that matched the list.

New stubs are appended at the end of the file, sorted among themselves, so existing entries keep their order and first-match-wins behavior. Existing entries are never removed or rewritten. Custom JSON stubs use the full observed id unless several uncovered ids share a distinctive first segment, in which case the stub uses `<segment><separator>` (for example `hivepredict_`). The generic `ssc-mainnet` id is not given its own entry. Hardcoded site labels (`notify`, `follow`, `reblog`, `community`, `rc`) are treated as already covered.

New stubs merge when identifiers are equal after lowercasing, stripping a trailing version suffix (`[_-.]?v\d+$`), and removing separators (`hivegrove` + `hive_grove_v1`), or when one identifier plus `_`, `-`, `.`, or `/` is a prefix of the other (`hivegrove` + `hivegrove_action`). Character prefixes such as `STAR`/`STARBITS` and `LEN`/`LENS` stay separate.

Uncovered custom JSON ids that share the same first segment (text before the first `_`, `-`, `.`, or `/`) are grouped into one entry when the segment is not a generic token such as `hive`, `ssc`, `sm`, `app`, `test`, `game`, `nft`, `token`, `bot`, or `dapp`, and either the segment is at least 5 characters and at least two ids share it, or the segment is 3–4 characters and at least three distinct uncovered ids share it (for example `smw_action`, `smw_reveal`, and `smw_state` share `smw_`). Two ids that share a 3–4 character segment stay separate. The shared prefix is proposed only when every grouped id uses the same separator and the prefix would not overlap an existing map prefix, a covered custom JSON id, or another proposed app. Otherwise the entry still merges, but each full id is kept as its own prefix.

A custom JSON id with a leading `hive_` / `hive-` / `hive.` prefix can also merge with an app name when the remainder is at least 6 characters and, after normalization, one value is a prefix of the other (`hive_scrobble_ai` with `scrobble.life`). Short remainders such as `hive_elite` do not merge with unrelated `elite*` names.

Merged entries keep every matched app name, prefix or id, and Hive Engine symbol in the report with counts. When a shared custom JSON prefix is proposed, the report also lists the original matched ids. The key and label prefer a shared segment, otherwise the shortest clean identifier (no version suffix or separators), then an app name, then the highest count. If a generated key is a canonical array index such as `123`, it is prefixed with `dapp-` so object key order stays insertion order.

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
