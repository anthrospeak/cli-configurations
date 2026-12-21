import * as cheerio from 'cheerio'
const base = 'https://www.charlescounty.org/treas/taxes/acctinquiry/'
const clean = (v) => v.replace(/\s+/g, ' ').trim()
function one($, label) {
  const cells = $('td')
    .filter((_, e) => clean($(e).text()) === label)
    .next('td')
  if (cells.length !== 1) throw Error('Missing or duplicate ' + label)
  return clean(cells.text())
}

function address(line, legal, lot) {
  // This service prints city and postal code in the mailing address only.
  const match =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (AVE|RD|DR|CT|BLVD|ST|PL|TER|LN|HWY|WAY|CIR|PKWY|TRL|RUN|PLZ|PARK|SQ|XING|PASS|PT|CV|WALK|LOOP|PATH|HL|GLN|GRV|EXPY|TRCE|MDWS|RDG|BND|HLS|CTR|GLNS|EST|ESTS|PIKE)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9-]+))?$/.exec(
      line,
    )
  if (!match) throw Error('Invalid premise address')
  const [, number, pre, name, suffix, printed] = match
  const units = [...legal.matchAll(/(?:^| )(?:IMPS)?UNIT +#?([A-Z0-9-]+)\b/g)].map((m) => m[1])
  const unit = printed || units[0] || null
  if (
    !/[A-Z]/.test(name) ||
    /\b(?:RDD|RD|ST|AVE|DR|LN|CT|HWY)$/.test(name) ||
    /\b(?:UNKNOWN|NA|UNK|UNNAMED|PENDING|TBD|NONE|UNASSIGNED|UNAVAILABLE|NULL|NO ADDRESS|NO NAME|NO STREET|VACANT|PO BOX|UNIT|SUITE|STE|APT|N|S|E|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    units.some((v) => v !== unit) ||
    (unit && /^(?:[0-]+|UNKNOWN|NONE|TBD|NA)$/.test(unit)) ||
    (/\bCONDO(?:MINIUM)?\b/.test(legal) && (!unit || (lot && lot !== unit)))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_pre_directional_text: pre || null,
    street_name: name,
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_post_directional_text: null,
    unit_identifier: unit,
    route_number: null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    county_name: 'Charles',
    state_code: 'MD',
    country_code: 'US',
  }
}

function bills($, account) {
  const heading = 'Year|Period|Type|Bill Number|Tax|Interest|Collected|Amount Due'
  const header = $('tr').filter(
    (_, tr) =>
      $(tr)
        .children('td')
        .toArray()
        .map((e) => clean($(e).text()))
        .join('|') === heading,
  )
  if (header.length !== 1) throw Error('Missing tax history')
  const yearly = new Map()
  const seen = new Set()
  for (const tr of header.nextAll('tr').toArray()) {
    const cells = $(tr).children('td')
    const [year, period, type, bill, amount] = cells.toArray().map((e) => clean($(e).text()))
    const href = cells.first().find('a').attr('onclick') || ''
    const query =
      'entityV2.jsp?txtPropertyNumber=' +
      account +
      '&txtTaxYear=' +
      year +
      '&txtTaxPeriod=' +
      period +
      '&txtTaxType=' +
      type
    if (
      cells.length !== 8 ||
      !/^(?:19|20)\d{2}$/.test(year) ||
      !/^(?:0100|0200|0250|0300|0350)$/.test(period) ||
      !/^(?:0100|0111|0200|0222|0250|0300|0350)$/.test(type) ||
      !href.includes("'" + query + "'") ||
      !/^\d+$/.test(bill) ||
      seen.has(year + '/' + bill) ||
      !/^\d+\.\d\d$/.test(amount)
    )
      throw invalidSourceRecord;
    seen.add(year + '/' + bill)
    // Sum distinct charges, including supplemental construction bills, in cents.
    const cents = (yearly.get(year) || 0) + Number(amount.replace('.', ''))
    if (!Number.isSafeInteger(cents)) throw Error('Invalid tax amount')
    yearly.set(year, cents)
  }
  if (!yearly.size || seen.size !== $('a[onclick*="entityV2.jsp"]').length)
    throw Error('Unresolved annual tax rows')
  return yearly
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const $ = cheerio.load(await readCapture('account'))
  const legal = cheerio.load(await readCapture('legal'))
  const local = one($, 'Property Number:')
  if (
    captures.length !== 2 ||
    !/^\d{8}$/.test(local) ||
    [$, legal].some((doc) => clean(doc('title').text()) !== "Charles County Treasurer's Office") ||
    !$('a[onclick*="legal.jsp"]')
      .attr('onclick')
      ?.includes('legal.jsp?propertyNumber=' + local + "'")
  )
    throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({
      type,
      from,
      to,
      name: 'rel_' + type + '_' + from + '_' + to,
    })
  for (const [name, key, path] of [
    ['account', 'txtPropertyNumber', 'display.jsp'],
    ['legal', 'propertyNumber', 'legal.jsp'],
  ]) {
    const request = captures.find((c) => c.name === name)?.request
    if (
      request?.method !== 'GET' ||
      request.url !== base + path ||
      JSON.stringify(request.multiValueQueryString) !== JSON.stringify({ [key]: [local] })
    )
      throw Error('Conflicting account request')
    await writeJson('request_' + name, request)
    await link(
      'source_http_request_has_source_document',
      'request_' + name,
      input.capture_documents[name],
    )
  }
  const lines = legal('td > div[align="left"]')
    .toArray()
    .map((e) => clean(legal(e).text()))
  const i = lines.findIndex((x) => /^MAP *=/.test(x))
  if (
    i < 1 ||
    lines.length !== i + 5 ||
    ['MAP', 'GRID', 'PARCEL', 'LOT', 'BLOCK'].some((key, n) => !lines[i + n].startsWith(key + ' ='))
  )
    throw invalidSourceRecord;
  const description = lines.slice(0, i).filter(Boolean).join(' ')
  const lot = lines[i + 3].slice(5).trim() || null
  const block = lines[i + 4].slice(7).trim() || null
  const site = address(one($, 'Premise Address:'), description, lot)
  const yearly = bills($, local)
  async function emit(type, value, name = type, sources = ['account']) {
    await writeJson(name, value)
    for (const source of sources)
      await link(type + '_has_source_http_request', name, 'request_' + source)
  }
  // Prefix the returned local property number with Maryland's Charles county code.
  const condo = /\bCONDO(?:MINIUM)?\b/.test(description)
  await emit(
    'property',
    {
      parcel_identifier: '09' + local,
      property_type: condo ? 'Unit' : 'LandParcel',
      ownership_estate_type: condo ? 'Condominium' : undefined,
      property_legal_description_text: description,
    },
    'property',
    ['account', 'legal'],
  )
  // The required Tax location preserves explicitly blank LOT and BLOCK as null.
  await emit('location', { lot, block, section: null, township: null, range: null }, 'location', [
    'legal',
  ])
  await link('property_has_location', 'property', 'location')
  await emit('normalized_address', site, 'normalized_address', ['account', 'legal'])
  await link('property_has_address', 'property', 'normalized_address')
  await emit('file', {
    name: 'Charles County property tax history ' + local,
    original_url: input.captures.sourceUrl,
  })
  await link('property_has_file', 'property', 'file')
  await emit('tax_authority', {
    authority_name: clean($('title').text()),
    authority_category: 'County',
    authority_account_identifier: null,
  })
  await link('property_has_tax_authority', 'property', 'tax_authority')
  for (const [year, cents] of yearly) {
    const name = 'tax_' + year
    await emit(
      'tax',
      {
        tax_year: Number(year),
        yearly_tax_amount: cents / 100,
        property_building_amount: null,
        period_start_date: null,
        period_end_date: null,
        monthly_tax_amount: null,
      },
      name,
    )
    await link('property_has_tax', 'property', name)
    // The Tax group permits a single tax-to-authority edge.
    if (Number(year) === Math.max(...yearly.keys()))
      await link('tax_has_authority', name, 'tax_authority')
    await link('tax_has_file', name, 'file')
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
