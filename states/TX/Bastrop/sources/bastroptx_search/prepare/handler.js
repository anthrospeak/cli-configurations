const validId = id => typeof id === 'string' && /^\d{10}$/.test(id) && /[1-9]/.test(id)
const text = v => (v ?? '').replace(/\s+/g, ' ').trim()
const upper = v => text(v).toUpperCase()
const missing = /\b(?:UNKNOWN|UNK|NONE|NULL|UNASSIGNED|UNNAMED|UNAVAILABLE|UNDISCLOSED|UNDETERMINED|INVALID|VACANT|PENDING|TBD|REDACTED|CONFIDENTIAL|N A|NA|NO (?:STREET|SITUS|ADDRESS|NAME)|NOT (?:ASSIGNED|APPLICABLE|AVAILABLE))\b|^X+$/
function street(line) {
  const match = /^([1-9]\d*[A-Z]?) (.+?)(?: (?:#\s*|(?:APT|UNIT|SUITE|STE)[ -]#?\s*)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(line)
  if (!match) throw Error('Expected a numbered street')
  const [, number, raw, unit] = match
  const parts = raw.split(' ')
  const dir = /^(?:N|S|W|E|NE|NW|SE|SW)$/
  const pre = parts.length > 1 && dir.test(parts[0]) ? parts.shift() : null
  const post = parts.length > 1 && dir.test(parts.at(-1)) ? parts.pop() : null
  const type = /^(?:ST|LN|RD|AVE|DR|CT|BLVD|HWY|EXPY|FWY|PKWY|PL|TER|CIR|TRL|CV|TRCE|WAY|LOOP|PASS|BND|PT|SQ|XING|WALK|RUN|PATH|VW|CRK)$/
  const suffix = parts.length > 1 && type.test(parts.at(-1)) ? parts.pop() : null
  const name = parts.join(' ')
  if (!/^[A-Z0-9][A-Z0-9 .'-]*$/.test(name) || !/[A-Z]/.test(name) ||
      /\b(?:APT|SUITE|UNIT|STE|BLDG|BUILDING|LOT|TRLR|P\.?O\.? BOX)\b/.test(name) ||
      /\b(?:N|S|W|E|NE|NW|SE|SW)\b/.test(name) || missing.test(name) || missing.test(unit || '') || /^0+$/.test(unit) ||
      /\b(?:ST|DR|LN|RD|BLVD|CT|EXPY|FWY) \d/.test(name))
    throw Error('Ambiguous street or unit')
  const route = /^(?:FM|CR|SH|HWY|COUNTY ROAD|STATE HIGHWAY) ?(\d+[A-Z]?)$/.exec(name)
  return { street_number: number, street_name: name, street_pre_directional_text: pre,
    street_post_directional_text: post, street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    unit_identifier: unit || null, route_number: route?.[1] || null }
}

function site(line, city, zip, plus, legal) {
  const fields = street(line)
  const condo = /\bCONDO(?:S|MINIUMS?)?\b/.test(legal)
  const tags = [...legal.matchAll(/\b(?:UNIT|SUITE|APT|BLDG|BUILDING) #?([A-Z0-9-]+)/g)]
  if ((condo && !fields.unit_identifier) ||
      tags.some(m => m[1] !== fields.unit_identifier))
    throw Error('Missing or conflicting legal unit')
  if (!/^7\d{4}$/.test(zip)) throw Error('Invalid property ZIP')
  return { ...fields, county_name: 'Bastrop', country_code: 'US', state_code: 'TX', city_name: city,
    postal_code: zip, plus_four_postal_code: plus || null }
}

const endpoint = 'https://bastroptx-search.gsacorp.io/parcel/'

function appraisal($, html, id) {
  if (!validId(id) || /csrf|access_token|sessionid=|client_secret|captcha|<input[^>]*(?:token|password)/i.test(html))
    throw Error('Invalid ID or private form state')
  const detail = $('section.parcel-info .parcel-detail')
  function field(label, optional = false) {
    const rows = detail.find('tr').toArray().filter(r => text($(r).children('th').text()) === label)
    if (!rows.length && optional) return ''
    if (rows.length !== 1 || $(rows[0]).children('td').length !== 1) throw Error('Missing or duplicate ' + label)
    const cell = $(rows[0]).children('td')
    if (label !== 'Situs Address') return text(cell.text())
    cell.find('br').replaceWith('\n')
    return cell.text().trim().split(/\r?\n/).map(upper).filter(Boolean)
  }
  const active = $('a.active-yr-tab')
  const year = text(active.text())
  const title = upper($('title').text())
  const lines = field('Situs Address')
  if (detail.length !== 1 || field('Parcel ID') !== id || text($('h1.title-heading').text()) !== 'Parcel ' + id ||
      active.length !== 1 || !/^20\d\d$/.test(year) || +year > new Date().getUTCFullYear() + 1 ||
      active.attr('href') !== '/parcel/' + id + '/' + year ||
      title !== lines[0] + ' - ' + id + ' (' + year + ') - BASTROP CENTRAL APPRAISAL DISTRICT' ||
      $('a.map-link').attr('href') !== '/map/#' + id)
    throw Error('Conflicting or missing Bastrop parcel, street or roll')
  const legalSection = detail.find('section.legal')
  if (legalSection.length !== 1 || text(legalSection.find('h2').text()) !== 'Legal Description')
    throw Error('Missing or conflicting legal section')
  legalSection.find('h2').remove()
  const legal = text(legalSection.text())
  const place = /^([A-Z][A-Z '-]+), TX (\d{5})(?:-(\d{4}))?$/.exec(lines[1])
  if (lines.length !== 2 || !place || missing.test(place[1])) throw Error('Missing or ambiguous situs')
  const address = site(lines[0], place[1], place[2], place[3], upper(legal))
  return { field, address, legal, year: Number(year) }
}

async function acquireParcel({ input, params, tools }) {
  if (!input || Array.isArray(input) || Object.keys(input).join() !== 'parcel_id' ||
      !validId(input.parcel_id) || Object.keys(params || {}).length) throw Error('Use only the ten-digit parcel_id string')
  const reply = await tools.http.get(endpoint + input.parcel_id)
  if (reply.status !== 200) throw Error('Bastrop CAD HTTP ' + reply.status)
  const html = reply.text()
  appraisal(tools.cheerio.load(html), html, input.parcel_id)
  await tools.capture.save('appraisal', reply)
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
