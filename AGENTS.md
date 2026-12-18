# County handlers

- Assign one subagent per county and reuse its findings. Prefer official APIs. Use NETR Online, Oracle and legacy scripts as leads. Flag blockers and large CSVs early.
- For geoblocks use the approved Mac Studio proxy. Use the user's real Helium window for browser checks. Ask for CAPTCHA help and approval before accepting terms or enabling temporary debugging. Restore settings afterward.
- Follow `states/<ST>/<County_Name>/<group>/<hostname>/{prepare,transform}/handler.js`. Keep identifiers as strings.

## Evidence rules

- County, Tax and Sales_History use direct parcel fetch only. No list. Mortgage and Property_Improvement (permits) list by dates only. Pass each JSONL row byte-for-byte to fetch. Keep operator consent separate from data selection.
- Keep handlers independent. Never look up another source, seed answers, join parcels or enrich inputs. Transform offline from that handler's own prepare ZIP alone.
- Mortgage requires the original recorded mortgage or deed of trust. OCR only pages 1–4, including cover sheets. Stop at the last available page for shorter instruments. Extract the actual principal into `loan_amount` and all supported terms. Never substitute indexes, notices, summaries, tax estimates, credit limits or balances. Flag missing or conflicting amounts. Without the instrument, fail clearly.
- Every fact and relationship needs evidence. Use only the record's property address. Never substitute a mailing address, jurisdiction or placeholder. Omit unsupported fields and links or fail if required.

## Verification and PRs

1. Test five distinct properties per county, starting with recorded mortgages where possible. Use the same property and unit across all five groups. Select known test records outside the handlers. Never pass expected values to them. Run Elephant CLI prepare → offline transform with embedded captures → validate ZIP → hash → validate CAR → authorized IPFS upload. Exclude secrets and restricted data.
2. Verify unchanged list inputs. Test normal, missing and conflicting evidence on every source and fallback. Reconcile every field, table row and in-scope PDF page with output. Map supported histories, units and relationships. Explain omissions and counts.
3. After hashing, compare the linked address CIDs for County, Tax, Sales History, Permit and every Mortgage on each property. Pass only if all five groups link to one identical CID. Show full CIDs and differing fields, including ZIP+4. Report partial matches, unavailable groups, unrelated samples and replays separately. Keep all failures and conflicting loans in the results.
4. Notify the user when all five sources are confirmed. Open one handlers-only PR per county using the [template](.github/pull_request_template.md). No tests, READMEs or sample data. Rerun affected pipelines and refresh proofs after fixes.
