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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
  const address = site(a)
  const amount = a.SummaryLastSaleAmt
  const stamp = a.SummaryLastSaleDate
  if (!Number.isSafeInteger(stamp) || stamp <= 0 || stamp % 86400000 !== 0 || stamp >= Date.UTC(2100, 0, 1) ||
      (amount != null && (!Number.isFinite(amount) || amount < 0))) throw invalidSourceRecord;
  const history = { ownership_transfer_date: new Date(stamp).toISOString().slice(0, 10) }
  if (amount > 0) history.purchase_price_amount = amount
  const rings = feature.geometry?.rings
  if (data.spatialReference?.wkid !== 4326 || data.geometryType !== 'esriGeometryPolygon' ||
      !Array.isArray(rings) || rings.length !== 1 || !Array.isArray(rings[0]) || rings[0].length < 4 ||
      rings[0].some(p => !Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite) ||
        p[0] < -83.3 || p[0] > -83 || p[1] < 42.45 || p[1] > 42.7) ||
      rings[0][0].join() !== rings[0].at(-1).join()) throw invalidSourceRecord;
  return { address, history, ring: rings[0] }
}
// Planar area centroid of the captured WGS84 ring. Shift the origin
// to the first vertex to avoid cancellation on small lots.
function centroid(ring) {
  const [lon, lat] = ring[0]
  let area2 = 0, x = 0, y = 0
  for (let i = 1; i < ring.length; i++) {
    const x0 = ring[i - 1][0] - lon, y0 = ring[i - 1][1] - lat
    const x1 = ring[i][0] - lon, y1 = ring[i][1] - lat
    const cross = x0 * y1 - x1 * y0
    area2 += cross
    x += (x0 + x1) * cross
    y += (y0 + y1) * cross
  }
  if (!area2) throw Error('Degenerate parcel boundary')
  return { longitude: lon + x / (3 * area2), latitude: lat + y / (3 * area2) }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const req = captures[0]?.request
  const q = req?.multiValueQueryString
  const id = /^KEYPIN='(\d{10})'$/.exec(q?.where?.[0])?.[1]
  const expected = query(id)
  if (captures.length !== 1 || captures[0].name !== 'sale' || req?.url !== url || req.method !== 'GET' ||
      !valid(id) || Object.keys(q).length !== Object.keys(expected).length ||
      Object.keys(expected).some(k => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== expected[k][0]) ||
      [input.captures.request_identifier, input.parcel?.parcel_identifier, input.parcel_id].some(v => v != null && v !== id))
    throw invalidSourceRecord;
  const { address, history, ring } = sale(JSON.parse(await readCapture('sale')), id)
  const source = 'source_http_request_sale'
  let seq = 0
  const link = (type, from, to) => writeRelationship({ name: 'rel_' + ++seq, type, from, to })
  async function save(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, source)
  }
  await writeJson(source, req)
  await link('source_http_request_has_source_document', source, input.capture_documents.sale)
  await save('property', { parcel_identifier: id, property_type: 'LandParcel', property_legal_description_text: null })
  await save('normalized_address', address)
  await save('location', { ...centroid(ring), township: null, range: null, section: null, block: null })
  await save('sales_history', history)
  const original = url + '?where=KEYPIN%3D%27' + id + '%27&outFields=' + encodeURIComponent(fields) +
    '&returnGeometry=true&outSR=4326&f=json'
  await save('file', { name: 'Troy tax parcel last sale ' + id, original_url: original })
  await link('property_has_address', 'property', 'normalized_address')
  await link('property_has_location', 'property', 'location')
  await link('property_has_sales_history', 'property', 'sales_history')
  await link('property_has_file', 'property', 'file')
  await link('sales_history_has_file', 'sales_history', 'file')
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input

  // Validate the complete record before any host writes. Host failures propagate.
  const pending = []
  try {
    await mapPreparedRecord({
      ...context, input,
      writeJson: (...args) => { pending.push(['writeJson', args]) },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]) },
    })
  } catch (error) {
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
