const valid = id => typeof id === 'string' && /^[0-9]{7,8}$/.test(id) && !/^0+$/.test(id)
const clean = v => String(v ?? '').trim().replace(/\s+/g, ' ')
const placeholder = /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|NOT ASSIGNED|NONE|NULL|NO NAME|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT APPLICABLE|VACANT|VARIOUS|MULTIPLE|PENDING|TBD|TEST|N\/?A|PO BOX|ADDRESS|UNAVAILABLE|UNDEFINED)\b/
const suffixes = 'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts Pike Rdg'.split(' ')
const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/

function address(line, locality) {
  const street = /^([1-9]\d*[A-Z]?) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9-]+))?$/.exec(line)
  const city = /^([A-Z][A-Z '-]+?),? OH (4\d{4})(?:[- ](\d{4}))?$/.exec(locality)
  if (!street || !city || placeholder.test(line + ' ' + locality) || /^0+[A-Z]?$/.test(street[3]))
    throw Error('Missing or invalid Stark property address')
  const words = street[2].split(' ')
  const post = direction.test(words.at(-1)) ? words.pop() : null
  const suffix = suffixes.find(s => s.toUpperCase() === words.at(-1))
  if (!suffix) throw Error('Unsupported street suffix or ambiguous unit')
  words.pop()
  const pre = direction.test(words[0]) ? words.shift() : null
  if (!words.length || words.some(w => direction.test(w) || !/[A-Z1-9]/.test(w) ||
    /^(?:APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(w))) throw Error('Ambiguous street')
  return {
    street_number: street[1], street_pre_directional_text: pre, street_name: words.join(' '),
    street_suffix_type: suffix, street_post_directional_text: post, unit_identifier: street[3] || null,
    city_name: city[1], postal_code: city[2], plus_four_postal_code: city[3] || null,
    route_number: null, county_name: 'Stark', state_code: 'OH', country_code: 'US'
  }
}

const url = 'https://realestate.starkcountyohio.gov/datalets/datalet.aspx'
const modes = ["profileall", "valuesall", "values_history", "tax_summary", "sales", "land", "residential", "commercial", "oby"]
const query = (pin, mode) => ({mode: [mode], UseSearch: ['no'], pin: [pin]})

function table($, name) {
  const tables = $('table[id]').toArray().filter(t => $(t).attr('id') === name)
  if (tables.length !== 1) throw Error('Missing or duplicate ' + name)
  return $(tables[0]).find('tr').toArray().map(tr => $(tr).children('th,td').toArray()
    .map(cell => clean($(cell).text()))).filter(row => row.some(Boolean))
}
function fields($, name) {
  const rows = table($, name).filter(row => row[0])
  if (new Set(rows.map(row => row[0])).size !== rows.length || rows.some(row => row.length !== 2))
    throw Error('Conflicting ' + name + ' fields')
  return Object.fromEntries(rows)
}

function identify($, mode, pin, profile) {
  const header = clean($('h1 td.DataletHeaderBottom[align=right]').text()).toUpperCase()
  const year = $('#hdTaxYear').val()
  if (!valid(pin) || $('#hdPin').val() !== pin || $('#hdXPin').val() !== pin ||
      clean($('h1 td.DataletHeaderTop[align=left]').text()) !== 'Parcel: ' + pin ||
      $('#hdJur').val() !== '000' || $('#hdMode').val() !== mode.toUpperCase() ||
      !/^20\d{2}$/.test(year) || +year > new Date().getUTCFullYear() + 1)
    throw Error('Wrong or incomplete Stark record for ' + mode)
  if (mode !== 'profileall') {
    if (header !== profile.header || year !== profile.year)
      throw Error('Conflicting Stark parcel headers')
    return profile
  }
  const parcel = fields($, 'Parcel')
  const line = clean(parcel.Address).toUpperCase()
  const unit = clean(parcel.Unit).toUpperCase()
  if (!Object.hasOwn(parcel, 'Unit') || parcel['Tax Roll'] !== 'RP_OH' ||
      (unit && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit))) throw Error('Ambiguous Stark parcel or unit')
  const site = address(line + (unit ? ' UNIT ' + unit : ''), clean(parcel['City, State, Zip']).toUpperCase().replace(/(\d{5})-$/, '$1'))
  // The heading places a leading compass point after the suffix on some cards.
  const reordered = site.street_pre_directional_text && !site.street_post_directional_text &&
    line.replace(/^(\S+) (N|S|E|W|NE|NW|SE|SW) (.+)$/, '$1 $3 $2')
  if (header !== line && header !== reordered) throw Error('Profile address conflict')
  const legal = fields($, 'Legal')
  if (legal['Taxing District'] !== parcel['Taxing District'] || legal['District Name'] !== parcel['District Name'])
    throw Error('Conflicting tax districts')
  return {year, header, parcel, site, legal}
}


function nextPages($, job, queue, pin, year) {
  const mode = job.mode
  const links = $('a.NavArrows[title="next page"]').toArray()
  for (const link of links) {
    const href = $(link).attr('href')
    const m = /^\.\.\/Datalets\/Datalet\.aspx\?mode=(\w+)&UseSearch=no&pin=(\d+)&jur=000&taxyr=(\d+)&card=(\d+)&item=(\d+)&State=([\d|]+)&items=(\d+)$/i.exec(href)
    if (!m || m[1] !== mode || m[2] !== pin || m[3] !== year) throw Error('Unexpected detail link')
    const [, , , , card, item, state, items] = m
    if (job.q.item && job.q.item[0] !== item) continue
    if (+card !== +(job.q.card?.[0] || 1) + 1 || +card > 30) throw Error('Invalid detail sequence')
    const key = mode + '_' + item + '_' + card
    if (queue.some(j => j.key === key)) throw Error('Duplicate detail')
    queue.push({mode, key, q: {...query(pin, mode), jur: ['000'], taxyr: [year],
      card: [card], item: [item], State: [state], items: [items]}})
  }
}
const jobs = pin => modes.map(mode => ({mode, key: mode, q: query(pin, mode)}))

async function acquireParcel({input, params, tools}) {
  if (!input || Array.isArray(input) || Object.keys(input).join() !== 'parcel_id' ||
      !valid(input.parcel_id) || Object.keys(params || {}).length)
    throw Error('Only a Stark parcel_id string is accepted')
  let profile
  const queue = jobs(input.parcel_id)
  for (const job of queue) {
    const {mode, key, q} = job
    if (profile) await new Promise(resolve => setTimeout(resolve, 1800))
    const response = await tools.http.request({url, method: 'GET', multiValueQueryString: q})
    if (response.status !== 200) throw Error('Stark Auditor HTTP ' + response.status)
    const $ = tools.cheerio.load(response.text())
    profile = identify($, mode, input.parcel_id, profile)
    if (!q.card && $('#hdCard').val() !== '1') throw Error('Unexpected first card')
    nextPages($, job, queue, input.parcel_id, profile.year)
    await tools.capture.save(key.replaceAll('_', '-'), response)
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
