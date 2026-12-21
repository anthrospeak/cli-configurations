const endpoint = 'https://smithcad-search.gsacorp.io/parcel/'
const validId = id => typeof id === 'string' && /^[1-9]\d{17}$/.test(id)
const text = v => (v ?? '').replace(/\s+/g, ' ').trim()
const upper = v => text(v).toUpperCase()
const missing = /\b(?:MISSING|T B D|TBA|TEST|MULTIPLE|VARIOUS|NONAME|UNADDRESSED|UNKNOWN|UNK|NONE|NULL|UNASSIGNED|UNNAMED|UNAVAILABLE|UNDISCLOSED|UNDETERMINED|INVALID|VACANT|PENDING|TBD|REDACTED|CONFIDENTIAL|N A|NA|NO (?:STREET|SITUS|ADDRESS|NAME)|NOT (?:ASSIGNED|APPLICABLE|AVAILABLE))\b|^X+$/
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
  if (/^9{5,}/.test(number) || !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(name) || !/[A-Z]/.test(name) ||
      /\b(?:APT|SUITE|UNIT|STE|BLDG|BUILDING|LOT|TRLR|P\.?O\.? BOX)\b/.test(name) ||
      /\b(?:N|S|W|E|NE|NW|SE|SW)\b/.test(name) || missing.test(name) || missing.test(unit || '') || /^0+$/.test(unit) ||
      /\b(?:ST|DR|LN|RD|BLVD|CT|EXPY|FWY) \d/.test(name))
    throw Error('Ambiguous street or unit')
  const route = /^(?:FM|CR|SH|HWY|COUNTY ROAD|STATE HIGHWAY) ?(\d+[A-Z]?)$/.exec(name)
  return { street_number: number, street_name: name, street_pre_directional_text: pre,
    street_post_directional_text: post, street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    unit_identifier: unit || null, route_number: route?.[1] || null }
}


function appraisal($, html, id) {
  if (!validId(id) || /csrf|access_token|sessionid=|client_secret|captcha|<input[^>]*(?:token|password)/i.test(html))
    throw Error('Invalid ID or private form state')
  const detail = $('section.parcel-info .parcel-detail')
  const printed = id.replace(/^(\d)(\d{5})(\d{4})(\d{2})(\d{6})$/, '$1.$2.$3.$4.$5')
  function field(label, optional = false) {
    const rows = detail.find('tr').toArray().filter(r => text($(r).children('th').text()) === label)
    if (!rows.length && optional) return ''
    if (rows.length !== 1 || $(rows[0]).children('td').length !== 1) throw Error('Missing or duplicate ' + label)
    const cell = $(rows[0]).children('td').clone()
    cell.find('br').replaceWith('\n')
    return label === 'Location' ? cell.text().trim().split(/\r?\n/).map(upper).filter(Boolean) : text(cell.text())
  }
  const lines = field('Location')
  if (detail.length !== 1 || field('Parcel ID') !== printed || !/^R\d{6,}$/.test(field('PIN')) ||
      text($('h1.title-heading').text()) !== 'Parcel ' + printed ||
      upper($('title').text()) !== lines[0] + ' - ' + printed + ' - SMITH COUNTY APPRAISAL DISTRICT' ||
      $('a.map-link').first().attr('href') !== '/map/#' + id ||
      $('section.notices a').toArray().some(a => $(a).attr('href') !== '/notices/' + text($(a).text()) + '/' + id))
    throw Error('Conflicting Smith parcel, title or notice')
  const legalSection = detail.find('section.legal').clone()
  if (legalSection.length !== 1 || text(legalSection.find('h2').text()) !== 'Legal Description')
    throw Error('Missing or conflicting legal section')
  legalSection.find('h2').remove()
  legalSection.find('br').replaceWith(' ')
  const legal = text(legalSection.text())
  const place = /^(?:([A-Z][A-Z '-]+), )?TX(?: (75\d{3})(?:-?(\d{4}))?)?$/.exec(lines[1])
  if (lines.length !== 2 || !place || missing.test(place[1])) throw Error('Missing or ambiguous situs')
  const address = { ...street(lines[0]), county_name: 'Smith', country_code: 'US', state_code: 'TX',
    city_name: place[1] || null, postal_code: place[2] || null, plus_four_postal_code: place[3] || null }
  const units = [...upper(legal).matchAll(/\b(?:UNIT|SUITE|APT|BLDG|BUILDING) #?([A-Z0-9-]+)/g)]
  if ((/\bCONDO(?:S|MINIUMS?)?\b/.test(upper(legal + ' ' + field('Use Code'))) && !address.unit_identifier) ||
      units.some(m => m[1] !== address.unit_identifier)) throw Error('Missing or conflicting legal unit')
  return { field, address, legal }
}

async function acquireParcel({ input, params, tools }) {
  if (!input || Array.isArray(input) || Object.keys(input).join() !== 'parcel_id' ||
      !validId(input.parcel_id) || Object.keys(params || {}).length) throw Error('Expected only Smith parcel_id as 18 digits')
  const reply = await tools.http.get(endpoint + input.parcel_id)
  if (reply.status !== 200) throw Error('Smith CAD HTTP ' + reply.status)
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
