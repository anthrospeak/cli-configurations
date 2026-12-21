// This public detail service uses the real property Quick Ref ID.
const tidy = s => s.replace(/\s+/g, ' ').trim()

function checkSitus(raw) {
  const line = tidy(raw).toUpperCase()
  const match = /^(\d+[A-Z]?) (?:([NS][EW]?|[EW]) )?([A-Z0-9][A-Z0-9 .'-]*?) (DR|BLVD|LN|ST|RD|CT|WAY|CIR|TRL|PKWY|PL|AVE|TER|PASS|LOOP|PARK|CV|XING|RUN|SQ|BND|PT|PATH|GROVE|VW|GLN|TRCE|HWY|WALK|COVE|BAY|FALLS|RIDGE|CRK)(?: ([NS][EW]?|[EW]))?(?: (?:# ?|APT |UNIT |STE |SUITE )([A-Z0-9-]+))?, ([A-Z '-]+), TX (\d{5})(?:-(\d{4}))?$/.exec(line)
  if (!match || /\b(?:APT|UNIT|STE|SUITE)\b|#/.test(match[3])) throw Error('Unhandled Fort Bend situs or unit')
  const [, number, , street, , , unit, city, zip] = match
  const placeholder = /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|UNNAMED|UNDISCLOSED|UNDETERMINED|INVALID|NONE|NULL|TBD|PENDING|VACANT|CONFIDENTIAL|REDACTED|PRIVATE ADDRESS|NO (?:SITUS|ADDRESS)|NOT (?:AVAILABLE|ASSIGNED|APPLICABLE))\b|^X+$/
  if (!parseInt(number, 10) || !/[A-Z]/.test(street) || !/^[A-Z]/.test(city) ||
      [street, city, unit || ''].some(value => placeholder.test(value)) || /^(00000|99999)$/.test(zip))
    throw Error('Missing or placeholder Fort Bend situs')
}

async function acquireParcel({ input, params, tools }) {
  if (!input || Object.keys(input).length !== 1 || typeof input.parcel_id !== 'string' ||
      !/^R\d+$/.test(input.parcel_id) || Object.keys(params || {}).length)
    throw Error('Expected only parcel_id as a Fort Bend real property Quick Ref ID')
  const url = 'https://esearch.fbcad.org/Property-Detail/PropertyQuickRefID/' + input.parcel_id
  const response = await tools.http.get(url)
  if (response.status !== 200) throw Error('Fort Bend CAD HTTP ' + response.status)
  const html = response.text()
  const $ = tools.cheerio.load(html)
  const field = key => {
    const cell = $('[id$="_View_td' + key + '"]')
    if (cell.length > 1) throw Error('Ambiguous CAD field ' + key)
    return tidy(cell.text())
  }
  if (field('PropertyID') !== input.parcel_id || !field('GILegalDescription'))
    throw Error('Missing or conflicting CAD parcel or legal description')
  const id = field('PropertyID')
  // The payment controls repeat the same parcel and situs in inline
  // JavaScript. Check for conflicts without executing the page.
  for (const [, value] of html.matchAll(/(?:PropertyQuickRefID:|"data-quickRefID",)\s*"([^"]*)"/g)) {
    if (value !== id) throw Error('Conflicting Quick Ref ID on appraisal page')
  }
  for (const [, value] of html.matchAll(/(?:SitusAddress:|"data-situsAddress",)\s*"([^"]*)"/g)) {
    if (tidy(value).toUpperCase() !== field('PropertyAddress').toUpperCase())
      throw Error('Conflicting situs on appraisal page')
  }
  checkSitus(field('PropertyAddress'))
  await tools.capture.save('appraisal', response)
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
