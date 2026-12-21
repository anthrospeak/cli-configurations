const validId = id => typeof id === 'string' && /^[1-9]\d{0,9}$/.test(id)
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
  const suffix = parts.length > 1 && parts.at(-1) === 'STREET' ? (parts.pop(), 'ST') :
    parts.length > 1 && type.test(parts.at(-1)) ? parts.pop() : null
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
      tags.some(m => (condo || /\d/.test(m[1])) && m[1] !== fields.unit_identifier))
    throw Error('Missing or conflicting legal unit')
  if (!/^7[5-9]\d{3}$/.test(zip)) throw Error('Invalid property ZIP')
  return { ...fields, county_name: 'Coryell', country_code: 'US', state_code: 'TX', city_name: city,
    postal_code: zip, plus_four_postal_code: plus || null }
}

const endpoint = 'https://esearch.coryellcad.org/Property/View/'

function appraisal($, html, id) {
  if (!validId(id) || /__RequestVerificationToken|access_token|auth_token|sessionid=|client_secret|recaptchaToken=[\w-]+|<input[^>]*(?:csrf|token|password)/i.test(html))
    throw Error('Invalid ID or private form state')
  const headings = [...html.matchAll(/<h3>\s*Property ID: (\d+) For Year (\d{4})\s*<\/h3>/gi)]
  if (headings.length !== 1 || headings[0][1] !== id) throw Error('Conflicting property heading')
  const year = Number(headings[0][2])
  if (!/Coryell CAD Property Search/i.test($('title').text()) ||
      [...html.matchAll(/Property ID:\s*(\d+)/gi)].some(m => m[1] !== id))
    throw Error('Conflicting CAD header')
  const cells = name => $('tr').toArray().filter(tr => text($(tr).children('th').first().text()) === name)
  function field(name, multiline = false) {
    const rows = cells(name + ':')
    if (rows.length !== 1) throw Error('Missing or duplicate ' + name)
    const cell = $(rows[0]).children('td').first()
    if (multiline) {
      cell.find('br').replaceWith('\n')
      return cell.text().trim().split(/\r?\n/).map(upper).filter(Boolean)
    }
    return text(cell.text())
  }
  if (field('Property ID') !== id || field('Type') !== 'R' ||
      [...html.matchAll(/data-url="\/Property\/View\/(\d+)\?/gi)].some(m => m[1] !== id))
    throw Error('Missing or conflicting real parcel')
  const legal = upper(field('Legal Description'))
  const lines = field('Situs Address', true)
  const place = /^([A-Z][A-Z '-]*), TX (\d{5})(?:-(\d{4}))?$/.exec(lines[1])
  if (lines.length !== 2 || !place || missing.test(place[1])) throw Error('Missing or ambiguous property situs')
  const address = site(lines[0], place[1], place[2], place[3], legal)
  return { field, address, legal, year }
}


// The CAD detail itself supplies both the year and the display flags.
// Never request hidden values or use the component table as a permit.
function buildingQuery(html, id, year, field) {
  for (const [, key, value] of html.matchAll(/(?:var|const) (propId|propertyId|propYear) = '?(\d+)'?;/g)) {
    if (value !== (key === 'propYear' ? String(year) : id)) throw Error('Conflicting improvement selector')
  }
  const display = [...html.matchAll(/propertyView\.getImprovements\('(True|False)','([A-Z])'\)/g)]
  if (display.length > 1) throw Error('Duplicate improvement panel')
  if (!display.length || display[0][1] !== 'False') return null
  if (['Improvement Homesite Value', 'Improvement Non-Homesite Value'].every(k => /^\$0(?: |$)/.test(field(k)))) return null
  return { propertyId: [id], year: [String(year)], hideValue: [display[0][1]], valueMethod: [display[0][2]] }
}
const buildings = 'https://esearch.coryellcad.org/Property/GetImprovements'

async function acquireParcel({ input, params, tools }) {
  if (!input || Array.isArray(input) || Object.keys(input).length !== 1 || !Object.hasOwn(input, 'parcel_id') ||
      !validId(input.parcel_id) || Object.keys(params || {}).length) throw Error('Expected only parcel_id as text')
  let reply = await tools.http.get(endpoint + input.parcel_id)
  // New parcels may first appear on the next roll. Only try that roll
  // when the default detail page returned the CAD missing-page template.
  let nextYear
  if (reply.status === 302 && reply.headers.location?.startsWith('/Error/CapitolErrorPage?message=Oops!')) {
    nextYear = String(new Date().getUTCFullYear() + 1)
    reply = await tools.http.request({ method: 'GET', url: endpoint + input.parcel_id,
      multiValueQueryString: { year: [nextYear] } })
  }
  if (reply.status !== 200) throw Error('Coryell CAD HTTP ' + reply.status)
  const html = reply.text()
  const detail = appraisal(tools.cheerio.load(html), html, input.parcel_id)
  if (nextYear && String(detail.year) !== nextYear) throw Error('Wrong roll year')
  await tools.capture.save('appraisal', reply)
  const q = buildingQuery(html, input.parcel_id, detail.year, detail.field)
  if (q) {
    const panel = await tools.http.request({ method: 'GET', url: buildings, multiValueQueryString: q })
    if (panel.status !== 200 || !panel.text().includes('Property Improvement - Building') ||
        /__RequestVerificationToken|access_token|sessionid=|<input[^>]*(?:csrf|token|password)/i.test(panel.text()))
      throw Error('Missing or restricted building panel')
    await tools.capture.save('buildings', panel)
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
