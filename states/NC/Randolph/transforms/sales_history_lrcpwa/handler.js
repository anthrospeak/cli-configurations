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
  const id = p.pin
  const search = await json('search')
  const rows = search.results.filter((r) => r.formattedPin?.replace(/-/g, '') === p.pin)
  const land = 'https://lrcpwa.ncptscloud.com/api/'
  if (
    captures.length !== 2 ||
    typeof id !== 'string' ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some((v) => v != null && v !== id) ||
    request('search').method !== 'GET' ||
    request('parcel').method !== 'GET' ||
    request('search').multiValueQueryString.query.length !== 1 ||
    request('search').multiValueQueryString.pageIndex.join() !== '0' ||
    request('search').multiValueQueryString.pageSize.join() !== '50' ||
    request('parcel').multiValueQueryString.ParcelId.length !== 1 ||
    request('search').url !== land + 'SimpleParcelSearch' ||
    request('parcel').url !== land + 'getParcelDetails' ||
    request('search').multiValueQueryString.query[0] !== id ||
    request('parcel').multiValueQueryString.ParcelId[0] !== p.id ||
    !/^\d{10}$/.test(id) ||
    typeof p.reid !== 'string' ||
    !/^\d+$/.test(p.reid) ||
    p.formattedPin !== rows[0]?.formattedPin ||
    rows[0]?.isPending ||
    rows[0]?.hasNonMappedParcels ||
    p.parcelId !== id ||
    p.pinExt !== '000' ||
    rows.length !== 1 ||
    p.reid !== rows[0].reid ||
    String(p.parcelPk) !== p.id ||
    rows[0].owners?.length !== p.owners.length ||
    rows[0].owners.some(
      (o) => !p.owners.some((v) => o.ownerPk === v.ownerPk && o.completeName === v.completeName),
    ) ||
    rows[0].id !== p.id ||
    search.totalCount !== search.results.length ||
    rows[0].propertyDescription !== p.propertyDescription ||
    rows[0].totalPropertyValue !== p.totalPropertyValue ||
    rows[0].propertyAddress1 !== p.propertyAddress1 ||
    rows[0].propertyAddress2 !== p.propertyAddress2 ||
    p.physicalAddressState !== 'NC' ||
    !/^[1-9]\d*[A-Z]?$/.test(p.physicalAddressStreetNumber) ||
    [p.physicalAddressStreetName, p.physicalAddressCity].some(
      (v) =>
        !/[A-Z]/.test(clean(v)) ||
        /^(UNKNOWN|NOT PROVIDED|UNASSIGNED ADDRESS|NOT ASSIGNED|UNNAMED|NO SITUS|NO STREET|NOT APPLICABLE|PENDING|TBA|UNASSIGNED|UNAVAILABLE|NONE|NULL|N\/?A|TBD|NO ADDRESS|NOT AVAILABLE|VACANT|RANDOLPH)$/.test(
          clean(v),
        ),
    ) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(clean(p.physicalAddressStreetName)) ||
    !/^[A-Z][A-Z '-]*$/.test(clean(p.physicalAddressCity)) ||
    /\b(?:PO BOX|P O BOX|MULTIPLE|UNKNOWN|UNASSIGNED|UNNAMED|NO ADDRESS|NO SITUS|VACANT|TBD|UNIT|APT|STE|SUITE)\b/.test(
      clean(p.physicalAddressStreetName),
    ) ||
    /^0+$|^99999$/.test(p.physicalAddressZip) ||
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
  if (
    clean(street) !== clean(p.propertyAddress1) ||
    clean(street) !== clean(p.locationAddress) ||
    clean(street) !== clean(p.formattedPhysicalAddress) ||
    p.buildings.some((b) => b.address && clean(b.address) !== clean(street)) ||
    (p.physicalAddressStreetMisc &&
      !/^(?:UNIT |APT |#)(?!0+$|UNKNOWN$|TBD$)[A-Z0-9-]+$/.test(p.physicalAddressStreetMisc))
  )
    throw invalidSourceRecord;
  const address = {
    street_number: String(p.physicalAddressStreetNumber),
    street_name: clean(p.physicalAddressStreetName),
    street_pre_directional_text: p.physicalAddressDirectionPrefix || null,
    street_post_directional_text: p.physicalAddressDirectionSuffix || null,
    street_suffix_type: title(p.physicalAddressStreetType),
    route_number: null,
    unit_identifier: p.physicalAddressStreetMisc?.replace(/^(UNIT |APT |#)/, '') || null,
    city_name: clean(p.physicalAddressCity),
    county_name: 'Randolph',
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
  const b = p.buildings.length === 1 ? p.buildings[0] : null
  const data = {
    parcel_identifier: id,
    property_legal_description_text: p.propertyDescription || null,
    property_type: p.buildings.length || p.sectionBuildings.length ? 'Building' : 'LandParcel',
    zoning: p.zoning || null,
  }
  if (p.owners.length === 1 && p.owners[0].additionalName === 'LIFE ESTATE')
    data.ownership_estate_type = 'LifeEstate'
  if (/^(SINGLE FAMILY RES|RESIDENTIAL|TOWNHOUSE|MULTI-FAMILY)/.test(p.landClass))
    data.property_usage_type = 'Residential'
  if (b) {
    if (b.units > 0 && !/DUPLEX|TRIPLEX/.test(b.description)) data.number_of_units = b.units
    if (/^[12]\d{3}$/.test(b.yearBuilt)) data.property_structure_built_year = Number(b.yearBuilt)
    if (/^[12]\d{3}$/.test(b.effectiveYear)) data.property_effective_built_year = Number(b.effectiveYear)
    if (Number(b.percentComplete) === 100) data.build_status = 'Improved'
    else if (Number(b.percentComplete) > 0 && Number(b.percentComplete) < 100)
      data.build_status = 'UnderConstruction'
    if (/TOWNHOME/.test(b.description)) data.structure_form = 'TownhouseRowhouse'
  }
  const subdivision = /^([^;]+)(?:;L[0-9-]+ PL:PB| LO:[0-9]+ PH:)/.exec(p.propertyDescription)?.[1]
  if (subdivision) data.subdivision = subdivision
  await entity('property', data)
  await link('property_has_address', 'property', 'normalized_address')
  // NC civil townships and plat sections are not PLSS coordinates.
  await entity('location', {
    township: null,
    range: null,
    section: null,
    block: /(?:^| )(?:BLK |BLOCK |B(?=\d))([A-Z0-9-]+)\b/.exec(p.propertyDescription)?.[1] ?? null,
    lot:
      /;L([0-9-]+)\b/.exec(p.propertyDescription)?.[1] ??
      /\b(?:LO:|LOT ) *([A-Z0-9-]+)/.exec(p.propertyDescription)?.[1] ??
      /^(\d+) (?:S\d|PB ?\d|B\d)/.exec(p.propertyDescription)?.[1] ??
      null,
  })
  await link('property_has_location', 'property', 'location')
  await entity('file', {
    name: 'Randolph NCPTS land record ' + id,
    original_url: 'https://lrcpwa.ncptscloud.com/api/getParcelDetails?ParcelId=' + p.id,
  })
  await link('property_has_file', 'property', 'file')
}

// Multiple owner history rows can refer to a single recorded deed.
function transfers(p) {
  const byDeed = new Map()
  function day(stamp) {
    if (!stamp || /^1899-12-30|^1900-01-01/.test(stamp)) return
    const value = stamp.slice(0, 10)
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      !Number.isFinite(Date.parse(value)) ||
      new Date(value).toISOString().slice(0, 10) !== value
    )
      throw invalidSourceRecord;
    return value
  }
  // Package amounts alone do not allocate consideration to this parcel.
  const multiple =
    /\b(?:MULTI[ -]?(?:PIN|PARCEL|TRACT)|MULTIPLE (?:PARCELS|TRACTS)|INCLUDES OTHER|OTHER PINS|SOLD WITH|COMBINED SALE|BULK SALE|PACKAGE OF|\d+ PARCELS)\b/.test(
      clean(JSON.stringify([p.notes, p.propertyDescription, p.deeds])),
    ) ||
    p.multiParcelSale ||
    p.parcelCount > 1 ||
    p.pinHistoryAsParent?.length
  // A subdivided parcel inherits deeds from before its creation. Only a
  // later deed can support a parcel-specific amount for the child.
  const created = p.pinHistoryAsChild?.filter(
    (v) => v.parcelType === 'Child' && v.reid === p.reid && v.pin?.replace(/-/g, '') === p.pin,
  )
  const cutoff = created?.length === 1 ? day(created[0].effectiveDate) : null
  for (const row of p.deeds) {
    if (/DEATH CERT|ANNEXATION|^ERROR$|DEED OF TRUST|PLAT|CORRECTION|SATISFACTION/.test(row.deedType))
      continue
    if (!/DEED|CONVEYANCE|TRANSFER/.test(row.deedType)) continue
    const date = day(row.deedDate)
    if (!date) continue
    if (row.salePrice != null && (!Number.isFinite(row.salePrice) || row.salePrice < 0))
      throw invalidSourceRecord;
    if ([row.book, row.page, row.documentNumber].some((v) => v != null && typeof v !== 'string'))
      throw invalidSourceRecord;
    const key = row.book && row.page ? row.book + '/' + row.page : String(row.deedPk)
    if (!byDeed.has(key)) byDeed.set(key, { date, owners: new Set(), row })
    const t = byDeed.get(key)
    if (t.date !== date || (t.price && row.salePrice > 0 && t.price !== row.salePrice))
      throw invalidSourceRecord;
    if (row.deedType !== t.row.deedType || row.documentNumber !== t.row.documentNumber)
      throw invalidSourceRecord;
    if (row.salePrice > 0) t.price = row.salePrice
    if (row.multiParcel || row.multiParcelSale || row.parcelCount > 1 || row.ownershipPercent !== '100')
      t.unallocated = true
    for (const name of (row.ownerName || '').split('/')) if (name.trim()) t.owners.add(clean(name))
  }
  for (const [stamp, price] of [
    [p.packageSaleDate, p.packageSalePrice],
    [p.landSaleDate, p.landSalePrice],
  ]) {
    const date = day(stamp)
    if (!date) continue
    const same = [...byDeed.values()].filter((t) => t.date === date)
    if (!same.length) byDeed.set(date, { date, row: {}, owners: new Set() })
    if (same.length === 1 && price > 0 && same[0].price && same[0].price !== price) same[0].unallocated = true
  }
  for (const t of byDeed.values()) {
    if (multiple || t.unallocated || (p.pinHistoryAsChild?.length && (!cutoff || t.date <= cutoff)))
      delete t.price
    if (
      t.row.book &&
      t.row.book === p.deedBook &&
      t.row.page === p.deedPage &&
      p.deedDate &&
      day(p.deedDate) !== t.date
    )
      throw invalidSourceRecord;
  }
  return Array.from(byDeed.values()).sort((a, b) =>
    a.date < b.date ? 1 : a.date > b.date ? -1 : a.row.seq - b.row.seq,
  )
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
