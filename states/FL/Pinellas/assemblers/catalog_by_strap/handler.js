// Fixed ordered schemas. The exporter labels both year columns YEAR_BUILT.
const schemas = {
  RP_MILLAGE_RATES: 'MILL_CD MILL_NAME TAX_AUTHORITY TAX_AUTH_NAME TAX_AUTH_SEQ TAX_RATE_DSCR TAX_RATE_DISPLAY TAX_RATE_CALC'.split(' '),
  RP_PROPERTY_INFO: 'STRAP PARCEL_NUMBER PARCEL_TYPE PROPERTY_USE SUBDIVISION_ID SUBDIVISION SITE_ADDRESS SITE_CITYZIP OWNER1 OWNER2 MAILING_ADDRESS_1 MAILING_ADDRESS_2 MAILING_ADDRESS_3 MAILING_ADDRESS_4 MAILING_CITY MAILING_STATE MAILING_ZIP LEGAL TOTAL_LIVING_SQFT TOTAL_LIVING_UNITS TOTAL_GROSS_SQFT TOTAL_EFF_SQFT YEAR_BUILT YEAR_BUILT OR_BOOK_PAGE SALES_COMP CENSUS EVAC_ZONE ELEVATION_CERT PLAT_BOOK_PAGE ROLL_YEAR CNTY_JST_VALUE CNTY_ASD_VALUE CNTY_TAXABLE_VALUE SCHL_TAXABLE_VALUE MUNI_TAXABLE_VALUE MILLAGE_RATE TAX_DISTRICT TAX_DIST_DSCR SPECIAL_ASSESSMENT TAX_AMOUNT_NO_EX SEAWALL FRONTAGE VIEWS ACREAGE YR_ANNEXED NBORHOOD_CD STATUS LAND_USE_CD CONTAMINATION_YN SUBSIDENCE_YN DLHL_YN VISIBLE_YN TIF_CD TIF_DSCR FUTURE_L1_USE FUTURE_L2_USE FUTURE_L3_USE FUTURE_L4_USE HX_CAP NON_HX_CAP HX_SAVINGS JUST_BUILDING JUST_EXTRA_FEATURES JUST_LAND USE_CD RANGE_TOWNSHIP CURRENT_TAX_DISTRICT CURRENT_TAX_DIST_DSCR WATERFRONT_YN LATITUDE STR_ZIP STR_UNIT STR_SFX_DIR STR_SFX STR_PFX STR_NUM_SFX STR_NUM STR_NAME LONGITUDE STR_CITY'.split(' '),
  RP_PERMITS: 'STRAP PARCEL_NUMBER PERMIT_NUMBER PERMIT_TYPE PERMIT_DSCR AGENCY_ID AGENCY_NAME ISSUE_DT SIGN_OFF_DT EST_VAL PERMIT_YEAR'.split(' '),
}
const url = 'https://www.pcpao.gov/dal/databasefile/downloadDatabaseFile'
const isKey = key => typeof key === 'string' && /^(?!0+$)\d{6}[A-Z0-9]{12}$/.test(key)
const localId = key => key.replace(/^(..)(..)(..)(.....)(...)(....)$/, '$3-$2-$1-$4-$5-$6')

// All fields are quoted. Reject new dialects and multiline rows, rather than joining shifted cells.
function parse(text, width) {
  if (!text.startsWith('"') || !text.endsWith('"')) throw Error('Expected a quoted catalog row')
  const fields = text.slice(1, -1).split('","')
  if (fields.length !== width) throw Error('Unexpected Pinellas column count')
  return fields.map(s => {
    if (!s.includes('"')) return s.trim()
    if (s.replace(/""/g, '').includes('"')) throw Error('Unescaped quote in catalog row')
    return s.replace(/""/g, '"').trim()
  })
}

