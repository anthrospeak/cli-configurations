// Rockingham Planning Commission's Stratham tax map, updated through May 2020.
// The published assessor join must identify this exact PID, including all zeros.
const source = 'stratham'
const url =
  'https://services3.arcgis.com/gsGDFl1P9pL76TRG/arcgis/rest/services/Stratham_NH_Parcels_2020_With_Assessing/FeatureServer/0/query'
const fields =
  'PID,j_PID,J_status,MAP_1,LOT_1,SUB,TOWNNAME,Location,LOCNUMB,LOCNAME,ZONE,CARDS,YRBUILT,LNDTXVAL,BLDTXVAL,FEATXVAL,TOTTXVAL,SALEDATE,SALEBK,SALEPG'
const key = 'PID'
const valid = (id) => typeof id === 'string' && /^\d{18}$/.test(id)
function select(id) {
  return { where: ["PID='" + id + "'"], returnGeometry: ['false'] }
}
function identity(a, id) {
  return (
    a.j_PID === id &&
    a.J_status === 'Success' &&
    a.TOWNNAME === 'STRATHAM' &&
    [a.MAP_1, a.LOT_1, a.SUB].every((s) => typeof s === 'string' && /^\d{6}$/.test(s)) &&
    a.MAP_1 + a.LOT_1 + a.SUB === id
  )
}

