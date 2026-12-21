const endpoint = 'https://services1.arcgis.com/PLOR6Lqgjdua9pO5/arcgis/rest/services/WCAD2025/FeatureServer/1/query'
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
    where: ['pacs_id=' + id], outFields: ['*'], returnGeometry: ['true'],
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
  if (String(a.pacs_id) !== id || a.ID !== a.pacs_id || !Number.isSafeInteger(a.ID) ||
      !clean(a.GEO_ID) || a.GEO_ID !== a.TEMP_GEOID || text(a.udi_parent) ||
      a.Link !== 'https://esearch.wise-cad.com/Property/View/' + id)
    throw Error('Inconsistent Decatur parcel identifiers')
  const legal = text(a.Legal)
  const acres = /(?:^| )(\d*\.?\d+) ACRES\b/i.exec(legal)?.[1]
  if (acres && Number(acres) !== a.Legal_Acres) throw Error('Inconsistent legal acreage')
  const street = clean(a.Situs_Address).replace(/ TX 0$/, '')
  const address = situs(street, '', '', clean(legal))
  if ((!address.street_suffix_type && !address.route_number) || /\bTX\b/.test(street))
    throw Error('Unsupported Decatur situs')
  const lot = /\bLOT ((?:PT )?[A-Z0-9-]+(?: & [A-Z0-9-]+)*)\b/.exec(legal)?.[1]
  const block = /\bBL(?:OC)?K ((?:PT )?[A-Z0-9-]+)\b/.exec(legal)?.[1]
  const subdivision = /(?:^| BLK (?:PT )?[A-Z0-9-]+ )([A-Z][A-Z -]+(?: PH\w+)?)(?: \.?\d+(?:\.\d+)? ACRES|$)/.exec(legal)?.[1]
  return { a, coords, legal, address, lot, block, subdivision }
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
