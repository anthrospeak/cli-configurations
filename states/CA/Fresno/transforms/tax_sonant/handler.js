import * as cheerio from 'cheerio'
const base = 'https://sonant.fresnocountyca.gov/paymentapplication/'
const clean = (s) => s.replace(/\s+/g, ' ').trim()
function site(line) {
  const parts =
    /^([1-9]\d*(?:[A-Z]| 1\/2)?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9.' -]+?)(?: (?:#\s*|UNIT |APT |STE |SUITE )([0-9A-Z-]+))?, ([A-Z][A-Z '-]*?)(?:,? CA)?(?: (9[0-5]\d{3})(?:-(\d{4}))?)?$/.exec(
      line.toUpperCase(),
    )
  const bad =
    /^(?:N\/?A|0+|NONE|UNK|NULL|X+|TBD|NOT ASSIGNED|NO NAME|NO CITY ASSIGNED|NO ADDRESS|NOT AVAILABLE|NOT APPLICABLE|TEST|MULTIPLE|VARIOUS|PENDING|PLACEHOLDER|PRIVATE)$|\b(?:UNKNOWN|UNNAMED|UNASSIGNED|REDACTED|VACANT|UNIT|SUITE|STE|APT|CONFIDENTIAL|BOX)\b/
  if (
    !parts ||
    ![parts[3], parts[4], parts[5]].every((p) => !p || !bad.test(p)) ||
    (parts[4] && !/^[A-Z0-9]/.test(parts[4])) ||
    !/[A-Z]/.test(parts[3])
  )
    throw Error('Invalid bill LOCATION')
  const words = parts[3].split(' ')
  const suffix =
    words.length > 1 &&
    /^(?:AVE|BLVD|CIR|CT|DR|HWY|LN|PKWY|PL|RD|ST|TER|TRL|WAY)$/.test(words[words.length - 1])
      ? words.pop()
      : null
  const name = words.join(' ')
  if (bad.test(name) || / \d+$/.test(name)) throw Error('Ambiguous tax street or unit')
  return {
    street_number: parts[1],
    street_pre_directional_text: parts[2] || null,
    street_name: name,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_post_directional_text: null,
    unit_identifier: parts[4] || null,
    route_number: null,
    city_name: parts[5],
    postal_code: parts[6] || null,
    plus_four_postal_code: parts[7] || null,
    county_name: 'Fresno',
    state_code: 'CA',
    country_code: 'US',
  }
}
function cents(value) {
  const m = /^\$(\()?(\d*)\.(\d\d)(\))?$/.exec(value.replace(/[,\s]/g, ''))
  if (!m || !!m[1] !== !!m[4]) throw Error('Invalid tax amount')
  return (m[1] ? -1 : 1) * Number(m[2] + m[3])
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const list = input.captures.captures
  const { name, request } = list[0]
  const expected = /^bill-((?!00000000)\d{8}[a-z]{0,2})$/.exec(name)?.[1].toUpperCase()
  const q = request.multiValueQueryString
  if (
    list.length !== 1 ||
    !expected ||
    request.url !== base + 'SecuredDetails.aspx' ||
    request.method !== 'GET' ||
    Object.keys(q).sort().join() !== 'PropertyType,hmat,id' ||
    Object.values(q).some((v) => v.length !== 1) ||
    q.PropertyType[0] !== '1' ||
    !/^\d+$/.test(q.id[0]) ||
    !/^[A-F0-9]{32}$/.test(q.hmat[0])
  )
    throw invalidSourceRecord;
  const $ = cheerio.load(await readCapture(name))
  if (
    $('form').attr('action') !==
    './SecuredDetails.aspx?id=' + q.id[0] + '&PropertyType=1&hmat=' + q.hmat[0]
  )
    throw invalidSourceRecord;
  $('.whitetext').remove()
  $('br').replaceWith('|')
  const rows = []
  $('tr').each((_, tr) => {
    const cells = $(tr).children('td')
    if (cells.length && !cells.find('table').length)
      rows.push(cells.map((_, c) => clean($(c).text())).get())
  })
  function find(label) {
    const hits = rows.filter((r) => r[0] === label)
    if (hits.length !== 1) throw Error('Missing or duplicate ' + label)
    return hits[0]
  }
  function after(label) {
    return rows[rows.indexOf(find(label)) + 1]
  }
  const ids = [after('PARCEL NUMBER')[0], find('Parcel Number')[1], find('Parcel Number')[3]]
  if (
    ids.some((v) => !/^\d{3}-\d{3}-\d{2}[A-Z]{0,2}$/.test(v) || v.replace(/-/g, '') !== expected) ||
    (input.parcel_id != null && input.parcel_id !== expected) ||
    (input.parcel != null && input.parcel.parcel_identifier !== expected)
  )
    throw invalidSourceRecord;
  const loc = after('LOCATION')
  if (loc.length !== 1) throw Error('Ambiguous LOCATION')
  const address = site(loc[0])
  const dates = clean($('body').text().replace(/\|/g, ' ')).match(
    /FRESNO COUNTY SECURED PROPERTY TAX DETAILS FISCAL YEAR (\d{4}) JULY 1, (\d{4}) - JUNE 30, (\d{4})/,
  )
  if (!dates || dates[1] !== dates[2] || Number(dates[1]) + 1 !== Number(dates[3]))
    throw Error('Missing or inconsistent fiscal year')
  if (
    find('LAND').join('|') !==
    'LAND|IMPROVEMENTS|MOBILE HOME|PERSONAL PROP|EXEMPTION|NET TAXABLE VALUE'
  )
    throw Error('Assessment columns changed')
  const values = after('LAND')
  if (values.length !== 6) throw Error('Incomplete valuation')
  const [amount, category] = values[4].split('|').map(clean)
  values[4] = amount
  const [land, improvements, mobile, personal, exempt, net] = values.map(cents)
  const gross = land + improvements + mobile + personal
  if (gross - exempt !== net || exempt < 0 || net < 0) throw Error('Assessment does not reconcile')
  const total = cents(find('TOTAL TAX')[1])
  const installments = find('Taxes Due')
  if (cents(installments[1]) + cents(installments[3]) !== total)
    throw Error('Installments disagree with annual levy')
  const levy = rows.filter((r) => r.length === 4 && r[0].includes('TOTAL TAX RATE'))
  if (levy.length !== 1) throw Error('Expected one levy schedule')
  const [labels, , rates, amounts] = levy[0].map((v) => v.split('|').map(clean))
  const n = labels.indexOf('TOTAL TAX RATE')
  if (
    n < 1 ||
    !/^\d+\.\d+$/.test(rates[n]) ||
    rates.slice(0, n).some((v) => !/^(-?\d*)\.\d+$/.test(v)) ||
    Math.abs(rates.slice(0, n).reduce((a, v) => a + Number(v), 0) - Number(rates[n])) > 0.000001 ||
    Math.abs(amounts.filter(Boolean).reduce((a, v) => a + cents(v), 0) - total) > 1
  )
    throw Error('Tax distribution does not reconcile')
  const tax = {
    tax_year: Number(dates[1]),
    period_start_date: dates[1] + '-07-01',
    period_end_date: dates[3] + '-06-30',
    property_land_amount: land / 100,
    property_building_amount: improvements / 100,
    property_assessed_value_amount: gross / 100,
    property_exemption_amount: exempt / 100,
    property_taxable_value_amount: net / 100,
    county_taxable_value_amount: net / 100,
    yearly_tax_amount: total / 100,
    monthly_tax_amount: null,
    millage_rate: Number((Number(rates[n]) * 10).toFixed(6)),
  }
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function emit(key, value, parent = 'property', relation = parent + '_has_' + key) {
    await writeJson(key, value)
    await link(key + '_has_source_http_request', key, 'source_http_request')
    if (key !== 'property') await link(relation, parent, key)
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents[name],
  )
  await emit('property', {
    property_type: 'LandParcel',
    parcel_identifier: ids[0].replace(/-/g, ''),
    property_legal_description_text: null,
  })
  await emit('normalized_address', address, 'property', 'property_has_address')
  await emit('tax', tax)
  await emit('location', { block: null, section: null, township: null, range: null })
  await emit('file', {
    name: 'Fresno County secured property tax details ' + tax.tax_year + ' ' + ids[0],
  })
  await link('tax_has_file', 'tax', 'file')
  await emit('tax_authority', {
    authority_name: 'Fresno County',
    authority_category: 'County',
    authority_account_identifier: null,
  })
  await link('tax_has_authority', 'tax', 'tax_authority')
  if (exempt)
    await emit(
      'tax_exemption',
      {
        tax_year: tax.tax_year,
        exemption_value: exempt / 100,
        exemption_type: category === 'HOMEOWNER' ? 'Homestead' : null,
      },
      'tax',
      'tax_has_exemptions',
    )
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
