const base = 'https://assessormap.bernco.gov/server/rest/services/GIS/'
const current = base + 'Public_Assessor_Parcels/MapServer/0/query'
const clean = value => String(value ?? '').trim().toUpperCase().replace(/\s+/g, ' ')
const placeholder = /\b(?:UNK|UNKNOWN|UNDETERMINED|NOT PROVIDED|NO NAME|TBD|TBA|NONE|NULL|UNDEFINED|N\/?A|UNASSIGNED|UNNAMED|UNADDRESSED|UNAVAILABLE|VACANT|VARIOUS|MULTIPLE|NO (?:ADDRESS|SITUS|STREET)|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE)|PENDING|P\.? ?O\.? BOX)\b/

function situs(a) {
  const number = clean(a.SITUSNUM), road = clean(a.SITUSSTR), suffix = clean(a.SITUSSTRTY)
  const post = clean(a.SITUSDIREC), city = clean(a.SITUSCITY), state = clean(a.SITUSSTATE)
  const zip = clean(a.SITUSZIP), plus = clean(a.SITUSZIP2)
  const street = clean(a.SITUSADD), locality = clean(a.SITUSADD2)
  const line = [number, road, suffix, post].filter(Boolean).join(' ')
  const tail = /^(?: (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9][A-Z0-9-]*))?$/.exec(street.slice(line.length))
  if (!/^[1-9]\d*[A-Z]?$/.test(number) || !/^[A-Z0-9 '.-]+$/.test(road) || !/[A-Z]/.test(road) ||
      /\b(?:UNIT|APT|STE|SUITE|BLDG|LOT)\b/.test(road) || !/^[A-Z]*$/.test(suffix) ||
      (post && !/^(?:N|E|S|W|NE|NW|SE|SW)$/.test(post)) || !/^[A-Z][A-Z '-]+$/.test(city) ||
      state !== 'NM' || !/^8[78]\d{3}$/.test(zip) || (plus && !/^\d{4}$/.test(plus)) ||
      placeholder.test(street + ' ' + city) || (tail?.[1] && /^0+$/.test(tail[1])) || !street.startsWith(line) || !tail ||
      (clean(a.TXTUNIT) && clean(a.TXTUNIT) !== tail[1]) || clean(a.TXTBLDG) || clean(a.TXTFLR) ||
      locality !== city + ' ' + state + ' ' + zip + (plus ? '-' + plus : ''))
    throw invalidSourceRecord;
  const parts = road.split(' ')
  const pre = parts.length > 1 && /^(N|E|S|W|NE|NW|SE|SW)$/.test(parts[0]) ? parts.shift() : null
  if (!/[A-Z]/.test(parts.join(' '))) throw Error('Missing street')
  return {
    street_number: number, street_name: parts.join(' '), street_pre_directional_text: pre,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_post_directional_text: post || null, unit_identifier: tail[1] || null,
    city_name: city, state_code: state, county_name: 'Bernalillo', country_code: 'US',
    postal_code: zip, plus_four_postal_code: plus || null, route_number: null,
  }
}

function property(a) {
  const legal = a.LEGALDESC?.trim()
  const result = {
    parcel_identifier: a.UPC, property_type: 'LandParcel',
    property_legal_description_text: legal && !/^(?:NONE|UNKNOWN|N\/A|0|-)$/.test(legal) ? legal : null,
  }
  const use = clean(a.LUC_MSG)
  if (/^RESIDENTIAL\b/.test(use) && clean(a.VALCLASS) === 'RES') result.property_usage_type = 'Residential'
  if (use === 'RESIDENTIAL IMPROVED') result.build_status = 'Improved'
  const years = [...new Set([a.DWEL_YRBLT, a.COM_YRBLT].filter(y => y && Number.isInteger(y)))]
  if (years.length > 1) throw invalidSourceRecord;
  if (years.length === 1 && years[0] >= 1600 && years[0] <= Number(a.TAXYR))
    result.property_structure_built_year = years[0]
  return result
}

function read(captures, readCaptureBytes, name, url) {
  const request = captures.find(c => c.name === name)?.request
  const data = JSON.parse(readCaptureBytes(name).toString())
  const a = data.features?.[0]?.attributes, q = request?.multiValueQueryString
  if (request?.method !== 'GET' || request.url !== url || data.error || data.exceededTransferLimit ||
      !Array.isArray(data.features) || data.features.length !== 1 || typeof a?.UPC !== 'string' ||
      !/^[1-9]\d{17}$/.test(a.UPC) || q?.where?.length !== 1 || q.where[0] !== "UPC='" + a.UPC + "'" ||
      q.outFields?.join() !== '*' || typeof a.TAXYR !== 'string' || !/^20\d\d$/.test(a.TAXYR) ||
      (url === current && (a.TXTUPC !== a.UPC || a.DUPL !== 0)))
    throw invalidSourceRecord;
  return { request, data, a, site: situs(a) }
}

async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const { request, data, a, site } = read(captures, readCaptureBytes, 'parcel', current)
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function source(name, capture, req) {
    await writeJson(name, req)
    await link('source_http_request_has_source_document', name, input.capture_documents[capture])
  }
  async function entity(type, fields, name = type, origin = 'source_http_request') {
    await writeJson(name, fields)
    await link(type + '_has_source_http_request', name, origin)
  }
  await source('source_http_request', 'parcel', request)
  await entity('property', property(a))
  await entity('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  const rings = data.features[0].geometry?.rings, ring = rings?.[0]
  if (data.geometryType !== 'esriGeometryPolygon' || data.spatialReference?.wkid !== 4326 ||
      rings?.length !== 1 || !Array.isArray(ring) || ring.length < 4 ||
      ring.some(([x,y]) => !Number.isFinite(x) || !Number.isFinite(y) ||
        x < -107.3 || x > -106 || y < 34.7 || y > 35.4) ||
      ring[0][0] !== ring.at(-1)[0] || ring[0][1] !== ring.at(-1)[1])
    throw invalidSourceRecord;
  // Compute a representative parcel location from the small geographic ring.
  // Shift to a local origin for numerical stability. Never use the projected
  // X_Coord / Y_Coord as longitude / latitude.
  const [x0, y0] = ring[0]
  let area = 0, dx = 0, dy = 0
  for (let i = 1; i < ring.length; i++) {
    const [x, y] = ring[i - 1], [u, v] = ring[i]
    const cross = (x - x0) * (v - y0) - (u - x0) * (y - y0)
    area += cross
    dx += (x + u - 2 * x0) * cross
    dy += (y + v - 2 * y0) * cross
  }
  if (!area) throw invalidSourceRecord;
  const longitude = x0 + dx / (3 * area), latitude = y0 + dy / (3 * area)
  let inside = false
  for (let i = 1; i < ring.length; i++) {
    const [x, y] = ring[i - 1], [u, v] = ring[i]
    if ((y > latitude) !== (v > latitude) && longitude < (u - x) * (latitude - y) / (v - y) + x)
      inside = !inside
  }
  if (!inside) throw Error('Centroid outside parcel')
  const plat = /^LOT ([A-Z0-9-]+) BLK ([A-Z0-9-]+) /.exec(clean(a.LEGALDESC))
  await entity('location', { lot: plat?.[1] ?? null, block: plat?.[2] ?? null,
    latitude, longitude, section: null, township: null, range: null })
  await link('property_has_location', 'property', 'location')

  const previous = read(captures, readCaptureBytes, 'roll2025', base + 'Public_Tax_2025/MapServer/0/query')
  if (captures.length !== 2 || previous.a.UPC !== a.UPC || previous.a.TAXYR !== '2025' ||
      Number(a.TAXYR) <= 2025 || JSON.stringify(previous.site) !== JSON.stringify(site))
    throw invalidSourceRecord;
  await source('source_http_request_2025', 'roll2025', previous.request)
  await link('normalized_address_has_source_http_request', 'normalized_address', 'source_http_request_2025')
  for (const [r, req, origin] of [[a, request, 'source_http_request'],
       [previous.a, previous.request, 'source_http_request_2025']]) {
    const amounts = [r.LANDVALUE, r.AGVALUE, r.IMPTVALUE, r.TOTVALUE, r.LANDTXBLE, r.IMPTTXBLE,
      r.TOTTXBLE, r.HOHEXEMP, r.VETEXEMP, r.OTHEREXEMP, r.TOTALEXEMP, r.NETTAXABLE]
    if (!amounts.every(n => Number.isFinite(n) && n >= 0) ||
        r.LANDVALUE + r.IMPTVALUE !== r.TOTVALUE ||
        r.LANDTXBLE + r.IMPTTXBLE !== r.TOTTXBLE ||
        r.HOHEXEMP + r.VETEXEMP + r.OTHEREXEMP !== r.TOTALEXEMP ||
        r.TOTTXBLE - r.TOTALEXEMP !== r.NETTAXABLE)
      throw Error('Incomplete or inconsistent assessment values')
    const year = Number(r.TAXYR), file = 'file_' + year, tax = 'tax_' + year
    const query = Object.entries(req.multiValueQueryString)
      .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/'/g, '%27').replace(/\*/g, '%2A')).join('&')
    await entity('file', { name: 'Bernalillo County assessment ' + year + ' UPC ' + r.UPC,
      original_url: req.url + '?' + query }, file, origin)
    await link('property_has_file', 'property', file)
    // TOTVALUE is a full roll valuation, not necessarily an uncapped market value.
    await entity('tax', {
      tax_year: year, property_land_amount: r.LANDVALUE, property_building_amount: r.IMPTVALUE,
      agricultural_valuation_amount: r.AGVALUE, property_assessed_value_amount: r.TOTTXBLE,
      property_exemption_amount: r.TOTALEXEMP, property_taxable_value_amount: r.NETTAXABLE,
      monthly_tax_amount: null, period_start_date: null, period_end_date: null,
    }, tax, origin)
    await link('property_has_tax', 'property', tax)
    await link('tax_has_file', tax, file)
    // Head-of-family relief is not labelled a homestead exemption.
    // The Tax group permits one exemption link in total. Attach a single
    // unambiguous current exemption and retain totals for every year.
    const active = ['HOHEXEMP', 'VETEXEMP', 'OTHEREXEMP'].filter(key => r[key] > 0)
    if (r === a && active.length === 1) {
      const field = active[0]
      const name = 'tax_exemption_' + year + '_' + field.toLowerCase()
      await entity('tax_exemption', { tax_year: year, exemption_value: r[field],
        exemption_type: field === 'VETEXEMP' ? 'Wid/Vet/Dis' : null }, name, origin)
      await link('tax_has_exemptions', tax, name)
    }
  }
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
