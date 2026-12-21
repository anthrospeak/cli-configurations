const endpoint = 'https://gis.wacotx.gov/server/rest/services/Parcels/MapServer/0/query'
const validId = id => typeof id === 'string' && /^[1-9]\d{0,8}$/.test(id)

function query(id) {
  return { where: ['PROP_ID=' + id], outFields: ['*'], returnGeometry: ['true'], outSR: ['4326'], f: ['json'] }
}

// One PID can have multiple mapped lots. Every parcel-level value must agree.
// Never add repeated valuations, lot areas or sale amounts.
function checked(data, id) {
  if (!validId(id) || data.error || data.exceededTransferLimit || !Array.isArray(data.features) ||
      !data.features.length || data.spatialReference?.wkid !== 4326 || data.geometryType !== 'esriGeometryPolygon')
    throw Error('Missing or incomplete Waco parcel')
  const a = data.features[0].attributes
  const pins = new Set()
  const fields = ('GEO_ID primary_situs situs_num situs_street_prefx situs_street situs_street_sufix ' +
    'situs_city situs_state situs_zip situs_display Address prop_type_cd legal_desc legal_desc_2 ' +
    'legal_acreage land_total_sqft abs_subdv_desc tract_or_lot block zoning state_cd file_as_name ' +
    'addr_line1 addr_line2 addr_line3 addr_city addr_zip addr_state GRANTEE_DOC DATE_DOC CURRENT_DOC ' +
    'deed_dt deed_num deed_type_cd_1 DEED_TYPE_CD sl_dt sl_price market appraised_val assessed_val prop_val_yr').split(' ')
  for (const { attributes: row, geometry } of data.features) {
    if (!Number.isSafeInteger(row.PROP_ID) || String(row.PROP_ID) !== id || row.PropID !== id ||
        row.PIN !== id + row.EXT || pins.has(row.PIN) || !/^\d{3}$/.test(row.EXT) ||
        !/^\d{15}$/.test(row.GEO_ID) || row.primary_situs !== 'Y' || upper(row.prop_type_cd) !== 'R' ||
        fields.some(k => row[k] !== a[k]) ||
        (row.MCADPropertyURL && !row.MCADPropertyURL.includes('/View/' + id + '?')) ||
        (row.BLOCK_NUM && upper(row.BLOCK_NUM) !== upper(row.block)) ||
        (row.LOT_TRACT_NUM && !upper(row.tract_or_lot).split(' ').includes(upper(row.LOT_TRACT_NUM))))
      throw Error('Conflicting McLennan parcel attributes')
    pins.add(row.PIN)
    if (!geometry?.rings?.length || geometry.rings.some(r => !Array.isArray(r) || r.length < 4 ||
        r[0][0] !== r.at(-1)[0] || r[0][1] !== r.at(-1)[1] ||
        r.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y) ||
          x <= -97.78 || x >= -96.75 || y <= 31.1 || y >= 31.96)))
      throw Error('Invalid parcel boundary')
  }
  const address = situs(a)
  const street = [a.situs_num,a.situs_street_prefx,a.situs_street,a.situs_street_sufix]
    .map(upper).filter(Boolean).join(' ')
  if (upper(a.Address) !== street || upper(a.situs_display) !== street + ' ' + upper(a.situs_city) + ', ' + text(a.situs_zip))
    throw Error('Conflicting printed property address')
  return { a, address }
}

const text = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (value) => text(value).toUpperCase()

const direction = /^(?:[NS][EW]?|[EW])$/
const placeholder =
  /^(?:NOT ON FILE|ADDRESS PENDING|NO PHYSICAL ADDRESS|NOT AVAILABLE|UNLOCATED|MULTIPLE|TBC|T\.B\.D\.)$|\b(?:TEST|PLACEHOLDER|NOT KNOWN|NOT LISTED|NO SITE|ADDRESS PENDING|UNDEFINED|RESTRICTED|UNKNOWN|UNK|UNASSIGNED|UNAVAILABLE|UNNAMED|UNDETERMINED|UNDEVELOPED|UNDISCLOSED|UNADDRESSED|INVALID|NONE|NULL|TBD|TBA|VACANT|PENDING|REDACTED|CONFIDENTIAL|NO (?:NAME|SITUS|STREET|ADDRESS|LOCATION|NUMBER)|ADDRESS NOT FOUND|NOT PROVIDED|VARIOUS|UNLISTED|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE))\b|^X+(?: |$)|^N\s*\/?\s*A$/
