const valid = id => typeof id === 'string' && /^[0-9]{7}$/.test(id) && !/^0+$/.test(id)
const clean = v => String(v ?? '').trim().replace(/\s+/g, ' ')
const invalid = /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|NOT ASSIGNED|NOT AVAILABLE|NOT APPLICABLE|NONE|NULL|NO NAME|NO ADDRESS|NO SITUS|VACANT|VARIOUS|MULTIPLE|PENDING|TBD|TBA|TEST|N\/?A|PO BOX|ADDRESS|UNAVAILABLE|UNDEFINED|REDACTED|UNDETERMINED)\b/
function address(line, unit) {
  const marker = /(?:^| )(?:APT |STE |UNIT |SUITE |# ?)([A-Z0-9-]+)$/
  const inline = marker.exec(line)?.[1]
  unit = marker.exec(unit)?.[1] || unit
  if (inline && unit && inline !== unit) throw Error('Conflicting units')
  unit = inline || unit || null
  if (invalid.test(line + ' ' + (unit || '')) || (unit &&
      (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^(0+|APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(unit))))
    throw Error('Invalid site or unit')
  const words = line.replace(marker, '').split(' ')
  const number = words.shift()
  const dir = /^(?:N|NE|E|SE|S|SW|W|NW)$/
  const post = dir.test(words.at(-1)) ? words.pop() : null
  const types = 'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts Pike Rdg Ctr'.split(' ')
  const end = words.pop()
  const suffix = types.find(t => t.toUpperCase() === end)
  const pre = dir.test(words[0]) ? words.shift() : null
  if (!/^[1-9]\d*[A-Z]?$/.test(number) || !suffix || !words.length ||
      words.some(w => !/^[A-Z0-9.'-]+$/.test(w) || !/[A-Z]/.test(w) || dir.test(w) ||
        /^(APT|UNIT|STE|SUITE|BLDG|LOT|AND|OR|FLOOR|RM)$/.test(w)))
    throw Error('Ambiguous Summit property street')
  return {street_number:number, street_pre_directional_text:pre, street_name:words.join(' '),
    street_suffix_type:suffix, street_post_directional_text:post, unit_identifier:unit,
    route_number:null, city_name:null, county_name:'Summit', state_code:'OH', country_code:'US',
    postal_code:null, plus_four_postal_code:null}
}

const url = 'https://propertyaccess.summitoh.net/datalets/datalet.aspx'
const query = (pin, mode) => ({mode:[mode], UseSearch:['no'], pin:[pin]})
const jobs = pin => modes.map(mode => ({mode, key:mode, q:query(pin, mode)}))

function table($, name, optional = false) {
  const tables = $('table[id]').toArray().filter(t => $(t).attr('id') === name)
  if (!tables.length && optional) return []
  if (tables.length !== 1) throw Error('Missing or duplicate ' + name)
  return $(tables[0]).find('tr').toArray().map(tr => $(tr).children('th,td').toArray()
    .map(cell => clean($(cell).text()))).filter(row => row.some(Boolean))
}
function fields($, name, optional = false) {
  const rows = table($, name, optional).filter(row => row[0])
  if (new Set(rows.map(r => r[0])).size !== rows.length || rows.some(r => r.length !== 2))
    throw Error('Conflicting ' + name + ' fields')
  return Object.fromEntries(rows)
}
function identify($, job, pin, profile) {
  const {mode, q} = job
  const year = $('#hdTaxYear').val()
  const header = clean($('h1 td.DataletHeaderBottom[align=right]').text()).toUpperCase()
  const route = clean($('h1 td.DataletHeaderTop[align=right]').text())
  const expected = {hdPin:pin, hdXPin:pin, hdJur:'000', hdXJur:'000', hdMode:mode.toUpperCase(),
    hdXTaxYr:year, hdCard:q.card?.[0] || '1'}
  if (!valid(pin) || !/^20\d\d$/.test(year) || +year > new Date().getUTCFullYear() + 1 ||
      Object.entries(expected).some(([k,v]) => $('input[id="' + k + '"]').length !== 1 || $('#' + k).val() !== v) ||
      clean($('h1 td.DataletHeaderTop[align=left]').text()) !== 'PARID: ' + pin ||
      /system encountered a problem|access denied|verify you are human/i.test($('body').text()))
    throw Error('Invalid Summit parcel on ' + mode)
  if (profile) {
    if (profile.header !== header || profile.route !== route || profile.year !== year)
      throw Error('Conflicting Summit record headers')
    return profile
  }
  const basic = fields($, 'Basic Information')
  const parts = clean(basic['Site Address']).toUpperCase().split(',').map(clean)
  const city = /^([A-Z][A-Z .'-]+) (4[3-5]\d{3})(?:-(\d{4})?)?$/.exec(parts[2])
  if (parts.length !== 3 || !city || invalid.test(city[1]) || parts[0] !== header ||
      !basic['Alternate ID'] || route !== 'ROUTE: ' + basic['Alternate ID'])
    throw Error('Incomplete or conflicting Summit situs')
  const site = {...address(parts[0], parts[1]), city_name:city[1], postal_code:city[2],
    plus_four_postal_code:city[3] || null}
  return {site, year, header, route, basic}
}

function nextPages($, job, queue, pin, year) {
  const {mode, q} = job
  for (const a of $('a.NavArrows[title="next page"]').toArray()) {
    const href = $(a).attr('href')
    const m = /^\.\.\/Datalets\/Datalet\.aspx\?mode=(\w+)&UseSearch=no&pin=(\d+)&jur=000&taxyr=(\d+)&card=(\d+)&item=(\d+)&State=([\d|]+)&items=(\d+)$/i.exec(href)
    if (!m || m[1] !== mode || m[2] !== pin || m[3] !== year) throw Error('Unexpected detail link')
    const [, , , , card, item, state, items] = m
    if (q.item && q.item[0] !== item) continue
    if (+card !== +(q.card?.[0] || 1) + 1 || +card > 60) throw Error('Invalid detail sequence')
    const key = mode + '_' + item + '_' + card
    if (queue.some(j => j.key === key)) throw Error('Duplicate detail')
    queue.push({mode, key, q:{...query(pin, mode), jur:['000'], taxyr:[year], card:[card],
      item:[item], State:[state], items:[items]}})
  }
}

const modes = ['profileall', 'land_summary', 'oby', 'sales_summary', 'value_history', 'tax_history']

async function acquireParcel({input, params, tools}) {
  if (!input || Array.isArray(input) || Object.keys(input).join() !== 'parcel_id' ||
      !valid(input.parcel_id) || Object.keys(params || {}).length) throw Error('Only parcel_id is accepted')
  const pin = input.parcel_id
  const queue = jobs(pin)
  let profile
  for (const job of queue) {
    if (profile) await new Promise(resolve => setTimeout(resolve, 1800))
    const response = await tools.http.request({url, method:'GET', multiValueQueryString:job.q})
    if (response.status !== 200) throw Error('Summit Fiscal Office HTTP ' + response.status)
    const html = response.text()
    if (/sessionid=|__RequestVerificationToken|access_token|auth_token|g-recaptcha-response/i.test(html))
      throw Error('Unexpected protected page')
    const $ = tools.cheerio.load(html)
    profile = identify($, job, pin, profile)
    nextPages($, job, queue, pin, profile.year)
    await tools.capture.save(job.key.replaceAll('_', '-'), response)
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
