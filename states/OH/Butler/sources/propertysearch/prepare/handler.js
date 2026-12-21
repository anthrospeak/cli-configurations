const clean = v => String(v ?? '').trim().replace(/\s+/g, ' ')
const pinPattern = /^[A-Z]\d{13}$/
const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
const suffixes = 'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts Pike'.split(' ')

function address(line, unit = '') {
  const street = clean(line).toUpperCase()
  const invalid = /\b(?:UNK|UNKNOWN|UNASSIGNED|NOT ASSIGNED|UNAVAILABLE|UNNAMED|NONE|NULL|UNDEFINED|NO NAME|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT APPLICABLE|UNDETERMINED|NONAME|UNDEVELOPED|ADDRESS|SITUS|VACANT|VARIOUS|MULTIPLE|PENDING|TBD|TEST|N\/?A|PO BOX)\b/
  const m = /^([1-9]\d*[A-Z]?) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9-]+))?$/.exec(street)
  const extra = clean(unit).toUpperCase().replace(/^(?:APT |UNIT |SUITE |STE |# ?)/, '')
  if (!m || invalid.test(street) || invalid.test(extra) ||
      (unit && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(extra)) ||
      (extra && m[3] && m[3] !== extra) || /^0+$/.test(extra || m[3] || ''))
    throw Error('Invalid or conflicting Butler situs')
  const parts = m[2].split(' ')
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  const suffix = suffixes.find(s => s.toUpperCase() === parts.at(-1))
  if (!suffix) throw Error('Unknown street suffix or unmarked unit')
  parts.pop()
  const pre = direction.test(parts[0]) ? parts.shift() : null
  if (!parts.length || parts.some(s => direction.test(s) || !/[A-Z]/.test(s) ||
      /^(?:AND|OR|APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(s)))
    throw Error('Ambiguous street name')
  return {
    street_number: m[1], street_name: parts.join(' '), street_suffix_type: suffix,
    street_pre_directional_text: pre, street_post_directional_text: post,
    unit_identifier: extra || m[3] || null, route_number: null, city_name: null,
    postal_code: null, plus_four_postal_code: null,
    county_name: 'Butler', state_code: 'OH', country_code: 'US'
  }
}

const url = 'https://propertysearch.bcohio.gov/datalets/datalet.aspx'
function rows($, table) {
  return $(table).find('tr').toArray().map(tr =>
    $(tr).children('td,th').toArray().map(td => clean($(td).text()))
  ).filter(row => row.some(Boolean))
}
function table($, prefix) {
  const found = $('table[id]').toArray().filter(t => $(t).attr('id').startsWith(prefix))
  if (found.length !== 1) throw Error('Missing or duplicate ' + prefix)
  return rows($, found[0])
}
function fields($, prefix) {
  const pairs = table($, prefix).filter(r => r[0])
  if (new Set(pairs.map(r => r[0])).size !== pairs.length || pairs.some(r => r.length !== 2))
    throw Error('Conflicting ' + prefix + ' fields')
  return Object.fromEntries(pairs)
}

function identify($, mode, pin, year, profile) {
  const line = clean($('h1 td.DataletHeaderBottom[align=right]').text())
  if (!pinPattern.test(pin) || !/^20\d{2}$/.test(year) ||
      clean($('h1 td.DataletHeaderTop[align=left]').text()) !== 'PARID: ' + pin ||
      $('#hdPin').val() !== pin || $('#hdXPin').val() !== pin ||
      $('#hdMode').val() !== mode.toUpperCase() || $('#hdJur').val() !== '000' ||
      $('#hdTaxYear').val() !== year || $('#hdCard').val() !== '1' ||
      $('a.NavArrows[title="next page"]').length)
    throw Error('Incomplete or conflicting Butler record for ' + mode)
  if (mode === 'profileall') {
    const parcel = fields($, 'Parcel')
    if (parcel['Parcel Id'] !== pin || parcel.Address !== line ||
        !Object.hasOwn(parcel, 'Building/Unit #') || parcel['Taxing District'] !== pin.slice(0,3))
      throw Error('Parcel or address mismatch')
    return {line, parcel, site: address(line, parcel['Building/Unit #'])}
  }
  if (line !== profile.line) throw Error('Conflicting property address')
}

const modes = ['profileall', 'residential', 'commercial', 'land', 'oby', 'sales', 'value_history', 'rate_distribution', 'tax_info_all']

async function acquireParcel({input, params, tools}) {
  const pin = input?.parcel_id
  if (Object.keys(input || {}).join() !== 'parcel_id' || typeof pin !== 'string' ||
      !pinPattern.test(pin) || Object.keys(params || {}).length)
    throw Error('Only parcel_id is accepted')
  // Without a roll year, iasWorld serves a legacy header with no parcel.
  const year = String(new Date().getUTCFullYear())
  let profile
  for (const mode of modes) {
    if (profile) await new Promise(resolve => setTimeout(resolve, 1450))
    const response = await tools.http.request({
      url, method: 'GET', multiValueQueryString: {
        mode: [mode], UseSearch: ['no'], pin: [pin], jur: ['000'], taxyr: [year]
      }
    })
    if (response.status !== 200) throw Error('Auditor HTTP ' + response.status)
    const $ = tools.cheerio.load(response.text())
    const page = identify($, mode, pin, year, profile)
    if (page) profile = page
    await tools.capture.save(mode.replaceAll('_', '-'), response)
  }
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
