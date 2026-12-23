# County configurations

County data acquisition (`prepare`), offline assembly (`assemble`), and `transform` configurations for Elephant CLI under `states/<ST>/<County_Name>/`.

## Supported county layouts

### 1. Legacy layout (preserved)

```text
states/<ST>/<County_Name>/<Group_Folder>/<hostname>/{prepare,transform}/handler.js
```

Existing legacy counties and CLI selectors (`--data-group` + `--source <hostname>`) remain valid and untouched.

### 2. Opt-in Manifest v1 layout

A county opts into Manifest v1 by adding `states/<ST>/<County_Name>/manifest.yaml` (full specification in [docs/manifest-v1-contract.md](docs/manifest-v1-contract.md), JSON Schema in [schemas/manifest.v1.schema.json](schemas/manifest.v1.schema.json)):

```text
states/<ST>/<County_Name>/
  manifest.yaml
  sources/<source_id>/prepare/handler.js
  transforms/<transform_id>/handler.js
  assemblers/<assembler_id>/handler.js   # optional; required for multi-source datasets
```

Key contract rules:

- **Shared prepared archives**: Single-source datasets without `assemble` pass the prepared ZIP through unchanged to all consuming transforms (no duplicate fetches).
- **Explicit offline assembly**: Datasets combining two or more complementary sources must declare `assemble: <assembler_id>` pointing to an offline `assemblers/<assembler_id>/handler.js` (also optional for splitting a single `bulk` file). No network calls, no implicit matching of independent CSVs, no fabricated data; preserve identifier strings and capture provenance.
- **One archive per transform, many transforms per publication**: Each transform reads one prepared dataset archive offline and feeds exactly one canonical publication group (honoring spaces such as `Sales History` and `Property Improvement`). Multiple independent transforms may feed the same canonical publication group.
- **No fallbacks or alternates**: Every declared source and dataset must be reachable from a publication; no fallback/alternate sources are allowed.
- **Optional packed record identities**: A manifest may declare top-level `publication_identities` mapping exact declared publication group labels (for example, `County`, `Sales History`) to ordered non-empty lists of distinct, case-sensitive ASCII entity field names (`[A-Za-z0-9_]{1,128}`) for incremental CAR building. Existing legacy counties and Manifest v1 counties without `publication_identities` remain valid and untouched; see [docs/manifest-v1-contract.md](docs/manifest-v1-contract.md) for packed identity semantics and safe rollout ordering.
- For overlapping producers, [`publication_priority`](docs/manifest-v1-contract.md#optional-publication_priority) ranks complete records by the hosts in their linked or embedded HTTP requests. The [example](examples/manifest-v1/valid/publication-priority.yaml) prefers assessor details over a bulk roll. Enable it only when the publishing CLI can apply the rule to both inputs and the previous CAR.
- **Legacy coexistence**: Legacy data group folders (`County`, `Tax`, `Sales_History`, `Property_Improvement`, `Mortgage`) may coexist alongside `manifest.yaml` during migration.

## Author and PR guidelines

- **County PRs**: Follow [AGENTS.md](AGENTS.md) for evidence, OCR (pages 1–4 for mortgages), verification across five properties, same-property address CID checks, and authorized IPFS uploads. County PRs contain only that county's configuration under `states/<ST>/<County_Name>/` (`manifest.yaml`, declared `sources/`/`transforms/`/`assemblers/` handlers, legacy handlers, and valid sidecars such as `params.json`), with no tests, READMEs, or sample data under `states/`.
- **Infrastructure-only PRs** (schemas, docs, validators, tests, CI workflows, templates with **no changes under `states/`** — excluding any county manifest, handler, or county config edits): Use the Infrastructure-only section of [`.github/pull_request_template.md`](.github/pull_request_template.md), run the offline validation suite below, and state clearly that only offline verification was performed (never fabricate live acquisition results or IPFS evidence).

## Local validation

All repository checks run offline without credentials and never execute untrusted `handler.js` code.

With [`uv`](https://docs.astral.sh/uv/):

```bash
uv run scripts/verify-manifest-v1.py
uv run scripts/validate-states-manifests.py
uv run tests/test_validate_states_manifests.py -v
uv run tests/test_publication_identities.py -v
```

Or with Python + `pip`:

```bash
python3 -m pip install -r scripts/requirements-manifest-v1.txt
python3 scripts/verify-manifest-v1.py
python3 scripts/validate-states-manifests.py
python3 -m unittest discover -s tests -v
```
