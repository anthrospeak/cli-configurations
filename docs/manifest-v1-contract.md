# County Manifest v1 Contract

This document defines the opt-in **Manifest v1** configuration contract for `elephant-xyz/cli-configurations`:

1. County directory layout and legacy coexistence
2. Machine-readable manifest schema ([`schemas/manifest.v1.schema.json`](../schemas/manifest.v1.schema.json)) and semantic rules
3. Handler contracts (`prepare`, `assemble`, `transform`)
4. Record identity, provenance, and revision-pinning guarantees

Real county migrations (1.2), county assembler implementations (1.3), and contribution-policy / repository-wide CI enforcement (1.4) build on this contract in subsequent slices.

---

## 1. Opt-In Adoption and Legacy Preservation

- Manifest v1 is **opt-in per county**. A county enables it by adding `states/<ST>/<County_Name>/manifest.yaml`.
- Existing legacy workflows at `states/<ST>/<County_Name>/<Group_Folder>/<hostname>/{prepare,transform}/handler.js` remain valid and untouched.
- Legacy CLI selectors (`--state <ST> --county <County> --data-group <Group> --source <hostname>`) continue to resolve legacy paths across `prepare list`, `prepare fetch`, and `transform`.
- Manifest v1 selectors (`prepare --plan --state <ST> --county <County> --data-group <Group> ...`, `prepare list/fetch --state <ST> --county <County> --source <source_id>`, and `transform --state <ST> --county <County> --transform <transform_id>`) resolve against `manifest.yaml` and the layout defined below.

---

## 2. County Directory Layout

Every county root lives at:

```text
states/<ST>/<County_Name>/
  manifest.yaml
  sources/
    <source_id>/
      prepare/
        handler.js
  transforms/
    <transform_id>/
      handler.js
  assemblers/                     # optional; present only when referenced by dataset.assemble
    <assembler_id>/
      handler.js
```

### Path and Safety Rules

- **Directory-supplied identity**: `<ST>` (2-letter uppercase ASCII state/territory code matching `^[A-Z]{2}$`) and `<County_Name>` (matching `^[A-Za-z][A-Za-z0-9_-]*$`, spaces encoded as `_`) supply the county's state and county identity. `manifest.yaml` MUST NOT duplicate `state` or `county`.
- **Deterministic handler paths**: `manifest.yaml` declares logical IDs only, never arbitrary file paths:
  - `sources.<source_id>` -> `sources/<source_id>/prepare/handler.js`
  - `transforms.<transform_id>` -> `transforms/<transform_id>/handler.js`
  - `datasets.<dataset_id>.assemble` (`<assembler_id>`) -> `assemblers/<assembler_id>/handler.js`
- **No path traversal**: All logical IDs match `^[a-z][a-z0-9_-]{0,63}$` and forbid line breaks (`[\r\n]`), structurally preventing `.`, `..`, `/`, `\`, spaces, uppercase case collisions, line breaks, and NUL bytes. `states/`, `states/<ST>/`, and `states/<ST>/<County_Name>/` MUST NOT symlink or redirect outside their canonical repository location, and `manifest.yaml` plus every resolved handler path MUST stay strictly inside `states/<ST>/<County_Name>/` before reading. Use regular files for the manifest and handlers. The CLI skips symlinks when it loads a checkout or an archive.
- **No empty placeholder handlers**: Every declared `handler.js` file MUST exist and contain non-whitespace JavaScript implementing its required export(s).

---

## 3. Manifest v1 Schema and Semantic Rules

Machine-readable JSON Schema (Draft 2020-12): [`schemas/manifest.v1.schema.json`](../schemas/manifest.v1.schema.json).

All regular expressions in the schema are compatible with ECMA-262, Python `re`, and Rust `regex` / RE2 (no lookarounds, backreferences, or engine-specific escapes). Because Python's `re` allows `$` to match before a trailing `\n`, `logicalId`, `hostname`, and `publicationGroup` also enforce a portable JSON Schema `not: { pattern: "[\\r\\n]" }` guard.

### Minimal Valid Example

```yaml
version: 1
sources:
  assessor: {mode: direct, host: assessor.example.org}
datasets:
  parcels: {sources: [assessor]}
