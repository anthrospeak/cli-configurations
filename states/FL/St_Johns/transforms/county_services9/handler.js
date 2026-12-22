const url =
  'https://services9.arcgis.com/Gh9awoU677aKree0/arcgis/rest/services/Florida_Statewide_Cadastral/FeatureServer/0/query'
const query = (id) => ({
  returnGeometry: ['false'],
  outFields: ['*'],
  f: ['json'],
  where: ["CO_NO=65 AND PARCEL_ID='" + id + "'"],
})

const text = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')

function parcelId(id) {
  if (typeof id !== 'string' || !/^(?!0{10}$)\d{10}$/.test(id))
    throw invalidSourceRecord;
  return id
}
function record(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const row = data.features[0].attributes
  if (row.CO_NO !== 65 || row.PARCEL_ID !== id || row.PARCELNO !== id)
    throw invalidSourceRecord;
  if (!Number.isInteger(row.ASMNT_YR) || row.ASMNT_YR < 1900) throw invalidSourceRecord;
  situs(row)
  return row
}
function address(line, locality, postal, second) {
  const required = (v) => {
    const t = text(v).toUpperCase()
    if (
      !t ||
      /^(?:0+|X+|NA|N\/A|[-*]+)$|\b(?:UNK|UNKNOWN|UNDEFINED|NOT ASSIGNED|NO SITUS|NO STREET|TBD|NULL|NONE|VACANT|UNASSIGNED|UNAVAILABLE|NO ADDRESS|NOT AVAILABLE|EXEMPT|REDACTED|CONFIDENTIAL|WITHHELD|INVALID|PENDING|UNNAMED)\b/.test(
        t,
      )
    )
      throw invalidSourceRecord;
    return t
  }
  const city = required(locality).replaceAll('.', '')
  const zip = /^(3[234]\d{3})(?:-(\d{4}))?$/.exec(required(postal))
  const a =
    /^([1-9]\d*[A-Z]?) (?:(NE|NW|SE|SW|S|N|E|W) )?([A-Z0-9 '-]+?)(?: (DR|ST|RD|CT|WAY|PL|PKWY|LN|TRL|CIR|AVE|BLVD|HWY|TER|LOOP|SQ|PT|CV|XING|RUN|PASS|TRCE|WALK|PATH|GLN|BND|LNDG|VW|ISLE|ROW|RDG|CRES|GRV|PLZ|PARK|BCH|DRIVE|STREET|LANE|COURT|ROAD|AVENUE|BOULEVARD))?(?: (NE|NW|SE|SW|S|N|E|W))?(?:,? (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9-]+))?$/.exec(
      required(line).replaceAll('.', ''),
    )
  const other = text(second).toUpperCase()
  const unit = other ? /^(?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9-]+)$/.exec(other)?.[1] : null
  if (
    !zip ||
    !a ||
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    !/[A-Z]/.test(a[3]) ||
    /\b(?:UNIT|SUITE|STE|APT|PO BOX|P O BOX|BLDG|UNKNOWN)\b/.test(a[3]) ||
    /\b(?:DR|ST|RD|CT|WAY|AVE|LN|BLVD) \d/.test(a[3]) ||
    (other && (!unit || (a[6] && a[6] !== unit)))
  )
    throw invalidSourceRecord;
  const suffix =
    { DRIVE: 'DR', STREET: 'ST', LANE: 'LN', ROAD: 'RD', AVENUE: 'AVE', BOULEVARD: 'BLVD', COURT: 'CT' }[
      a[4]
    ] || a[4]
  return {
    street_number: a[1],
    street_pre_directional_text: a[2] || null,
    street_name: required(a[3]),
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_post_directional_text: a[5] || null,
    unit_identifier: unit || a[6] ? required(unit || a[6]) : null,
    city_name: city,
    postal_code: zip[1],
    plus_four_postal_code: zip[2] && zip[2] !== '0000' ? zip[2] : null,
    county_name: 'St. Johns',
    state_code: 'FL',
    country_code: 'US',
    route_number: null,
  }
}

