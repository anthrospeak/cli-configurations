const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
function address(line, extra, city, postal, state = 'FL') {
  const road = upper(line).match(
    /^([1-9]\d*) (?:(N|S|E|W|NE|NW|SE|SW) )?(COUNTY|STATE|US) (RD|HWY) (\d+[A-Z]?)$/,
  )
  const m =
    road ||
    upper(line)
      .replace(/\./g, '')
      .match(
        /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (ST|RD|DR|LN|AVE?|TRL|CT|PL|WAY|CIR|TER|BLVD|PKWY|PARK|RDG|HTS|CRES|VW|LOOP|RUN|CV|PT|PASS|XING|TRCE|BND|WALK|HWY|PATH|GLN|LNDG|SQ|PLZ|ROW)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/,
      )
  const unit = upper(extra).match(/^(?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/)?.[1]
  const placeholder =
    /\b(?:N\/?A|UNK(?:NOWN)?|TBD|UNAVAILABLE|UNASSIGNED|UNNAMED|NONE|NULL|REDACTED|PRIVATE|MISSING|NOT APPLICABLE|TBA|CONFIDENTIAL|EXEMPT|WITHHELD|VACANT|NO ADDRESS|NOT ASSIGNED|NO SITUS|X{2,})\b/
  if (
    !m ||
    /^(?:0+|NONE|NA|TBD|UNKNOWN|BLDG|APT|UNIT|SUITE|STE)$/.test(m[6] || unit || '') ||
    /\b(?:BLK|BLOCK|OFF|OR|AND|UNDEFINED|NO ADDRESS|PO BOX|MULTIPLE|UNDETERMINED|UNASSIGNED|NOT AVAILABLE|ADDRESS PENDING|NO NAME|NO STREET|NOT KNOWN|NO SITUS|MASKED|INVALID|NO LOCATION|NOT PROVIDED|PENDING|TO BE DETERMINED|UNDEVELOPED|RESTRICTED|NOT DISCLOSED|NOT LISTED|NO RECORD|UNDISCLOSED|UNLISTED)\b/.test(
      upper([line, extra, city].join(' ')),
    ) ||
    /^(?:ADDRESS|UNKNOWN STREET|NO SITE|NA|TBA|MISSING|TO BE ASSIGNED|NO CITY|TEST|NOT APPLICABLE|NONAME)$/.test(
      m[3],
    ) ||
    /^(?:NA|TBA|NO CITY|NO NAME|TEST|NOT APPLICABLE|MISSING)$/.test(upper(city)) ||
    / (?:ST|RD|DR|AVE|CT|LN|WAY|BLVD|PL) [0-9]+ /.test(m[3] + ' ') ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:N|E|W|S|NW|NE|SW|SE)\b/.test(m[3]) ||
    /\b(?:UNIT|APT|STE|SUITE)\b/.test(m[3]) ||
    !/^([A-Z][A-Z '-]+)$/.test(upper(city)) ||
    /^(?:NOT AVAILABLE|NOT PROVIDED|MASKED|INVALID|UNDETERMINED)$/.test(upper(city)) ||
    placeholder.test(upper([line, extra, city].join(' '))) ||
    !(state === 'FL' ? /^3[2-4]\d{3}$/ : /^(?!00000)\d{5}$/).test(clean(postal)) ||
    (clean(extra) && !unit)
  )
    throw Error('Missing or ambiguous Florida site')
  if (m[6] && unit && m[6] !== unit) throw Error('Contradictory units')
  const suffix = m[4] === 'AV' ? 'AVE' : m[4]
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_post_directional_text: road ? null : m[5] || null,
    unit_identifier: m[6] || unit || null,
    route_number: road ? road[5] : null,
    city_name: upper(city),
    postal_code: clean(postal),
    plus_four_postal_code: null,
    state_code: state,
    country_code: 'US',
  }
}

const service = 'https://parcelview.srcpa.gov/'
function parcel(data, id) {
  const p = data.parcelInformation
  if (
    typeof id !== 'string' ||
    !/^\d{2}-\d[NS]-\d\d-[A-Z0-9]{4}-[A-Z0-9]{5}-[A-Z0-9]{4}$/.test(id) ||
    data.empty !== false ||
    data.parcelStatus !== false ||
    data.parentWebsite !== 'https://srcpa.gov' ||
    p?.number !== id ||
    p.sectionTownshipRange !== id.slice(0, 8)
  )
    throw Error('Missing or conflicting Santa Rosa parcel')
  const m = upper(p.situs).match(/^([^,]+), ([^,]+), (325\d\d)(?:-(\d{4}))?$/)
  if (!m) throw Error('Missing unambiguous situs')
  const site = {
    ...address(m[1], '', m[2], m[3]),
    county_name: 'Santa Rosa',
    plus_four_postal_code: m[4] || null,
  }
  const legal = upper(p.legalDescription)
  const condo =
    data.condoInfo ||
    /\(0004\d\d\)/.test(p.propertyUsage) ||
    /CONDOMINIUM|\bCONDO\b/.test(upper(p.propertyUsage))
  const unit = legal.match(/^(?:CONDO(?:MINIUM)? )?UNIT (?:NO\.? )?#?([A-Z0-9-]+)\b/)?.[1]
  if (
    condo &&
    [...legal.matchAll(/\bUNIT (?:NO\.? )?#?([A-Z0-9-]+)\b/g)].some(
      (m) => m[1] !== site.unit_identifier,
    )
  )
    throw Error('Condominium unit conflict')
  if ((condo && !site.unit_identifier) || (unit && unit !== site.unit_identifier))
    throw Error('Missing or contradictory unit')
  return site
}
async function acquireParcel({ input, tools, params }) {
  if (
    !input ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !/^\d{2}-\d[NS]-\d\d-[A-Z0-9]{4}-[A-Z0-9]{5}-[A-Z0-9]{4}$/.test(input.parcel_id) ||
    Object.keys(params || {}).length
  )
    throw Error('Only a Santa Rosa parcel_id is accepted')
  const reply = await tools.http.request({
    url: service,
    method: 'GET',
    multiValueQueryString: { parcel: [input.parcel_id], _data: ['routes/_index'] },
  })
  if (reply.status !== 200) throw Error('Appraiser HTTP ' + reply.status)
  parcel(reply.json(), input.parcel_id)
  await tools.capture.save('parcel', reply)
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
