const base =
  'https://washcotax.co.washington.or.us/Property-Detail/PropertyQuickRefID/'
const urlFor = (id) => base + id + '/PartyQuickRefID'
const tidy = (s) => s.replace(/\s+/g, ' ').trim()
const account = /^R[1-9]\d{4,7}$/
function readPage($, id) {
  const field = (k) => {
    const cell = $('[id$="_WashingtonGuestView_td' + k + '"]')
    if (cell.length !== 1) throw Error('Missing or repeated ' + k)
    return tidy(cell.text())
  }
  if (
    !account.test(id) ||
    field('PropertyID') !== id ||
    $('form#Form').attr('action') !==
      urlFor(id).slice(base.indexOf('/Property-Detail'))
  )
    throw Error('Wrong real property account')
  const map = field('GIMapNumber')
  if (
    !/^[0-9][NS][0-9][0-9A-Z]{9}$/.test(map) ||
    field('GIPropertyStatus') !== 'A Active'
  )
    throw Error('Missing map or inactive account')
  const scripts = $('script').text()
  for (const [, v] of scripts.matchAll(/var propnum\s*=\s*"([^"]*)"/g))
    if (v !== id) throw Error('Conflicting account')
  for (const [, v] of scripts.matchAll(
    /replace\(\/\{MapNumber\}\/g,\s*"([^"]*)"/g,
  ))
    if (v !== map) throw Error('Conflicting map')
  if ($('#addressGrid tbody tr').length || tidy($('#addressGrid tbody').text()))
    throw Error('Multiple property addresses')
  const address = field('PropertyAddress').toUpperCase()
  const m =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9 '-]*?) (AVE|BLVD|CIR|CT|DR|HWY|LN|LOOP|PL|PKWY|RD|ST|TER|TRL|WAY)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:# ?|UNIT |APT |STE |SUITE )([A-Z0-9-]+))?, ([A-Z '-]+), OR (97\d{3})(?:-(\d{4}))?$/.exec(
      address,
    )
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    !/[A-Z]/.test(m[7]) ||
    /^9{5,}$/.test(m[1]) ||
    /\b(UNKNOWN|UNK|NA|NOT AVAILABLE|NOT APPLICABLE|NO SITUS|PENDING|INVALID|UNDETERMINED|NULL|TBD|NOT ASSIGNED|NONE|UNNAMED|NO ADDRESS|REDACTED|WITHHELD|UNASSIGNED|UNAVAILABLE|VACANT|PO BOX|P O BOX|APT|UNIT|SUITE|STE|CONFIDENTIAL|XXX+)\b/.test(
      [m[3], m[6], m[7]].join(' '),
    ) ||
    /^[-0]+$/.test(m[6])
  )
    throw Error('Missing, conflicting or unsupported property situs')
  const [
    ,
    street_number,
    pre,
    street_name,
    suffix,
    post,
    unit,
    city,
    postal_code,
    plus,
  ] = m
  const situs = {
    street_number,
    street_name,
    street_pre_directional_text: pre || null,
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
    city_name: city === 'UNINCORPORATED' ? null : city,
    state_code: 'OR',
    postal_code,
    plus_four_postal_code: plus || null,
    route_number: null,
    country_code: 'US',
    county_name: 'Washington',
  }
  return { field, situs, map }
}
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    typeof input.parcel_id !== 'string' ||
    !account.test(input.parcel_id) ||
    Object.keys(params || {}).length
  )
    throw Error('Supply only parcel_id as a real property account')
  const res = await tools.http.get(urlFor(input.parcel_id))
  if (res.status !== 200) throw Error('WashCoTax HTTP ' + res.status)
  const html = res.text()
  if (
    /__RequestVerificationToken|access_token|sessionid|auth_token|ACA_CS_FIELD|api_key/i.test(
      html,
    )
  )
    throw Error('Unexpected sensitive response')
  readPage(tools.cheerio.load(html), input.parcel_id)
  await tools.capture.save('assessment', res)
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
