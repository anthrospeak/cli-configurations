// City of Troy LandManagement, Tax Parcel. The service exposes the most recent sale only.
const url = 'https://gis1.troymi.gov/server/rest/services/LandManagement/MapServer/12/query'
const valid = id => typeof id === 'string' && /^(?!0{10}$|9{10}$)\d{10}$/.test(id)
const fields = 'KEYPIN,PIN88,PINDASH,PropAddressDir,PropAddressStreet,PropAddressApt,PropAddressNumber,PropAddressCombined,PropAddressCity,PropAddressState,PropAddressZip,SummaryLastSaleAmt,SummaryLastSaleDate'
function query(id) {
  return { where: ["KEYPIN='" + id + "'"], outFields: [fields], returnGeometry: ['true'], outSR: ['4326'], f: ['json'] }
}

const clean = s => typeof s === 'string' ? s.toUpperCase().trim().replace(/\s+/g, ' ') : ''
const placeholder = /\b(?:UNKNOWN|UNK|TBD|TBA|UNNAMED|UNASSIGNED|UNAVAILABLE|UNDEFINED|UNDETERMINED|NONE|NULL|NA|N\/A|NOT ASSIGNED|NOT AVAILABLE|NOT APPLICABLE|NOT PROVIDED|NO NAME|NO STREET|VACANT|PENDING|ADDRESS|SITUS|PLACEHOLDER|MULTIPLE|VARIOUS|TEST|REDACTED|WITHHELD|P ?O BOX)\b/
function site(a) {
  const city = clean(a.PropAddressCity)
  const zip = /^(48\d{3})(?:-(\d{4}))?$/.exec(clean(a.PropAddressZip))
  const num = a.PropAddressNumber
  const dir = clean(a.PropAddressDir)
  const street = clean(a.PropAddressStreet)
  const unit = clean(a.PropAddressApt).replace(/^(?:UNIT |APT |STE |SUITE |# ?)/, '')
  const combined = clean(a.PropAddressCombined)
  const line = [num, dir, street].filter(Boolean).join(' ')
  if (!Number.isSafeInteger(num) || num < 1 || !zip || clean(a.PropAddressState) !== 'MI' ||
      !/^[A-Z][A-Z '-]+$/.test(city) || placeholder.test(city) || placeholder.test(combined) ||
      (dir && !/^(?:N|S|E|W|NE|NW|SE|SW)$/.test(dir)) ||
      !/^[A-Z][A-Z '-]*$/.test(street) || /\b(?:N|S|E|W|NE|NW|SE|SW|UNIT|APT|STE|SUITE|LOT|BLDG|BOX)\b/.test(street) ||
      (unit ? !/^(?!0+$)[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || !combined.startsWith(line + ' ') ||
        combined.slice(line.length + 1).replace(/^(?:UNIT |APT |STE |SUITE |# ?)/, '') !== unit : combined !== line))
    throw Error('Missing or conflicting Troy sale situs')
  const parts = street.split(' ')
  const suffix = parts.length > 1 && 'Dr Rd Ave St Blvd Ct Pl Pkwy Ln Cir Trl Way Ter Hwy'.split(' ')
    .find(t => t.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  return {
    street_number: String(num), street_name: parts.join(' '), street_pre_directional_text: dir || null,
    street_post_directional_text: null, street_suffix_type: suffix || null, unit_identifier: unit || null,
    city_name: city, state_code: clean(a.PropAddressState), country_code: 'US', county_name: 'Oakland',
    postal_code: zip[1], plus_four_postal_code: zip[2] && zip[2] !== '0000' ? zip[2] : null, route_number: null,
  }
}

function sale(data, id) {
  const feature = data.features?.[0]
  const a = feature?.attributes
  if (!valid(id) || data.error || data.exceededTransferLimit || !Array.isArray(data.features) ||
      data.features.length !== 1 || a?.KEYPIN !== id || a.PIN88 !== '88' + id ||
      a.PINDASH !== '88-' + id.replace(/^(\d\d)(\d\d)(\d{3})(\d{3})$/, '$1-$2-$3-$4'))
    throw Error('Missing, duplicate or conflicting Troy parcel')
  const address = site(a)
  const amount = a.SummaryLastSaleAmt
  const stamp = a.SummaryLastSaleDate
  if (!Number.isSafeInteger(stamp) || stamp <= 0 || stamp % 86400000 !== 0 || stamp >= Date.UTC(2100, 0, 1) ||
      (amount != null && (!Number.isFinite(amount) || amount < 0))) throw Error('Missing or invalid last sale')
  const history = { ownership_transfer_date: new Date(stamp).toISOString().slice(0, 10) }
  if (amount > 0) history.purchase_price_amount = amount
  const rings = feature.geometry?.rings
  if (data.spatialReference?.wkid !== 4326 || data.geometryType !== 'esriGeometryPolygon' ||
      !Array.isArray(rings) || rings.length !== 1 || !Array.isArray(rings[0]) || rings[0].length < 4 ||
      rings[0].some(p => !Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite) ||
        p[0] < -83.3 || p[0] > -83 || p[1] < 42.45 || p[1] > 42.7) ||
      rings[0][0].join() !== rings[0].at(-1).join()) throw Error('Missing or invalid Troy parcel boundary')
  return { address, history, ring: rings[0] }
}

async function acquireParcel({ input, params, tools }) {
  if (!input || Array.isArray(input) || Object.keys(input).join() !== 'parcel_id' ||
      Object.keys(params ?? {}).length || !valid(input.parcel_id))
    throw Error('Use only a ten-digit parcel_id string')
  const response = await tools.http.request({ url, method: 'GET', multiValueQueryString: query(input.parcel_id) })
  if (response.status !== 200) throw Error('Troy GIS HTTP ' + response.status)
  sale(response.json(), input.parcel_id)
  await tools.capture.save('sale', response)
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
