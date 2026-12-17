## County configurations

Every script elephant-cli runs for a county, one folder per state, county, data group and source. The CLI
bundles a commit of this repository, and each step names the script it runs with four flags that match the
folder path:

```text
states/<STATE>/<County>/<Data_group>/<source host>/
  prepare/handler.js       list and fetch: find the source's records and save one record's files
  prepare/params.json      optional default parameters for prepare (the caller's --params override them)
  transform/handler.js     turn one prepared record into the data group's lexicon records
```

```bash
elephant-cli prepare list  --state TX --county Bexar --data-group Property_Improvement --source aca-prod.accela.com \
  --from 2026-12-14 --to 2026-12-14 --output-jsonl rows.jsonl
sed -n 1p rows.jsonl > row.json
elephant-cli prepare fetch --state TX --county Bexar --data-group Property_Improvement --source aca-prod.accela.com \
  --input row.json --output-zip prepared.zip
elephant-cli transform     --state TX --county Bexar --data-group Property_Improvement --source aca-prod.accela.com \
  --input-zip prepared.zip --embed-captures --output-zip group.zip
elephant-cli validate group.zip
elephant-cli hash group.zip --output-car group.car
```

## Contents

- [Rules](#rules)
- [What is here](#what-is-here)
- [Add a source](#add-a-source)

## Rules

- `<STATE>` is the two-letter code. `<County>` and `<Data_group>` use `_` for spaces (`San_Diego`,
  `Property_Improvement`); the CLI accepts either spelling. The data group is the lexicon's.
- `<source host>` is the host the scripts read from (`publicaccess.hillsclerk.com`).
- Each folder holds its own complete scripts, even when several counties run the same code (the Mortgage
  transform, the Texas PublicSearch and Logan recorders): change one, change every copy.
- No step needs a Seed: `transform` reads only what `prepare` saved.
- `params.json` never holds an operator approval such as `disclaimerApproved`: the caller passes it after
  approving the site's terms.
- An empty `handler.js` is a placeholder and is not bundled.
- The repository is public, and the CLI publishes what it bundles: never commit a secret.

`node check.mjs` checks all of this.

## What is here

| Data group | Counties | Source |
| --- | --- | --- |
| Mortgage | Hillsborough, Duval, Lake, Osceola, Pasco, Polk, Pinellas (FL); Cobb (GA); Maricopa, Pinal, Pima (AZ); San Diego, Sacramento, San Bernardino (CA); Wake, Vance, Sampson, Lee, Hoke, Chatham (NC); Dallas, Tarrant, Bexar, Denton, Collin (TX) | each county's recorder |
| Property_Improvement | Bexar (TX) | `aca-prod.accela.com`: San Antonio's BuildSA permits |
| County | Wake (NC) | `maps.wakegov.com`: Wake's parcel service |
| County | Duval (TX) | `services9.arcgis.com`: placeholder |

Some recorders need a browser (`--cdp-url`) or an operator's approval of the site's disclaimer
(`--params '{"disclaimerApproved": true}'`); their scripts say so when run.

## Add a source

1. Make `states/<STATE>/<County>/<Data_group>/<source host>/` with `prepare/handler.js` and
   `transform/handler.js` (see the README of elephant-cli for the `list`, `fetch` and `handler` contracts).
2. Run `node check.mjs`, then each step above on a real record, and `validate` the result.
3. Merge, then bundle the commit in elephant-cli (`scripts/vendor-county-scripts.py <commit>`) and release it.
