const url = 'https://services9.arcgis.com/NENkjkswKTzMfG3A/arcgis/rest/services/County_Parcels_-_Public_View/FeatureServer/0/query'
const text = x => String(x ?? '').trim().toUpperCase().replace(/\s+/g, ' ')
const valid = id => typeof id === 'string' && /^\d{3}-\d{3}-\d{3}-\d{3}$/.test(id) && !/^[0-]+$/.test(id)
function query(id) {
  return {
    where: ["Apn='" + id + "'"], outFields: ['*'], f: ['json'],
    outSR: ['4326'], returnGeometry: ['true'], returnCentroid: ['true'],
  }
}

function situs(p) {
  const number = text(p.StreetNum), name = text(p.StreetName), type = text(p.StreetType)
  const dir = text(p.StreetDir)
  const invalid = /\b(?:NO ADDRESS|NO SITUS|NO STREET|UNKNOWN|UNASSIGNED|UNNAMED|UNAVAILABLE|TBD|TBA|N A|NA|NONE|NULL|VACANT|NOT ASSIGNED|NOT AVAILABLE|NOT PROVIDED|NOT APPLICABLE|UNSPECIFIED|UNK|UNDETERMINED|VARIOUS|MULTIPLE|PLACEHOLDER|INVALID|TEST|PRIVATE|REDACTED|P O BOX|PO BOX|XXX+)\b/
  const aliases = { WY:'Way', AV:'Ave', BL:'Blvd', RDG:'Rdg' }
  const suffix = aliases[type] ?? 'St Ave Dr Way Ct Pl Blvd Rd Ln Cir Ter Loop Hwy Trl Pkwy Path Plz Aly Sq Row Walk Run Pass Cv'.split(' ').find(t => t.toUpperCase() === type)
  if (!/^[1-9]\d*[A-Z]?$/.test(number) || !/^[A-Z0-9 '-]+$/.test(name) || !/[A-Z]/.test(name) ||
      invalid.test(name) || /\b(?:APT|STE|SUITE|UNIT|SPACE|BLDG|LOT|N|S|E|W|NW|SW|NE|SE)\b/.test(name) ||
      (dir && !/^(N|S|E|W|NE|NW|SE|SW)$/.test(dir)) || (type && !suffix))
    throw Error('Missing or invalid Placer situs components')

  // The component columns omit suites and apartments. Reconcile both formatted versions.
  const line = text(p.FormattedSitus1), locality = text(p.FormattedSitus2)
  const unit = / (?:#\s*|(?:APT|UNIT|STE|SUITE|SPACE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(line)
  const base = unit ? line.slice(0, unit.index) : line
  const city = /^([A-Z][A-Z '-]*) CA(?: (9[0-6]\d{3})(?:-(\d{4}))?)?$/.exec(locality)
  if (!city || invalid.test(city[1]) || text(p.SitusZip) !== (city[2] ?? '') ||
      text(p.SitusAddressFull) !== line + ' ' + locality ||
      (unit && (invalid.test(unit[1]) || /^0+$/.test(unit[1]))))
    throw Error('Conflicting full address, unit or postal code')
  const pre = [number, dir, name, type].filter(Boolean).join(' ')
  const post = [number, name, type, dir].filter(Boolean).join(' ')
  if (base !== pre && base !== post) throw Error('Unresolved street or unit discrepancy')
  return {
    street_number: number, street_name: name, street_suffix_type: suffix ?? null,
    street_pre_directional_text: dir && base === pre ? dir : null,
    street_post_directional_text: dir && base !== pre ? dir : null,
    unit_identifier: unit?.[1] ?? null, route_number: null,
    city_name: city[1], county_name: 'Placer', state_code: 'CA', country_code: 'US',
    postal_code: city[2] ?? null, plus_four_postal_code: city[3] ?? null,
  }
}

function parcel(data, id) {
  if (!valid(id) || !Array.isArray(data.features) || data.error || data.exceededTransferLimit || !data.features?.length ||
      data.spatialReference?.wkid !== 4326 || data.geometryType !== 'esriGeometryPolygon')
    throw Error('Missing, incomplete or unexpected parcel response')
  const first = data.features[0]
  // Some polygons are repeated with different ArcGIS object IDs. Compare all other evidence.
  const signature = f => JSON.stringify(f, (k, v) => k === 'ObjectID' || k === 'GlobalID' ? undefined : v)
  if (data.features.some(f => signature(f) !== signature(first))) throw Error('Conflicting parcel rows')
  const p = first.attributes
  if (p.Apn !== id || p.FeeParcel !== id.replaceAll('-', '') || p.Asmt !== p.FeeParcel ||
      p.Book !== id.slice(0, 3) || p.BookPage !== id.slice(0, 7) || p.AsmtStatus !== 'A')
    throw Error('Conflicting or inactive Placer assessment')
  return { p, site: situs(p), geometry: first.geometry, centroid: first.centroid }
}

async function acquireParcel({ input, tools, params }) {
  if (!input || Array.isArray(input) || Object.keys(input).join() !== 'parcel_id' ||
      !valid(input.parcel_id) || Object.keys(params ?? {}).length)
    throw Error('Expected only a Placer parcel_id in 000-000-000-000 format')
  const response = await tools.http.request({ url, method: 'GET', multiValueQueryString: query(input.parcel_id) })
  if (response.status !== 200) throw Error('Parcel service HTTP ' + response.status)
  parcel(response.json(), input.parcel_id)
  await tools.capture.save('parcel', response)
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
