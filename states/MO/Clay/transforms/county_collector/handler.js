const base = 'https://collector.claycountymo.gov/'
function receipts(html, pin) {
  const refs = [
    ...html.matchAll(
      /href="receipt\.php\?parcel_number=(\d+)(?:&amp;|&)receipt_number=(\d+)"[^>]*>\s*(\d+)\s*<\/a>/gi,
    ),
  ]
  if (
    refs.length !== (html.match(/href="receipt\.php\?/gi) || []).length ||
    refs.some(([, p, n, label]) => p !== pin || n !== label)
  )
    throw invalidSourceRecord;
  return [...new Set(refs.map((r) => r[2]))]
}
const text = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const unknown =
  /\b(?:NONE|UNKNOWN|NULL|UNASSIGNED|UNNAMED|TBD|UNAVAILABLE|NO ADDRESS|VACANT|UNK|TEST|PENDING|N\/A|NA|UNDETERMINED|UNADDRESSED|UNIDENTIFIED|NOT ASSIGNED|NOT AVAILABLE|NO SITUS|TBA|UNKN|PLACEHOLDER)\b/
function address(street, city, state, zip, legal, mail = false) {
  const line = text(street)
  const m =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NW|NE|SE|SW) )?([A-Z0-9][A-Z0-9 '-]*?) (AVE|BLVD|ST|RD|TER|PL|LN|DR|CT|CIR|WAY|TRL|PKWY|EXPY|HWY|SQ|PT|PASS|LOOP|TRFY|FWY|ROW|WALK|XING|HLS|VW|CV|PLZ|PATH|RUN|HTS|RDG)(?: (N|S|E|W|NW|NE|SE|SW))?(?: (?:UNIT |APT |STE |SUITE |#)([A-Z0-9-]+))?$/.exec(
      line,
    )
  city = text(city) || null
  state = text(state)
  zip = text(zip)
  if (
    !m ||
    /^0+$/.test(m[3]) ||
    unknown.test(line + ' ' + (city || '')) ||
    /\b(?:APT|STE|UNIT|SUITE|LOT|BLDG)\b/.test(m[3]) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    (!mail && state !== 'MO') ||
    (zip && !/^\d{5}(-\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
  if (zip === '00000') zip = ''
  if (zip && (/^00000/.test(zip) || (!mail && !zip.startsWith('64'))))
    throw Error('Invalid postal code')
  if (/\bUNITS?\s+(?:#?[A-Z0-9-]+)\s*(?:&|,|AND |THRU |TO )/.test(text(legal)))
    throw Error('Multiple or ambiguous unit references')
  const units = [...text(legal).matchAll(/\bUNIT\s+#?([A-Z0-9-]+)/g)]
  const unit = m[6] || units[0]?.[1] || null
  if (
    units.some((x) => x[1] !== unit) ||
    (unit &&
      (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) ||
        /^0+$/.test(unit) ||
        unknown.test(unit))) ||
    (/\bUNITS?\b/.test(text(legal)) && !units.length)
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: unit,
    city_name: city,
    state_code: state,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.slice(6) || null,
    country_code: 'US',
    route_number: null,
    ...(mail ? {} : { county_name: 'Clay' }),
  }
}
function property(pin, legal) {
  const description = text(legal) || null
  const prop = {
    parcel_identifier: pin,
    property_type: /\bUNIT\s+#?[A-Z0-9-]+\b/.test(description)
      ? 'Unit'
      : 'LandParcel',
    property_legal_description_text: description,
  }
  const subdivision = description?.match(/^(.+?) (?:PT LT|LT|UNIT|LTS) /)?.[1]
  if (subdivision && !/\b(?:SEC|TWP|TR|BEG|PT|EXC)\b/.test(subdivision))
    prop.subdivision = subdivision
  return prop
}
function location(legal, section = null, township = null, range = null) {
  const part = (re) => {
    const a = [...text(legal).matchAll(re)]
    return a.length === 1 ? a[0][1] : null
  }
  return {
    section,
    township,
    range,
    block: part(/\bBLK\s*([A-Z0-9-]+)/g),
    lot: part(/\bLT\s+([A-Z0-9-]+)/g),
  }
}
function output({ input, writeJson, writeRelationship, readCapture }) {
  const caps = input.captures.captures
  const link = (type, from, to) =>
    writeRelationship({ name: 'rel_' + from + '_' + to, type, from, to })
  const source = (k) => 'source_http_request_' + k
  const evidence = async (key, url, query, title) => {
    const items = caps.filter((c) => c.name === key),
      req = items[0]?.request
    const q = req?.multiValueQueryString ?? {}
    if (
      items.length !== 1 ||
      req?.method !== 'GET' ||
      req.url !== url ||
      Object.keys(q).length !== Object.keys(query).length ||
      Object.keys(query).some(
        (k) =>
          !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== query[k],
      )
    )
      throw Error('Unexpected ' + key + ' request')
    await writeJson(source(key), req)
    await link(
      'source_http_request_has_source_document',
      source(key),
      input.capture_documents[key],
    )
    const args = Object.keys(query).map(
      (k) =>
        encodeURIComponent(k) +
        '=' +
        encodeURIComponent(query[k])
          .replaceAll('*', '%2A')
          .replaceAll("'", '%27'),
    )
    await emit(
      'file',
      {
        name: title,
        original_url: url + (args.length ? '?' + args.join('&') : ''),
      },
      key,
      'file_' + key,
    )
    return readCapture(key)
  }
  const emit = async (type, value, key, name = type) => {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, source(key))
    return name
  }
  const attach = async (type, value, key, name = type) => {
    await emit(type, value, key, name)
    await link(
      'property_has_' + (type === 'normalized_address' ? 'address' : type),
      'property',
      name,
    )
  }
  const files = async () => {
    for (const c of caps)
      await link('property_has_file', 'property', 'file_' + c.name)
  }
  return { evidence, emit, attach, link, files, source }
}
async function owner({ emit, link }, key, name, other, mail) {
  const full = text(name).replace(/\s+ET ?AL$/, '')
  if (
    !full ||
    unknown.test(full) ||
    /\b(?:TRUST|TRUSTEE|TRUSTEES|TR|ESTATE|LIVING|DECD|DECEASED|REVOCABLE|LIFE EST|UAD|C\/O)\b/.test(
      full + ' ' + text(other),
    )
  )
    return
  let type, entity
  if (/\b(?:LLC|INC|CORP|LP|LTD|ASSOCIATION|LLP|COMPANY)\.?$/.test(full)) {
    type = 'company'
    entity = { name: full, sunbiz_document_number: null }
  } else {
    // Surname first. Do not expand a second given name with an unstated surname.
    const m =
      /^([A-Z'-]{2,}) ([A-Z'-]{2,})(?: ([A-Z]))?(?: (JR|SR|II|III|IV))?(?: & [A-Z'-]{2,}(?: [A-Z])?)?$/.exec(
        full,
      )
    if (
      !m ||
      /\b(?:BANK|CITY|COUNTY|SCHOOL|FAMILY|CHURCH|AUTHORITY|INVESTMENTS|GROUP|HOLDINGS|PROPERTIES|HOMES|CONSTRUCTION|PARTNERS|ENTERPRISES|ASSOCIATES|CAPITAL|MANAGEMENT|DEVELOPMENT|REALTY|REAL ESTATE)\b/.test(
        full,
      )
    )
      return
    const title = (s) => (s ? s[0] + s.slice(1).toLowerCase() : null)
    type = 'person'
    entity = {
      last_name: title(m[1]),
      first_name: title(m[2]),
      middle_name: m[3] || null,
      suffix_name: { JR: 'Jr.', SR: 'Sr.' }[m[4]] || m[4] || null,
      prefix_name: null,
      birth_date: null,
      us_citizenship_status: null,
      veteran_status: null,
    }
  }
  await emit(type, entity, key)
  await link(type + '_has_property', type, 'property')
  if (!mail) return
  let addr
  try {
    addr = address(...mail, null, true)
  } catch {
    return
  }
  await emit('normalized_address', addr, key, 'normalized_address_mail')
  await link(type + '_has_mailing_address', type, 'normalized_address_mail')
}
function plain(s) {
  return text(
    s
      .replace(/<[^>]+>/g, ' ')
      .replaceAll('&amp;', '&')
      .replaceAll('&#039;', "'")
      .replaceAll('&nbsp;', ' '),
  )
}
function rows(html, heading) {
  const body = html.split(heading + '</h2>')
  if (body.length !== 2 || !body[1].includes('</table>'))
    throw Error('Missing ' + heading)
  const table = body[1].split('</table>')[0]
  return [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((r) =>
    [...r[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((m) =>
      plain(m[1]),
    ),
  )
}
function cents(v) {
  if (!/^\$(?:\d{1,3}(?:,\d{3})*|\d+)\.\d\d$/.test(v))
    throw Error('Invalid dollar value')
  return Number(v.replace(/[,$.]/g, ''))
}
async function mapPreparedRecord(ctx) {
  const out = output(ctx),
    { evidence, attach, emit, link, files, source } = out
  const caps = ctx.input.captures.captures
  const pin = caps.find((c) => c.name === 'parcel')?.request
    ?.multiValueQueryString?.parcel_number?.[0]
  if (typeof pin !== 'string' || !/^(?!000)\d{14}$/.test(pin))
    throw invalidSourceRecord;
  const html = await evidence(
    'parcel',
    base + 'parcel.php',
    { parcel_number: pin },
    'Clay County Collector parcel detail',
  )
  const info = {}
  for (const [, label, value] of html.matchAll(
    /<dt class="info-label">([^<]+)<\/dt>\s*<dd class="info-value">([\s\S]*?)<\/dd>/g,
  )) {
    if (Object.hasOwn(info, label)) throw Error('Duplicate parcel label')
    info[label] = plain(value)
  }
  const year = info['Tax Year']
  if (
    info.County !== 'CLAY COUNTY' ||
    info['Parcel Number'] !== pin ||
    !html.includes('Parcel Detail for ' + pin) ||
    !/^20\d{2}$/.test(year) ||
    !html.includes('Parcel ' + pin + ' &mdash; Tax Year ' + year) ||
    (html.includes('data-parcel-number="') &&
      !html.includes(
        'data-parcel-number="' + pin + '" data-tax-year="' + year + '"',
      )) ||
    !/^ACTIVE\b/.test(info.Status)
  )
    throw invalidSourceRecord;
  const parts = /^([^,]+?)\s*, ([A-Z '.-]+), (MO) (\d{5}(?:-\d{4})?)$/.exec(
    info['Situs Address'],
  )
  if (!parts) throw Error('Missing collector situs')
  const legal = info['Property Description']
  const site = address(...parts.slice(1), legal)
  const prop = property(pin, legal)
  const years = new Map()
  function record(y, cap) {
    if (!/^20\d{2}$/.test(y) || y > year) throw invalidSourceRecord;
    if (!years.has(y))
      years.set(y, {
        tax: {
          tax_year: +y,
          property_building_amount: null,
          monthly_tax_amount: null,
          period_start_date: null,
          period_end_date: null,
        },
        evidence: new Set(),
        districts: new Map(),
      })
    const entry = years.get(y)
    entry.evidence.add(cap)
    return entry
  }
  const [titles, ...values] = rows(html, 'Property Values')
  const cols = titles.slice(1).map((s) => /^TAX YEAR (\d{4})$/.exec(s)?.[1])
  if (!cols.includes(year) || new Set(cols).size !== cols.length)
    throw invalidSourceRecord;
  for (const [label, field] of [
    ['ASSESSED VALUE TOTAL (AVR)', 'property_assessed_value_amount'],
    ['TAXABLE VALUE TOTAL (TVR)', 'property_taxable_value_amount'],
  ]) {
    const matches = values.filter((r) => r[0] === label)
    if (matches.length !== 1 || matches[0].length !== titles.length)
      throw Error('Invalid valuation table')
    cols.forEach((y, i) => {
      const value = matches[0][i + 1]
      if (value) record(y, 'parcel').tax[field] = cents(value) / 100
    })
  }
  const current = record(year, 'parcel')
  const distribution = rows(html, 'Distribution of Current Taxes').slice(1)
  const total = distribution.pop()
  if (total?.[0] !== 'TOTAL') throw Error('No current total label')
  if (distribution.length) {
    if (distribution.reduce((n, r) => n + cents(r[1]), 0) !== cents(total[1]))
      throw Error('Current district amounts do not reconcile')
    current.tax.yearly_tax_amount = cents(total[1]) / 100
  } else if (total[1]) throw Error('Unallocated current tax')
  for (const [name] of distribution) current.districts.set(name, 'parcel')
  // Some parcel pages print the tax charged in an installment table instead.
  // Neither the outstanding balance nor the payment option is a yearly tax.
  if (html.includes('aria-label="Installment summary table"')) {
    const [labels, ...charges] = rows(html, 'Installments Payable')
    if (
      labels.join('|') !==
      'TAX YEAR|DUE DATE|CHARGED|BALANCE DUE|CUMULATIVE DUE'
    )
      throw invalidSourceRecord;
    const bill = charges.filter((r) => r[0] === year)
    const total = charges.find((r) => r[0] === 'TOTAL DUE')
    if (
      !total ||
      !bill.length ||
      charges
        .filter((r) => r !== total)
        .reduce((n, r) => n + cents(r[2]), 0) !== cents(total[2])
    )
      throw invalidSourceRecord;
    const charged = bill.reduce((n, r) => n + cents(r[2]), 0) / 100
    if (
      current.tax.yearly_tax_amount != null &&
      current.tax.yearly_tax_amount !== charged
    )
      throw invalidSourceRecord;
    current.tax.yearly_tax_amount = charged
  }
  const refs = receipts(html, pin)
  if (caps.length !== refs.length + 1) throw Error('Incomplete receipt capture')
  for (const n of refs) {
    const key = 'receipt' + n
    const receipt = await evidence(
      key,
      base + 'receipt.php',
      { parcel_number: pin, receipt_number: n },
      'Clay County Collector receipt ' + n,
    )
    const info = rows(receipt, 'Receipt Information')
    if (info.length !== 2 || info[1][0] !== n)
      throw Error('Receipt number mismatch')
    const payments = rows(receipt, 'Receipt Details').slice(1)
    if (!payments.length || payments.some((r) => r[0] !== pin))
      throw invalidSourceRecord;
    const principal = new Map()
    for (const [, y, , amount, description] of payments) {
      if (!/^A\/V PRINCIPAL-/.test(description)) continue
      principal.set(y, (principal.get(y) || 0) + cents(amount))
      record(y, key)
    }
    const allocated = new Map()
    for (const [parcel, y, agency, amount] of rows(
      receipt,
      'Distribution of Districts',
    ).slice(1)) {
      if (parcel !== pin || !principal.has(y) || !agency)
        throw invalidSourceRecord;
      allocated.set(y, (allocated.get(y) || 0) + cents(amount))
      record(y, key).districts.set(agency, key)
    }
    // Applied amounts can be partial payments. Only the current bill establishes a yearly total.
    // Independently rounded district shares can differ by half a cent per row.
    for (const [y, value] of principal)
      if (
        !allocated.has(y) ||
        Math.abs(allocated.get(y) - value) > years.get(y).districts.size * 0.5
      )
        throw invalidSourceRecord;
  }
  await emit('property', prop, 'parcel')
  await attach('normalized_address', site, 'parcel')
  const loc = location(legal)
  if (loc.lot || loc.block) await attach('location', loc, 'parcel')
  await files()
  await attach('parcel', { parcel_identifier: pin }, 'parcel')
  const owners = rows(html, 'Parties').filter(
    (r) => r[0] === 'OWNER' && r[5] === 'CURRENT',
  )
  if (owners.length === 1) {
    const [, , name, mail] = owners[0]
    const m =
      /^(?:ETAL )?([1-9][^,]*), ([A-Z '-]+), ([A-Z]{2}) (\d{5}(?:-\d{4})?)(?: UNITED STATES)?$/.exec(
        mail,
      )
    await owner(
      out,
      'parcel',
      name,
      /^(?:TRUST|TR|TRUSTEE)\b/.test(mail) ? 'TRUST' : null,
      m?.slice(1),
    )
  }

  const districts = new Map()
  for (const [y, entry] of years) {
    const name = 'tax_' + y
    const [primary, ...more] = entry.evidence
    await attach('tax', entry.tax, primary, name)
    for (const key of more)
      await link('tax_has_source_http_request', name, source(key))

    for (const [district, key] of entry.districts) {
      const category = / SCHOOL DISTRICT$/.test(district)
        ? 'School District'
        : ['GLADSTONE', 'KANSAS CITY', 'LIBERTY'].includes(district)
          ? 'Municipal'
          : null
      if (!district || unknown.test(district)) continue
      if (!districts.has(district)) {
        const id = 'tax_jurisdiction' + '_' + districts.size
        await emit(
          'tax_jurisdiction',
          { jurisdiction_name: district, jurisdiction_type: category },
          key,
          id,
        )
        districts.set(district, { id, seen: new Set([key]) })
      }
      const { id, seen } = districts.get(district)
      if (!seen.has(key)) {
        await link(
          'tax_jurisdiction' + '_has_source_http_request',
          id,
          source(key),
        )
        seen.add(key)
      }
      await link('tax_has_tax_jurisdiction', name, id)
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
