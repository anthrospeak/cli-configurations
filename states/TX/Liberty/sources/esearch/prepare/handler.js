const validId = id => typeof id === 'string' && /^[1-9]\d{0,9}$/.test(id)
const text = v => (v ?? '').replace(/\s+/g, ' ').trim()
const upper = v => text(v).toUpperCase()
const missing = /\b(?:UNKNOWN|UNK|NONE|NULL|UNASSIGNED|UNNAMED|UNAVAILABLE|UNDISCLOSED|UNDETERMINED|INVALID|VACANT|PENDING|TBD|REDACTED|CONFIDENTIAL|N A|NA|NO (?:STREET|SITUS|ADDRESS|NAME)|NOT (?:ASSIGNED|APPLICABLE|AVAILABLE))\b|^X+$/
function street(line) {
  const match = /^([1-9]\d*[A-Z]?) (.+?)(?: (?:#\s*|(?:APT|UNIT|SUITE|STE)[ -]#?\s*)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(line)
  if (!match) throw Error('Expected a numbered street')
  const [, number, raw, tagged] = match
  let unit = tagged
  const parts = raw.replace(/ FRWY$/, ' FWY').split(' ')
  const dir = /^(?:N|S|W|E|NE|NW|SE|SW)$/
  const pre = parts.length > 1 && dir.test(parts[0]) ? parts.shift() : null
  const post = parts.length > 1 && dir.test(parts.at(-1)) ? parts.pop() : null
  const type = /^(?:ST|LN|RD|AVE|DR|CT|BLVD|HWY|EXPY|FWY|PKWY|PL|TER|CIR|TRL|CV|TRCE|WAY|LOOP|PASS|BND|PT|SQ|XING|WALK|RUN|PATH|VW|CRK)$/
  // CAD sometimes places a single unit letter directly after the street type.
  if (parts.length >= 3 && type.test(parts.at(-2)) && /^[A-Z]$/.test(parts.at(-1))) {
    if (unit || post) throw Error('Ambiguous trailing unit')
    unit = parts.pop()
  }
  if (parts.length > 1 && parts.at(-1) === 'STREET') parts[parts.length - 1] = 'ST'
  if (parts.length > 1 && parts.at(-1) === 'DRIVE') parts[parts.length - 1] = 'DR'
  const suffix = parts.length > 1 && type.test(parts.at(-1)) ? parts.pop() : null
  const name = parts.join(' ')
  if (!/^[A-Z0-9][A-Z0-9 .'-]*$/.test(name) || !/[A-Z]/.test(name) ||
      /\b(?:APT|SUITE|UNIT|STE|BLDG|BUILDING|LOT|TRLR|P\.?O\.? BOX)\b/.test(name) ||
      /\b(?:N|S|W|E|NE|NW|SE|SW)\b/.test(name) || missing.test(name) || missing.test(unit || '') || /^0+$/.test(unit) ||
      /\b(?:ST|DR|LN|RD|BLVD|CT|EXPY|FWY) \d/.test(name))
    throw Error('Ambiguous street or unit')
  const route = /^(?:FM|CR|SH|HWY|COUNTY ROAD|PRIVATE ROAD|STATE HIGHWAY) ?(\d+[A-Z]?)$/.exec(name)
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
  if (zip && !/^77\d{3}$/.test(zip)) throw Error('Invalid property ZIP')
  return { ...fields, county_name: 'Liberty', country_code: 'US', state_code: 'TX', city_name: city,
    postal_code: zip || null, plus_four_postal_code: plus || null }
}

const endpoint = 'https://esearch.libertycad.com/Property/View/'

function appraisal($, html, id) {
  if (!validId(id) || /__RequestVerificationToken|access_token|auth_token|sessionid=|client_secret|recaptchaToken=[\w-]+|<input[^>]*(?:csrf|token|password)/i.test(html))
    throw Error('Invalid ID or private form state')
  const headings = [...html.matchAll(/<h3>\s*Property ID: (\d+) For Year (\d{4})\s*<\/h3>/gi)]
  if (headings.length !== 1 || headings[0][1] !== id) throw Error('Conflicting property heading')
  const year = Number(headings[0][2])
  if (!/Liberty CAD Property Search/i.test($('title').text()) ||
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
  for (const [, key, value] of html.matchAll(/(?:var|const) (propId|propertyId|propYear|fileYr) = '?(\d+)'?;/g)) {
    if (value !== (/Yr|Year/.test(key) ? String(year) : id)) throw Error('Conflicting detail selector')
  }
  const legal = upper(field('Legal Description'))
  const lines = field('Situs Address', true)
  const place = /^([A-Z][A-Z '-]*), TX(?: (\d{5})(?:-(\d{4}))?)?$/.exec(lines[1])
  if (lines.length !== 2 || !place || missing.test(place[1])) throw Error('Missing or ambiguous property situs')
  const address = site(lines[0], place[1], place[2], place[3], legal)
  return { field, address, legal, year }
}

// The CAD detail itself supplies both the year and the display flags.
// Never request hidden values or use the component table as a permit.
function buildingQuery(html, id, year, field) {
  const display = [...html.matchAll(/propertyView\.getImprovements\('(True|False)','([A-Z])'\)/g)]
  if (display.length > 1) throw Error('Duplicate improvement panel')
  if (!display.length || display[0][1] !== 'False') return null
  if (['Improvement Homesite Value', 'Improvement Non-Homesite Value'].every(k => /^\$0(?: |$)/.test(field(k)))) return null
  return { propertyId: [id], year: [String(year)], hideValue: [display[0][1]], valueMethod: [display[0][2]] }
}
const buildings = 'https://esearch.libertycad.com/Property/GetImprovements'

// The misspelling "owerId" is the parameter used by the CAD detail page.
const jurisdictions = 'https://esearch.libertycad.com/Property/GetTaxes'
function districtQuery(html, id, year, field) {
  const matches = [...html.matchAll(/propertyView\.getTaxJurisdiction\('(True|False)', '(\d+)'\)/g)]
  if (matches.length > 1) throw Error('Ambiguous jurisdiction panel')
  if (!matches.length || matches[0][1] !== 'False') return null
  if (matches[0][2] !== field('Owner ID')) throw Error('Conflicting owner identifier')
  return { propertyId: [id], hideValue: ['False'], year: [String(year)], owerId: [matches[0][2]] }
}

async function acquireParcel({ input, params, tools }) {
  if (!input || Array.isArray(input) || Object.keys(input).length !== 1 || !Object.hasOwn(input, 'parcel_id') ||
      !validId(input.parcel_id) || Object.keys(params || {}).length) throw Error('Expected only parcel_id as text')
  // Request the calendar-year roll, independently of the GIS feed.
  const year = String(new Date().getUTCFullYear())
  const reply = await tools.http.request({ method: 'GET', url: endpoint + input.parcel_id,
    multiValueQueryString: { year: [year] } })
  if (reply.status !== 200) throw Error('Liberty CAD HTTP ' + reply.status)
  const html = reply.text()
  const detail = appraisal(tools.cheerio.load(html), html, input.parcel_id)
  if (String(detail.year) !== year) throw Error('Wrong appraisal roll')
  await tools.capture.save('appraisal', reply)
  const q = buildingQuery(html, input.parcel_id, detail.year, detail.field)
  if (q) {
    await new Promise(resolve => setTimeout(resolve, 1400))
    const panel = await tools.http.request({ method: 'GET', url: buildings, multiValueQueryString: q })
    if (panel.status !== 200 || !panel.text().includes('Property Improvement - Building') ||
        /__RequestVerificationToken|access_token|sessionid=|<input[^>]*(?:csrf|token|password)/i.test(panel.text()))
      throw Error('Missing or restricted building panel')
    await tools.capture.save('buildings', panel)
  }
  const districts = districtQuery(html, input.parcel_id, detail.year, detail.field)
  if (districts) {
    await new Promise(resolve => setTimeout(resolve, 1400))
    const response = await tools.http.request({ method: 'GET', url: jurisdictions, multiValueQueryString: districts })
    if (response.status !== 200 || !response.text().includes('Property Taxing Jurisdiction') ||
        /__RequestVerificationToken|access_token|sessionid=|<input[^>]*(?:csrf|token|password)/i.test(response.text()))
      throw Error('Missing or restricted CAD taxing jurisdictions')
    await tools.capture.save('districts', response)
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
