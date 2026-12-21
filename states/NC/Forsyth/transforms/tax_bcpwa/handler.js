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
  async function entity(type, data, name = type, source = 'bills-0') {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, key(source))
    return name
  }

  return { entity, link, captures, request, json, key }
}

const norm = clean
function checkSitus(row, b, latest, legacy, previous, roll) {
  const current = latest.situs
  const s = b.situs
  const street =
    [s.streetNum, s.directionalPrefix, s.streetName, s.streetType, s.directionalSuffix, s.streetMisc]
      .filter(Boolean)
      .join(' ') || s.genericAddress1
  const locality =
    [s.postalCity, s.state, s.zip].filter(Boolean).join(' ') +
    (s.zipExtension ? '-' + s.zipExtension : '')
  const full = [street, locality].filter(Boolean).join(' ')
  if (
    !street ||
    row.propertyAddress2 ||
    s.genericAddress2 ||
    s.genericAddress3 ||
    (s.genericAddress1 && norm(street) !== norm(s.genericAddress1)) ||
    norm(full) !== norm(s.formattedAddress) ||
    norm(full) !== norm(row.propertyAddress) ||
    norm(street) !== norm(row.propertyAddress1) ||
    norm(locality) !== norm(row.propertyAddress3) ||
    !s.parcelNum ||
    b.searchParcelId !== b.parcelId
  )
    throw invalidSourceRecord;
  const expected = [
    current.streetNum,
    current.directionalPrefix,
    current.streetName,
    current.streetType,
    current.directionalSuffix,
    current.streetMisc,
  ]
    .filter(Boolean)
    .join(' ')
  // Some abstracts can carry a separate internal number in situs.
  // Both public parcel fields must still agree with the request.
  if (s.parcelNum === b.parcelId && legacy.size) throw Error('Inconsistent abstract history')
  if (s.parcelNum !== b.parcelId) {
    if (!/^[1-9]\d{7}$/.test(s.parcelNum)) throw Error('Conflicting situs ID')
    legacy.add(s.parcelNum)
    if (legacy.size !== 1) throw Error('Inconsistent legacy abstract ID')
  }
  // An older bill can include a suite removed from the current roll.
  // Require independent, stable property, account and legal identifiers.
  const historicalSuite =
    Number(b.taxYear) < Number(latest.taxYear) &&
    !current.streetMisc &&
    /^[1-9]\d*$/.test(s.streetMisc) &&
    norm(street) === norm(expected + ' ' + s.streetMisc) &&
    b.baseNumber &&
    b.baseNumber === latest.baseNumber &&
    b.description &&
    b.description === latest.description &&
    b.properties?.length === 1 &&
    latest.properties?.length === 1 &&
    b.properties[0].propertyId &&
    b.properties[0].propertyId === latest.properties[0].propertyId &&
    b.properties[0].propertyType === 'Real' &&
    !b.properties[0].voidDate &&
    b.properties[0].description === latest.properties[0].description
  // Permit a legacy locality only across a documented roll transition:
  // same account, real property, legal description, street, unit and ZIP.
  if (
    s.postalCity &&
    s.postalCity !== current.postalCity &&
    !roll.city &&
    !/^(?:UNKNOWN|NONE|NULL|TBD|N\/?A)$/.test(clean(s.postalCity)) &&
    previous &&
    previous.situs.parcelNum === latest.parcelId &&
    s.parcelNum !== latest.parcelId &&
    s.zip === current.zip &&
    b.baseNumber === previous.baseNumber &&
    b.description &&
    b.description === previous.description &&
    b.properties?.length === 1 &&
    previous.properties?.length === 1 &&
    b.properties[0].propertyId &&
    b.properties[0].propertyId === previous.properties[0].propertyId &&
    b.properties[0].propertyType === 'Real' &&
    !b.properties[0].voidDate
  )
    roll.city = s.postalCity
  if (
    (norm(street) !== norm(expected) && !historicalSuite) ||
    (s.postalCity && s.postalCity !== (roll.city || current.postalCity)) ||
    (s.state && s.state !== 'NC') ||
    (s.zip && s.zip !== current.zip) ||
    (s.zipExtension && s.zipExtension !== current.zipExtension)
  )
    throw invalidSourceRecord;
}

