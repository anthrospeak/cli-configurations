## What it does

{Adds or fixes} prepare and transform handlers for **{county} County, {state}**.

| Data group | Source URL | Records covered |
| --- | --- | --- |
| County | {URL} | {coverage} |
| Tax | {URL} | {coverage} |
| Sales History | {URL} | {coverage} |
| Property Improvement | {URL} | {coverage} |
| Mortgage | {URL} | {coverage} |

## Tested

Elephant CLI `{version}` · **{passed}/25** successful uploads

`prepare list (if supported) → prepare fetch → transform --offline --embed-captures → validate ZIP → hash → validate CAR → upload to IPFS`

**Inputs** — {List date range, row identifiers and how you verified unchanged fetch inputs. For direct lookups give the source key.}

**Evidence** — {Which captures in each group independently establish the record, parcel and property address? What happened when evidence was missing or conflicted?}

**Mortgage match** — {How did you verify each mortgage belongs to the same parcel and address as the other four groups?}

## Matched properties

**Address CID proof** — {matched}/5 properties have one identical address CID across all five hashed groups and every loan.

<!-- Link each group to its verified IPFS output. Use the full address entity CID in the last column. Mark missing results as pending or failed. -->
| Parcel ID | County | Tax | Sales History | Property Improvement | Mortgage | Shared address CID |
| --- | --- | --- | --- | --- | --- | --- |
| `{ID 1}` | [County](IPFS_COUNTY_1) | [Tax](IPFS_TAX_1) | [Sales](IPFS_SALES_1) | [Improvement](IPFS_IMPROVEMENT_1) | [Mortgage](IPFS_MORTGAGE_1) | `{CID 1}` |
| `{ID 2}` | [County](IPFS_COUNTY_2) | [Tax](IPFS_TAX_2) | [Sales](IPFS_SALES_2) | [Improvement](IPFS_IMPROVEMENT_2) | [Mortgage](IPFS_MORTGAGE_2) | `{CID 2}` |
| `{ID 3}` | [County](IPFS_COUNTY_3) | [Tax](IPFS_TAX_3) | [Sales](IPFS_SALES_3) | [Improvement](IPFS_IMPROVEMENT_3) | [Mortgage](IPFS_MORTGAGE_3) | `{CID 3}` |
| `{ID 4}` | [County](IPFS_COUNTY_4) | [Tax](IPFS_TAX_4) | [Sales](IPFS_SALES_4) | [Improvement](IPFS_IMPROVEMENT_4) | [Mortgage](IPFS_MORTGAGE_4) | `{CID 4}` |
| `{ID 5}` | [County](IPFS_COUNTY_5) | [Tax](IPFS_TAX_5) | [Sales](IPFS_SALES_5) | [Improvement](IPFS_IMPROVEMENT_5) | [Mortgage](IPFS_MORTGAGE_5) | `{CID 5}` |

Exclude jurisdiction-only or unsupported addresses. To verify a row, compare the `to` value of each address relationship with the shared CID. Check `property_has_address` for County, Tax and Sales History, `property_improvement_has_address` for improvements and every `loan_has_address` for mortgages.

## Field coverage

<!-- Compare all five samples with the source records, including tables and PDFs. Count distinct records on the same basis in both columns. Explain exclusions, duplicates, unsupported fields and any unreviewed material. -->
| Group | Source records | Mapped records | Fields or rows excluded and why |
| --- | ---: | ---: | --- |
| County | {count} | {count} | {details} |
| Tax | {count} | {count} | {details} |
| Sales History | {count} | {count} | {details} |
| Property Improvement | {count} | {count} | {details} |
| Mortgage | {count} | {count} | {details} |

## Please note

{Disclose source limitations, access requirements, failed checks and parcel or address discrepancies.}
