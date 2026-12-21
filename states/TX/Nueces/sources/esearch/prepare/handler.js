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
  const type = /^(?:ST|LN|RD|AVE|DR|CT|BLVD|HWY|EXPY|FWY|PKWY|PL|PLZ|TER|CIR|TRL|CV|TRCE|WAY|LOOP|PASS|BND|PT|SQ|XING|WALK|RUN|PATH|VW|CRK)$/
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

// A subdivision unit preceding a block and lot identifies the plat.
// A condo's unit must appear independently in its situs.
function unitEvidence(legal, unit) {
  const condo = /\bCONDO(?:S|MINIUMS?)?\b/.test(legal)
  const description = condo ? legal : legal.replace(/\bUNIT [A-Z0-9-]+ (?=(?:BLK|BLOCK|BK) [A-Z0-9-]+ (?:LOT|LT) )/, '')
  const tags = [...description.matchAll(/\b(?:UNIT|SUITE|APT|BLDG|BUILDING) #?([A-Z0-9-]+)/g)]
  if ((condo && !unit) || tags.some(m => m[1] !== unit || /^(?:BLDG|BUILDING) /.test(m[0])))
    throw Error('Missing or conflicting legal unit or building')
}

function site(line, city, zip, plus, legal) {
  const bare = / (ST|RD|DR|AVE|BLVD|LN|CT|CIR|PKWY) ([A-Z0-9-]+)$/.exec(line)
  if (bare && /\bCONDO(?:S|MINIUMS?)?\b/.test(legal) && /\bUNIT #?([A-Z0-9-]+)/.exec(legal)?.[1] === bare[2])
    line = line.slice(0, -bare[2].length) + '#' + bare[2]
  else if (bare && /\d/.test(bare[2])) throw Error('Ambiguous bare secondary address')
  const fields = street(line)
  unitEvidence(legal, fields.unit_identifier)
  if (!/^78\d{3}$/.test(zip)) throw Error('Invalid property ZIP')
  return { ...fields, county_name: 'Nueces', country_code: 'US', state_code: 'TX', city_name: city,
    postal_code: zip, plus_four_postal_code: plus || null }
}

const endpoint = 'https://esearch.nuecescad.net/Property/View/'

function appraisal($, html, id) {
  if (!validId(id) || /__RequestVerificationToken|access_token|auth_token|sessionid=|client_secret|recaptchaToken=[\w-]+|<input[^>]*(?:csrf|token|password)/i.test(html))
    throw Error('Invalid ID or private form state')
  const headings = [...html.matchAll(/<h3>\s*Property ID: (\d+) For Year (\d{4})\s*<\/h3>/gi)]
  if (headings.length !== 1 || headings[0][1] !== id) throw Error('Conflicting property heading')
  const year = Number(headings[0][2])
  if (year < 1900 || year > new Date().getUTCFullYear() + 1 ||
      [...html.matchAll(/(?:var|const) (?:propId|propertyId) = '([^']*)'/g)].some(m => m[1] !== id) ||
      [...html.matchAll(/(?:var|const) (?:propYear|fileYr) = '?(\d+)/g)].some(m => +m[1] !== year) ||
      [...html.matchAll(/Property ID: (\d+)/g)].some(m => m[1] !== id))
    throw Error('Conflicting appraisal ID or year')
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

async function acquireParcel({ input, params, tools }) {
  if (!input || Array.isArray(input) || Object.keys(input).length !== 1 || !Object.hasOwn(input, 'parcel_id') ||
      !validId(input.parcel_id) || Object.keys(params || {}).length) throw Error('Expected only parcel_id as text')
  const reply = await tools.http.get(endpoint + input.parcel_id)
  if (reply.status !== 200) throw Error('Nueces CAD HTTP ' + reply.status)
  const html = reply.text()
  const { year } = appraisal(tools.cheerio.load(html), html, input.parcel_id)
  const controls = [...html.matchAll(/propertyView\.getImprovements\('(True|False)','([A-Z])'\)/g)]
  if (controls.length !== 1) throw Error('Expected one building panel')
  const panel = await tools.http.request({
    method: 'GET', url: 'https://esearch.nuecescad.net/Property/GetImprovements',
    multiValueQueryString: { propertyId: [input.parcel_id], year: [String(year)],
      hideValue: [controls[0][1]], valueMethod: [controls[0][2]] },
  })
  if (panel.status !== 200 || !panel.text().includes('Property Improvement - Building') ||
      /<script|<input|token=|sessionid/i.test(panel.text())) throw Error('Missing or invalid building panel')
  await tools.capture.save('appraisal', reply)
  await tools.capture.save('building', panel)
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
