import { load } from 'cheerio'
const clean = (v) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const base = 'https://www.manateepao.gov/wp-content/themes/frontier-child/models/pao-model-'

function situs(raw, state = 'FL') {
  const m = clean(raw)
    .toUpperCase()
    .match(/^(\d+[A-Z]?) ([^,]+),\s*([A-Z '-]+),\s*([A-Z]{2}) (\d{5})(?:-(\d{4}))?$/)
  if (
    !m ||
    m[4] !== state ||
    /^0+[A-Z]?$/.test(m[1]) ||
    /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|REDACTED|CONFIDENTIAL|VACANT|UNNAMED|NONE|TBD|NULL|N\/A|NO ADDRESS|NOT ASSIGNED|P\.? ?O\.? BOX)\b/.test(
      m[2] + ' ' + m[3],
    ) ||
    /[;&/]|^[-. ]+$/.test(m[2]) ||
    !/[A-Z]/.test(m[3]) ||
    /^(00000|99999)$/.test(m[5])
  )
    throw invalidSourceRecord;
  const [, number, street, city, , zip, plus] = m
  const unit = street.match(/ (?:#|UNIT |APT |STE |SUITE )([A-Z0-9-]+)$/)
  const tokens = street.replace(unit?.[0] || '', '').split(' ')
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const pre = tokens.length > 1 && direction.test(tokens[0]) ? tokens.shift() : null
  const post = tokens.length > 1 && direction.test(tokens.at(-1)) ? tokens.pop() : null
  const suffix =
    tokens.length > 1 &&
    /^(?:ST|AVE|BLVD|RD|DR|PL|LN|TER|CT|TRL|CIR|PKWY|PLZ|HWY|CV|LOOP|WAY|RUN|SQ|PATH|PT|EXPY)$/.test(
      tokens.at(-1),
    )
      ? tokens.pop()
      : null
  if (
    !tokens.length ||
    tokens.some((w) => direction.test(w) || /^(?:#.*|UNIT|STE|APT|SUITE)$/.test(w))
  )
    throw invalidSourceRecord;
  const name = tokens.join(' ')
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix && suffix[0] + suffix.slice(1).toLowerCase(),
    unit_identifier: unit?.[1] || null,
    route_number: name.match(/^(?:SR|US|CR) (\d+)$/)?.[1] || null,
    city_name: city,
    postal_code: zip,
    plus_four_postal_code: plus || null,
    county_name: 'Manatee',
    state_code: state,
    country_code: 'US',
  }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const names = input.captures.captures.map((c) => c.name).sort()
  if (names.join(',') !== 'owner,value-history')
    throw Error('Missing or duplicate appraiser evidence')
  const request = (name) => input.captures.captures.find((c) => c.name === name)?.request
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  const source = (name) => 'source_http_request_' + name.replace(/-/g, '_')
  async function emit(type, name, data, evidence = 'owner') {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, source(evidence))
  }
  const html = await readCapture('owner')
  const $ = load(html)
  $('script,.modal,.pao-sr-only,.modal-copy').remove()
  const fields = {}
  $('.row.no-gutters').each((_, row) => {
    const cells = $(row).children('div')
    const label = clean(cells.eq(0).text())
    if (!label) return
    if (Object.prototype.hasOwnProperty.call(fields, label))
      throw Error('Multiple appraiser fields: ' + label)
    fields[label] = clean(cells.eq(1).text())
  })
  const id = fields['Parcel ID:']
  if (
    !/^\d{5,12}$/.test(id) ||
    request('owner')?.method !== 'POST' ||
    request('owner')?.url !== base + 'owner.php' ||
    request('owner').body !==
      'data=' +
        encodeURIComponent(
          JSON.stringify({ parid: id, ownerType: '', parcel_type: 'real_property' }),
        )
  )
    throw invalidSourceRecord;
  const address = situs(fields['Situs Address:'])
  for (const { name, request: r } of input.captures.captures) {
    await writeJson(source(name), r)
    await link(
      'source_http_request_has_source_document',
      source(name),
      input.capture_documents[name],
    )
  }
  await emit('normalized_address', 'normalized_address', address)
  async function table(name, required) {
    const r = request(name)
    if (
      r?.method !== 'GET' ||
      Object.keys(r.multiValueQueryString ?? {}).join() !== 'parid' ||
      r?.url !== base + name + '.php' ||
      JSON.stringify(r.multiValueQueryString?.parid) !== JSON.stringify([id])
    )
      throw invalidSourceRecord;
    const { cols, rows } = JSON.parse(await readCapture(name))
    const titles = cols.map((c) => c.title.replace(/&nbsp;/g, ' '))
    if (new Set(titles).size !== titles.length || required.some((k) => !titles.includes(k)))
      throw Error('Unexpected columns for ' + name)
    return rows.map((row) => {
      if (row.length !== titles.length) throw invalidSourceRecord;
      return Object.fromEntries(titles.map((k, i) => [k, clean(row[i])]))
    })
  }
  function amount(v) {
    if (!v) return null
    if (!/^-?\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(v)) throw Error('Malformed amount')
    const value = v.replace(/[$,]/g, '')
    if (!/^-?\d+(?:\.\d+)?$/.test(value)) throw Error('Invalid numeric value')
    return Number(value)
  }
  const full = html.match(
    /<textarea[^>]*aria-label=['"]Download['"][^>]*>([\s\S]*?)<\/textarea>/i,
  )?.[1]
  const legal = clean(
    full ? load('<div>' + full + '</div>')('div').text() : fields['Short Description:'],
  )
    .replace(/\[Full Description\]$/, '')
    .trim()
  const pi = legal.match(/\bPI\s*#\s*([\d./]+)\s*$/i)?.[1]?.replace(/\D/g, '')
  if (pi && pi !== id) throw invalidSourceRecord;
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal || null,
  }
  const units = amount(fields['Living Units:'])
  if (units !== null) property.number_of_units = units
  await emit('property', 'property', property)
  await link('property_has_address', 'property', 'normalized_address')
  const parts = fields['Sec/Twp/Rge:']?.split('-')
  if (parts?.length !== 3 || parts.some((part) => !part)) throw Error('Missing survey location')
  await emit('location', 'location', {
    section: parts[0],
    township: parts[1],
    range: parts[2],
    lot: /^LOT (\d+[A-Z]?)\b/i.exec(legal)?.[1] || null,
    block: /\bBLK ([A-Z0-9]+)\b/i.exec(legal)?.[1] || null,
  })
  await link('property_has_location', 'property', 'location')
  await emit('file', 'file', {
    name: 'Manatee County Property Appraiser parcel ' + id,
    original_url: 'https://www.manateepao.gov/parcel/?parid=' + id,
  })
  await link('property_has_file', 'property', 'file')
  // The district displayed on the card is current only.
  const district = fields['Tax District:']?.match(
    /^(\d+);\s*(.+FIRE(?: CONTROL| RESCUE)? DISTRICT)$/,
  )
  if (district) {
    await emit('tax_authority', 'tax_authority', {
      authority_account_identifier: district[1],
      authority_category: 'Fire District',
      authority_name: district[2],
    })
    await link('property_has_tax_authority', 'property', 'tax_authority')
  }
  const taxes = await table('value-history', [
    'January 1 Tax Year',
    'Homestead Exemption',
    'Land Value',
    'Improvements Value',
    'Just/Market Value',
    'Non-School Assessed Value',
    'County Taxable Value',
    'School Taxable Value',
    'Municipality Taxable Value',
    'Ind. Spc. Dist Taxable Value',
    'Ad Valorem Taxes',
    'Non-Ad Valorem Taxes',
  ])
  if (!taxes.length) throw invalidSourceRecord;
  taxes.sort((a, b) => Number(b['January 1 Tax Year']) - Number(a['January 1 Tax Year']))
  const years = new Set()
  let linkedExemption = false
  for (const row of taxes) {
    const year = row['January 1 Tax Year']
    if (!/^\d{4}$/.test(year)) throw invalidSourceRecord;
    if (
      !Object.keys(row).some(
        (k) => k !== 'January 1 Tax Year' && k !== 'Homestead Exemption' && row[k],
      )
    )
      throw invalidSourceRecord;
    if (years.has(year)) throw invalidSourceRecord;
    years.add(year)
    const ad = amount(row['Ad Valorem Taxes']),
      non = amount(row['Non-Ad Valorem Taxes'])
    const tax = {
      tax_year: Number(year),
      period_start_date: null,
      period_end_date: null,
      monthly_tax_amount: null,
      property_land_amount: amount(row['Land Value']),
      property_building_amount: amount(row['Improvements Value']),
      property_market_value_amount: amount(row['Just/Market Value']),
      property_assessed_value_amount: amount(row['Non-School Assessed Value']),
      county_taxable_value_amount: amount(row['County Taxable Value']),
      school_taxable_value_amount: amount(row['School Taxable Value']),
      city_taxable_value_amount: amount(row['Municipality Taxable Value']),
      special_district_taxable_value_amount: amount(row['Ind. Spc. Dist Taxable Value']),
    }
    for (const key of Object.keys(tax))
      if (tax[key] === null && key.endsWith('_value_amount')) delete tax[key]
    if (ad !== null && non !== null) tax.yearly_tax_amount = Math.round((ad + non) * 100) / 100
    // Use the non-school assessment and county tax base for the parcel-level fields.
    if (tax.county_taxable_value_amount != null)
      tax.property_taxable_value_amount = tax.county_taxable_value_amount
    const name = 'tax_' + year
    await emit('tax', name, tax, 'value-history')
    await link('property_has_tax', 'property', name)
    await link('tax_has_file', name, 'file')
    if (row['Homestead Exemption'] === 'Yes') {
      const ref = 'tax_exemption_' + year
      await emit(
        'tax_exemption',
        ref,
        {
          tax_year: Number(year),
          exemption_type: 'Homestead',
          taxable_value_amount: tax.county_taxable_value_amount,
        },
        'value-history',
      )
      // One such relationship per group. Keep year and evidence on every exemption.
      if (!linkedExemption) await link('tax_has_exemptions', name, ref)
      linkedExemption = true
    }
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


async function transformReport(context) {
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

// Read only this report's captures. Keep original request objects and map
// each local name back to the actual embedded document in the shared ZIP.
export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  const captures = [], names = new Map(), documents = Object.create(null)
  for (const item of archive.captures) {
    const parts = /^([cst]+)-(.+)$/.exec(item?.name)
    if (!parts || !item.request) return context.reject('INVALID_CAPTURE_METADATA')
    if (!parts[1].includes('t')) continue
    const name = parts[2]
    if (names.has(name)) return context.reject('DUPLICATE_CAPTURE')
    names.set(name, item.name)
    documents[name] = context.input.capture_documents?.[item.name]
    captures.push({ ...item, name })
  }
  if (!captures.length) return context.reject('MISSING_REPORT')
  function resolve(name) {
    if (!names.has(name)) throw Error('UNKNOWN_CAPTURE')
    return names.get(name)
  }
  return transformReport({
    ...context,
    input: { ...context.input, capture_documents: documents, captures: { ...archive, captures } },
    readCapture: name => context.readCapture(resolve(name)),
    readCaptureBytes: name => context.readCaptureBytes(resolve(name)),
  })
}
