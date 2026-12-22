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
    throw Error('Expected one Grayson CAD parcel matching all identifiers')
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
    throw Error('Missing, ambiguous or placeholder Grayson CAD situs')
  const legal = upper(a.LegalDescription)
  if (/\b(?:CONDO(?:S|MINIUMS?)?|UNIT|APT|SUITE)\b/.test(legal)) {
    const units = [...legal.matchAll(/\b(?:UNIT|APT|SUITE)\s+#?([A-Z0-9-]+)/g)]
    if (!unit || units.some(m => m[1] !== unit[1])) throw Error('Missing or conflicting condo unit')
  }
  return {
    country_code: 'US', state_code: 'TX', county_name: 'Grayson', city_name: city || null,
    postal_code: zip?.[1] || null, plus_four_postal_code: zip?.[2] || null,
    street_number: number, street_name: street, street_pre_directional_text: pre || null,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_post_directional_text: null, route_number: route?.[1] || null, unit_identifier: unit?.[1] || null,
  }
}

async function acquireParcel({ input, params, tools }) {
  if (!input || Array.isArray(input) || Object.keys(input).length !== 1 ||
      !Object.hasOwn(input, 'parcel_id') || !validId(input.parcel_id) || Object.keys(params || {}).length)
    throw Error('Expected only a Grayson CAD parcel_id string')
  const reply = await tools.http.request({ method: 'GET', url: endpoint, multiValueQueryString: query(input.parcel_id) })
  if (reply.status !== 200) throw Error('Grayson CAD HTTP ' + reply.status)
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
