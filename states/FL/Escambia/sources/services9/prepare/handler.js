const layer =
  'https://services9.arcgis.com/Gh9awoU677aKree0/arcgis/rest/services/Florida_Statewide_Cadastral/FeatureServer/0/query'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
function address(line, extra, city, postal, state = 'FL') {
  const road = upper(line).match(
    /^([1-9]\d*) (?:(N|S|E|W|NE|NW|SE|SW) )?(COUNTY|STATE|US) (RD|HWY) (\d+[A-Z]?)$/,
  )
  const m =
    road ||
    upper(line)
      .replace(/\./g, '')
      .match(
        /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (ST|RD|DR|LN|AVE?|TRL|CT|PL|WAY|CIR|TER|BLVD|PKWY|PARK|RDG|HTS|CRES|VW|LOOP|RUN|CV|PT|PASS|XING|TRCE|BND|WALK|HWY|PATH|GLN|LNDG|SQ|PLZ|ROW)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/,
      )
  const unit = upper(extra).match(/^(?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/)?.[1]
  const placeholder =
    /\b(?:N\/?A|UNK(?:NOWN)?|TBD|UNAVAILABLE|UNASSIGNED|UNNAMED|NONE|NULL|REDACTED|PRIVATE|CONFIDENTIAL|EXEMPT|WITHHELD|VACANT|NO ADDRESS|NOT ASSIGNED|NO SITUS|X{2,})\b/
  if (
    !m ||
    /^(?:0+|NONE|NA|TBD|UNKNOWN|BLDG|APT|UNIT|SUITE|STE)$/.test(m[6] || unit || '') ||
    /\b(?:BLK|BLOCK|OFF|OR|AND|UNDEFINED|NO ADDRESS|PO BOX|MULTIPLE|UNDETERMINED|UNASSIGNED|NOT AVAILABLE|ADDRESS PENDING|NO NAME|NO STREET|NOT KNOWN|NO SITUS|MASKED|INVALID|NO LOCATION|NOT PROVIDED|PENDING|TO BE DETERMINED|UNDEVELOPED|RESTRICTED|NOT DISCLOSED|NOT LISTED|NO RECORD|UNDISCLOSED|UNLISTED)\b/.test(
      upper([line, extra, city].join(' ')),
    ) ||
    /^(?:ADDRESS|UNKNOWN STREET|NO SITE|NA|TBA|MISSING|TO BE ASSIGNED|NO CITY|TEST|NOT APPLICABLE|NONAME)$/.test(
      m[3],
    ) ||
    /^(?:NA|TBA|NO CITY|NO NAME|TEST|NOT APPLICABLE|MISSING)$/.test(upper(city)) ||
    / (?:ST|RD|DR|AVE|CT|LN|WAY|BLVD|PL) [0-9]+ /.test(m[3] + ' ') ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:N|E|W|S|NW|NE|SW|SE)\b/.test(m[3]) ||
    /\b(?:UNIT|APT|STE|SUITE)\b/.test(m[3]) ||
    !/^([A-Z][A-Z '-]+)$/.test(upper(city)) ||
    /^(?:NOT AVAILABLE|NOT PROVIDED|MASKED|INVALID|UNDETERMINED)$/.test(upper(city)) ||
    placeholder.test(upper([line, extra, city].join(' '))) ||
    !(state === 'FL' ? /^3[2-4]\d{3}$/ : /^(?!00000)\d{5}$/).test(clean(postal)) ||
    (clean(extra) && !unit)
  )
    throw Error('Missing or ambiguous Florida site')
  if (m[6] && unit && m[6] !== unit) throw Error('Contradictory units')
  const suffix = m[4] === 'AV' ? 'AVE' : m[4]
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_post_directional_text: road ? null : m[5] || null,
    unit_identifier: m[6] || unit || null,
    route_number: road ? road[5] : null,
    city_name: upper(city),
    postal_code: clean(postal),
    plus_four_postal_code: null,
    state_code: state,
    country_code: 'US',
  }
}

function where(id) {
  if (typeof id !== 'string' || !/^\d{3}[NS]\d{2}[A-Z0-9]{10}$/.test(id))
    throw Error('Expected Escambia parcel identifier')
  return "CO_NO=27 AND PARCEL_ID='" + id + "'"
}
function record(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected one complete public roll entry')
  const r = data.features[0].attributes
  if (
    r.CO_NO !== 27 ||
    r.PARCEL_ID !== id ||
    r.PARCELNO !== id ||
    r.FILE_T !== 'R' ||
    !Number.isInteger(r.ASMNT_YR) ||
    r.ASMNT_YR < 1900 ||
    r.ASMNT_YR > 2100 ||
    (clean(r.CENSUS_BK) && !/^12033\d{7,10}$/.test(clean(r.CENSUS_BK))) ||
    (clean(r.STATE_PAR_) && !clean(r.STATE_PAR_).startsWith('C27-'))
  )
    throw Error('Conflicting Escambia roll entry')
  let line = upper(r.PHY_ADDR1)
  const condo = clean(r.DOR_UC) === '004'
  // The roll appends an unlabeled condo unit after the street suffix.
  if (condo)
    line = line.replace(
      / (RD|ST|DR|AVE?|BLVD|LN|CT|PL|CIR|WAY|HWY|TRL|PKWY) ([A-Z0-9-]+)$/,
      ' $1 UNIT $2',
    )
  // A trailing number on commercial situs lines can also denote a platted unit.
  // Require the matching lot in the record itself, and exclude numbered routes.
  if (/^0[1-3]\d$/.test(clean(r.DOR_UC))) {
    const lot = upper(r.S_LEGAL).match(/^(?:LT|LOT) (\d+) /)?.[1]
    const tail = line.match(/ (?:RD|ST|DR|AVE?|BLVD|LN|CT|PL|CIR|WAY|TRL|PKWY) (\d+)$/)
    if (lot && lot === tail?.[1] && !/\b(?:COUNTY|STATE|US|ROUTE)\b/.test(line))
      line = line.slice(0, -lot.length) + 'UNIT ' + lot
  }
  const site = address(line, r.PHY_ADDR2, r.PHY_CITY, r.PHY_ZIPCD)
  const legalUnit = upper(r.S_LEGAL).match(/^(?:CONDO )?UNIT #?([A-Z0-9-]+)\b/)?.[1]
  if (
    !/^325\d\d$/.test(site.postal_code) ||
    ((condo || legalUnit) && !site.unit_identifier) ||
    (legalUnit && legalUnit.replace(/-/g, '') !== site.unit_identifier.replace(/-/g, ''))
  )
    throw Error('Incomplete or conflicting Escambia situs or unit')
  return { r, site: { ...site, county_name: 'Escambia' } }
}
async function acquireParcel({ input, tools, params = {} }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params).length
  )
    throw Error('Expected only parcel_id')
  const id = input.parcel_id
  const response = await tools.http.request({
    url: layer,
    method: 'GET',
    multiValueQueryString: {
      where: [where(id)],
      outFields: ['*'],
      returnGeometry: ['true'],
      outSR: ['4326'],
      f: ['json'],
    },
  })
  if (response.status !== 200) throw Error('Roll query HTTP ' + response.status)
  record(response.json(), id)
  await tools.capture.save('roll', response)
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