transforms:
  property: {dataset: parcels}
  taxes: {dataset: parcels}
publications:
  County: [property]
  Tax: [taxes]
```

### Graph Cardinality

Manifest v1 forms a strict four-layer directed acyclic graph:

```text
sources (1..N) ──[1..* : 1..*]──▶ datasets (1..N) ──[1 : 1..*]──▶ transforms (1..N) ──[1..* : 1]──▶ publications (1..N)
```

- **Sources -> Datasets**: Many-to-many. A source may feed one or more datasets; a dataset consumes one or more unique sources. A dataset with two or more sources MUST declare `assemble`.
- **Datasets -> Transforms**: One-to-many. A dataset may feed one or more transforms (shared-input fan-out, e.g., AZ/Pinal `County`, `Tax`, and `Sales History` sharing one assessor page `'parcel-detail'`). Each transform consumes **exactly one** dataset (no multi-archive transform).
- **Transforms -> Publications**: Many-to-one. Many transforms may feed one canonical county and data group publication (independent-feed fan-in, e.g., CA/Sacramento `services1` and `services5` feeding `Property Improvement`). Each transform feeds **exactly one** publication.
- **No fallbacks or alternates**: Alternate or fallback sources are forbidden. Every declared source and dataset MUST be reachable from at least one publication.
- **CLI `--plan` alignment**: A pruned dependency graph returned by `elephant-cli prepare --plan --json` (`version: 1`, `sources`, `datasets`, `transforms`, `publications` as maps) uses this exact same manifest shape and satisfies all schema and semantic rules below.

### Publication Data Group Names

- Keys of `publications` MUST be canonical CLI / Lexicon data group labels using single spaces between words (for example: `County`, `Tax`, `Sales History`, `Property Improvement`, `Mortgage`).
- Legacy folder spellings with underscores (`Sales_History`, `Property_Improvement`) are rejected as manifest publication keys.
- `Seed` is reserved for CLI seed mode and is not a county publication group.
- CLI flags (`--data-group`) may match case-insensitively or across space/underscore spelling, so no two publication keys in a manifest may collide under canonical normalization (`lowercase`, spaces and underscores folded).

### Validation Rules Reference

| Rule ID | Layer | Requirement |
| --- | --- | --- |
| `YAML_SYNTAX` | Parse | Valid UTF-8 single-document YAML 1.2 mapping without duplicate keys, anchors, aliases or explicit tags. Quote strings that spell true, false or null in any case. |
| `SCHEMA_VERSION` | Schema | Top-level `version` is required and MUST be decimal integer `1` (not `"1"`, `2`, or boolean). |
| `SCHEMA_REQUIRED_SECTIONS` | Schema | Top-level `sources`, `datasets`, `transforms`, and `publications` are all required non-empty objects. |
| `SCHEMA_NO_EXTRA_FIELDS` | Schema | Unknown fields are forbidden on root, source, dataset, and transform objects (e.g., no `state`, `county`, `fallback`, `alternates`). |
| `SCHEMA_LOGICAL_ID` | Schema | Every `source_id`, `dataset_id`, `transform_id`, and `assemble` ID MUST match `^[a-z][a-z0-9_-]{0,63}$` with no line breaks (`[\r\n]`). |
| `SCHEMA_SOURCE_MODE` | Schema | `sources.<id>.mode` is required and MUST be one of `direct`, `list`, or `bulk`. |
| `SCHEMA_SOURCE_HOST` | Schema | `sources.<id>.host` is required and MUST be a lowercase ASCII FQDN hostname (`4..253` chars, at least two DNS labels, no scheme/port/path/underscores/line breaks; never a logical ID). |
| `SCHEMA_MULTI_SOURCE_ASSEMBLER` | Schema | Any dataset with 2 or more entries in `sources` MUST declare `assemble`. |
| `SCHEMA_UNIQUE_LISTS` | Schema | `datasets.<id>.sources` and `publications.<group>` MUST be non-empty arrays with unique logical IDs. |
| `SCHEMA_PUBLICATION_GROUP` | Schema | Every key in `publications` MUST match `^[A-Za-z][A-Za-z0-9]*( [A-Za-z0-9]+)*$` (`1..64` chars), contain no line breaks (`[\r\n]`), and not equal reserved `Seed` (case-insensitive). |
| `SEMANTIC_UNKNOWN_SOURCE` | Semantic | Every `source_id` in `datasets.<id>.sources` MUST exist in `sources`. |
| `SEMANTIC_UNKNOWN_DATASET` | Semantic | Every `dataset_id` in `transforms.<id>.dataset` MUST exist in `datasets`. |
| `SEMANTIC_UNKNOWN_TRANSFORM` | Semantic | Every `transform_id` in `publications.<group>` MUST exist in `transforms`. |
| `SEMANTIC_TRANSFORM_PUBLICATION_EXACT_ONCE` | Semantic | Every declared `transform_id` MUST appear in **exactly one** publication (0 or >1 is invalid). |
| `SEMANTIC_PUBLICATION_GROUP_COLLISION` | Semantic | No two `publications` keys may normalize to the same canonical group name (case-insensitive, space/underscore-folded). |
| `SEMANTIC_UNREFERENCED_SOURCE` | Semantic | Every declared `source_id` MUST be referenced by at least one dataset. |
| `SEMANTIC_UNREFERENCED_DATASET` | Semantic | Every declared `dataset_id` MUST be referenced by at least one transform. |
| `LAYOUT_PATH_SAFETY` | Layout | County path is `states/<ST>/<County_Name>/` with valid `<ST>` / `<County_Name>` segments, no symlinked `states/`/`<ST>`/`<County_Name>` directories, and strict containment of `manifest.yaml` and every handler inside the county directory before reading. |
| `LAYOUT_HANDLER_FILES` | Layout | Every declared source, transform, and referenced assembler MUST have a non-empty `handler.js` at its deterministic path. |

---

## 4. Handler Contracts

### 4.1 Prepare Handlers (`sources/<source_id>/prepare/handler.js`)

A prepare handler acquires raw source evidence for one declared source and saves named captures into a prepared ZIP archive (`captures.json` + capture files + request metadata).

- **Required exports by `mode`** (named exports or `default` export object):
  - `mode: direct`: exports `fetch({ input, params, tools })`, where `tools` provides `{ http, capture, logger, cheerio, page? }`. Does not list; receives one direct input record (JSON object or request ZIP, e.g., parcel identifier).
  - `mode: list`: exports `list({ from, to, params, tools })` and `fetch({ input, params, tools })`.
    - `list` queries an inclusive calendar date window (`from`, `to` in `YYYY-MM-DD`, with `tools` providing `{ http, logger, cheerio, page? }`) and returns either an array of row objects or `{ rows, portal_total?, listed_count?, truncated?, gaps? }` (the CLI also accepts `portalTotal` / `listedCount`).
    - Each element of `rows` is a JSON object (with an optional string `request_identifier`) passed **byte-for-byte** to `fetch`.
  - `mode: bulk`: exports `fetch({ input, params, tools })` to acquire a bulk source artifact/archive as named capture(s). A single bulk file may be split into per-record archives by an offline dataset assembler.
- **Host binding**: `sources.<source_id>.host` declares the source's primary hostname for host consent, local access policies, and per-source pacing. It is a DNS hostname, never a logical ID.
- **Evidence and independence**:
  - Keep operator consent and pacing separate from data selection.
  - Preserve all identifiers as strings (never coerce parcel numbers, document numbers, or numeric IDs into unsafe JavaScript integers).
  - Never query another declared source, enrich across sources, or implement hidden fallback sources.
- **Manifest v1 CLI invocation**:
  - `elephant-cli prepare list --state <ST> --county <County> --source <source_id> --from <YYYY-MM-DD> --to <YYYY-MM-DD> --output-jsonl <path>` (no `--data-group`; optional `--params`, `--cdp-url`/`--bidi-url`, `--target-id`, `--timeout-ms`, `--json`)
  - `elephant-cli prepare fetch --state <ST> --county <County> --source <source_id> --input <json-or-zip> --output-zip <zip>` (no `--data-group`; optional `--params`, `--cdp-url`/`--bidi-url`, `--target-id`, `--timeout-ms`, `--json`)

### 4.2 Offline Assembler Handlers (`assemblers/<assembler_id>/handler.js`)

An assembler handler performs **strictly offline** composition of prepared input archives into complete per-record prepared archives for one dataset.

- **When required**:
  - **Mandatory** when `datasets.<dataset_id>.sources` contains 2 or more sources (e.g., FL/Hillsborough or FL/Duval multi-source composition).
  - **Optional** for single-source datasets (e.g., splitting a single `mode: bulk` archive into per-record archives).
  - **Single-source passthrough**: When a dataset has 1 source and omits `assemble`, no assembler runs; the exact prepared archive produced by that source is reused unchanged by every downstream transform consuming the dataset (no extra fetch, no archive repackaging).
- **Strict rules**:
  - **No network access**: HTTP, HTTPS, browser, and external lookups are forbidden.
  - **No implicit matching of independent CSVs**: Joins across sources MUST use explicit, verified evidence and exact preserved identifier strings from the prepared archives.
  - **No fabricated data**: Missing, unmatched, or conflicting records MUST be omitted or failed cleanly according to county evidence rules—never guessed or synthesized.
  - **No empty placeholder handlers**: Every referenced `assemblers/<assembler_id>/handler.js` must contain a real implementation.
- **Input and output contract** (CLI runtime interface finalized in slice 2.3; county implementations in slice 1.3):
  - Proposed CLI invocation: `elephant-cli prepare assemble --state <ST> --county <County> --dataset <dataset_id> --inputs <json-file> --output <dir> --json`.
  - **Inputs**: One or more prepared input archives tagged with their `source_id` (matching `datasets.<dataset_id>.sources`).
  - **Outputs**:
    1. One complete, self-contained prepared ZIP archive per assembled record (standard prepared archive layout consumable by a single-archive `--input-zip` transform).
    2. A machine-readable output index listing every emitted record with:
       - `record_key`: deterministic, non-empty **string** identifying the record within the dataset
       - `archive`: relative path / reference to the emitted per-record prepared ZIP
       - provenance references identifying the contributing `source_id`(s) and input archive(s).
  - **Capture provenance preservation**: When combining captures from multiple sources—including when two sources save identical capture names (for example, both saving `'detail'` or `'parcel'`)—the assembled archive MUST keep every capture distinct (collision-free capture names and paths) while preserving each capture's source attribution (`source_id`, original capture name, original `source_http_request`, content type, and raw bytes).
  - **Readiness**: Ordered inputs may stream records as soon as all sources for a key are present; unsorted inputs may buffer until all required inputs are available.

### 4.3 Transform Handlers (`transforms/<transform_id>/handler.js`)

A transform handler converts one prepared dataset record archive into Lexicon entities and relationships for its single bound publication group.

- **Required export**: Standard Transform v2 `handler({ input, readCapture, readCaptureBytes, ocr, writeJson, writeRelationship, map, logger })` (named export `export async function handler(...)` or `default` export `{ handler }`, optional `config.timeoutMs`; `readCapture`, `readCaptureBytes`, and `ocr` are also exposed on `input`).
- **Single-archive, offline**: Reads ONLY the single `--input-zip` supplied for its declared `dataset`. No multi-archive transforms and no network fetches (`--offline` enforces no network access).
- **Unambiguous publication binding**: Because each `transform_id` belongs to exactly one key in `publications`, invoking `elephant-cli transform --state <ST> --county <County> --transform <transform_id> --input-zip <zip> --output-zip <out>` (no `--data-group`; optional `--embed-captures`, `--offline`, `--json`) resolves the canonical publication data group label (including spaces, e.g., `Sales History`, `Property Improvement`) unambiguously from `manifest.yaml`.
- **Shared-input fan-out**: Multiple transforms may reference the same `dataset` (e.g., `property`, `taxes`, `sales` all referencing `parcels`), allowing independent execution and retries against the same prepared archive without re-fetching.

---

## 5. Record Identity, Provenance, and Revision Pinning

### 5.1 String Identifier Preservation

- Every identifier—`parcel_id`, `request_identifier`, permit number, instrument/document number, `OBJECTID`, and dataset `record_key`—MUST remain a **string** throughout `list`, `fetch`, `assemble`, and `transform`.
- Leading zeros, hyphens, alphanumeric suffixes, and >53-bit numeric IDs MUST never be lost to numeric coercion.
- Input mappings preserve identifier strings and raw captured evidence.

### 5.2 Layered Identity Separation

To prevent collisions and allow independent retries and safe cleanup across fan-out and fan-in graphs, the contract separates **work identity** from **canonical publication identity**:

| Layer | Identity Tuple | Role and Guarantees |
| --- | --- | --- |
| **Source work** | `(state, county, source_id, source_record_key)` | Identifies one acquisition unit for a source worker. Fetched once and shared across all datasets/transforms consuming that source in the run. |
| **Dataset record** | `(state, county, dataset_id, record_key)` | Identifies one ready single-record archive. For single-source passthrough, `record_key` equals the source's stable key and the archive is the exact source ZIP. For assembled datasets, `record_key` is the deterministic string emitted in the assembler output index. |
| **Transform work** | `(state, county, transform_id, dataset_id, record_key)` | Identifies one offline transform invocation. Enables independent per-transform retries against the existing ready dataset archive. |
| **Canonical publication** | `(state, county, publication_group)` | Identifies one canonical county/FIPS + data-group publisher, independent of how many upstream sources or transforms feed it. |

### 5.3 Fan-In Collision Prevention

When multiple transforms feed one canonical publication group (for example, `permits_services1` and `permits_services5` both feeding `Property Improvement`):

- Different sources can legitimately emit identical local keys (such as numeric `OBJECTID` `"1001"`).
- Same-run intermediate artifacts and output filenames MUST include `transform_id` (or an equivalent transform-scoped namespace) so records from distinct transforms never overwrite or collide with each other.
- Final published record identity, hashing, validation, table export, upload, and Atlas PR ownership remain governed by the canonical Lexicon content and verified property/address evidence.

### 5.4 Revision Pinning

- Every manifest-driven command pins a single immutable `cli-configurations` Git commit SHA (`config_commit`, 40-character lowercase hexadecimal) across planning, listing, fetching, assembly, and transformation—guaranteeing no mixed configuration revision within a run.
- A local development checkout MUST NOT fabricate or claim an immutable commit SHA.

---

## 6. Examples and Focused Verification

- **Valid examples**: [`examples/manifest-v1/valid/`](../examples/manifest-v1/valid/)
  - `minimal-direct.yaml`: Minimal single-source direct passthrough (`County`, `Tax`).
  - `shared-direct-page.yaml`: Shared direct assessor page (`County`, `Tax`, `Sales History`, modeled on AZ/Pinal).
  - `independent-feeds.yaml`: Independent list feeds fanning into one `Property Improvement` publication alongside a shared assessor (modeled on CA/Sacramento).
  - `multi-source-assembly.yaml`: Multi-source dataset requiring an offline `assemble` handler (modeled on FL/Hillsborough / FL/Duval).
  - `bulk-split-assembly.yaml`: Single-source `bulk` dataset using an optional offline splitting assembler.
- **Invalid examples**: [`examples/manifest-v1/invalid/`](../examples/manifest-v1/invalid/) — one focused failure fixture per schema and semantic rule, annotated with `# expected-error: <RULE_ID>`.
- **Focused verification**:

  Minimal verification dependencies (`PyYAML`, `jsonschema`) are declared in [`scripts/requirements-manifest-v1.txt`](../scripts/requirements-manifest-v1.txt) and as PEP 723 inline script metadata in [`scripts/verify-manifest-v1.py`](../scripts/verify-manifest-v1.py).

  Reproducible invocation with `uv`:

  ```bash
  uv run scripts/verify-manifest-v1.py
  ```

  Or with standard Python + `pip` in a virtual environment:

  ```bash
  python3 -m pip install -r scripts/requirements-manifest-v1.txt
  python3 scripts/verify-manifest-v1.py
  ```

  Uses `jsonschema.Draft202012Validator` as the single schema evaluator to validate `schemas/manifest.v1.schema.json` (Draft 2020-12 compliance and ECMA-262 / Rust-`regex`-safe patterns), verify all valid examples and pruned `--plan` subgraphs pass schema and semantic checks, verify every invalid example fails only with its exact expected rule ID, verify `StrictYaml12Loader` does not mutate global `yaml.SafeLoader`, and exercise county layout and containment checks against temporary fixtures without scanning `states/`.