async function mapPreparedRecord(helpers) {
  const { entity, link, captures, request, json, key } = await context(helpers)
  const base = 'https://bcpwa.ncptscloud.com/api/'
  const rows = []
  let total
  const id = request('bills-0').json.parcelId
  if (
    [helpers.input.captures.request_identifier, helpers.input.parcel?.parcel_identifier].some(
      (v) => v != null && v !== id,
    )
  )
    throw invalidSourceRecord;
  if (typeof id !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{4}\.\d{3}$/.test(id))
    throw invalidSourceRecord;
  const count = captures.filter((c) => c.name.startsWith('bills-')).length
  for (let i = 0; i < count; i++) {
    const name = 'bills-' + i
    const page = await json(name)
    const req = request(name)
    if (
      req.method !== 'POST' ||
      req.json.pageSize !== 100 ||
      Object.keys(req.json).length !== 3 ||
      req.url !== base + 'AdvancedBillSearch' ||
      req.json.parcelId !== id ||
      req.json.pageIndex !== i ||
      (i && total !== page.totalCount) ||
      page.results.some((r) => r.parcelId !== id)
    )
      throw invalidSourceRecord;
    total = page.totalCount
    rows.push(...page.results.map((row) => ({ row, name })))
  }
  if (rows.length !== total || rows.some((r) => typeof r.row.id !== 'string' || !/^\d+$/.test(r.row.id)))
    throw invalidSourceRecord;
  const history = rows.filter(({ row }) => row.billParentType === 'Real Property')
  if (
    captures.length !== count + history.length ||
    !history.length ||
    history.length !== captures.filter((c) => c.name.startsWith('bill-')).length ||
    new Set(history.map(({ row }) => row.id)).size !== history.length
  )
    throw invalidSourceRecord;
  history.sort((a, b) => Number(b.row.taxYear) - Number(a.row.taxYear))
  const latest = 'bill-' + history[0].row.id
  const bill = await json(latest)
  const s = bill.situs
  if (
    !s ||
    !s.parcelNum ||
    /^(?:UNIT |APT |#)(?:0+|NONE|UNKNOWN|TBD|NA|NULL)$/.test(clean(s.streetMisc)) ||
    !/^[1-9]\d*[A-Z]?$/.test(s.streetNum) ||
    [s.streetName, s.postalCity].some(
      (v) =>
        !/[A-Z]/.test(clean(v)) ||
        /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|TBD|UNAVAILABLE|UNK|NOT ASSIGNED|NO ADDRESS|NO SITUS)\b/.test(
          clean(v),
        ) ||
        /^(UNKNOWN|NOT PROVIDED|UNASSIGNED ADDRESS|NOT ASSIGNED|UNNAMED|NO SITUS|NO STREET|NOT APPLICABLE|PENDING|TBA|NONE|NULL|N\/?A|TBD|FORSYTH|UNASSIGNED|VACANT|NO ADDRESS|NOT AVAILABLE)$/.test(
          clean(v),
        ),
    ) ||
    s.state !== 'NC' ||
    !/^(?!00000|99999)\d{5}$/.test(s.zip) ||
    (s.zipExtension && !/^\d{4}$/.test(s.zipExtension)) ||
    (s.streetMisc && !/^(?:(?:UNIT |APT |#)[A-Z0-9-]+|[A-Z]|[1-9]\d*)$/.test(s.streetMisc))
  )
    throw invalidSourceRecord;
  await entity(
    'normalized_address',
    {
      street_number: s.streetNum,
      street_name: clean(s.streetName),
      street_pre_directional_text: s.directionalPrefix || null,
      street_post_directional_text: s.directionalSuffix || null,
      street_suffix_type: title(s.streetType),
      unit_identifier: s.streetMisc?.replace(/^(UNIT |APT |#)/, '') || null,
      route_number: null,
      city_name: clean(s.postalCity),
      county_name: 'Forsyth',
      state_code: s.state,
      country_code: 'US',
      postal_code: s.zip,
      plus_four_postal_code: s.zipExtension || null,
    },
    'normalized_address',
    latest,
  )
  await link('normalized_address_has_source_http_request', 'normalized_address', key(history[0].name))
  const property = bill.properties?.filter((v) => v.propertyType === 'Real' && !v.voidDate)
  await entity(
    'property',
    {
      parcel_identifier: bill.parcelId,
      property_type: 'LandParcel',
      property_legal_description_text: property?.length === 1 ? property[0].description || null : null,
    },
    'property',
    latest,
  )
  await link('property_has_address', 'property', 'normalized_address')
  const description = property?.length === 1 ? property[0].description : ''
  await entity(
    'location',
    {
      township: null,
      range: null,
      section: null,
      block: /(?:^| )(?:BL:?(?=\d)|BLK |BLOCK |B(?=\d))([A-Z0-9-]+)\b/.exec(description)?.[1] ?? null,
      lot:
        /\b(?:LO:?(?=\d)|LOT ) *([A-Z0-9-]+)/.exec(description)?.[1] ??
        /^(\d+) (?:S\d|PB ?\d|B\d)/.exec(description)?.[1] ??
        null,
    },
    'location',
    latest,
  )
  await link('property_has_location', 'property', 'location')
  let previous
  const roll = {}
  const years = new Set(),
    legacy = new Set(),
    priorUnits = new Set()
  for (const { row, name } of history) {
    const source = 'bill-' + row.id
    const b = await json(source)
    const partial =
      b.description === 'ANNEXATION' &&
      b.monthsBilled > 0 &&
      b.monthsBilled < 12 &&
      Number(b.yearFor) === Number(b.taxYear) - 1
    if (
      request(source).method !== 'GET' ||
      b.owners?.some((o) => o.isConfidential) ||
      request(source).url !== base + 'GetbillDetails' ||
      request(source).multiValueQueryString.BillId.length !== 1 ||
      request(source).multiValueQueryString.BillId[0] !== row.id ||
      String(b.billPk) !== row.id ||
      b.id !== row.id ||
      b.parcelId !== id ||
      (b.searchParcelId && b.searchParcelId !== id) ||
      !/^\d{4}$/.test(b.taxYear) ||
      row.originalBillAmount !== b.billAmount ||
      b.formattedBillNumber !== row.billNumber ||
      (!partial && b.yearFor !== b.taxYear) ||
      b.taxYear !== row.taxYear ||
      b.parentSubtype !== 'Real Property' ||
      b.billType !== 'REG' ||
      (!partial && b.monthsBilled !== 12) ||
      years.has(b.yearFor)
    )
      throw invalidSourceRecord;
    years.add(b.yearFor)
    checkSitus(row, b, bill, legacy, previous, roll)
    previous = b
    if (b.situs.streetMisc) priorUnits.add(b.situs.streetMisc)
    if (priorUnits.size > 1 || (priorUnits.size && !b.situs.streetMisc))
      throw invalidSourceRecord;
    const lines = b.billLineItems.filter((l) => l.levyType === 'TAX')
    if (!lines.length || !lines.every((l) => Number.isFinite(l.levyAmount)))
      throw Error('Missing levies')
    const assessed = b.adjustedRealValue ?? b.realValue
    const exempt = b.adjustedExemptValue ?? b.exemptValue
    const use = b.adjustedUseValue ?? b.useValue
    const taxable = Number.isFinite(use) && Number.isFinite(exempt) ? use - exempt : null
    if (
      !Number.isFinite(assessed) ||
      assessed < 0 ||
      !Number.isFinite(exempt) ||
      exempt < 0 ||
      !Number.isFinite(b.billAmount) ||
      b.billAmount < 0
    )
      throw Error('Missing assessment or bill total')
    const data = {
      tax_year: Number(b.yearFor),
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
      property_building_amount: null,
      yearly_tax_amount: Math.round(lines.reduce((sum, v) => sum + v.levyAmount, 0) * 100) / 100,
      property_assessed_value_amount: assessed,
      property_exemption_amount: exempt,
    }
    // NCPTS quotes per $100. Verify the taxable base against each rounded levy before conversion.
    if (
      taxable > 0 &&
      lines.every(
        (l) =>
          Number.isFinite(l.taxRate) && Math.abs(l.levyAmount - (taxable * l.taxRate) / 100) < 0.011,
      )
    ) {
      data.millage_rate = Number((10 * lines.reduce((sum, v) => sum + v.taxRate, 0)).toFixed(6))
      data.property_taxable_value_amount = taxable
      if (lines.some((l) => l.taxDistrict === 'FORSYTH')) data.county_taxable_value_amount = taxable
      if (lines.some((l) => / (FIRE|DIST)$/.test(l.taxDistrict)))
        data.special_district_taxable_value_amount = taxable
      if (
        lines.some(
          (l) =>
            ['JURSWS'].includes(l.sourceJurisdiction) && ['WINSTON-SALEM CITY'].includes(l.taxDistrict),
        )
      )
        data.city_taxable_value_amount = taxable
    }
    if (
      lines.length === b.billLineItems.length &&
      Math.abs(data.yearly_tax_amount - b.billAmount) > 0.005
    )
      throw Error('Tax levies disagree with bill total')
    // Mixed vehicle bills and partial annexations do not report a standalone
    // full-year real-estate levy. Keep the assessment and the complete bill.
    if (partial || b.personalValue || b.properties?.some((p) => p.propertyType !== 'Real'))
      delete data.yearly_tax_amount
    const tax = await entity('tax', data, 'tax_' + b.yearFor, source)
    await link('property_has_tax', 'property', tax)
    await link('tax_has_source_http_request', tax, key(name))
    const file = await entity(
      'file',
      {
        name: 'Forsyth tax bill ' + b.formattedBillNumber,
        original_url: base + 'GetbillDetails?BillId=' + b.id,
      },
      'file_' + b.yearFor,
      source,
    )
    await link('tax_has_file', tax, file)
    if (source === latest) await link('property_has_file', 'property', file)
  }
  await entity(
    'tax_authority',
    {
      authority_name: 'Forsyth County',
      authority_category: 'County',
      authority_account_identifier: null,
    },
    'tax_authority',
    'bills-0',
  )
  await link('property_has_tax_authority', 'property', 'tax_authority')
  await link('tax_has_authority', 'tax_' + bill.taxYear, 'tax_authority')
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
