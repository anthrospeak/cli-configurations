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
function situs(a, street, display) {
  const line = text(
    [a.situs_num, a.situs_street_prefx, street, a.situs_street_sufix].join(' '),
  )
  if (
    unknown.test(text(display)) ||
    !a.situs_num ||
    !street ||
    !a.situs_street_sufix ||
    text(display) !==
      text([line, a.situs_city, a.situs_state, a.situs_zip].join(' '))
  )
    throw invalidSourceRecord;
  const site = address(
    line,
    a.situs_city,
    a.situs_state || 'MO',
    a.situs_zip,
    a.legal_desc,
  )
  if (
    site.street_number !== text(a.situs_num) ||
    site.street_name !== text(street) ||
    text(site.street_pre_directional_text) !== text(a.situs_street_prefx) ||
    text(site.street_suffix_type) !== text(a.situs_street_sufix)
  )
    throw invalidSourceRecord;
  return site
}
const base = 'https://gisweb.claycountymo.gov/pub/rest/'
async function mapPreparedRecord(ctx) {
  const out = output(ctx),
    { link, source, emit, attach, evidence, files } = out
  const caps = ctx.input.captures.captures
  const pin = caps.find((c) => c.name === 'search')?.request
    ?.multiValueQueryString?.parcelid?.[0]
  if (
    typeof pin !== 'string' ||
    !/^(?!000)\d{14}$/.test(pin) ||
    caps.length !== 3
  )
    throw invalidSourceRecord;
  const search = JSON.parse(
    await evidence(
      'search',
      base + 'parcels',
      { parcelid: pin },
      'Clay County Assessor parcel search',
    ),
  )
  const key = search[0]?.prop_id
  if (
    search.length !== 1 ||
    search[0].parcelid !== pin ||
    typeof key !== 'string' ||
    !/^\d+$/.test(key)
  )
    throw invalidSourceRecord;
  const path = base + 'parcel/' + key
  const details = JSON.parse(
    await evidence('detail', path, {}, 'Clay County Assessor parcel detail'),
  )
  const a = details[0]
  if (
    details.length !== 1 ||
    a.prop_id !== key ||
    a.parcelid !== pin ||
    [
      'owner',
      'co_owner',
      'legal_desc',
      'tax_area_number',
      'tax_area_description',
    ].some((k) => text(a[k]) !== text(search[0][k]))
  )
    throw invalidSourceRecord;
  const state = text(search[0].situs).match(/\bMO(?: \d{5}(?:-\d{4})?)?$/)
    ? 'MO'
    : null
  if (a.situs_state && a.situs_state !== state)
    throw Error('Situs state conflict')
  const site = situs(
    { ...a, situs_state: state },
    a.situs_street,
    search[0].situs,
  )
  const prop = property(pin, a.legal_desc)
  const usage = {
    RES: 'Residential',
    COM: 'Commercial',
    AGR: 'Agricultural',
    IND: 'Industrial',
  }[a.sub_type]
  if (usage) prop.property_usage_type = usage
  // Assessor code legend at /pub/rest/use/{use_code}. Single-family use (02) does not establish attachment.
  if (a.use_code === '04') prop.structure_form = 'TownhouseRowhouse'
  if (a.use_code === '17') {
    if (!site.unit_identifier) throw invalidSourceRecord;
    prop.ownership_estate_type = 'Condominium'
  }
  async function tab(k) {
    const rows = JSON.parse(
      await evidence(k, path + '/' + k, {}, 'Clay County Assessor ' + k),
    )
    if (
      !Array.isArray(rows) ||
      rows.some(
        (r) =>
          !r ||
          typeof r !== 'object' ||
          (r.prop_id != null && r.prop_id !== key) ||
          (r.parcelid != null && r.parcelid !== pin),
      )
    )
      throw invalidSourceRecord;
    return rows
  }

  await emit('property', prop, 'detail')
  await link('property_has_source_http_request', 'property', source('search'))
  await attach('normalized_address', site, 'detail')
  await link(
    'normalized_address_has_source_http_request',
    'normalized_address',
    source('search'),
  )
  await attach(
    'location',
    location(a.legal_desc, a.section, a.township, a.range),
    'detail',
  )

  const years = new Set()
  for (const v of await tab('value')) {
    if (!/^\d{4}$/.test(v.prop_val_yr) || years.has(v.prop_val_yr))
      throw invalidSourceRecord;
    years.add(v.prop_val_yr)
    function amount(x) {
      if (
        typeof x !== 'string' ||
        !/^\d+(?:\.\d{1,2})?$/.test(x) ||
        !Number.isSafeInteger(+x)
      )
        throw Error('Invalid assessment')
      return +x
    }
    const tax = {
      tax_year: +v.prop_val_yr,
      property_land_amount: amount(v.land_val),
      property_building_amount: amount(v.imprv_val),
      property_market_value_amount: amount(v.appraised_val),
      property_assessed_value_amount: amount(v.assessed_val),
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }
    if (
      tax.property_land_amount + tax.property_building_amount !==
      tax.property_market_value_amount
    )
      throw invalidSourceRecord;
    const name = 'tax_' + tax.tax_year
    await attach('tax', tax, 'value', name)
    await link('tax_has_file', name, 'file_value')
  }
  if (!years.size) throw invalidSourceRecord;

  await files()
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
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["deeds","dwelling"])
  const captures = archive.captures.filter(capture => !other.has(capture.name))
  if (!captures.length) return context.reject('MISSING_REQUIRED_CAPTURE')
  const input = { ...context.input, captures: { ...archive, captures } }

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