const suffixes = {
  STREET: 'St',
  ROAD: 'Rd',
  LANE: 'Ln',
  DRIVE: 'Dr',
  AVENUE: 'Ave',
  BOULEVARD: 'Blvd',
  TERRACE: 'Ter',
  TRAIL: 'Trl',
  PARKWAY: 'Pkwy',
  COURT: 'Ct',
  CIRCLE: 'Cir',
  PLACE: 'Pl',
  COVE: 'Cv',
  CROSSING: 'Xing',
  HIGHWAY: 'Hwy',
  FREEWAY: 'Fwy',
}
function streetParts(number, pre, raw) {
  const unit = / (?:# *|(?:APT|UNIT|STE|SUITE|HOUSE) +#? *)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(raw)
  const words = (unit ? raw.slice(0, unit.index) : raw).split(' ')
  if (!pre && direction.test(words[0])) pre = words.shift()
  const post = direction.test(words.at(-1)) ? words.pop() : null
  const last = words.at(-1)
  let suffix = null
  if (words.length > 1) {
    suffix =
      suffixes[last] ||
      (/^(?:RD|DR|LN|AVE|ST|BLVD|CT|TER|HWY|FWY|TRL|CIR|CV|PKWY|WAY|PL|LOOP|XING|RUN|TRCE|BND|WALK|PATH|PASS|SQ|VW|PT|GLN|CRK)$/.test(
        last,
      )
        ? last[0] + last.slice(1).toLowerCase()
        : null)
    if (suffix) words.pop()
  }
  const street = words.join(' ')
  if (
    /^(?:ST|STREET|ROAD|RD|DR|BLVD|LN|AVE|CT|HWY|PKWY|WAY|LOOP|PL|TRAIL|CIR|TER)$/.test(street) ||
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    (pre && !direction.test(pre)) ||
    !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(street) ||
    !/[A-Z]/.test(street) ||
    /^(?:[0-9]+|N[ .-]?A|T\.?B\.?D\.?)$/.test(street) ||
    /\b(?:[NS][EW]?|[EW]|UNIT|APT|APARTMENT|SUITE|STE|BLDG|BUILDING|LOT|P\.?O\.? BOX)\b/.test(street) ||
    /^(?:GENERAL DELIVERY|P\.? ?O\.? ?BOX|PRIVATE ROAD UNKNOWN)\b/.test(street) ||
    (!/^(?:CO|COUNTY) RD \d+[A-Z]?$/.test(street) &&
      /\b(?:ST|AVE|RD|DR|BLVD|LN|CT|PL|PKWY) \d+[A-Z]?$/.test(street)) ||
    placeholder.test(street) ||
    (unit && (placeholder.test(unit[1]) || /^0+$/.test(unit[1])))
  )
    throw Error('Missing, placeholder or ambiguous address')
  return {
    street_number: number,
    street_pre_directional_text: pre || null,
    street_name: street,
    street_suffix_type: suffix,
    street_post_directional_text: post,
    unit_identifier: unit?.[1] || null,
    route_number: /^(?:FM|CR|SH|HWY|COUNTY ROAD|STATE HIGHWAY) (\d+[A-Z]?)$/.exec(street)?.[1] || null,
  }
}

// Situs suffixes include suites. A subdivision phase in the legal description is not a suite.
function situs(a) {
  const city = upper(a.situs_city)
  const zip = /^(\d{5})(?:-?(\d{4}))?$/.exec(text(a.situs_zip))
  const street = upper(a.situs_street)
  const tail = upper(a.situs_street_sufix)
  const parts =
    /^(?:(ST|RD|DR|LN|CT|CV|AVE|BLVD|TRL|WAY|HWY|LOOP|PL|PKWY|CIR|TER|[NS][EW]?|[EW])(?: |$))?(?:(?:# *|(?:UNIT|STE|APT|SUITE) +#?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(
      tail,
    )
  if (
    !street || !city || !zip || !/^76\d{3}$/.test(zip[1]) ||
    !parts ||
    /^(?:P\.? ?O\.? ?BOX|N[ .\/-]?A|NO ADDRESS|TBD)\b/.test(street) ||
    (parts[1] &&
      !direction.test(parts[1]) &&
      / (?:ST|RD|DR|LN|CT|CV|AVE|BLVD|TRL|WAY|HWY|LOOP|PL|PKWY|CIR|TER)$/.test(street)) ||
    upper(a.situs_state) !== 'TX' ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    placeholder.test(city) ||
    (text(a.situs_zip) && (!zip || /^(00000|99999)$/.test(zip[1])))
  )
    throw Error('Missing or ambiguous McLennan CAD situs')
  const raw = street + (parts[1] ? ' ' + parts[1] : '') + (parts[2] ? ' #' + parts[2] : '')
  const address = streetParts(upper(a.situs_num), upper(a.situs_street_prefx), raw)
  const legal = [a.legal_desc, a.legal_desc2].map(upper).join(' ')
  const suites = [...legal.matchAll(/\b(?:STE|SUITE|APT|APARTMENT)\s+#?([A-Z0-9-]+)/g)]
  if (suites.some((m) => m[1] !== address.unit_identifier)) throw Error('Missing or conflicting suite')
  if (/\bCONDO(?:S|MINIUMS?)?\b/.test(legal) || address.unit_identifier || /\bUNIT +#?[A-Z0-9]/.test(legal)) {
    const units = [...legal.matchAll(/\bUNIT\s+#?([A-Z0-9-]+)/g)]
    if (!address.unit_identifier || units.some((m) => m[1] !== address.unit_identifier))
      throw Error('Missing or conflicting condo unit')
  }
  return {
    ...address,
    country_code: 'US',
    state_code: 'TX',
    county_name: 'McLennan',
    city_name: city || null,
    postal_code: zip?.[1] || null,
    plus_four_postal_code: zip?.[2] || null,
  }
}


async function acquireParcel({input, tools, params}) {
  if (!validId(input?.parcel_id) || Array.isArray(input) || Object.keys(input).join() !== 'parcel_id' ||
      Object.keys(params || {}).length) throw Error('Only parcel_id is accepted')
  const id = input.parcel_id
  const result = await tools.http.request({url: endpoint, method: 'GET', multiValueQueryString: query(id)})
  if (result.status !== 200) throw Error('Waco parcel HTTP ' + result.status)
  checked(result.json(), id)
  await tools.capture.save('parcel', result)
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
