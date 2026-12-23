# County handlers

- Assign one subagent per county and reuse its findings. Prefer official APIs. Use NETR Online, Oracle and legacy scripts as leads. Flag blockers and large CSVs early.
- Supported county layouts (both keep identifiers as strings):
  - **Legacy layout (preserved)**: `states/<ST>/<County_Name>/<group>/<hostname>/{prepare,transform}/handler.js`.
  - **Opt-in Manifest v1 layout** (see [docs/manifest-v1-contract.md](docs/manifest-v1-contract.md)): `states/<ST>/<County_Name>/manifest.yaml` with `sources/<source_id>/prepare/handler.js`, `transforms/<transform_id>/handler.js`, and optional `assemblers/<assembler_id>/handler.js`. Legacy group folders may coexist during migration.

## Acquisition order

Use this order for every new source and when revisiting an existing handler. Check listing, pagination, record retrieval and file downloads separately. Manifest modes (`direct`, `list`, `bulk`) describe record selection. All three should use HTTP whenever possible.

1. **Direct HTTP first.** Look for official exports, APIs, GIS queries and public forms. Inspect the site's links, scripts and requests for the underlying GET or POST, including required headers, form fields, session cookies and pagination. Test each viable route without a browser. Verify the expected records or file contents, completeness and evidence. A successful status alone can hide an error page. Prefer a working HTTP route even if a browser helped discover it.
2. **Lightpanda next.** If the operation still needs a browser, such as for DOM interaction or page JavaScript, try Lightpanda first. Check the actual operation through to usable output. Document why HTTP alone was insufficient.
3. **Camoucat last.** If Lightpanda fails for any reason, including unavailability, incompatibility, a timeout or incomplete output, try Camoucat. Record what failed at each earlier step and what worked in the county PR. If neither works, report the blocker.

This order guides discovery. Configure the verified transport using [supported browser settings](docs/manifest-v1-contract.md#optional-sourcessource_idbrowser). Keep the source fixed at runtime. Diagnose network failures separately from browser requirements. For geoblocks use only the approved Mac Studio proxy when available. Respect access restrictions, ask for CAPTCHA help and get approval before accepting terms or enabling temporary debugging. Restore settings afterward.

## Evidence rules

- County, Tax and Sales_History use direct parcel fetch only (no list), or `bulk` where an official county bulk export is split offline. Mortgage and Property_Improvement (permits) list by dates only. Pass each JSONL row byte-for-byte to fetch. Keep operator consent separate from data selection. Never add fallback or alternate sources.
- Keep prepare handlers independent. Never look up another source, seed answers or enrich inputs during prepare.
- Under Manifest v1:
  - **Shared prepared archives**: multiple transforms may consume the same single-source dataset archive unchanged (passthrough, no extra fetch).
  - **Explicit offline county assembly**: complementary sources (or a single bulk file that needs splitting) may be combined only by an explicit offline `assemblers/<assembler_id>/handler.js` declared on a dataset. Multiple sources require an assembler. No network access, no implicit matching of independent CSVs, no fabricated data; preserve identifier strings and capture provenance.
  - **One archive per transform, many transforms per publication**: every transform runs offline from one prepared archive alone (never multi-archive transforms) and feeds exactly one canonical publication group. Many independent transforms may feed the same canonical publication group.
- For legacy handlers, transform offline from that handler's own prepare ZIP alone.
- Mortgage requires the original recorded mortgage or deed of trust. OCR only pages 1–4, including cover sheets. Stop at the last available page for shorter instruments. Extract the actual principal into `loan_amount` and all supported terms. Never substitute indexes, notices, summaries, tax estimates, credit limits or balances. Flag missing or conflicting amounts. Without the instrument, fail clearly.
- Every fact and relationship needs evidence. Use only the record's property address. Never substitute a mailing address, jurisdiction or placeholder. Omit unsupported fields and links or fail if required.

## Verification and PRs

1. **County PRs**: Test five distinct properties per county, starting with recorded mortgages where possible. Test all available groups for the same property and unit. Select known test records outside the handlers. Never pass expected values to them. Run Elephant CLI prepare → (offline assemble when declared) → offline transform with embedded captures → validate ZIP → hash → validate CAR → authorized IPFS upload. Exclude secrets and restricted data.
2. Verify unchanged list inputs. Test normal, missing and conflicting evidence on every source. Reconcile every field, table row and in-scope PDF page with output. Map supported histories, units and relationships. Explain omissions and counts. When using `manifest.yaml`, also run `uv run scripts/validate-states-manifests.py`.
3. Compare linked address CIDs after hashing. For each property, count a match if at least two groups have verified addresses and every available CID agrees, including every loan. Any difference is a mismatch. Ignore missing groups and exclude properties with fewer than two groups. Show full CIDs, differing fields and replays. Report source failures separately.
4. Notify the user when all five sources are confirmed. Open one county-configuration PR per county using the [template](.github/pull_request_template.md), containing only that county's configuration under `states/<ST>/<County_Name>/` (`manifest.yaml`, declared `sources/`, `transforms/`, and optional `assemblers/` handlers, legacy handlers, and valid handler sidecars such as `params.json`). No tests, READMEs or sample data inside `states/`. Rerun affected pipelines and refresh proofs after fixes.
5. **Infrastructure-only PRs** (schemas, docs, validation scripts, tests, CI workflows, templates with **no changes under `states/`** — excluding any county `manifest.yaml`, handler, or other county config edits): use the Infrastructure-only section of the [template](.github/pull_request_template.md) and report actual offline validation commands and results (`scripts/verify-manifest-v1.py`, `scripts/validate-states-manifests.py`, `tests/`).
6. **Offline-only verification disclosure**: Production county PRs retain all live acquisition, five-property, address-CID, and authorized IPFS upload evidence requirements above. Whenever a change is verified offline only (such as an infrastructure-only PR or an explicitly scoped offline check without live acquisition or uploads), state clearly that only offline verification was performed, list the exact offline commands and results, and never fabricate live acquisition results, county counts, CIDs, or IPFS proofs.
