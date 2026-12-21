const suffixes = {
  ALY: 'Aly',
  AV: 'Ave',
  AVE: 'Ave',
  AVENUE: 'Ave',
  BL: 'Blvd',
  BLVD: 'Blvd',
  BOULEVARD: 'Blvd',
  CI: 'Cir',
  CIR: 'Cir',
  CIRCLE: 'Cir',
  CT: 'Ct',
  COURT: 'Ct',
  DR: 'Dr',
  DRIVE: 'Dr',
  HWY: 'Hwy',
  HY: 'Hwy',
  HIGHWAY: 'Hwy',
  LN: 'Ln',
  LANE: 'Ln',
  PKWY: 'Pkwy',
  PK: 'Pkwy',
  PL: 'Pl',
  PLACE: 'Pl',
  RD: 'Rd',
  ROAD: 'Rd',
  ST: 'St',
  STREET: 'St',
  TER: 'Ter',
  TR: 'Trl',
  TRL: 'Trl',
  TRAIL: 'Trl',
  WAY: 'Way',
  WY: 'Way',
  LOOP: 'Loop',
}
function site(line) {
  const m =
    /^([1-9]\d{0,5}[A-Z]?(?: 1\/2)?) (?:(N|S|W|E|NE|SE|NW|SW) )?([A-Z0-9.' -]+?) (ALY|AV|AVE|AVENUE|BL|BLVD|BOULEVARD|CI|CIR|CIRCLE|CT|COURT|DR|DRIVE|HWY|HY|HIGHWAY|LN|LANE|PKWY|PK|PL|PLACE|RD|ROAD|ST|STREET|TER|TR|TRL|TRAIL|WAY|WY|LOOP)(?: (N|S|W|E|NE|SE|NW|SW))?(?: (?:UNIT |STE |SUITE |APT |SPC |# ?)([A-Z0-9-]+))?(,? )([A-Z][A-Z' -]*?)$/.exec(
      line,
    )
  const bad =
    /^(?:0+|X+|[-]+|N A|NA|NO CITY ASSIGNED)$|\b(?:TBD|NULL|UNKNOWN|UNK|NONE|VACANT|UNNAMED|UNASSIGNED|CONFIDENTIAL|REDACTED|WITHHELD|NO (?:SITE|ADDRESS|SITUS|STREET|CITY|LOCATION)|PENDING|TBA|NOT ASSIGNED|BOX|UNIT|APT|STE|SUITE|SPC|LOT|BLDG|SPACE)\b/
  if (
    !m ||
    /^9{5,}$/.test(m[1]) ||
    !suffixes[m[4]] ||
    !/[A-Z]/.test(m[3]) ||
    [m[3], m[6], m[8]].some((v) => v && bad.test(v)) ||
    m[3].split(' ').some((w) => suffixes[w] || /^(?:N|S|W|E|NE|SE|NW|SW)$/.test(w)) ||
    /^(?:[A-Z]|[NESW]{2}) /.test(m[8]) ||
    (m[6] && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(m[6])) ||
    /^(?:[A-Z]|[A-Z]+ (?:ST|AVE|RD|BLVD|DR|LN))$/.test(m[8])
  )
    throw Error('Missing or ambiguous Kern site or unit')
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffixes[m[4]],
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    route_number: null,
    city_name: m[8],
    state_code: 'CA',
    county_name: 'Kern',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
  }
}

const url = 'https://assessorapps.kerncounty.com/PropertySearch/Parcels/PropertyDetails.aspx'
const valid = (id) => typeof id === 'string' && /^(?!00000000)\d{8}$/.test(id)
function profile($, id) {
  const rows = []
  $('tr').each((_, tr) => {
    const cells = $(tr)
      .children('td')
      .toArray()
      .map((td) => $(td).text().trim().replace(/\s+/g, ' '))
    if (cells.length) rows.push(cells)
  })
  function one(label, optional = false) {
    const matches = rows.filter((r) => r[0] === label)
    if (!matches.length && optional) return []
    if (matches.length !== 1) throw Error('Missing or duplicate Kern ' + label)
    return matches[0]
  }
  const apn = one('Parcel Num.')[1]?.split(' ')[0]
  const map = $('a[href*="DocViewAssessorMaps.aspx?apn="]'),
    gis = $('a[href*="ParcelSearchByApn"]')
  const [, atn, label, status] = one('ATN')
  if (
    !/^\d{3}-\d{3}-\d{2}-\d$/.test(apn) ||
    !/^\d{3}-\d{3}-\d{2}-\d{2}-\d$/.test(atn) ||
    [apn, atn].some((v) => v.replace(/-/g, '').slice(0, 8) !== id) ||
    status !== 'Active' ||
    label !== 'Status' ||
    map.length !== 1 ||
    gis.length !== 1 ||
    !gis.attr('href').endsWith('&APN=' + id) ||
    map.attr('href') !== '../DocViewPages/DocViewAssessorMaps.aspx?apn=' + id
  )
    throw Error('Inactive or conflicting Kern parcel')
  const addr = one('Site Addr.')
  if (addr.length !== 2) throw Error('Expected a single situs')
  const address = site(addr[1].toUpperCase())
  return { rows, one, address, apn, atn, id }
}

async function acquireParcel({ tools, input, params }) {
  if (
    !input ||
    Object.keys(input).join() !== 'parcel_id' ||
    !valid(input.parcel_id) ||
    Object.keys(params || {}).length
  )
    throw Error('Supply only the eight-digit Kern parcel_id as text')
  const id = input.parcel_id
  const res = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: { srctext: [id], srctype: ['apn'] },
  })
  if (res.status !== 200) throw Error('Kern assessor HTTP ' + res.status)
  const html = res.text()
  if (
    /(?:ASP\.NET_SessionId|ACA_CS_FIELD|__RequestVerificationToken|access_token|auth_token|sessionid=)/i.test(
      html,
    )
  )
    throw Error('Unexpected session material')
  profile(tools.cheerio.load(html), id)
  await tools.capture.save('details', res)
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
