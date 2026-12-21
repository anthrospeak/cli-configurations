const text = v => String(v ?? '').trim().replace(/\s+/g, ' ')
const clean = v => text(v).toUpperCase()
const isGeo = v => /^[A-Z0-9]{5}-\d{2}-[A-Z0-9]{3}-[A-Z0-9]{4}-\d{2}$/.test(v)
const validId = v => typeof v === 'string' && (isGeo(v) || /^[1-9]\d{0,9}$/.test(v))

function situs(line, city, zip, legal) {
  const m = /^([1-9]\d*[A-Z]?) (?:([NS][EW]?|[EW]) )?([A-Z0-9][A-Z0-9 .'-]*?)(?: (?:#\s*|(?:APT|UNIT|STE|SUITE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(clean(line))
  if (!m) throw Error('Expected a numbered property street')
  const [, number, pre, raw, unit] = m
  const suffix = / (ST|RD|DR|LN|AVE|BLVD|PL|TRL|CT|CV|WAY|CIR|TER|PKWY|LOOP|HWY|EXPY)$/.exec(raw)
  const name = suffix ? raw.slice(0, suffix.index) : raw
  const route = /^(?:FM|CR|SH|(?:BUS )?HWY|STATE HIGHWAY|COUNTY ROAD) (\d+[A-Z]?)$/.exec(name)
  const postal = /^(7[5-9]\d{3})(?:-?(\d{4}))?$/.exec(zip)
  const invalid = /\b(?:NULL|NA|N A|UNKNOWN|UNK|UNNAMED|UNASSIGNED|TBD|INVALID|UNAVAILABLE|NONE|PENDING|UNDETERMINED|UNADDRESSED|CONFIDENTIAL|REDACTED|PLACEHOLDER|VACANT|TEST|NO (?:ADDRESS|SITUS|NAME|STREET)|NOT (?:ASSIGNED|APPLICABLE|AVAILABLE))\b|^X+$/
  if ([name, city, unit || ''].some(x => invalid.test(x)) || /^0+$/.test(unit) ||
      !/[A-Z]/.test(name) || (!route && /\b(?:[NS][EW]?|[EW]|APT|UNIT|STE|SUITE|BLDG|BUILDING|LOT|PMB|P\.?O\.? BOX|ST|RD|DR|LN|AVE|CT|BLVD)\b/.test(name)) ||
      (city && !/^[A-Z][A-Z '-]+$/.test(city)) || (zip && !postal))
    throw Error('Invalid or ambiguous situs')
  if ((/\bCONDO(?:S|MINIUMS?)?\b/.test(legal) && !unit) ||
      [...legal.matchAll(/\b(?:APT|UNIT|SUITE) #?([A-Z0-9-]+)/g)].some(x => x[1] !== unit))
    throw Error('Unresolved property unit')
  return {
    country_code: 'US', county_name: 'Hidalgo', state_code: 'TX', city_name: city || null,
    postal_code: postal?.[1] || null, plus_four_postal_code: postal?.[2] || null,
    street_number: number, street_pre_directional_text: pre || null, street_name: name,
    street_suffix_type: suffix ? suffix[1][0] + suffix[1].slice(1).toLowerCase() : null,
    street_post_directional_text: null, route_number: route?.[1] || null, unit_identifier: unit || null,
  }
}

const endpoint = 'https://gis.rgv911.org/server/rest/services/RGV911_Basemap_MIL1/MapServer/7/query'
function query(id) {
  return { where: [isGeo(id) ? "geo_id='" + id + "'" : 'prop_id=' + id], outFields: ['*'], returnGeometry: ['true'], outSR: ['4326'], f: ['json'] }
}

function parcel(data, id) {
  const a = data.features?.[0]?.attributes
  if (!validId(id) || data.error || data.exceededTransferLimit || !Array.isArray(data.features) ||
      data.features.length !== 1 || !Number.isSafeInteger(a?.prop_id) || a.prop_id <= 0 ||
      (isGeo(id) ? a.geo_id !== id : String(a.prop_id) !== id) ||
      a.f_prop_id !== a.prop_id || !clean(a.geo_id) || /\b(?:CONFIDENTIAL|REDACTED)\b/.test(clean(a.file_as_name)))
    throw Error('Expected one public Hidalgo parcel matching both identifiers')
  return a
}

// addr_* and zip are owner mailing fields. Situs is a separate formatted line.
function addressOf(a) {
  const m = /^([^,]+), (?:([A-Z][A-Z '-]+) )?TX(?: (\d{5}(?:-\d{4})?))?$/.exec(clean(a.situs))
  if (!m) throw Error('Missing or ambiguous parcel situs')
  return situs(m[1], m[2] || '', m[3] || '', clean(a.legal_desc))
}

function deedDate(a) {
  if (!text(a.deed_dt)) return null
  const date = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text(a.deed_dt))
  const iso = date && [date[3], date[1].padStart(2,'0'), date[2].padStart(2,'0')].join('-')
  if (!iso || iso <= '1900-01-01' || !Number.isFinite(Date.parse(iso)) ||
      Date.parse(iso) > Date.now() || new Date(iso).toISOString().slice(0,10) !== iso)
    throw Error('Invalid parcel deed date')
  return iso
}

async function acquireParcel({ input, params, tools }) {
  if (!input || Array.isArray(input) || Object.keys(input).length !== 1 ||
      !Object.hasOwn(input, 'parcel_id') || !validId(input.parcel_id) || Object.keys(params || {}).length)
    throw Error('Expected only a Hidalgo GIS parcel_id string')
  const reply = await tools.http.request({ method: 'GET', url: endpoint, multiValueQueryString: query(input.parcel_id) })
  if (reply.status !== 200) throw Error('Hidalgo GIS HTTP ' + reply.status)
  const a = parcel(reply.json(), input.parcel_id)
  addressOf(a)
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
