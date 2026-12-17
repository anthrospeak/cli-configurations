# County handlers

- Assign one subagent per county. Reuse its findings for checks. Split research by source when useful.
- Prefer official APIs. Treat NETR Online, Oracle and legacy scripts as leads. Flag blockers and large CSVs early.
- Keep parcel IDs as strings to preserve leading zeros.
- For geoblocks, use the approved Mac Studio proxy. For browser tests, use the user's real Helium window. Ask for CAPTCHA help and approval before accepting terms or enabling temporary debugging. Restore settings afterward.
- Follow `states/<ST>/<County_Name>/<group>/<hostname>/{prepare,transform}/handler.js`. For `County`, `Tax` and `Sales_History`, export only `fetch` from prepare. Omit `list`.

## One PR per county

Once all five sources are confirmed, notify the user and open a handlers-only PR using the [PR template](.github/pull_request_template.md). Exclude tests, READMEs and sample data.

1. Start from mortgages. Match five distinct properties by parcel and address across `County`, `Tax`, `Sales_History`, `Property_Improvement` and `Mortgage`.
2. Run all 25 through `elephant-cli` — prepare fetch → transform --embed-captures → validate ZIP → hash → validate CAR → upload to IPFS. Exclude credentials and restricted data.
3. Require one identical post-hash address CID across all groups and loans per property. Show each parcel, its five verified IPFS links and shared address CID in the PR description. Disclose gaps and mismatches.

## Final coverage check

Compare all 25 outputs with every source field, table row and relevant PDF page. Verify values, units and relationships. Map every supported fact, including full histories. Embedded captures alone do not count. Reconcile counts and explain exclusions in the PR. Fix omissions, rerun affected pipelines and refresh IPFS links and CID proofs before marking ready.
