const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const title = (s) => (s ? s.toLowerCase().replace(/(^|[ '-])[a-z]/g, (c) => c.toUpperCase()) : null)

async function context({ input, readCapture, writeJson, writeRelationship }) {
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const captures = input.captures.captures
  const request = (name) => captures.find((c) => c.name === name).request
  const json = async (name) => JSON.parse(await readCapture(name))
  const key = (name) => 'source_http_request_' + name.replace(/-/g, '_')
  for (const { name, request } of captures) {
    await writeJson(key(name), request)
    await link('source_http_request_has_source_document', key(name), input.capture_documents[name])
  }
  async function entity(type, data, name = type, source = 'parcel') {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, key(source))
    return name
  }

  const p = await json('parcel')
  const id = p.parcelId
  const search = await json('search')
  const rows = search.results.filter((r) => r.formattedPin === p.formattedPin && r.reid === p.reid)
  const land = 'https://lrcpwa.ncptscloud.com/api/'
  if (
    request('search').url !== land + 'SimpleParcelSearch' ||
    request('parcel').url !== land + 'getParcelDetails' ||
    captures.length !== 2 ||
    captures.some((c) => c.request.method !== 'GET') ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (v) => v != null && v !== id,
    ) ||
    request('search').multiValueQueryString.query.length !== 1 ||
    request('search').multiValueQueryString.query[0] !== p.reid ||
    request('parcel').multiValueQueryString.ParcelId.length !== 1 ||
    request('parcel').multiValueQueryString.ParcelId[0] !== p.id ||
    !/^[1-9]\d{3}-\d{2}-\d{4}\.\d{3}$/.test(id) ||
    typeof p.reid !== 'string' ||
    !/^\d+$/.test(p.reid) ||
    p.formattedPin !== rows[0]?.formattedPin ||
    rows[0]?.isPending ||
    rows[0]?.hasNonMappedParcels ||
    p.reid !== id.replace(/[-.]/g, '') ||
    p.pin + p.pinExt !== p.reid ||
    p.formattedPin + '.' + p.pinExt !== id ||
    String(p.parcelPk) !== p.id ||
    !/^\d+$/.test(p.id) ||
    p.pinMap + '-' + p.pinBlock + '-' + p.pinLot !== p.formattedPin ||
    rows.length !== 1 ||
    p.reid !== rows[0].reid ||
    rows[0].id !== p.id ||
    search.totalCount !== search.results.length ||
    rows[0].propertyDescription !== p.propertyDescription ||
    rows[0].totalPropertyValue !== p.totalPropertyValue ||
    rows[0].propertyAddress1 !== p.propertyAddress1 ||
    rows[0].propertyAddress2 !== p.propertyAddress2 ||
    p.physicalAddressState !== 'NC' ||
    /^(?:UNIT |APT |STE |#)(?:0+|NONE|UNKNOWN|TBD|NA|NULL)$/.test(clean(p.physicalAddressStreetMisc)) ||
    !/^[1-9]\d*[A-Z]?$/.test(p.physicalAddressStreetNumber) ||
    [p.physicalAddressStreetName, p.physicalAddressCity].some(
      (v) =>
        !/[A-Z]/.test(clean(v)) ||
        /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|TBD|UNAVAILABLE|UNK|NOT ASSIGNED|NO ADDRESS|NO SITUS)\b/.test(
          clean(v),
        ) ||
        /^(UNKNOWN|NOT PROVIDED|UNASSIGNED ADDRESS|NOT ASSIGNED|UNNAMED|NO SITUS|NO STREET|NOT APPLICABLE|PENDING|TBA|UNASSIGNED|UNAVAILABLE|NONE|NULL|N\/?A|TBD|NO ADDRESS|NOT AVAILABLE|VACANT|FORSYTH)$/.test(
          clean(v),
        ),
    ) ||
    /^(00000|99999)$/.test(p.physicalAddressZip) ||
    (p.physicalAddressPlus && !/^\d{4}$/.test(p.physicalAddressPlus)) ||
    !/^\d{5}$/.test(p.physicalAddressZip) ||
    p.isPending ||
    p.nonMappedParcels?.length
  )
    throw invalidSourceRecord;
  const locality =
    [p.physicalAddressCity, p.physicalAddressState, p.physicalAddressZip].join(' ') +
    (p.physicalAddressPlus ? '-' + p.physicalAddressPlus : '')
  if (clean(p.propertyAddress2) !== clean(locality)) throw Error('Conflicting locality')
  const street = [
    p.physicalAddressStreetNumber,
    p.physicalAddressDirectionPrefix,
    p.physicalAddressStreetName,
    p.physicalAddressStreetType,
    p.physicalAddressDirectionSuffix,
    p.physicalAddressStreetMisc,
  ]
    .filter(Boolean)
    .join(' ')
  // The site summary puts the unit last. The detailed physical lines
  // also support it immediately after the street number.
  const alternate = [
    p.physicalAddressStreetNumber,
    p.physicalAddressStreetMisc,
    p.physicalAddressDirectionPrefix,
    p.physicalAddressStreetName,
    p.physicalAddressStreetType,
    p.physicalAddressDirectionSuffix,
  ]
    .filter(Boolean)
    .join(' ')
  if (
    clean(street) !== clean(p.propertyAddress1) ||
    ![clean(street), clean(alternate)].includes(clean(p.locationAddress)) ||
    clean(p.locationAddress) !== clean(p.formattedPhysicalAddress) ||
    p.sectionBuildings.some((b) => b.buildingAddress && clean(b.buildingAddress) !== clean(street)) ||
    p.buildings.some(
      (b) =>
        b.address &&
        clean(b.address) !== clean(street) &&
        !(
          p.physicalAddressStreetMisc &&
          clean(b.address + ' ' + p.physicalAddressStreetMisc) === clean(street)
        ),
    ) ||
    (p.physicalAddressStreetMisc &&
      !/^(?:(?:UNIT |APT |STE |#)[A-Z0-9-]+|[1-9]\d*|[A-Z])$/.test(p.physicalAddressStreetMisc))
  )
    throw invalidSourceRecord;
  const address = {
    street_number: String(p.physicalAddressStreetNumber),
    street_name: clean(p.physicalAddressStreetName),
    street_pre_directional_text: p.physicalAddressDirectionPrefix || null,
    street_post_directional_text: p.physicalAddressDirectionSuffix || null,
    street_suffix_type: title(p.physicalAddressStreetType),
    route_number: null,
    unit_identifier: p.physicalAddressStreetMisc?.replace(/^(UNIT |APT |STE |#)/, '') || null,
    city_name: clean(p.physicalAddressCity),
    county_name: 'Forsyth',
    state_code: 'NC',
    country_code: 'US',
    postal_code: p.physicalAddressZip,
    plus_four_postal_code: p.physicalAddressPlus || null,
  }
  await entity('normalized_address', address)
  await link('normalized_address_has_source_http_request', 'normalized_address', key('search'))
  return { p, id, address, entity, link, request, captures, json, key }
}

async function property({ p, id, entity, link }) {
  const cards = [...p.buildings, ...p.sectionBuildings]
  const b = cards.length === 1 ? cards[0] : null
  const data = {
    parcel_identifier: id,
    property_legal_description_text: p.propertyDescription || null,
    property_type: p.buildings.length || p.sectionBuildings.length ? 'Building' : 'LandParcel',
    zoning: p.zoning || null,
  }
  if (/^(RESIDENTIAL|TOWNHOUSE|MULTI-FAMILY|1\.\d+-SFD|1\.\d+-TownHomes)/.test(p.landClass))
    data.property_usage_type = 'Residential'
  if (/Com (Retail|Services)/i.test(p.landClass)) data.property_usage_type = 'Commercial'
  if (b?.occupancyCode?.endsWith('-Office Buildi')) data.property_usage_type = 'OfficeBuilding'
  if (b?.occupancyCode?.endsWith('-Retail Store')) data.property_usage_type = 'RetailStore'
  if (b?.sections?.length && b.sections.every((s) => s.percentComplete === 100))
    data.build_status = 'Improved'
  if (b) {
    if (b.units > 0 && !/DUPLEX|TRIPLEX/.test(b.description)) data.number_of_units = b.units
    if (/^[12]\d{3}$/.test(b.yearBuilt)) data.property_structure_built_year = Number(b.yearBuilt)
    if (/^[12]\d{3}$/.test(b.effectiveYear)) data.property_effective_built_year = Number(b.effectiveYear)
    if (Number(b.percentComplete) === 100) data.build_status = 'Improved'
    if (b.description === 'SINGLE-FAMILY') data.number_of_units = 1
    if (b.style === 'TOWNHOME' || /TOWNHOME/.test(b.description))
      data.structure_form = 'TownhouseRowhouse'
  }
  await entity('property', data)
  await link('property_has_address', 'property', 'normalized_address')
  // NC civil townships and plat sections are not PLSS coordinates.
  await entity('location', {
    township: null,
    range: null,
    section: null,
    block: /\bBL:([A-Z0-9-]+)/i.exec(p.propertyDescription)?.[1] ?? null,
    lot: /\bLO:([A-Z0-9-]+)/i.exec(p.propertyDescription)?.[1] ?? null,
  })
  await link('property_has_location', 'property', 'location')
  await entity('file', {
    name: 'Forsyth NCPTS land record ' + id,
    original_url: 'https://lrcpwa.ncptscloud.com/api/getParcelDetails?ParcelId=' + p.id,
  })
  await link('property_has_file', 'property', 'file')
}

function day(stamp) {
  const date = /^(\d{4}-\d\d-\d\d)(?:T|$)/.exec(stamp)?.[1]
  if (!date || date <= '1900-01-01' || new Date(date).toISOString().slice(0, 10) !== date)
    throw invalidSourceRecord;
  return date
}

function transfers(p) {
  const byDeed = new Map()
  for (const row of p.deeds) {
    // Correction and timber instruments do not establish a property transfer.
    if (/^(?:CORRECTION-DEED|TIMBER-DEED|DEED OF TRUST|PLAT|SATISFACTION|EASEMENT)$/.test(row.deedType))
      continue
    if (!/^(?:(?:WARRANTY|SPECIAL-WARRANTY|QUITCLAIM|TRUSTEE)-)?DEED$/.test(row.deedType))
      throw invalidSourceRecord;
    const date = day(row.deedDate)
    const recorded = [row.book, row.page].every(
      (v) => typeof v === 'string' && /^\d+$/.test(v) && /[1-9]/.test(v),
    )
    // One recorded deed can remain on the roll across later ownership changes.
    const key = recorded ? row.book + '/' + row.page + '/' + date : 'row-' + row.deedPk
    if (!byDeed.has(key)) byDeed.set(key, { date, recorded, owners: new Set(), row })
    const t = byDeed.get(key)
    if (
      t.date !== date ||
      row.deedType !== t.row.deedType ||
      (row.salePrice != null && (!Number.isFinite(row.salePrice) || row.salePrice < 0)) ||
      (t.price && row.salePrice > 0 && t.price !== row.salePrice)
    )
      throw invalidSourceRecord;
    if (row.salePrice > 0) t.price = row.salePrice
    for (const name of (row.ownerName || '').split('/'))
      if (name.trim()) t.owners.add(clean(name).replace(/&AMP;/g, '&'))
  }
  for (const [stamp, price] of [
    [p.packageSaleDate, p.packageSalePrice],
    [p.landSaleDate, p.landSalePrice],
  ]) {
    if (!stamp && !price) continue
    const date = day(stamp)
    const same = [...byDeed.values()].filter((t) => t.date === date)
    if (same.length && (!price || same.some((t) => t.price === price))) continue
    if (same.length > 1 || same[0]?.price || (price != null && (!Number.isFinite(price) || price < 0)))
      throw invalidSourceRecord;
    if (same.length) same[0].price = price
    else byDeed.set(date, { date, price: price || undefined, row: {}, owners: new Set() })
  }
  for (const t of byDeed.values()) {
    if (
      t.row.status === 'C' &&
      (t.date !== day(p.deedDate) || t.row.book !== p.deedBook || t.row.page !== p.deedPage)
    )
      throw invalidSourceRecord;
  }
  return [...byDeed.values()].sort((a, b) => b.date.localeCompare(a.date) || a.row.seq - b.row.seq)
}

async function mapPreparedRecord(helpers) {
  const ctx = await context(helpers)
  await property(ctx)
  const { p, entity, link } = ctx
  const rows = transfers(p)
  if (!rows.length) throw invalidSourceRecord;
  for (const [i, t] of rows.entries()) {
    const name = await entity(
      'sales_history',
      { ownership_transfer_date: t.date, purchase_price_amount: t.price },
      'sales_history_' + i,
    )
    // This group permits a single property and file edge. Each older
    // transfer remains independently linked to the same assessor response.
    if (i === 0) {
      await link('property_has_sales_history', 'property', name)
      await link('sales_history_has_file', name, 'file')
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
