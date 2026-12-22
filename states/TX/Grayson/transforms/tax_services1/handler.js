const endpoint = 'https://services1.arcgis.com/EVxyUkKpll765a5X/arcgis/rest/services/Grayson_Appraisal_Parcel_Map_WFL1/FeatureServer/13/query'
const validId = id => typeof id === 'string' && /^[1-9]\d{0,9}$/.test(id)
const text = value => (value ?? '').trim().replace(/\s+/g, ' ')
const upper = value => text(value).toUpperCase()

// Request public parcel evidence without internal owner keys or editor metadata.
const fields = [
  'GeoId,OwnerName,LegalDescription,TractOrLot,AbsSubdvCode',
  'DeedDate,DeedVolume,DeedPage,DeedNumber,LegalAcreage',
  'NeighborhoodCode,School,City,County,NextAppraisalDate',
  'LandValue,ImprovementValue,MarketValue,Block,MapId',
  'SitusNumber,SitusStreetPrefix,SitusStreet,SitusStreetSufix',
  'SitusCity,SitusState,SitusZip,SitusDisplay,PercentOwnership',
  'IsWebSuppressed,IsConfidential,AddressLine1,AddressLine2,AddressLine3',
  'AddressCity,AddressState,AddressZip,DeedSequence,Year',
  'PropertyId,PropertyNumber,prop_id_text,ObjectID_1,GlobalID,Shape__Area,Shape__Length',
].join(',')

function query(id) {
  return {
    where: ['PropertyId=' + id + ' AND IsConfidential=0 AND IsWebSuppressed=0'],
    outFields: [fields], returnGeometry: ['true'],
    returnCentroid: ['true'], outSR: ['4326'], f: ['json'],
  }
}

function parcel(data, id) {
  const a = data.features?.[0]?.attributes
  if (!validId(id) || data.error || data.exceededTransferLimit || !Array.isArray(data.features) ||
      data.features.length !== 1 || !Number.isSafeInteger(a?.PropertyId) ||
      String(a.PropertyId) !== id || a.prop_id_text !== id || a.PropertyNumber !== id || text(a.County) !== 'GRA' ||
      a.IsConfidential !== 0 || a.IsWebSuppressed !== 0 ||
      Object.keys(a).some(key => !fields.split(',').includes(key)))
    throw invalidSourceRecord;
  return a
}

