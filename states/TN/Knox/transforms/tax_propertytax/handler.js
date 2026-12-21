// City of Knoxville real estate taxes. The Property Address cell is separate
// from both Owner Address and the city's payment address.
const url = 'https://propertytax.knoxvilletn.gov/ptax_master_show_vw/ShowPtax_master_show_vw.aspx'
const valid = (id) =>
  typeof id === 'string' && /^(?!000)\d{3}(?:[A-Z]{2})?\d{3}(?:\d{2}[A-Z]?)?$/.test(id)
const query = (id) => ({ property_id: [id] })
function text(html) {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
}
function money(value) {
  if (!/^\$(?:\d{1,3}(?:,\d{3})*|\d+)\.\d{2}$/.test(value)) throw Error('Invalid tax amount')
  return Number(value.replace(/[$,]/g, ''))
}
function select(html, id) {
  if (!valid(id) || !html.includes('City of Knoxville ONLY') || !html.includes('</html>'))
    throw invalidSourceRecord;
  const labels = {}
  for (const [, label, value] of html.matchAll(
    /<td class="fls"[^>]*>([^<>]+)<\/td>\s*<td class="dfv"[^>]*>([\s\S]*?)<\/td>/g,
  )) {
    const key = text(label)
    if (
      [
        'Property ID / Ward',
        'Property Address:',
        'Appraised Value:',
        'Assessed Value:',
        'Tax Rate:',
        'Tax Levy:',
        'Subdivision:',
        'Classification:',
        'Block Lots:',
      ].includes(key)
    ) {
      if (Object.hasOwn(labels, key)) throw Error('Duplicate property field')
      labels[key] = text(value)
    }
  }
  const printed = labels['Property ID / Ward']?.split(' / ')[0]
  const references = [...html.matchAll(/(?:Map\.htm\?parcel|aspx\?property_id)=([A-Z0-9]+)/gi)]
  if (printed !== id || !references.length || references.some((m) => m[1] !== id))
    throw invalidSourceRecord;
  const site = siteOf({ street: labels['Property Address:'] })
  const headings = text(
    html.slice(
      html.indexOf('tax_yearLabel1"') - 180,
      html.indexOf('</th></tr>', html.indexOf('total_balanceLabel"')),
    ),
  )
  if (
    !headings.endsWith(
      'Tax Year Receipt Number Status Last Date Paid Tax Levy Tax Balance Interest Penalty Suit Expense Court Cost Misc Fee Total',
    )
  )
    throw invalidSourceRecord;
  const rows = []
  for (const [row] of html.matchAll(
    /<tr[^>]*>\s*(?:<!--[\s\S]*?-->\s*)*<td class="ttc"[\s\S]*?<\/tr>/g,
  )) {
    const cells = [...row.matchAll(/<td class="ttc"[^>]*>([\s\S]*?)<\/td>/g)].map((m) => text(m[1]))
    const [year, receipt, status, , levy] = cells
    if (
      cells.length !== 11 ||
      !/^(19|20)\d{2}$/.test(year) ||
      !/^\d+$/.test(receipt) ||
      !status ||
      rows.some((x) => x.tax_year <= Number(year))
    )
      throw invalidSourceRecord;
    rows.push({
      tax_year: Number(year),
      yearly_tax_amount: money(levy),
      property_building_amount: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    })
  }
  if (!rows.length || rows.length * 11 !== [...html.matchAll(/<td class="ttc"/g)].length)
    throw invalidSourceRecord;
  const current = rows[0]
  const rate = /^\$ ([0-9]+\.\d+) \/ \$100$/.exec(labels['Tax Rate:'])
  const assessed = money(labels['Assessed Value:'])
  const market = money(labels['Appraised Value:'])
  if (
    !rate ||
    assessed > market ||
    money(labels['Tax Levy:']) !== current.yearly_tax_amount ||
    Math.abs((assessed * Number(rate[1])) / 100 - current.yearly_tax_amount) > 0.011
  )
    throw invalidSourceRecord;
  Object.assign(current, {
    property_assessed_value_amount: assessed,
    property_market_value_amount: market,
    millage_rate: Number((Number(rate[1]) * 10).toFixed(6)),
  })
  const property = {
    parcel_identifier: id,
    property_type: site.unit_identifier ? 'Unit' : 'LandParcel',
    property_legal_description_text: null,
  }
  const usage = {
    RESIDENTIAL: 'Residential',
    COMMERCIAL: 'Commercial',
    INDUSTRIAL: 'Industrial',
    AGRICULTURAL: 'Agricultural',
  }[labels['Classification:']]
  if (usage) property.property_usage_type = usage
  if (labels['Subdivision:'] && !invalid.test(labels['Subdivision:']))
    property.subdivision = labels['Subdivision:']
  const parts = labels['Block Lots:']?.split('/').map(clean)
  const location =
    parts?.length === 3 && !parts[2] && (parts[0] || parts[1])
      ? {
          block: parts[0] || null,
          lot: parts[1] || null,
          section: null,
          township: null,
          range: null,
        }
      : null
  return { site, property, rows, location }
}
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|UNDEVELOPED|NOT LISTED|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Holw Hwy Knl Ln Lndg Loop Park Pike Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  )
const suffix = (s) =>
  ({
    COVE: 'Cv',
    ROAD: 'Rd',
    DRIVE: 'Dr',
    LANE: 'Ln',
    STREET: 'St',
    TRAIL: 'Trl',
    TRACE: 'Trce',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PARKWAY: 'Pkwy',
    AVENUE: 'Ave',
    HIGHWAY: 'Hwy',
    PLACE: 'Pl',
    BOULEVARD: 'Blvd',
  })[s] || types.find((t) => t.toUpperCase() === s)
