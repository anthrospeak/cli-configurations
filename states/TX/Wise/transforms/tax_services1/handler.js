const endpoint = 'https://services1.arcgis.com/bYwPXLF6B338QSdx/arcgis/rest/services/New_Fairview_Parcels/FeatureServer/2/query'
const text = v => String(v ?? '').trim().replace(/\s+/g, ' ')
const clean = v => text(v).toUpperCase()
const validId = v => typeof v === 'string' && /^[1-9]\d{0,9}$/.test(v)

function situs(line, city, zip, legal) {
  const m = /^([1-9]\d*[A-Z]?) (?:([NS][EW]?|[EW]) )?([A-Z0-9][A-Z0-9 .'-]*?)(?: (?:#\s*|(?:APT|UNIT|STE|SUITE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(clean(line))
  if (!m) throw Error('Expected a numbered property street')
  const [, number, pre, raw, unit] = m
  const suffix = / (ST|RD|DR|LN|AVE|BLVD|PL|TRL|CT|CV|WAY|CIR|TER|PKWY|LOOP|HWY|EXPY)$/.exec(raw)
  const name = suffix ? raw.slice(0, suffix.index) : raw
  const route = /^(?:FM|CR|PR|PRIVATE ROAD|SH|(?:BUS )?HWY|STATE HIGHWAY|COUNTY ROAD) (\d+[A-Z]?)$/.exec(name)
  const postal = /^(7[5-9]\d{3})(?:-?(\d{4}))?$/.exec(zip)
  const invalid = /\b(?:NULL|UNLOCATED|NOT PROVIDED|NOT KNOWN|MULTIPLE|VARIOUS|MISSING|N[ .-]?A|T[ .-]?B[ .-]?D|UNKNOWN|UNK|UNNAMED|UNASSIGNED|TBD|INVALID|UNAVAILABLE|NONE|PENDING|UNDETERMINED|UNADDRESSED|CONFIDENTIAL|REDACTED|PLACEHOLDER|VACANT|TEST|NO (?:ADDRESS|SITUS|NAME|STREET)|NOT (?:ASSIGNED|APPLICABLE|AVAILABLE))\b|^X+$/
  if ([name, city, unit || ''].some(x => invalid.test(x)) || /^0+$/.test(unit) ||
      /^9{5,}/.test(number) || !/[A-Z]/.test(name) || (!route && /\b(?:[NS][EW]?|[EW]|APARTMENT|APT|UNIT|STE|SUITE|BLDG|BUILDING|LOT|PMB|P\.?O\.? BOX|ST|RD|DR|LN|AVE|CT|BLVD)\b/.test(name)) ||
      (city && !/^[A-Z][A-Z '-]+$/.test(city)) || (zip && !postal))
    throw invalidSourceRecord;
  if ((/\bCONDO(?:S|MINIUMS?)?\b/.test(legal) && !unit) ||
      [...legal.matchAll(/\b(?:APT|UNIT|SUITE) #?([A-Z0-9-]+)/g)].some(x => x[1] !== unit))
    throw invalidSourceRecord;
  return {
    country_code: 'US', county_name: 'Wise', state_code: 'TX', city_name: city || null,
    postal_code: postal?.[1] || null, plus_four_postal_code: postal?.[2] || null,
    street_number: number, street_pre_directional_text: pre || null, street_name: name,
    street_suffix_type: suffix ? suffix[1][0] + suffix[1].slice(1).toLowerCase() : null,
    street_post_directional_text: null, route_number: route?.[1] || null, unit_identifier: unit || null,
  }
}


function query(id) {
  return {
    where: ["County='Wise' AND prop_id=" + id], outFields: ['*'], returnGeometry: ['true'],
    returnCentroid: ['true'], outSR: ['4326'], f: ['json'],
  }
}
const validPoint = (x, y) => Number.isFinite(x) && Number.isFinite(y) &&
  x > -97.94 && x < -97.35 && y > 32.97 && y < 33.46

function parcel(data, id) {
  if (!validId(id) || data.error || data.exceededTransferLimit || !Array.isArray(data.features) ||
      data.features.length !== 1 || data.spatialReference?.wkid !== 4326 || data.geometryType !== 'esriGeometryPolygon')
    throw invalidSourceRecord;
  const { attributes: a, centroid: coords, geometry } = data.features[0]
  if (!coords || !validPoint(coords.x, coords.y) || !geometry?.rings?.length ||
      geometry.rings.some(ring => !Array.isArray(ring) || ring.length < 4 ||
        ring.some(([x,y]) => !validPoint(x,y)) || ring[0][0] !== ring.at(-1)[0] || ring[0][1] !== ring.at(-1)[1]))
    throw invalidSourceRecord;
  // The New Fairview layer spans two counties. Its geometry is clipped to
  // city limits and the ETJ. Never use the clipped area as a legal acreage.
  if (a.County !== 'Wise' || !Number.isSafeInteger(a.prop_id) || String(a.prop_id) !== id ||
      !/^[A-Z0-9]{5}\.[A-Z0-9]{4}\.[A-Z0-9]{2}$/.test(a.geo_id) || a.ownerperct !== 100 ||
      !text(a.entitycd).split(',').includes('WIS') || !Number.isInteger(a.owner_tax_) ||
      a.owner_tax_ < 1900 || a.owner_tax_ > new Date().getUTCFullYear() + 1)
    throw invalidSourceRecord;
  const legal = [a.legal_desc, a.legal_de_1, a.legal_de_2].map(text).filter(Boolean).join(' ')
  const line = [a.situs_num, a.situs_stre, a.situs_st_1, a.situs_st_2].map(clean).filter(Boolean).join(' ')
  const city = clean(a.situs_city)
  const zip = text(a.situs_zip)
  const full = [line, city ? city + ',' : '', 'TX', zip].filter(Boolean).join(' ')
  if (clean(a.situs_stat) !== 'TX' || !clean(a.situs_st_1) || clean(a.situs_full) !== full ||
      (zip && zip !== '0' && !/^76\d{3}(-\d{4})?$/.test(zip))) throw Error('Conflicting situs components')
  const address = situs(line, city, zip === '0' ? '' : zip, clean(legal))
  if (address.street_number !== clean(a.situs_num) || clean(address.street_pre_directional_text) !== clean(a.situs_stre) ||
      (clean(a.situs_st_2) && clean(address.street_suffix_type) !== clean(a.situs_st_2)))
    throw invalidSourceRecord;
  const block = text(a.Block)
  if (![a.land_val, a.imprv_val, a.market].every(v => Number.isSafeInteger(v) && v >= 0) ||
      !a.market || a.land_val + a.imprv_val !== a.market) throw Error('Missing or conflicting valuation')
  return { a, coords, legal, address, block }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (captures.length !== 1 || captures[0].name !== 'parcel') throw invalidSourceRecord;
  const request = captures[0].request
  const data = JSON.parse(await readCapture('parcel'))
  const feature = data.features?.[0]
  const id = String(feature?.attributes?.prop_id)
  const { a, coords, legal, address, block } = parcel(data, id)
  const q = request.multiValueQueryString
  const expected = query(id)
  if (request.method !== 'GET' || request.url !== endpoint || Object.keys(q).length !== Object.keys(expected).length ||
      Object.entries(expected).some(([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v[0]))
    throw Error('Parcel and capture request disagree')
  const property = { parcel_identifier: id, property_legal_description_text: legal || null,
    property_type: address.unit_identifier && /\bCONDO(?:S|MINIUMS?)?\b/i.test(legal) ? 'Unit' : 'LandParcel' }
  if (/^[1-9]\d*(?:\.0+)?$/.test(text(a.livarea))) property.livable_floor_area = String(Number(a.livarea))
  if (text(a.statecode) === 'A1') property.property_usage_type = 'Residential'
  const lot = /\bLOT ([A-Z0-9-]+)\b/.exec(legal)?.[1]
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.parcel)
  await emit('property', property)
  await emit('normalized_address', address)
  await link('property_has_address', 'property', 'normalized_address')
  if (coords || block || lot) {
    await emit('location', { township: null, range: null, section: null, block: block || null, lot: lot || null,
      latitude: coords?.y, longitude: coords?.x })
    await link('property_has_location', 'property', 'location')
  }
  await emit('file', { name: 'New Fairview Wise parcel ' + id, original_url: input.captures.sourceUrl.replaceAll('*', '%2A') })
  await link('property_has_file', 'property', 'file')

  await emit('tax', { tax_year: a.owner_tax_, property_land_amount: a.land_val,
    property_building_amount: a.imprv_val, property_market_value_amount: a.market,
    monthly_tax_amount: null, period_start_date: null, period_end_date: null })
  await link('property_has_tax', 'property', 'tax')
  await link('tax_has_file', 'tax', 'file')
  if (/\bHS\b/.test(clean(a.exemption))) {
    await emit('tax_exemption', { tax_year: a.owner_tax_, exemption_type: 'Homestead' })
    await link('tax_has_exemptions', 'tax', 'tax_exemption')
  }
  for (const code of new Set(text(a.entitycd).split(','))) {
    if (!/^[A-Z0-9]+$/.test(code)) throw Error('Invalid taxing entity')
    const ref = 'tax_authority_' + code.toLowerCase()
    const category = code === text(a.School) ? 'School District' : code === text(a.City) ? 'Municipal' : null
    await emit('tax_authority', { authority_account_identifier: code, authority_name: null, authority_category: category }, ref)
    // The Tax group permits a single authority edge. The named school
    // field identifies one of the entity codes explicitly.
    if (category === 'School District') {
      await link('tax_has_authority', 'tax', ref)
      await link('property_has_tax_authority', 'property', ref)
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