export async function assemble({ sources, params, tools, emit }) {
  const caps = sources.catalog?.[0]?.captures
  if (sources.catalog?.length !== 1 || caps?.length !== 3) throw Error('Expected one complete Pinellas catalog')
  const ids = params?.verification_ids
  if (Object.keys(params || {}).some(k => k !== 'verification_ids') ||
      (ids !== undefined && (!Array.isArray(ids) || !ids.length || ids.length > 100 ||
        !ids.every(isKey) || ids.length !== new Set(ids).size))) throw Error('Invalid verification_ids')
  const wanted = ids && new Set(ids)
  const files = {}
  const stats = { emitted: 0, excluded: 0, missingPermitNumber: 0, missingParcel: 0, unverifiedRates: 0 }
  const rates = new Map()
  const store = tools.createSpillStore({ buckets: wanted ? 4 : 256 })
  try {
    for (const [name, columns] of Object.entries(schemas)) {
      const capture = caps.find(c => c.name === name.toLowerCase().replace(/_/g, '-'))
      const member = name + '.csv'
      if (capture?.request?.url !== url || capture.request.method !== 'POST' ||
          capture.request.body !== 'hdn_tbl_name=' + name + '&hdn_ftype=csv' ||
          capture.request.multiValueQueryString) throw Error('Unexpected Pinellas request for ' + name)
      const members = tools.listZipMembers(capture)
      if (members.length !== 1 || members[0].name !== member || !members[0].size)
        throw Error('Unexpected Pinellas ZIP for ' + name)
      files[name] = { from: capture, member }
      let count = 0
      for (const { text, line } of tools.openLines({ capture, member }, { encoding: 'latin1' })) {
        if (line === 1) {
          if (text !== '"' + columns.join('","') + '"') throw Error('Changed Pinellas schema for ' + name)
          continue
        }
        count++
        if (name !== 'RP_MILLAGE_RATES' && wanted && !wanted.has(text.slice(1, 19))) continue
        const row = parse(text, columns.length)
        const key = row[0]
        if (name === 'RP_MILLAGE_RATES') {
          if (!key || !row[2] || !row[3] || !/^\d{4} Final$/.test(row[5]) || !/^\d+(\.\d{1,4})?$/.test(row[6]) ||
              Math.abs(Number(row[6]) - 1000 * Number(row[7])) > 1e-8 || !Number.isFinite(Number(row[7])))
            throw Error('Invalid final millage evidence')
          if (!rates.has(key)) rates.set(key, [])
          const group = rates.get(key)
          if (group.some(item => item.row[2] === row[2])) throw Error('Duplicate millage authority')
          group.push({ line, row })
          continue
        }
        if (!isKey(key) || localId(key) !== row[1]) throw Error('Conflicting Pinellas parcel identifiers')
        if (name === 'RP_PERMITS') {
          if (!row[2]) { stats.missingPermitNumber++; continue }
          store.put(key, { line, permit: row })
          continue
        }
        if (row[22] !== row[23]) throw Error('Ambiguous YEAR_BUILT columns')
        // Never include owner names, mailing details or unrelated columns in the per-parcel capture.
        const property = {}
        for (const index of [0,1,2,3,5,6,7,17,19,20,22,30,31,32,33,34,35,36,37,44,47,52,62,64,70,71,72,73,74,75,76,77,78,79,80])
          property[columns[index]] = row[index]
        store.put(key, { line, property })
      }
      if (!count) throw Error('Empty Pinellas table ' + name)
      stats[name] = count
    }
    for (let b = 0; b < store.bucketCount; b++) {
      const groups = new Map()
      for (const { key, value } of store.readBucket(b)) {
        if (!groups.has(key)) groups.set(key, { permits: [] })
        const group = groups.get(key)
        if (value.permit) group.permits.push(value)
        else if (group.parcel) throw Error('Duplicate Pinellas property row')
        else group.parcel = value
      }
      for (const [key, { parcel, permits }] of groups) {
        if (!parcel) { stats.missingParcel += permits.length; continue }
        const p = parcel.property
        if (p.VISIBLE_YN !== 'Y' || p.STATUS || p.PARCEL_TYPE === 'ERROR' || !p.SITE_ADDRESS || !p.SITE_CITYZIP ||
            !/^[1-9]\d*$/.test(p.STR_NUM)) { stats.excluded++; continue }
        const captures = [{ name: 'property', type: 'json', json: p,
          provenance: { ...files.RP_PROPERTY_INFO, line: parcel.line } }]
        const district = rates.get(p.TAX_DISTRICT)
        if (district && district.every(x => x.row[5] === p.ROLL_YEAR + ' Final') && p.MILLAGE_RATE &&
            Math.abs(district.reduce((n, x) => n + Number(x.row[6]), 0) - Number(p.MILLAGE_RATE)) < 1e-8)
          captures.push({ name: 'rates', type: 'json', json: district.map(x => x.row),
            provenance: { ...files.RP_MILLAGE_RATES, lines: district.map(x => x.line) } })
        else stats.unverifiedRates++
        if (permits.length)
          captures.push({ name: 'permits', type: 'json', json: permits.map(x => x.permit),
            provenance: { ...files.RP_PERMITS, lines: permits.map(x => x.line) } })
        await emit({ record_key: key, parcel: { parcel_identifier: key }, captures })
        stats.emitted++
      }
    }
    if (!stats.emitted || (wanted && stats.emitted !== wanted.size)) throw Error('Missing eligible Pinellas parcels')
    console.log(JSON.stringify(stats))
  } finally { store.close() }
}
