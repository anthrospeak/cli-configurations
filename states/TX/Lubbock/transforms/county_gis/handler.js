// Lubbock Central Appraisal District, public Parcels layer 129.
const url = 'https://gis.lubbockcad.org/arcgis/rest/services/LubbockCADWebService/MapServer/129/query'
const valid = (id) => typeof id === 'string' && /^R[1-9]\d{0,7}$/.test(id)
const query = (id) => ({
  where: ["PROP_ID='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
})
function parcel(data, id) {
  const a = data.features?.[0]?.attributes
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1 ||
    a?.PROP_ID !== id ||
    a.QuickRefID !== id
  )
    throw invalidSourceRecord;
  // Reconcile the full situs (including unit) against every dedicated field.
  const full = /^(.+), ([A-Z][A-Z '-]+), TX (79\d{3}(?:-\d{4})?)$/.exec(clean(a.Situs))
  if (!full || !clean(a.SitusSNo) || !clean(a.SitusSNm)) throw Error('Missing property situs')
  const [, street, city, zip] = full
  const line = [a.SitusSNo, a.SitusPrDir, a.SitusSNm, a.SitusSTp, a.SitusPoDir]
    .map(clean)
    .filter(Boolean)
    .join(' ')
  const address = site(street, city, zip, a.SitusApt)
  const parts = site(line, city, zip, a.SitusApt)
  if (JSON.stringify(address) !== JSON.stringify(parts)) throw invalidSourceRecord;
  if (
    /\bCONDO(?:S|MINIUMS?)?\b/.test(clean(a.Legal)) &&
    (!address.unit_identifier ||
      [...clean(a.Legal).matchAll(/\bUNIT #?([A-Z0-9-]+)/g)].some(
        (m) => m[1] !== address.unit_identifier,
      ))
  )
    throw invalidSourceRecord;
  return { a, address }
}
const clean = (v) => (v ?? '').trim().toUpperCase().replace(/\s+/g, ' ')
const placeholder =
  /\b(?:NONE|UNK|UNKNOWN|UNNAMED|UNASSIGNED|UNAVAILABLE|INVALID|VACANT|UNDEVELOPED|UNDETERMINED|TBD|TBA|TEST|PENDING|NULL|REDACTED|CONFIDENTIAL|MISSING|VARIOUS|MULTIPLE|UNLISTED|UNLOCATED|NOT ASSIGNED|NOT AVAILABLE|NOT APPLICABLE|NO (?:NAME|SITE|ADDRESS|STREET)|NA|N A|X+)\b/
function site(line, city, zip, separate = '') {
  const text = clean(line).replace(/\.(?= |$)/g, '')
  const marker = /(?:^|,? )(?:# ?|(?:UNIT|APT|STE|SUITE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/
  const inline = marker.exec(text)?.[1]
  const other = clean(separate)
  const unit = /^(?:# ?|(?:UNIT|APT|STE|SUITE) #?)?([A-Z0-9]+(?:-[A-Z0-9]+)?)$/.exec(other)?.[1]
  if (
    (other && !unit) ||
    (inline && unit && inline !== unit) ||
    /^(?:0+|APT|UNIT|STE|SUITE)$/.test(unit || inline)
  )
    throw invalidSourceRecord;
  const street = text.replace(marker, '')
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:([NS][EW]?|[EW]|NORTH|SOUTH|EAST|WEST) )?([A-Z0-9][A-Z0-9 .'-]*?)(?: (ST|AVE|DR|RD|PL|LN|CT|CIR|BLVD|PKWY|TRL|WAY|HWY|LOOP|TER|CV|PASS|RUN|SQ))?(?: ([NS][EW]?|[EW]))?$/.exec(
      street,
    )
  if (
    !m ||
    /^9{5,}/.test(m[1]) ||
    [text, other, city].some((v) => placeholder.test(v.replaceAll('.', ''))) ||
    !/[A-Z]/.test(m[3]) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^79\d{3}(?:-\d{4})?$/.test(zip)
  )
    throw Error('Missing or invalid property address')
  const [, number, pre, name, type, post] = m
  const route = /^(?:CR|COUNTY ROAD|FM|US HWY|HWY|STATE HIGHWAY|SL|LOOP) ([1-9]\d*[A-Z]?)$/.exec(name)
  const avenue = /^(?:AVENUE|AVE) [A-Z]{1,2}$/.test(name)
  if (
    (!type && !route && !avenue) ||
    (!avenue &&
      /\b(?:UNIT|STE|SUITE|LOT|BLDG|APT|BOX|[NS][EW]?|[EW]|NORTH|SOUTH|EAST|WEST|ST|AVE|RD|DR|PL)\b/.test(
        name,
      ))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_pre_directional_text: pre?.length > 2 ? pre[0] : pre || null,
    street_name: name,
    street_suffix_type: type ? type[0] + type.slice(1).toLowerCase() : null,
    street_post_directional_text: post || null,
    unit_identifier: unit || inline || null,
    city_name: city || null,
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
    route_number: route?.[1] || null,
    state_code: 'TX',
    country_code: 'US',
    county_name: 'Lubbock',
  }
}
function saleDate(value) {
  if (value == null) return null
  if (!Number.isSafeInteger(value) || value % 86400000 !== 0 || value > Date.now())
    throw invalidSourceRecord;
  const date = new Date(value).toISOString().slice(0, 10)
  if (date <= '1900-01-01' || date === '1970-01-01') throw invalidSourceRecord;
  return date
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const [c, ...rest] = input.captures.captures
  const request = c?.request
  if (
    rest.length ||
    c?.name !== 'parcel' ||
    request?.method !== 'GET' ||
    request.url !== url ||
    !input.capture_documents.parcel
  )
    throw invalidSourceRecord;
  const data = JSON.parse(await readCapture('parcel'))
  const id = data.features?.[0]?.attributes?.PROP_ID
  const { a, address } = parcel(data, id)
  const q = request.multiValueQueryString,
    expected = query(id)
  if (
    Object.keys(request).length !== 3 ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.entries(expected).some(([k, v]) => JSON.stringify(q[k]) !== JSON.stringify(v))
  )
    throw Error('Lubbock request and parcel disagree')
  const link = (type, from, to) => writeRelationship({ name: 'rel_' + from + '_' + to, type, from, to })
  async function emit(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  const legal = a.Legal?.trim() || null
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
  }
  if (a.YearBuilt > 0) {
    if (
      !Number.isInteger(a.YearBuilt) ||
      a.YearBuilt < 1700 ||
      a.YearBuilt > new Date().getUTCFullYear() + 1
    )
      throw invalidSourceRecord;
    property.property_structure_built_year = a.YearBuilt
    property.build_status = 'Improved'
  }
  if (a.TotSqftLvg > 0 && Number.isFinite(a.TotSqftLvg))
    property.livable_floor_area = String(a.TotSqftLvg)
  const platted = /^(.+?)(?: BLK ([A-Z0-9-]+))? L ([A-Z0-9]+(?:- ?[A-Z0-9]+)?)$/.exec(clean(legal))
  const block = /\bBLK ([A-Z0-9-]+)\b/.exec(clean(legal))?.[1]
  if (platted && /^S\d+$/.test(a.LegalLoc) && !/[',]|\b(?:BLK|PT|PART|L)\b/.test(platted[1]))
    property.subdivision = platted[1]
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.parcel,
  )
  await emit('property', property)
  await emit('normalized_address', address)
  await link('property_has_address', 'property', 'normalized_address')
  if (block || platted) {
    await emit('location', {
      lot: platted?.[3] ?? null,
      block: block ?? null,
      township: null,
      section: null,
      range: null,
    })
    await link('property_has_location', 'property', 'location')
  }
  await emit('file', {
    name: 'Lubbock CAD parcel ' + id,
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A').replaceAll("'", '%27'),
  })
  await link('property_has_file', 'property', 'file')
  const date = saleDate(a.SaleDate)
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  const rings = data.features[0].geometry?.rings
  if (
    data.spatialReference?.wkid !== 4326 ||
    data.geometryType !== 'esriGeometryPolygon' ||
    !rings?.length
  )
    throw invalidSourceRecord;
  // A single polygon entity cannot express holes or multiple boundaries.
  if (rings.length === 1) {
    const ring = rings[0]
    if (
      ring.length < 4 ||
      ring.some(
        ([x, y]) =>
          !Number.isFinite(x) ||
          !Number.isFinite(y) ||
          x <= -102.1 ||
          x >= -101.55 ||
          y <= 33.38 ||
          y >= 33.84,
      ) ||
      JSON.stringify(ring[0]) !== JSON.stringify(ring.at(-1))
    )
      throw invalidSourceRecord;
    await emit('geometry', { polygon: ring.map(([longitude, latitude]) => ({ longitude, latitude })) })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  const sqft = a.LandSizeFT,
    acres = a.LandSizeAC
  if ([sqft, acres].some((n) => n != null && (!Number.isFinite(n) || n < 0)))
    throw Error('Invalid parcel area')
  if (sqft > 0 || acres > 0) {
    await emit('lot', {
      lot_area_sqft: sqft || null,
      lot_size_acre: acres || undefined,
      lot_type: (sqft ? sqft > 10890 : acres > 0.25)
        ? 'GreaterThanOneQuarterAcre'
        : 'LessThanOrEqualToOneQuarterAcre',
      lot_length_feet: null,
      lot_width_feet: null,
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
    })
    await link('property_has_lot', 'property', 'lot')
  }
  // Current ownership is independent of the transfer. Never use owner fields in the situs.
  const owner = clean(a.OName)
  const person = /^([A-Z][A-Z'-]*(?: [A-Z][A-Z'-]+)?), ([A-Z][A-Z'-]+)(?: ([A-Z]+))?$/.exec(owner)
  const title = (x) => (x ? x.toLowerCase().replace(/(^|[ '-])[a-z]/g, (m) => m.toUpperCase()) : null)
  let party
  if (!placeholder.test(owner) && !/\b(?:ET AL|ETUX|ETAL|TRUST|ESTATE|JR|SR|III|II)\b/.test(owner)) {
    if (
      /^[A-Z0-9 .,'&-]+ (?:LLC|INC|CORP|LLP|LP|LTD)\.?$/.test(owner) &&
      !/\b(?:LLC|INC|CORP|LLP|LP|LTD)\b.+\b(?:LLC|INC|CORP|LLP|LP|LTD)\b/.test(owner) &&
      (!/ & | AND /.test(owner) ||
        /\b(?:CONSTRUCTION|BUILDERS|PROPERTIES|HOLDINGS|INVESTMENTS) LLC$/.test(owner))
    ) {
      party = 'company'
      await emit(party, { name: owner, sunbiz_document_number: null })
    } else if (person && !/\b(?:LLC|INC|CO|LP|LTD|CORP|AND)\b/.test(owner)) {
      party = 'person'
      await emit(party, {
        last_name: title(person[1]),
        first_name: title(person[2]),
        middle_name: title(person[3]),
        prefix_name: null,
        suffix_name: null,
        birth_date: null,
        us_citizenship_status: null,
        veteran_status: null,
      })
    }
  }
  if (party) {
    await link(party + '_has_property', party, 'property')
    if (clean(a.OwnerState) === 'TX' && clean(a.OwnerCity) && !clean(a.OAddr2) && !clean(a.OAddr3)) {
      let mail
      try {
        mail = site(a.OAddr1, clean(a.OwnerCity), clean(a.OwnerZip))
      } catch {
        /* unsupported mailing format */
      }
      if (mail) {
        delete mail.county_name
        await emit('normalized_address', mail, 'normalized_address_mail')
        await link(party + '_has_mailing_address', party, 'normalized_address_mail')
      }
    }
  }
  if (date) {
    await emit('sales_history', { ownership_transfer_date: date })
    await link('property_has_sales_history', 'property', 'sales_history')
    const ref = (x) =>
      typeof x === 'string' && /^[A-Z0-9-]+$/i.test(x.trim()) && /[1-9]/.test(x) ? x.trim() : undefined
    const deed = { instrument_number: ref(a.InstrNum), book: ref(a.DeedBook), page: ref(a.DeedPage) }
    if (deed.instrument_number || deed.book || deed.page) {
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
