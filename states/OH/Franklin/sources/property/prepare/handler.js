const url =
  'https://property.franklincountyauditor.com/_web/datalets/datalet.aspx'
const tidy = (s) =>
  String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim()
function identify($, mode, card) {
  const pin = $('#hdXPin').val(),
    year = $('#hdTaxYear').val()
  const site = $('h1 .DataletHeaderBottomRight'),
    street = tidy(site.text()).toUpperCase()
  const text = tidy($('h1 .DataletHeaderTopLeft').text())
  const id = /^Parcel ID: (\d{3}-\d{6})-00$/.exec(text)?.[1]
  if (
    !id ||
    pin !== id.replace('-', '') + '00' ||
    $('#hdPin').val() !== pin ||
    $('#hdJur').val() !== '025' ||
    $('#hdMode').val() !== mode.toUpperCase() ||
    $('#hdCard').val() !== String(card) ||
    !/^20\d\d$/.test(year)
  )
    throw Error('Missing or inconsistent Auditor identifiers for ' + mode)
  if (
    site.length !== 1 ||
    !/^[1-9]\d*[A-Z]? [A-Z0-9]/.test(street) ||
    /\b(UNKNOWN|UNASSIGNED|TBD|UNNAMED|VACANT|NONE|NULL|N\/A|NO ADDRESS|PENDING|UNAVAILABLE|NOT ASSIGNED)\b|[&,/]/.test(
      street,
    )
  )
    throw Error('Missing or ambiguous Auditor address')
  if (mode === 'profileall') {
    const row = $('#Owner tr').filter(
      (_, tr) =>
        tidy($(tr).children().first().text()) === 'Site (Property) Address',
    )
    if (
      row.length !== 1 ||
      tidy(row.children().eq(1).text()).toUpperCase() !== street
    )
      throw Error('Site address conflict')
  }
  return { pin, year, street, id }
}

async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (
    Object.keys(params || {}).length ||
    Object.keys(input || {}).join() !== 'parcel_id' ||
    typeof id !== 'string' ||
    !/^\d{3}-\d{6}$/.test(id)
  )
    throw Error('Expected parcel_id only (DDD-NNNNNN)')
  const pin = id.replace('-', '') + '00'
  let profile
  for (const mode of [
    'profileall',
    'residential',
    'sales_summary',
    'histvalue',
  ]) {
    let extra = {}
    for (let card = 1; ; card++) {
      const reply = await tools.http.request({
        method: 'GET',
        url,
        multiValueQueryString: {
          mode: [mode],
          UseSearch: ['no'],
          pin: [pin],
          ...extra,
        },
      })
      if (reply.status !== 200) throw Error('Auditor HTTP ' + reply.status)
      const $ = tools.cheerio.load(reply.text())
      const page = identify($, mode, card)
      profile = profile || page
      if (
        page.pin !== pin ||
        page.year !== profile.year ||
        page.street !== profile.street
      )
        throw Error('Conflicting parcel, year or address')
      await tools.capture.save(
        mode.replace('_', '-') + (card > 1 ? '-' + card : ''),
        reply,
      )
      const next = $('a.NavArrows[title="next page"]')
      if (!next.length) break
      if (mode !== 'histvalue' || next.length !== 1 || card >= 100)
        throw Error('Unsupported additional ' + mode + ' card')
      const href = next.attr('href')
      const state = /[&]State=([\d|]+)&items=3$/.exec(href)?.[1]
      if (
        !state ||
        !href.includes(
          '&pin=' +
            pin +
            '&jur=025&taxyr=' +
            profile.year +
            '&card=' +
            (card + 1) +
            '&item=1&',
        )
      )
        throw Error('Inconsistent history navigation')
      extra = {
        jur: ['025'],
        taxyr: [profile.year],
        card: [String(card + 1)],
        item: ['1'],
        State: [state],
        items: ['3'],
      }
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
