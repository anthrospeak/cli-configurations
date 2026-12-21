const modes = [
  'profileall_clermont',
  'residential',
  'oby_clermont',
  'value_history',
  'valuesall_current',
  'taxsum_clermont',
  'tax_summary_prior',
  'sales_clermont',
]
const url =
  'https://www.clermontauditorrealestate.org/_web/datalets/datalet.aspx'
const pinPattern = /^\d{6}\.\d{3}\.$/
const tidy = (s) =>
  String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim()
function table($, label, optional = false) {
  const t = $('table[id]').filter((_, e) => tidy($(e).attr('id')) === label)
  if (!t.length && optional) return []
  if (t.length !== 1) throw Error('Expected one table: ' + label)
  return t
    .find('tr')
    .toArray()
    .map((tr) =>
      $(tr)
        .children('td,th')
        .toArray()
        .map((c) => tidy($(c).text())),
    )
    .filter((row) => row.some(Boolean))
}
function pairs($, label) {
  const fields = table($, label).filter((row) => row[0])
  if (
    fields.some((r) => r.length !== 2) ||
    new Set(fields.map((r) => r[0])).size !== fields.length
  )
    throw Error('Ambiguous fields: ' + label)
  return Object.fromEntries(fields)
}
function identify($, mode, card, id, profile) {
  function field(key) {
    const f = $('#' + key)
    if (f.length !== 1) throw Error('Missing ' + key)
    return f.val()
  }
  const year = field('hdTaxYear')
  const header = tidy($('h1 td.DataletHeaderTop').text())
  const street = tidy($('h1 td.DataletHeaderBottom[align="right"]').text())
  if (
    !pinPattern.test(id) ||
    field('hdPin') !== id ||
    field('hdXPin') !== id ||
    header !== 'PARID: ' + id ||
    field('hdJur') !== '000' ||
    field('hdMode') !== mode.toUpperCase() ||
    field('hdCard') !== String(card) ||
    !/^20\d\d$/.test(year) ||
    !$('title').text().includes('Clermont County') ||
    !/^[1-9]\d*[A-Z]? [A-Z0-9]/.test(street) ||
    /\b(?:UNKNOWN|UNASSIGNED|TBD|UNNAMED|VACANT|NONE|NULL|NA|N\/A|NO ADDRESS|PENDING|UNAVAILABLE|NOT ASSIGNED|MULTIPLE)\b|[&,/]/.test(
      street,
    )
  )
    throw Error('Invalid Clermont parcel, page or address: ' + mode)
  if (profile && (profile.street !== street || profile.year !== year))
    throw Error('Conflicting parcel headers')
  if (mode === 'profileall_clermont') {
    const site = pairs($, 'Parcel')
    if (
      site.Address !== street ||
      !Object.hasOwn(site, 'Unit #') ||
      site['Taxing District'] !== id.slice(0, 2) ||
      site['Tax Roll'] !== 'RP_OH'
    )
      throw Error('Parcel detail conflict')
  }
  return { street, year, id }
}
function nextCard($, mode, card, { year, id }) {
  const next = $('a.NavArrows[title="next page"]')
  if (!next.length) return null
  const href = next.attr('href')
  const prefix =
    '../Datalets/Datalet.aspx?mode=' +
    mode +
    '&UseSearch=no&pin=' +
    id +
    '&jur=000&taxyr=' +
    year +
    '&card=' +
    (card + 1) +
    '&item=0&State='
  if (
    mode !== 'sales_clermont' ||
    next.length !== 1 ||
    card >= 60 ||
    !href.startsWith(prefix)
  )
    throw Error('Unexpected additional card or navigation conflict: ' + mode)
  const state = /^([\d|]+)&items=1$/.exec(href.slice(prefix.length))?.[1]
  if (!state) throw Error('Unexpected sales navigation')
  return {
    jur: ['000'],
    taxyr: [year],
    card: [String(card + 1)],
    item: ['0'],
    State: [state],
    items: ['1'],
  }
}
const query = (mode, id, extra) => ({
  mode: [mode],
  UseSearch: ['no'],
  pin: [id],
  ...extra,
})
const keyFor = (mode, card) =>
  mode.replaceAll('_', '-') + (card > 1 ? '-' + card : '')
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof id !== 'string' ||
    !pinPattern.test(id) ||
    Object.keys(params || {}).length
  )
    throw Error('Expected parcel_id only, in DDDDDD.DDD. format')
  let profile
  for (const mode of modes) {
    let extra = {}
    for (let card = 1; extra; card++) {
      if (profile) await new Promise((resolve) => setTimeout(resolve, 1250))
      const reply = await tools.http.request({
        url,
        method: 'GET',
        multiValueQueryString: query(mode, id, extra),
      })
      if (reply.status !== 200) throw Error('Auditor HTTP ' + reply.status)
      const $ = tools.cheerio.load(reply.text())
      const page = identify($, mode, card, id, profile)
      profile ??= page
      extra = nextCard($, mode, card, profile)
      await tools.capture.save(keyFor(mode, card), reply)
    }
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
