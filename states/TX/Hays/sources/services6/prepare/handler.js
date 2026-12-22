const endpoint = 'https://services6.arcgis.com/j94FvPaik4etwHFk/arcgis/rest/services/HaysCADWebService1/FeatureServer/0/query'
const validId = id => typeof id === 'string' && /^[1-9]\d{0,9}$/.test(id)
const text = value => (value ?? '').trim().replace(/\s+/g, ' ')
const upper = value => text(value).toUpperCase()

function query(id) {
  return {
    where: ['prop_id=' + id], outFields: ['*'], returnGeometry: ['true'],
    returnCentroid: ['true'], outSR: ['4326'], f: ['json'],
  }
}

function parcel(data, id) {
  const a = data.features?.[0]?.attributes
  if (!validId(id) || data.error || data.exceededTransferLimit || !Array.isArray(data.features) ||
      data.features.length !== 1 || !Number.isSafeInteger(a?.prop_id) ||
      String(a.prop_id) !== id || a.prop_id_text !== id ||
      (/^R\d+$/.test(text(a.map_id)) && a.map_id !== 'R' + id) ||
      (text(a.county) && !/^(HAYS|HAYS COUNTY|48209)$/i.test(text(a.county))))
    throw Error('Expected one Hays CAD parcel matching both identifiers')
  return a
}

// Hays CAD addr_* and zip columns belong to the owner. Use only situs_* here.
// The suffix column can include a unit (e.g. ST #9). Never drop it.
function situs(a) {
  const number = upper(a.situs_num)
  const pre = upper(a.situs_street_prefx)
  const tail = upper(a.situs_street_sufix)
  const city = upper(a.situs_city)
  const zip = /^(\d{5})(?:-?(\d{4}))?$/.exec(text(a.situs_zip))
  const raw = upper(a.situs_street)
  const tag = /(?:^| )(?:#\s*|(?:APT|UNIT|STE|SUITE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/
  const unit = tag.exec(tail) || tag.exec(raw)
  if (tag.test(tail) && tag.test(raw)) throw Error('Ambiguous situs unit')
  let street = raw.replace(tag, '')
  let suffix = tail.replace(tag, '')
  const type = /(?:^| )(ST|RD|DR|LN|CT|CV|AVE|BLVD|TRL|WAY|HWY|LOOP|PL|PKWY|CIR|TER|FWY|PASS|TRCE|BLF|BND|VW|RUN|XING|PATH|WALK|SQ|PT|VLY|CRK)$/
  const embedded = type.exec(street)
  if (embedded && embedded.index > 0) {
    if (suffix && suffix !== embedded[1]) throw Error('Conflicting street types')
    suffix = embedded[1]
    street = street.slice(0, embedded.index)
  }
  const route = /^(?:CR|COUNTY ROAD|RR|RM|FM|SH|STATE HIGHWAY|HWY) (\d+[A-Z]?)$/.exec(street)
  const missing = /\b(?:N A|NA|UNDISCLOSED|NONE|UNK|UNKNOWN|UNASSIGNED|UNNAMED|UNDEVELOPED|NO STREET|NOT VALID|ADDRESS NOT FOUND|PENDING|UNAVAILABLE|TBD|UNDETERMINED|INVALID|VACANT|NULL|REDACTED|CONFIDENTIAL|NO (?:SITUS|ADDRESS|NAME)|NOT (?:AVAILABLE|ASSIGNED|APPLICABLE))\b|^X+$/
  if (/\b(?:ST|RD|DR|LN|AVE|TRL|CT|BLVD|WAY|CIR|CV) \d/.test(street) ||
      !/^[1-9]\d*[A-Z]?$/.test(number) || !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(street) ||
      !/[A-Z]/.test(street) || /\b(?:[NS][EW]?|[EW]|UNIT|SUITE|APT|STE|BLDG|BUILDING|LOT|TRLR|APARTMENT|P\.?O\.? BOX)\b/.test(street) ||
      [street, city, unit?.[1] || ''].some(v => missing.test(v)) || /^0+$/.test(unit?.[1]) ||
      upper(a.situs_state) !== 'TX' || (city && !/^[A-Z][A-Z '-]*$/.test(city)) ||
      (text(a.situs_zip) && (!zip || !/^78\d{3}$/.test(zip[1]))) ||
      (pre && !/^(?:[NS][EW]?|[EW])$/.test(pre)) ||
      (suffix && (!type.test(suffix) || suffix.includes(' '))))
    throw Error('Missing, ambiguous or placeholder Hays CAD situs')
  const legal = [a.legal_desc, a.legal_desc2, a.legal_desc3].map(upper).join(' ')
  const condo = /\bCONDO(?:S|MINIUMS?)?\b/.test(legal)
  const tags = [...legal.matchAll(/\b(?:BLDG|BUILDING|APT|SUITE|UNIT)\s+#?([A-Z0-9-]+)/g)]
  // A situs such as #B7 can encode both building B and unit 7.
  const building = tags.find(m => /^(?:BLDG|BUILDING) /.test(m[0]))
  const apartment = tags.find(m => /^(?:UNIT|APT|SUITE) /.test(m[0]))
  const composite = tags.length === 2 && building && apartment &&
    unit?.[1] === building[1] + apartment[1]
  if ((condo && !unit) || (!composite && (building || tags.some(m => m[1] !== unit?.[1]))))
    throw Error('Missing or conflicting legal unit or building')
  return {
    country_code: 'US', state_code: 'TX', county_name: 'Hays', city_name: city || null,
    postal_code: zip?.[1] || null, plus_four_postal_code: zip?.[2] || null,
    street_number: number, street_name: street, street_pre_directional_text: pre || null,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_post_directional_text: null, route_number: route?.[1] || null, unit_identifier: unit?.[1] || null,
  }
}

async function acquireParcel({ input, params, tools }) {
  if (!input || Array.isArray(input) || Object.keys(input).length !== 1 ||
      !Object.hasOwn(input, 'parcel_id') || !validId(input.parcel_id) || Object.keys(params || {}).length)
    throw Error('Expected only a Hays CAD parcel_id string')
  const reply = await tools.http.request({ method: 'GET', url: endpoint, multiValueQueryString: query(input.parcel_id) })
  if (reply.status !== 200) throw Error('Hays CAD HTTP ' + reply.status)
  situs(parcel(reply.json(), input.parcel_id))
  await tools.capture.save('parcel', reply)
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