function request(id) {
  return {
    method: 'GET',
    url,
    multiValueQueryString: {
      ...select(id),
      outFields: [fields],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  }
}
function exact(data, id) {
  if (
    !valid(id) ||
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length !== 1
  )
    return false
  const a = data.features[0]?.attributes
  return (
    a?.[key] === id &&
    Object.keys(a).sort().join() === fields.split(',').sort().join() &&
    identity(a, id)
  )
}

const clean = (s) => (typeof s === 'string' ? s.trim().toUpperCase().replace(/\s+/g, ' ') : '')
const suffixes =
  'Ave Blvd Cir Ct Dr Ext Grv Hl Hwy Ln Loop Park Path Pkwy Pl Rd Rdg Run Sq St Ter Tpke Trl Way Xing Cres Cmn Cv Pt Walk Gln Hts Vw Lndg'.split(
    ' ',
  )
const aliases = {
  AVENUE: 'Ave',
  BOULEVARD: 'Blvd',
  CIRCLE: 'Cir',
  COURT: 'Ct',
  DRIVE: 'Dr',
  HIGHWAY: 'Hwy',
  LANE: 'Ln',
  PARKWAY: 'Pkwy',
  PLACE: 'Pl',
  ROAD: 'Rd',
  STREET: 'St',
  TERRACE: 'Ter',
  TURNPIKE: 'Tpke',
  TRAIL: 'Trl',
}
const placeholder =
  /\b(?:UNKNOWN|TBD|NONE|NULL|UNASSIGNED|UNNAMED|UNAVAILABLE|UNLOCATED|NOT ASSIGNED|N A|NA|VACANT|MULTIPLE|VARIOUS|NO NAME|NO ADDRESS|NO SITUS|NOT AVAILABLE|TEST|UNDEFINED|X+)\b/
const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
function address(raw) {
  if (typeof raw !== 'string' || /[\r\n]/.test(raw)) return null
  const line = clean(raw)
  if (placeholder.test(line)) return null
  const marker = / (?:U-|# ?|(?:UNIT|SUITE|STE|APT) #?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/
  const unit = marker.exec(line)?.[1] ?? null
  const words = line.replace(marker, '').split(' '),
    number = words.shift()
  if (!/^[1-9]\d{0,5}[A-Z]?$/.test(number) || /^0+$/.test(unit)) return null
  const pre = words.length > 2 && direction.test(words[0]) ? words.shift() : null
  const post = words.length > 2 && direction.test(words.at(-1)) ? words.pop() : null
  const type = words.pop()
  const suffix = aliases[type] || suffixes.find((s) => s.toUpperCase() === type)
  const name = words.join(' ')
  if (
    !suffix ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    /\b(?:UNIT|APT|LOT|STE|SUITE|BLDG|BOX|PO|TRLR|N|S|E|W|NE|NW|SE|SW)\b/.test(name)
  )
    return null
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    county_name: 'Rockingham',
    state_code: 'NH',
    country_code: 'US',
  }
}
function matches(actual, expected, sourceUrl) {
  if (!actual || actual.method !== 'GET' || actual.url !== url || Object.keys(actual).length !== 3)
    return false
  const q = actual.multiValueQueryString,
    v = expected.multiValueQueryString
  if (
    !q ||
    Object.keys(q).length !== Object.keys(v).length ||
    !Object.keys(v).every((k) => Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === v[k][0])
  )
    return false
  const encoded = Object.entries(q)
    .map(
      ([k, [value]]) =>
        k +
        '=' +
        encodeURIComponent(value)
          .replace(/[!~'()]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
          .replace(/%20/g, '+'),
    )
    .join('&')
  return sourceUrl === url + '?' + encoded
}
export async function handler(ctx) {
  const { input, block, reject, skip, retry, readCapture, writeJson, writeRelationship, map } = ctx
  const archive = input?.captures
  if (!Array.isArray(archive?.captures)) return block('UNSUPPORTED_ARCHIVE')
  const c = archive.captures[0]
  if (archive.captures.length !== 1 || c?.name !== source || c.type !== 'json')
    return reject('INVALID_CAPTURE_SET')
  if (!input.capture_documents?.[source]) return block('EMBED_CAPTURES_REQUIRED')
  const raw = await readCapture(source)
  let data
  try {
    data = JSON.parse(raw)
  } catch {
    return reject('INVALID_JSON')
  }
  if ([429, 502, 503, 504].includes(data?.error?.code)) return retry('TEMPORARY_SOURCE_ERROR')
  const a = data?.features?.[0]?.attributes,
    id = a?.[key]
  if (
    !exact(data, id) ||
    (input.parcel != null && input.parcel.parcel_identifier !== id) ||
    (archive.request_identifier != null && archive.request_identifier !== id) ||
    !matches(c.request, request(id), archive.sourceUrl)
  )
    return reject('EVIDENCE_CONFLICT')
  const site = address(a[siteField])
  if (a[siteField] == null || a[siteField] === '') return skip('NO_SITUS')
  if (!site) return reject('AMBIGUOUS_SITUS')
  const result = verify(a, data, site)
  if (result.invalid) return reject('INVALID_RECORD')
  if (result.empty) return skip('NO_GROUP_EVIDENCE')
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + type + '_' + from + '_' + to })
  async function entity(type, value, trace = {}, name = type) {
    for (const [field, attr] of Object.entries(trace))
      if (value[field] != null)
        map(source, ['features', 0, 'attributes', attr], { entity: name, field })
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
    return name
  }
  await writeJson('source_http_request', c.request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents[source],
  )
  const trace = {}
  for (const field of Object.keys(site))
    if (field.startsWith('street_') || field === 'unit_identifier') trace[field] = siteField
  if (site.municipality_name) trace.municipality_name = townField
  await entity('normalized_address', site, trace)
  await entity('file', { name: label + ' ' + id, original_url: archive.sourceUrl })
  await publish(result, entity, link, map)
}

const group = 'tax'
const attributes = {
  property_land_amount: 'LNDTXVAL',
  property_building_amount: 'BLDTXVAL',
  property_assessed_value_amount: 'TOTTXVAL',
}
function facts(a) {
  const parts = [a.LNDTXVAL, a.BLDTXVAL, a.FEATXVAL, a.TOTTXVAL]
  if (parts.every((v) => v == null || v === 0)) return { empty: true }
  if (
    !parts.every((v) => Number.isSafeInteger(v) && v >= 0) ||
    a.LNDTXVAL + a.BLDTXVAL + a.FEATXVAL !== a.TOTTXVAL
  )
    return { invalid: true }
  // Features contribute to total assessed value but are not building value.
  // The map vintage does not establish the assessment year.
  return {
    fact: {
      tax_year: null,
      property_assessed_value_amount: a.TOTTXVAL,
      property_land_amount: a.LNDTXVAL,
      property_building_amount: a.BLDTXVAL,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    },
  }
}

const siteField = 'Location'
const townField = 'TOWNNAME'
const label = 'Rockingham Planning Commission • Stratham 2020 assessment'
function verify(a, data, site) {
  if (
    clean(a.LOCNUMB) !== site.street_number ||
    clean(a.Location) !== clean(a.LOCNUMB) + ' ' + clean(a.LOCNAME)
  )
    return { invalid: true }
  site.municipality_name = a.TOWNNAME
  const property = {
    parcel_identifier: a.PID,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  if (clean(a.ZONE) && !placeholder.test(clean(a.ZONE))) property.zoning = a.ZONE.trim()
  if (a.CARDS === 1 && a.YRBUILT != null && a.YRBUILT !== 0) {
    if (!Number.isInteger(a.YRBUILT) || a.YRBUILT < 1600 || a.YRBUILT > 2020)
      return { invalid: true }
    property.property_structure_built_year = a.YRBUILT
  }
  const location = { block: null, township: null, range: null, section: null, lot: a.LOT_1 }
  return { property, location, ...facts(a) }
}
async function publish({ property, location, fact }, entity, link) {
  await entity('property', property, {
    parcel_identifier: key,
    property_structure_built_year: 'YRBUILT',
    zoning: 'ZONE',
  })
  await link('property_has_address', 'property', 'normalized_address')
  await link('property_has_file', 'property', 'file')
  await link(
    'property_has_location',
    'property',
    await entity('location', location, { lot: 'LOT_1' }),
  )
  await entity(group, fact, attributes)
  await link('property_has_' + group, 'property', group)
  await link(group + '_has_file', group, 'file')
}
