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

// Legacy bills print both "US 64 HWY" and "US HWY 64". Check
// equivalent route order only during validation, preserving current fields.
const route = (v) => clean(v).replace(/\b(US|NC) (\d+[A-Z]?) HWY$/, '$1 HWY $2')
function checkSitus(row, b, latest) {
  const s = b.situs
  const current = latest.situs
  if (!s || s.parcelNum !== b.parcelId || row.propertyAddress2 || s.genericAddress2 || s.genericAddress3)
    throw invalidSourceRecord;
  const street = (a) =>
    [a.streetNum, a.directionalPrefix, a.streetName, a.streetType, a.directionalSuffix, a.streetMisc]
      .filter(Boolean)
      .join(' ')
  const place =
    [s.postalCity, s.state, s.zip].filter(Boolean).join(' ') + (s.zipExtension ? '-' + s.zipExtension : '')
  // Some historical abstracts use the county label in the postal city slot.
  // Require a prior year and the same account, street, unit, state and ZIP.
  const legacyCounty =
    b.taxYear < latest.taxYear &&
    b.baseNumber &&
    b.baseNumber === latest.baseNumber &&
    s.postalCity === 'RANDOLPH' &&
    s.zip === current.zip
  if (
    (s.genericAddress1 && clean(street(s)) !== clean(s.genericAddress1)) ||
    clean(street(s) + ' ' + place) !== clean(s.formattedAddress) ||
    clean(s.formattedAddress) !== clean(row.propertyAddress) ||
    clean(street(s)) !== clean(row.propertyAddress1) ||
    clean(place) !== clean(row.propertyAddress3) ||
    route(street(s)) !== route(street(current)) ||
    [
      'streetNum',
      'directionalPrefix',
      'directionalSuffix',
      'streetMisc',
      'state',
      'zip',
      'zipExtension',
    ].some((k) => clean(s[k]) !== clean(current[k])) ||
    (!legacyCounty && clean(s.postalCity) !== clean(current.postalCity))
  )
    throw invalidSourceRecord;
}