function address(number, pre, name, type, post, unit, city, zip, state = 'TN') {
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:BOX|AND|P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    /\b(?:RD|ST|LN|DR|AVE|CT|ROAD|LANE|DRIVE|STREET) \d/.test(name) ||
    (type && !suffix(type)) ||
    (type && suffix(name.split(' ').at(-1)) === suffix(type)) ||
    (!type && !/^(?:TN |US )?(?:HWY|HIGHWAY|ROUTE) \d+(?:-?[A-Z])?$/.test(name)) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^\d{5}(-\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_suffix_type: suffix(type) || null,
    unit_identifier: unit || null,
    city_name: city || null,
    state_code: state,
    country_code: 'US',
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    route_number: /^(?:TN |US )?(?:HWY|HIGHWAY|ROUTE) (\d+(?:-?[A-Z])?)$/.exec(name)?.[1] ?? null,
  }
}

function siteOf(a) {
  // The street sometimes repeats the separate unit. Check both before splitting the street.
  const line = clean(a.street).replace(/\.(?= |$)/g, '')
  const marker = /(?:^| )(?:UNIT |SUITE |STE |APT |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/
  const inline = marker.exec(line)
  const separate = clean(a.unit)
  const unit = marker.exec(separate)?.[1] || separate
  if (inline && separate && inline[1] !== unit) throw invalidSourceRecord;
  if (separate && !/^(?:(?:UNIT |SUITE |STE |APT |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(separate))
    throw invalidSourceRecord;
  const words = line.replace(marker, '').split(' '),
    number = words.shift()
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : ''
  const post = direction.test(words.at(-1)) && words.length > 2 ? words.pop() : ''
  const type = suffix(words.at(-1)) ? words.pop() : ''
  return {
    ...address(
      number,
      pre,
      words.join(' '),
      type,
      post,
      unit || inline?.[1] || '',
      clean(a.city),
      a.zip,
      a.state,
    ),
    county_name: 'Knox',
  }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const [c, ...others] = input.captures.captures
  const req = c?.request
  const id = req?.multiValueQueryString?.property_id?.[0]
  if (
    others.length ||
    c?.name !== 'citytax' ||
    c.path !== 'captures/citytax.html' ||
    c.type !== 'html' ||
    Object.keys(req ?? {}).length !== 3 ||
    req.method !== 'GET' ||
    req.url !== url ||
    !valid(id) ||
    JSON.stringify(req.multiValueQueryString) !== JSON.stringify(query(id)) ||
    !input.capture_documents?.citytax
  )
    throw invalidSourceRecord;
  const { property, site, rows, location } = select(await readCapture('citytax'), id)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: [type, from, to].join('_') })
  async function emit(type, data, index = '') {
    const name = type + index
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, 'source_http_request')
    return name
  }
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.citytax,
  )
  await emit('property', property)
  await link('property_has_address', 'property', await emit('normalized_address', site))
  await link(
    'property_has_location',
    'property',
    await emit(
      'location',
      location ?? { block: null, lot: null, section: null, township: null, range: null },
    ),
  )
  await link(
    'property_has_file',
    'property',
    await emit('file', {
      name: 'City of Knoxville tax summary ' + id,
      original_url: url + '?property_id=' + id,
    }),
  )
  await link(
    'property_has_tax_authority',
    'property',
    await emit('tax_authority', {
      authority_name: 'City of Knoxville',
      authority_category: 'Municipal',
      authority_account_identifier: null,
    }),
  )
  for (const row of rows) {
    const key = await emit('tax', row, '_' + row.tax_year)
    await link('property_has_tax', 'property', key)
    await link('tax_has_file', key, 'file')
  }
  await link('tax_has_authority', 'tax_' + rows[0].tax_year, 'tax_authority')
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