function situs(row) {
  return address(row.PHY_ADDR1, row.PHY_CITY, row.PHY_ZIPCD, row.PHY_ADDR2)
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (captures.length !== 1 || captures[0].name !== 'parcel') throw invalidSourceRecord;
  const req = captures[0].request
  const data = JSON.parse(await readCapture('parcel'))
  const id = parcelId(data.features?.[0]?.attributes?.PARCEL_ID)
  const row = record(data, id)
  const fields = query(id),
    values = req.multiValueQueryString
  if (
    req.url !== url ||
    req.method !== 'GET' ||
    Object.keys(values).length !== Object.keys(fields).length ||
    Object.keys(fields).some((k) => values[k]?.length !== 1 || values[k][0] !== fields[k][0])
  )
    throw Error('Wrong parcel capture request')
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to + '_' + type })
  const source = 'source_http_request_parcel'
  await writeJson(source, req)
  await link('source_http_request_has_source_document', source, input.capture_documents.parcel)
  async function emit(name, data) {
    await writeJson(name, data)
    await link(name.replace(/_\d+$/, '') + '_has_source_http_request', name, source)
  }

  await emit('normalized_address', situs(row))
  const legal = text(row.S_LEGAL)
  const use = text(row.DOR_UC)
  const effective = row.EFF_YR_BLT
  const built =
    Number.isInteger(row.ACT_YR_BLT) && row.ACT_YR_BLT >= 1700 && row.ACT_YR_BLT <= row.ASMNT_YR
      ? row.ACT_YR_BLT
      : undefined
  await emit('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: text(row.S_LEGAL) || null,
    property_structure_built_year: built,
    number_of_units: row.NO_RES_UNT > 0 ? row.NO_RES_UNT : undefined,
    property_usage_type: /^00[0-8]$/.test(use) ? 'Residential' : undefined,
    structure_form: use === '002' ? 'MobileHome' : undefined,
    property_effective_built_year:
      Number.isInteger(effective) && effective >= 1700 && effective <= row.ASMNT_YR
        ? effective
        : undefined,
    build_status: built ? 'Improved' : undefined,
  })
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', {
    township: text(row.TWN) || null,
    range: text(row.RNG) || null,
    section: text(row.SEC) || null,
    block: /\b(?:BLOCK|BLK) ([A-Z0-9-]+)(?: |$)/.exec(legal)?.[1] || null,
    lot: /\bLOT (\d+[A-Z]?)(?: |$)/.exec(legal)?.[1] || null,
  })
  await link('property_has_location', 'property', 'location')
  await emit('file', {
    name: 'Florida cadastral roll ' + row.ASMNT_YR,
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
  })
  await link('property_has_file', 'property', 'file')

  // The owner field is unstructured. Preserve explicit corporate names only.
  const owner = text(row.OWN_NAME)
  if (
    owner.length < 50 &&
    /(?:^| )(?:LLC|INC|CORP|CORPORATION|LTD|LP)\.?$/i.test(owner) &&
    !/(?:&| AND | TRUST | ET AL| C\/O |,.*[A-Z].*,)/i.test(owner)
  ) {
    await emit('company', { name: owner, sunbiz_document_number: null })
    await link('company_has_property', 'company', 'property')
  }
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  if (Number.isInteger(row.LND_SQFOOT) && row.LND_SQFOOT > 0) {
    const lot = {
      lot_type: null,
      lot_length_feet: null,
      lot_width_feet: null,
      lot_area_sqft: null,
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
    }
    lot.lot_area_sqft = row.LND_SQFOOT
    lot.lot_type =
      lot.lot_area_sqft > 10890 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre'
    await emit('lot', lot)
    await link('property_has_lot', 'property', 'lot')
  }
  if (
    [row.JV, row.AV_NSD, row.AV_SD, row.TV_NSD, row.TV_SD, row.LND_VAL].some(
      (x) => !Number.isFinite(x) || x < 0,
    ) ||
    row.TV_NSD > row.AV_NSD ||
    row.TV_SD > row.AV_SD
  )
    throw invalidSourceRecord;
  // Just value includes other features. The roll does not isolate the building amount.
  // Use non-school assessed / taxable values together. The school exemption can differ.
  const tax = {
    tax_year: row.ASMNT_YR,
    property_land_amount: row.LND_VAL,
    property_building_amount: null,
    property_market_value_amount: row.JV,
    property_assessed_value_amount: row.AV_NSD,
    property_taxable_value_amount: row.TV_NSD,
    school_taxable_value_amount: row.TV_SD,
    monthly_tax_amount: null,
    period_end_date: null,
    period_start_date: null,
  }
  if (Number.isFinite(row.AV_NSD) && Number.isFinite(row.TV_NSD) && row.AV_NSD >= row.TV_NSD)
    tax.property_exemption_amount = row.AV_NSD - row.TV_NSD
  if (row.JV_HMSTD > 0 && row.AV_HMSTD > 0 && row.JV_HMSTD >= row.AV_HMSTD)
    tax.homestead_cap_loss_amount = row.JV_HMSTD - row.AV_HMSTD
  await emit('tax', tax)
  await link('property_has_tax', 'property', 'tax')
  const transfers = new Map(),
    instruments = new Set()
  for (const i of [1, 2]) {
    const year = row['SALE_YR' + i],
      month = text(row['SALE_MO' + i]),
      price = row['SALE_PRC' + i]
    const book = text(row['OR_BOOK' + i]),
      page = text(row['OR_PAGE' + i]),
      number = text(row['CLERK_NO' + i])
    const multi = text(row['M_PAR_SAL' + i])
    if (!year && !month && !price && !book && !page && !number && !multi) continue
    if (multi && !((multi === 'D' && book && page) || (multi === 'C' && number)))
      throw Error('Invalid multi-parcel reference')
    if (
      !Number.isInteger(year) ||
      year < 1800 ||
      year > row.ASMNT_YR ||
      !/^(?:0?[1-9]|1[0-2])$/.test(month) ||
      !Number.isFinite(price) ||
      price < 0 ||
      !(number || (book && page))
    )
      throw invalidSourceRecord;
    const key = book && page ? book + '/' + page : number
    if (transfers.has(key) || (number && instruments.has(number)))
      throw invalidSourceRecord;
    if (number) instruments.add(number)
    transfers.set(key, { price: multi ? null : price, book, page, number })
  }

  let index = 0
  for (const { price, book, page, number } of transfers.values()) {
    // A multi-parcel consideration cannot be assigned to one property.
    if (!price) {
      const name = 'deed_' + ++index
      await emit(name, {
        book: book || undefined,
        page: page || undefined,
        instrument_number: number || undefined,
      })
      await link('deed_has_file', name, 'file')
      continue
    }
    // The roll gives month and year only.
    const sale = 'sales_history_' + index++
    await emit(sale, { ownership_transfer_date: null, purchase_price_amount: price })

    await link('property_has_sales_history', 'property', sale)
    const deed = 'deed_' + index
    await emit(deed, {
      book: book || undefined,
      page: page || undefined,
      instrument_number: number || undefined,
    })
    await link('sales_history_has_deed', sale, deed)
    await link('deed_has_file', deed, 'file')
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