async function mapPreparedRecord(helpers) {
  const { entity, link, captures, request, json, key } = await context(helpers)
  const base = 'https://bcpwa.ncptscloud.com/api/'
  const rows = []
  let total
  const id = request('bills-0').json.parcelId
  if (typeof id !== 'string' || !/^(?!0+$)\d{10}$/.test(id)) throw invalidSourceRecord;
  if (
    [helpers.input.captures.request_identifier, helpers.input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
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
  if (rows.length !== total) throw invalidSourceRecord;
  const history = rows.filter(({ row }) => row.billParentType === 'Real Property')
  if (
    captures.length !== count + history.length ||
    !history.length ||
    history.length !== captures.filter((c) => c.name.startsWith('bill-')).length ||
    new Set(history.map(({ row }) => row.id)).size !== history.length
  )
    throw invalidSourceRecord;
  history.sort(
    (a, b) =>
      Number(b.row.taxYear) - Number(a.row.taxYear) ||
      Number(a.row.billType !== 'REG') - Number(b.row.billType !== 'REG'),
  )
  if (history[0].row.billType !== 'REG') throw invalidSourceRecord;
  const latest = 'bill-' + history[0].row.id
  const bill = await json(latest)
  const s = bill.situs
  if (
    !s ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(clean(s.streetName)) ||
    !/^[A-Z][A-Z '-]*$/.test(clean(s.postalCity)) ||
    /\b(?:UNIT|APT|STE|SUITE|PO BOX|P O BOX|MULTIPLE|UNKNOWN|UNASSIGNED|UNNAMED|NO ADDRESS|NO SITUS|VACANT|TBD)\b/.test(
      clean(s.streetName),
    ) ||
    s.parcelNum !== id ||
    !/^[1-9]\d*[A-Z]?$/.test(s.streetNum) ||
    [s.streetName, s.postalCity].some(
      (v) =>
        !/[A-Z]/.test(clean(v)) ||
        /^(UNKNOWN|NOT PROVIDED|UNASSIGNED ADDRESS|NOT ASSIGNED|UNNAMED|NO SITUS|NO STREET|NOT APPLICABLE|PENDING|TBA|NONE|NULL|N\/?A|TBD|RANDOLPH|UNASSIGNED|VACANT|NO ADDRESS|NOT AVAILABLE)$/.test(
          clean(v),
        ),
    ) ||
    s.state !== 'NC' ||
    !/^(?!00000|99999)\d{5}$/.test(s.zip) ||
    (s.zipExtension && !/^\d{4}$/.test(s.zipExtension)) ||
    (s.streetMisc && !/^(UNIT |APT |#)(?!0+$|UNKNOWN$|TBD$)[A-Z0-9-]+$/.test(s.streetMisc))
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
      county_name: 'Randolph',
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
      subdivision: /^([^;]+)(?:;L[0-9-]+ PLPB| LO:[0-9]+ PH:)/.exec(property?.[0]?.description)?.[1],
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
        /;L([0-9-]+)\b/.exec(description)?.[1] ??
        /\b(?:LO:|LOT ) *([A-Z0-9-]+)/.exec(description)?.[1] ??
        /^(\d+) (?:S\d|PB ?\d|B\d)/.exec(description)?.[1] ??
        null,
    },
    'location',
    latest,
  )
  await link('property_has_location', 'property', 'location')
  const listings = new Set()
  for (const { row, name } of history) {
    const source = 'bill-' + row.id
    const b = await json(source)
    const deferred =
      row.billType === 'DEFLND' &&
      b.billType === 'DLD' &&
      b.sourceBillType === 'BLTPDEFLND' &&
      row.billStatus === 'DEFERRED' &&
      b.statusType === 'DEFERRED'
    if (
      !/^\d+$/.test(row.id) ||
      typeof row.id !== 'string' ||
      request(source).method !== 'GET' ||
      request(source).multiValueQueryString.BillId.length !== 1 ||
      request(source).url !== base + 'GetbillDetails' ||
      request(source).multiValueQueryString.BillId[0] !== row.id ||
      b.id !== row.id ||
      b.parcelId !== id ||
      b.searchParcelId !== id ||
      !b.baseNumber ||
      (!deferred && row.billType !== b.billType) ||
      b.yearFor !== b.taxYear ||
      [b.baseNumber, b.taxYear, b.yearFor, b.listingType, b.sequenceNumber].join('-') !==
        b.formattedBillNumber ||
      !/^\d{4}$/.test(b.taxYear) ||
      row.originalBillAmount !== b.billAmount ||
      b.formattedBillNumber !== row.billNumber ||
      b.taxYear !== row.taxYear ||
      b.parentSubtype !== 'Real Property' ||
      (!deferred && b.billType !== 'REG') ||
      b.monthsBilled !== 12 ||
      b.personalValue ||
      b.properties?.some((v) => v.propertyType !== 'Real') ||
      listings.has(b.taxYear + '/' + b.listingType)
    )
      throw invalidSourceRecord;
    listings.add(b.taxYear + '/' + b.listingType)
    checkSitus(row, b, bill)
    const regular = history.filter((v) => v.row.taxYear === b.taxYear && v.row.billType === 'REG')
    const split = regular.length > 1
    const lines = b.billLineItems.filter((l) => l.levyType === 'TAX')
    if (
      !lines.some((l) => l.taxDistrict === 'RANDOLPH') ||
      !lines.every((l) => Number.isFinite(l.levyAmount))
    )
      throw Error('Missing levies')
    const assessed = b.adjustedRealValue ?? b.realValue
    const exempt = b.adjustedExemptValue ?? b.exemptValue
    const use = b.adjustedUseValue ?? b.useValue
    // If the exemption field is absent, test the reported use value
    // directly against every levy without publishing a zero exemption.
    const taxable = Number.isFinite(use) ? use - (exempt ?? 0) : null
    if (
      (exempt != null && (!Number.isFinite(exempt) || exempt < 0)) ||
      ![assessed, b.billAmount].every((v) => Number.isFinite(v) && v >= 0)
    )
      throw Error('Missing assessment or bill total')
    const data = {
      tax_year: Number(b.taxYear),
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
      property_building_amount: null,
      yearly_tax_amount: Math.round(lines.reduce((sum, v) => sum + v.levyAmount, 0) * 100) / 100,
      property_assessed_value_amount: assessed,
      property_exemption_amount: exempt ?? undefined,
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
      if (lines.some((l) => l.taxDistrict === 'RANDOLPH')) data.county_taxable_value_amount = taxable
      if (lines.some((l) => / FIRE$/.test(l.taxDistrict)))
        data.special_district_taxable_value_amount = taxable
      if (lines.some((l) => / SCHOOL$/.test(l.taxDistrict))) data.school_taxable_value_amount = taxable
      if (lines.some((l) => l.sourceJurisdiction === 'JURSTRIN' && l.taxDistrict === 'TRINITY'))
        data.city_taxable_value_amount = taxable
    }
    if (
      !b.billLineItems.every((l) => Number.isFinite(l.levyAmount) && l.levyAmount >= 0) ||
      Math.abs(b.billLineItems.reduce((sum, l) => sum + l.levyAmount, 0) - b.billAmount) > 0.005
    )
      throw Error('Tax levies disagree with bill total')
    // Keep each distinct listing and its evidence. One bill by itself
    // does not establish the annual tax when there are several listings.
    if (split) delete data.yearly_tax_amount
    // A deferred land bill documents the amount held in deferral for
    // its regular bill. It is not another annual tax or an exemption.
    let tax
    if (deferred) {
      if (
        regular.length !== 1 ||
        !(b.deferredValue > 0) ||
        b.dueAmount !== 0 ||
        !lines.every(
          (l) =>
            Number.isFinite(l.taxRate) &&
            Math.abs(l.levyAmount - (b.deferredValue * l.taxRate) / 100) < 0.011,
        )
      )
        throw Error('Unresolved deferred tax')
      const parent = await json('bill-' + regular[0].row.id)
      if (
        ['baseNumber', 'taxYear', 'realValue', 'useValue', 'deferredValue', 'parcelId'].some(
          (k) => b[k] !== parent[k],
        )
      )
        throw Error('Deferred bill conflict')
      tax = 'tax_' + parent.id
      await link('tax_has_source_http_request', tax, key(source))
    } else {
      tax = await entity('tax', data, 'tax_' + b.id, source)
      await link('property_has_tax', 'property', tax)
    }
    if (!deferred || regular[0].name !== name) await link('tax_has_source_http_request', tax, key(name))
    const file = await entity(
      'file',
      {
        name: 'Randolph tax bill ' + b.formattedBillNumber,
        original_url: base + 'GetbillDetails?BillId=' + b.id,
      },
      'file_' + b.id,
      source,
    )
    await link('tax_has_file', tax, file)
    if (source === latest) await link('property_has_file', 'property', file)
  }
  await entity(
    'tax_authority',
    {
      authority_name: 'Randolph County',
      authority_category: 'County',
      authority_account_identifier: bill.baseNumber,
    },
    'tax_authority',
    latest,
  )
  await link('tax_has_authority', 'tax_' + bill.id, 'tax_authority')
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