// Address* belongs to the owner. SitusStreet often omits the street type entirely.
function situs(a) {
  const number = upper(a.SitusNumber)
  const pre = upper(a.SitusStreetPrefix)
  let suffix = upper(a.SitusStreetSufix)
  const city = upper(a.SitusCity)
  const zip = /^(\d{5})(?:-?(\d{4}))?$/.exec(text(a.SitusZip))
  const raw = upper(a.SitusStreet)
  const display = upper(a.SitusDisplay)
  if (display && display !== [number, pre, raw, suffix].filter(Boolean).join(' '))
    throw Error('Conflicting situs display')
  const unit = / (?:#\s*|(?:APT|UNIT|STE|SUITE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(raw)
  let street = (unit ? raw.slice(0, unit.index) : raw).replace(/ FRWY$/, ' FWY')
  const embedded = / (FWY|ST|RD|DR|LN|CT|CV|AVE|BLVD|TRL|WAY|HWY|LOOP|PL|PKWY|CIR|TER)$/.exec(street)
  if (embedded) {
    if (suffix && suffix !== embedded[1]) throw Error('Conflicting street suffixes')
    suffix = embedded[1]
    street = street.slice(0, embedded.index)
  }
  const route = /^(?:FM|CR|SH|HWY|COUNTY ROAD|STATE HIGHWAY) (\d+[A-Z]?)$/.exec(street)
  const missing = /\b(?:NONE|NA|N A|UNK|UNKNOWN|UNASSIGNED|UNNAMED|UNDEVELOPED|NO STREET|ADDRESS NOT FOUND|PENDING|UNAVAILABLE|TBD|UNDETERMINED|INVALID|VACANT|NULL|REDACTED|CONFIDENTIAL|NO (?:SITUS|ADDRESS|NAME)|NOT (?:AVAILABLE|ASSIGNED|APPLICABLE))\b|^X+$/
  if (!/^[1-9]\d*[A-Z]?$/.test(number) || !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(street) ||
      !/[A-Z]/.test(street) || /\b(?:[NS][EW]?|[EW]|UNIT|SUITE|APT|STE|BLDG|LOT|P\.?O\.? BOX)\b/.test(street) ||
      [street, city, unit?.[1] || ''].some(v => missing.test(v)) || /^0+$/.test(unit?.[1]) ||
      upper(a.SitusState) !== 'TX' || !/^[A-Z][A-Z '-]*$/.test(city) ||
      (text(a.SitusZip) && (!zip || !/^7[56]\d{3}$/.test(zip[1]))) ||
      (pre && !/^(?:[NS][EW]?|[EW])$/.test(pre)) ||
      (suffix && !/^(?:FWY|ST|RD|DR|LN|CT|CV|AVE|BLVD|TRL|WAY|HWY|LOOP|PL|PKWY|CIR|TER)$/.test(suffix)))
    throw invalidSourceRecord;
  const legal = upper(a.LegalDescription)
  if (/\b(?:CONDO(?:S|MINIUMS?)?|UNIT|APT|SUITE)\b/.test(legal)) {
    const units = [...legal.matchAll(/\b(?:UNIT|APT|SUITE)\s+#?([A-Z0-9-]+)/g)]
    if (!unit || units.some(m => m[1] !== unit[1])) throw invalidSourceRecord;
  }
  return {
    country_code: 'US', state_code: 'TX', county_name: 'Grayson', city_name: city || null,
    postal_code: zip?.[1] || null, plus_four_postal_code: zip?.[2] || null,
    street_number: number, street_name: street, street_pre_directional_text: pre || null,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_post_directional_text: null, route_number: route?.[1] || null, unit_identifier: unit?.[1] || null,
  }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (captures.length !== 1 || captures[0].name !== 'parcel') throw invalidSourceRecord;
  const request = captures[0].request
  const data = JSON.parse(await readCapture('parcel'))
  const feature = data.features?.[0]
  const id = feature?.attributes?.prop_id_text
  const a = parcel(data, id)
  const q = request.multiValueQueryString
  const expected = query(id)
  const queryString = Object.entries(expected).map(([key, [value]]) => key + '=' + encodeURIComponent(value).replaceAll('%20', '+')).join('&')
  if (input.captures.sourceUrl !== endpoint + '?' + queryString) throw invalidSourceRecord;
  if (request.method !== 'GET' || request.url !== endpoint || Object.keys(q).length !== Object.keys(expected).length ||
      Object.entries(expected).some(([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v[0]))
    throw Error('Parcel and capture request disagree')
  const address = situs(a)
  if (/\b(?:ST|RD|DR|AVE|LN|CT|BLVD|FWY) \d+/.test(address.street_name))
    throw invalidSourceRecord;
  const legal = text(a.LegalDescription)
  const property = { parcel_identifier: id, property_legal_description_text: legal || null,
    property_type: address.unit_identifier && /\bCONDO(?:S|MINIUMS?)?\b/i.test(legal) ? 'Unit' : 'LandParcel' }
  if (/^[A-Z].*?, (?:BLOCK|LOT) /i.test(legal)) {
    const subdivision = legal.split(/, (?:BLOCK|LOT) /i)[0]
    if (subdivision) property.subdivision = subdivision
  }
  const printedBlock = /, BLOCK ([^,]+),/.exec(legal)?.[1]
  const printedLot = /, LOT ([^,]+)(?:,|$)/.exec(legal)?.[1]
  const block = text(a.Block) || printedBlock
  const lot = text(a.TractOrLot) || printedLot
  if ((printedBlock && printedBlock !== block) || (printedLot && printedLot !== lot))
    throw invalidSourceRecord;
  const coords = feature.centroid
  const validPoint = (x, y) => Number.isFinite(x) && Number.isFinite(y) && x > -97 && x < -96.3 && y > 33.35 && y < 34
  if (data.spatialReference?.wkid !== 4326 || data.geometryType !== 'esriGeometryPolygon' ||
      (coords && !validPoint(coords.x, coords.y))) throw Error('Invalid Grayson CAD coordinates')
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
  await emit('location', { township: null, range: null, section: null, block: block || null, lot: lot || null,
      latitude: coords?.y, longitude: coords?.x })
  await link('property_has_location', 'property', 'location')
  await emit('file', { name: 'Grayson CAD parcel ' + id, original_url: input.captures.sourceUrl })
  await link('property_has_file', 'property', 'file')

  // Year identifies the appraisal roll. Market value is not a bill.
  const year = a.Year
  const values = [a.LandValue, a.ImprovementValue, a.MarketValue]
  if (values.some(v => v != null && (!Number.isFinite(v) || v < 0)) ||
      (values.every(v => v != null) && Math.abs(a.MarketValue - a.LandValue - a.ImprovementValue) > 0.01))
    throw Error('Invalid or inconsistent Grayson appraisal values')
  if (Number.isInteger(year) && year >= 1900 && year <= new Date().getUTCFullYear() + 1 && values.some(v => v != null)) {
    await emit('tax', { tax_year: year, property_building_amount: a.ImprovementValue ?? null,
      property_land_amount: a.LandValue ?? undefined, property_market_value_amount: a.MarketValue ?? undefined,
      monthly_tax_amount: null, period_start_date: null, period_end_date: null })
    await link('property_has_tax', 'property', 'tax')
  }
  else throw Error('Missing Grayson appraisal year or values')
  await link('tax_has_file', 'tax', 'file')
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
