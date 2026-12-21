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
    throw Error('Invalid or ambiguous situs')
  if ((/\bCONDO(?:S|MINIUMS?)?\b/.test(legal) && !unit) ||
      [...legal.matchAll(/\b(?:APT|UNIT|SUITE) #?([A-Z0-9-]+)/g)].some(x => x[1] !== unit))
    throw Error('Unresolved property unit')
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
    throw Error('Missing or ambiguous Wise parcel')
  const { attributes: a, centroid: coords, geometry } = data.features[0]
  if (!coords || !validPoint(coords.x, coords.y) || !geometry?.rings?.length ||
      geometry.rings.some(ring => !Array.isArray(ring) || ring.length < 4 ||
        ring.some(([x,y]) => !validPoint(x,y)) || ring[0][0] !== ring.at(-1)[0] || ring[0][1] !== ring.at(-1)[1]))
    throw Error('Invalid parcel geometry')
  // The New Fairview layer spans two counties. Its geometry is clipped to
  // city limits and the ETJ. Never use the clipped area as a legal acreage.
  if (a.County !== 'Wise' || !Number.isSafeInteger(a.prop_id) || String(a.prop_id) !== id ||
      !/^[A-Z0-9]{5}\.[A-Z0-9]{4}\.[A-Z0-9]{2}$/.test(a.geo_id) || a.ownerperct !== 100 ||
      !text(a.entitycd).split(',').includes('WIS') || !Number.isInteger(a.owner_tax_) ||
      a.owner_tax_ < 1900 || a.owner_tax_ > new Date().getUTCFullYear() + 1)
    throw Error('Inconsistent Wise roll identity')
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
    throw Error('Ambiguous situs')
  const block = text(a.Block)
  if (![a.land_val, a.imprv_val, a.market].every(v => Number.isSafeInteger(v) && v >= 0) ||
      !a.market || a.land_val + a.imprv_val !== a.market) throw Error('Missing or conflicting valuation')
  return { a, coords, legal, address, block }
}

async function acquireParcel({ input, params, tools }) {
  if (!input || Array.isArray(input) || Object.keys(input).length !== 1 ||
      !Object.hasOwn(input, 'parcel_id') || !validId(input.parcel_id) || Object.keys(params || {}).length)
    throw Error('Expected only a string parcel_id')
  const reply = await tools.http.request({ method: 'GET', url: endpoint, multiValueQueryString: query(input.parcel_id) })
  if (reply.status !== 200) throw Error('Wise map HTTP ' + reply.status)
  parcel(reply.json(), input.parcel_id)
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
