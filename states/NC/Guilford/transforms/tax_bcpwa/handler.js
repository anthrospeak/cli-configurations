// Split one leading compass token only when the source has no separate prefix.
function streetParts(value, prefix) {
  const street = clean(value)
  const match = /^(N|S|E|W|NE|NW|SE|SW) (.+)$/.exec(street)
  if (!prefix && match) return { street_name: match[2], street_pre_directional_text: match[1] }
  return { street_name: street, street_pre_directional_text: prefix || null }
}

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

const norm = (v) => clean(v).replace(/\bAV\b/g, 'AVE')
function checkSitus(row, b, current) {
  const s = b.situs
  const street =
    [s.streetNum, s.directionalPrefix, s.streetName, s.streetType, s.directionalSuffix, s.streetMisc]
      .filter(Boolean)
      .join(' ') || s.genericAddress1
  const locality =
    [s.postalCity, s.state, s.zip].filter(Boolean).join(' ') + (s.zipExtension ? '-' + s.zipExtension : '')
  const full = s.postalCity || s.zip ? street + ' ' + locality : street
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
    (s.parcelNum && s.parcelNum !== '-1' && s.parcelNum !== b.parcelId)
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
  // Some old abstracts lack a suffix, city or ZIP. Compare every available
  // component and never use a legacy county-only line as the postal city.
  const short =
    !s.streetType &&
    !current.directionalSuffix &&
    !current.streetMisc &&
    norm(street) ===
      norm([current.streetNum, current.directionalPrefix, current.streetName].filter(Boolean).join(' '))
  if (
    (norm(street) !== norm(expected) && !short) ||
    (s.postalCity && !(s.postalCity === 'GUILFORD' && !s.zip) && s.postalCity !== current.postalCity) ||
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
  if (typeof id !== 'string' || !/^[1-9]\d{0,9}$/.test(id)) throw invalidSourceRecord;
  const count = captures.filter((c) => c.name.startsWith('bills-')).length
  for (let i = 0; i < count; i++) {
    const name = 'bills-' + i
    const page = await json(name)
    const req = request(name)
    if (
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
  if (rows.length !== total) throw invalidSourceRecord;
  const history = rows.filter(({ row }) => row.billParentType === 'Real Property')
  if (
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
    s.parcelNum !== id ||
    !/^[1-9]\d*[A-Z]?$/.test(s.streetNum) ||
    [s.streetName, s.postalCity].some(
      (v) =>
        !/[A-Z]/.test(clean(v)) ||
        /^(UNKNOWN|NOT PROVIDED|UNASSIGNED ADDRESS|NOT ASSIGNED|UNNAMED|NO SITUS|NO STREET|NOT APPLICABLE|PENDING|TBA|NONE|NULL|N\/?A|TBD|GUILFORD|UNASSIGNED|VACANT|NO ADDRESS|NOT AVAILABLE)$/.test(
          clean(v),
        ),
    ) ||
    s.state !== 'NC' ||
    !/^(?!00000)\d{5}$/.test(s.zip) ||
    (s.zipExtension && !/^\d{4}$/.test(s.zipExtension)) ||
    (s.streetMisc && !/^(UNIT |APT |#)[A-Z0-9-]+$/.test(s.streetMisc))
  )
    throw invalidSourceRecord;
  await entity(
    'normalized_address',
    {
      street_number: s.streetNum,
      ...streetParts(s.streetName, s.directionalPrefix),
      street_post_directional_text: s.directionalSuffix || null,
      street_suffix_type: title(s.streetType),
      unit_identifier: s.streetMisc?.replace(/^(UNIT |APT |#)/, '') || null,
      route_number: null,
      city_name: clean(s.postalCity),
      county_name: 'Guilford',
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
      block: /(?:^| )(?:BLK |BLOCK |B(?=\d))([A-Z0-9-]+)\b/.exec(description)?.[1] ?? null,
      lot:
        /\b(?:LO:|LOT ) *([A-Z0-9-]+)/.exec(description)?.[1] ??
        /^(\d+) (?:S\d|PB ?\d|B\d)/.exec(description)?.[1] ??
        null,
    },
    'location',
    latest,
  )
  await link('property_has_location', 'property', 'location')
  const years = new Set()
  for (const { row, name } of history) {
    const source = 'bill-' + row.id
    const b = await json(source)
    if (
      request(source).url !== base + 'GetbillDetails' ||
      request(source).multiValueQueryString.BillId[0] !== row.id ||
      b.id !== row.id ||
      b.parcelId !== id ||
      (b.searchParcelId && b.searchParcelId !== id) ||
      !/^\d{4}$/.test(b.taxYear) ||
      row.originalBillAmount !== b.billAmount ||
      b.formattedBillNumber !== row.billNumber ||
      b.taxYear !== row.taxYear ||
      b.parentSubtype !== 'Real Property' ||
      b.billType !== 'REG' ||
      b.monthsBilled !== 12 ||
      years.has(b.taxYear)
    )
      throw invalidSourceRecord;
    years.add(b.taxYear)
    checkSitus(row, b, s)
    const lines = b.billLineItems.filter((l) => l.levyType === 'TAX')
    if (!lines.length || !lines.every((l) => Number.isFinite(l.levyAmount))) throw Error('Missing levies')
    const assessed = b.adjustedRealValue ?? b.realValue
    const exempt = b.adjustedExemptValue ?? b.exemptValue
    const use = b.adjustedUseValue ?? b.useValue
    const taxable = Number.isFinite(use) && Number.isFinite(exempt) ? use - exempt : null
    if (!Number.isFinite(assessed) || !Number.isFinite(b.billAmount))
      throw Error('Missing assessment or bill total')
    const data = {
      tax_year: Number(b.taxYear),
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
        (l) => Number.isFinite(l.taxRate) && Math.abs(l.levyAmount - (taxable * l.taxRate) / 100) < 0.011,
      )
    ) {
      data.millage_rate = Number((10 * lines.reduce((sum, v) => sum + v.taxRate, 0)).toFixed(6))
      data.property_taxable_value_amount = taxable
      if (lines.some((l) => l.taxDistrict === 'GUILFORD')) data.county_taxable_value_amount = taxable
      if (lines.some((l) => / (FIRE|FPSD|SANITARY|HIST)$/.test(l.taxDistrict)))
        data.special_district_taxable_value_amount = taxable
      if (
        lines.some(
          (l) =>
            ['JURSGREE', 'JURSHGPT'].includes(l.sourceJurisdiction) &&
            ['GREENSBORO', 'HIGH POINT'].includes(l.taxDistrict),
        )
      )
        data.city_taxable_value_amount = taxable
    }
    if (lines.length === b.billLineItems.length && Math.abs(data.yearly_tax_amount - b.billAmount) > 0.005)
      throw Error('Tax levies disagree with bill total')
    const tax = await entity('tax', data, 'tax_' + b.taxYear, source)
    await link('property_has_tax', 'property', tax)
    await link('tax_has_source_http_request', tax, key(name))
    const file = await entity(
      'file',
      {
        name: 'Guilford tax bill ' + b.formattedBillNumber,
        original_url: base + 'GetbillDetails?BillId=' + b.id,
      },
      'file_' + b.taxYear,
      source,
    )
    await link('tax_has_file', tax, file)
    if (source === latest) await link('property_has_file', 'property', file)
  }
  await entity(
    'tax_authority',
    {
      authority_name: 'Guilford County',
      authority_category: 'County',
      authority_account_identifier: null,
    },
    'tax_authority',
    'bills-0',
  )
  await link('property_has_tax_authority', 'property', 'tax_authority')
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
