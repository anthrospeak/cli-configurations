<!--
Contribution type (select one and remove the unused section below):
- [ ] County configuration PR (county `manifest.yaml`, declared `sources/`/`transforms/`/`assemblers/` handlers, legacy handlers, and valid sidecars under `states/<ST>/<County_Name>/`): complete County + Verification + Same-property address CID check (remove Infrastructure-only section). Production county PRs require live acquisition, five-property, address-CID, and authorized IPFS upload proofs; if only offline checks were run (e.g., draft or scoped offline check), state that explicitly and never fabricate live or IPFS results.
- [ ] Infrastructure-only PR (schemas, validators, CI, docs, templates — no changes under `states/`, excluding any county manifest, handler, or county config edits): complete Infrastructure-only change only (remove County sections; state that only offline verification was run and never fabricate live acquisition or IPFS proofs).
-->

## {County}, {State}

{Change, layout (legacy or opt-in `manifest.yaml`, any shared prepared archives, offline `assemblers/<id>`, or multi-transform publications), source URLs, coverage limits and blockers}

## Verification

Elephant CLI {version} · {fresh}/{attempted} · {replayed} replays · {uploads} verified IPFS uploads

| Group | Parcel key or dates and unchanged row IDs | Records mapped / available | Exclusions and failures |
| --- | --- | --- | --- |
| County | | | |
| Tax | | | |
| Sales History | | | |
| Property Improvement (permit) | | | |
| Mortgage | | | |

{How were list inputs checked byte for byte? Which original instruments, OCR pages (1–4 only) and principal clauses support the loan amounts? If using `manifest.yaml`, report `scripts/validate-states-manifests.py` result and any offline assembly provenance checks. Report missing evidence, conflict tests and field reconciliation.}

## Same-property address CID check

{Test five distinct properties. Compare only available groups after hashing. Count a match when at least two groups have verified addresses and all linked CIDs agree, including every loan. Exclude properties with fewer than two groups. Mark missing groups with a dash. Show full CIDs, differing fields, replays and verified IPFS links.}

| Same street and unit | County | Tax | Sales | Permit | Mortgage | Shared CID or discrepancy |
| --- | --- | --- | --- | --- | --- | --- |
| {address} | {link} | {link} | {link} | {link} | {link} | {CID or outcome} |

---

## Infrastructure-only change (remove for county PRs)

- **Scope**: {What changed; confirm no files under `states/` (county manifests, handlers, or other county config) were modified}
- **Verification mode**: Offline verification only (no live acquisition, county mining, or IPFS uploads were run)
- **Validation commands and results**:
  - `{command}` → `{result}`
- **Limitations / follow-ups**: {Any known limitations or next slices}
