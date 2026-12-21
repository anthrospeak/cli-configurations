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
  const route = /^(?:FM|CR|SH|(?:BUS )?HWY|FM STATE HIGHWAY|STATE HIGHWAY|COUNTY ROAD) (\d+[A-Z]?)$/.exec(name)
  const postal = /^(7[5-9]\d{3})(?:-?(\d{4}))?$/.exec(zip)
  const invalid = /\b(?:NULL|NA|N A|UNKNOWN|UNK|UNNAMED|UNASSIGNED|TBD|INVALID|UNAVAILABLE|NONE|PENDING|UNDETERMINED|UNADDRESSED|CONFIDENTIAL|REDACTED|PLACEHOLDER|VACANT|TEST|NO (?:ADDRESS|SITUS|NAME|STREET)|NOT (?:ASSIGNED|APPLICABLE|AVAILABLE))\b|^X+$/
  if ([name, city, unit || ''].some(x => invalid.test(x)) || /^0+$/.test(unit) ||
      !/[A-Z]/.test(name) || (!route && /\b(?:[NS][EW]?|[EW]|APT|UNIT|STE|SUITE|BLDG|BUILDING|LOT|PMB|P\.?O\.? BOX|ST|RD|DR|LN|AVE|CT|BLVD)\b/.test(name)) ||
      (city && !/^[A-Z][A-Z '-]+$/.test(city)) || (zip && !postal))
    throw invalidSourceRecord;
  if ((/\bCONDO(?:S|MINIUMS?)?\b/.test(legal) && !unit) ||
      [...legal.matchAll(/\b(?:APT|UNIT|SUITE) #?([A-Z0-9-]+)/g)].some(x => x[1] !== unit))
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
  return iso
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (captures.length !== 1 || captures[0].name !== 'parcel') throw invalidSourceRecord;
  const request = captures[0].request
  const data = JSON.parse(await readCapture('parcel'))
  const feature = data.features?.[0]
  const geo = request.multiValueQueryString?.where?.[0]?.startsWith('geo_id=')
  const id = geo ? feature?.attributes?.geo_id : String(feature?.attributes?.prop_id)
  const a = parcel(data, id)
  const q = request.multiValueQueryString
  const expected = query(id)
  if (request.method !== 'GET' || request.url !== endpoint || Object.keys(q).length !== Object.keys(expected).length ||
      Object.entries(expected).some(([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v[0]))
    throw Error('Parcel and capture request disagree')
  const address = addressOf(a)
  const legal = text(a.legal_desc)
  const property = { parcel_identifier: id, property_legal_description_text: legal || null,
    property_type: address.unit_identifier && /\bCONDO(?:S|MINIUMS?)?\b/i.test(legal) ? 'Unit' : 'LandParcel' }
  if (Number.isInteger(a.yr_blt) && a.yr_blt > 1700 && a.yr_blt <= new Date().getUTCFullYear())
    property.property_structure_built_year = a.yr_blt
  const plat = /^([A-Z][A-Z '.&-]*?) LOT [A-Z0-9-]+(?: & [A-Z0-9-]+)*(?: BLK [A-Z0-9-]+)?$/i.exec(legal)
  if (plat) property.subdivision = plat[1]
  const legalLot = /\b(?:LOT|LT) ([A-Z0-9-]+(?: & [A-Z0-9-]+)*)(?: BLK\b|$)/i.exec(legal)?.[1]
  const block = /\bBLK ([A-Z0-9-]+)\b/i.exec(legal)?.[1]
  const lot = legalLot
  const validPoint = (x, y) => Number.isFinite(x) && Number.isFinite(y) && x > -98.7 && x < -97.7 && y > 25.9 && y < 27
  const rings = feature.geometry?.rings
  if (data.spatialReference?.wkid !== 4326 || data.geometryType !== 'esriGeometryPolygon' ||
      !Array.isArray(rings) || !rings.length || rings.some(ring => !Array.isArray(ring) || ring.length < 4 ||
        ring.some(([x,y]) => !validPoint(x,y)) || ring[0][0] !== ring.at(-1)[0] || ring[0][1] !== ring.at(-1)[1]))
    throw invalidSourceRecord;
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
  if (block || lot) {
    await emit('location', { township: null, range: null, section: null, block: block || null, lot: lot || null })
    await link('property_has_location', 'property', 'location')
  }
  await emit('file', { name: 'Hidalgo GIS parcel ' + id, original_url: input.captures.sourceUrl.replaceAll('*', '%2A') })
  await link('property_has_file', 'property', 'file')
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  if (rings.length === 1) {
    await emit('geometry', { polygon: rings[0].map(([longitude, latitude]) => ({ longitude, latitude })) })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  const acres = Number(a.land_acres) || Number(/(?:^| )(\d*\.?\d+)\s*AC(?: NET| A\/K\/A LOT [A-Z0-9-]+)?$/i.exec(legal)?.[1])
  if (Number.isFinite(acres) && acres > 0) {
    await emit('lot', {
      lot_size_acre: acres, lot_area_sqft: Math.round(acres * 43560),
      lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_width_feet: null, lot_length_feet: null, landscaping_features: null, view: null, fencing_type: null,
      fence_height: null, fence_length: null, driveway_material: null, driveway_condition: null, lot_condition_issues: null,
    })
    await link('property_has_lot', 'property', 'lot')
  }

  // File-as is the current owner, not necessarily a party named in the deed.
  const owner = text(a.file_as_name)
  const person = /^([A-Z][A-Z'-]+),? ([A-Z][A-Z'-]+)(?: (?!JR$|SR$|II$|III$|IV$)([A-Z]+))?(?: (JR|SR|II|III|IV))?$/.exec(owner.split(' & ')[0])
  const title = v => v ? v.toLowerCase().replace(/(^|[-'])[a-z]/g, s => s.toUpperCase()) : null
  let party
  if (/^[A-Z0-9 .,'-]+ (?:LLC(?: SERIES \d+)?|INC|CORP|LLP|LP|LTD)\.?$/i.test(owner) && !/\b(?:ET AL|ETUX|TRUST|AND)\b/.test(owner)) {
    party = 'company'
    await emit(party, { name: owner, sunbiz_document_number: null })
  } else if (person && !/\b(?:ESTATES?|TRUST|ETUX|ETAL|ET AL|LLC|INC|CORP|LP|LTD|BANK|HOMES|HOLDINGS|GROUP|COMPANY|INVESTMENTS|UNKNOWN|REDACTED|CONFIDENTIAL)\b/.test(owner)) {
    party = 'person'
    await emit(party, { last_name: title(person[1]), first_name: title(person[2]), middle_name: title(person[3]),
      prefix_name: null, suffix_name: { JR: 'Jr.', SR: 'Sr.' }[person[4]] || person[4] || null, birth_date: null, us_citizenship_status: null, veteran_status: null })
  }
  if (party) {
    await link(party + '_has_property', party, 'property')
    const lines = [a.addr_line1, a.addr_line2, a.addr_line3].map(clean).filter(Boolean)
    if (lines.length === 1 && clean(a.addr_state) === 'TX' && clean(a.addr_city)) {
      let mail
      try {
        // The layer uses numeric 0 for missing mailing ZIPs.
        mail = situs(lines[0], clean(a.addr_city), a.zip ? text(a.zip) : '', '')
      } catch { /* Keep ambiguous mail lines only in the source. */ }
      if (mail) {
        delete mail.county_name
        await emit('normalized_address', mail, 'normalized_address_mail')
        await link(party + '_has_mailing_address', party, 'normalized_address_mail')
      }
    }
  }

  // No valuation year is published on this layer.
  const iso = deedDate(a)
  if (iso) {
    await emit('sales_history', { ownership_transfer_date: iso })
    await link('property_has_sales_history', 'property', 'sales_history')
    const deed = {}
    if (/^[A-Z0-9-]+$/i.test(text(a.deed_num)) && /[1-9]/.test(a.deed_num))
      deed.instrument_number = text(a.deed_num)
    const kind = { GWD: 'Warranty Deed', WD: 'Warranty Deed', WDV: 'Warranty Deed',
      SWD: 'Special Warranty Deed', QCD: 'Quitclaim Deed' }[clean(a.deed_type_cd)]
    if (kind) deed.deed_type = kind
    if (Object.keys(deed).length) {
      await emit('deed', deed)
      await link('sales_history_has_deed', 'sales_history', 'deed')
      await link('deed_has_file', 'deed', 'file')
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
