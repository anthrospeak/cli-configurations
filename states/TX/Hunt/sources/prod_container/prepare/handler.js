const cad = 'https://prod-container.trueprodigyapi.com'
const text = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (value) => text(value).toUpperCase()

const direction = /^(?:[NS][EW]?|[EW])$/
const placeholder =
  /^(?:NOT ON FILE|ADDRESS PENDING|NO PHYSICAL ADDRESS|NOT AVAILABLE|UNLOCATED|MULTIPLE|TBC|T\.B\.D\.)$|\b(?:TEST|PLACEHOLDER|NOT KNOWN|NOT LISTED|NO SITE|ADDRESS PENDING|UNDEFINED|RESTRICTED|UNKNOWN|UNK|UNASSIGNED|UNAVAILABLE|UNNAMED|UNDETERMINED|UNDEVELOPED|UNDISCLOSED|UNADDRESSED|INVALID|NONE|NULL|TBD|TBA|VACANT|PENDING|REDACTED|CONFIDENTIAL|NO (?:NAME|SITUS|STREET|ADDRESS|LOCATION|NUMBER)|ADDRESS NOT FOUND|NOT PROVIDED|VARIOUS|UNLISTED|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE))\b|^X+(?: |$)|^N\s*\/?\s*A$/
const suffixes = {
  STREET: 'St',
  ROAD: 'Rd',
  LANE: 'Ln',
  DRIVE: 'Dr',
  AVENUE: 'Ave',
  BOULEVARD: 'Blvd',
  TERRACE: 'Ter',
  TRAIL: 'Trl',
  PARKWAY: 'Pkwy',
  COURT: 'Ct',
  CIRCLE: 'Cir',
  PLACE: 'Pl',
  COVE: 'Cv',
  CROSSING: 'Xing',
  HIGHWAY: 'Hwy',
  FREEWAY: 'Fwy',
}
function streetParts(number, pre, raw) {
  const unit = / (?:# *|(?:APT|UNIT|STE|SUITE|HOUSE) +#? *)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(raw)
  const words = (unit ? raw.slice(0, unit.index) : raw).split(' ')
  if (!pre && direction.test(words[0])) pre = words.shift()
  const post = direction.test(words.at(-1)) ? words.pop() : null
  const last = words.at(-1)
  let suffix = null
  if (words.length > 1) {
    suffix =
      suffixes[last] ||
      (/^(?:RD|DR|LN|AVE|ST|BLVD|CT|TER|HWY|FWY|TRL|CIR|CV|PKWY|WAY|PL|LOOP|XING|RUN|TRCE|BND|WALK|PATH|PASS|SQ|VW|PT|GLN|CRK)$/.test(
        last,
      )
        ? last[0] + last.slice(1).toLowerCase()
        : null)
    if (suffix) words.pop()
  }
  const street = words.join(' ')
  if (
    /^(?:ST|STREET|ROAD|RD|DR|BLVD|LN|AVE|CT|HWY|PKWY|WAY|LOOP|PL|TRAIL|CIR|TER)$/.test(street) ||
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    (pre && !direction.test(pre)) ||
    !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(street) ||
    !/[A-Z]/.test(street) ||
    /^(?:[0-9]+|N[ .-]?A|T\.?B\.?D\.?)$/.test(street) ||
    /\b(?:[NS][EW]?|[EW]|UNIT|APT|APARTMENT|SUITE|STE|BLDG|BUILDING|LOT|P\.?O\.? BOX)\b/.test(street) ||
    /^(?:GENERAL DELIVERY|P\.? ?O\.? ?BOX|PRIVATE ROAD UNKNOWN)\b/.test(street) ||
    (!/^(?:CO|COUNTY) RD \d+[A-Z]?$/.test(street) &&
      /\b(?:ST|AVE|RD|DR|BLVD|LN|CT|PL|PKWY) \d+[A-Z]?$/.test(street)) ||
    placeholder.test(street) ||
    (unit && (placeholder.test(unit[1]) || /^0+$/.test(unit[1])))
  )
    throw Error('Missing, placeholder or ambiguous address')
  return {
    street_number: number,
    street_pre_directional_text: pre || null,
    street_name: street,
    street_suffix_type: suffix,
    street_post_directional_text: post,
    unit_identifier: unit?.[1] || null,
    route_number: /^(?:FM|CR|SH|HWY|COUNTY ROAD|STATE HIGHWAY) (\d+[A-Z]?)$/.exec(street)?.[1] || null,
  }
}

// Situs suffixes include suites. A subdivision phase in the legal description is not a suite.
function situs(a) {
  const city = upper(a.situs_city)
  const zip = /^(\d{5})(?:-?(\d{4}))?$/.exec(text(a.situs_zip))
  const street = upper(a.situs_street)
  const tail = upper(a.situs_street_sufix)
  const parts =
    /^(?:(ST|RD|DR|LN|CT|CV|AVE|BLVD|TRL|WAY|HWY|LOOP|PL|PKWY|CIR|TER|[NS][EW]?|[EW])(?: |$))?(?:(?:# *|(?:UNIT|STE|APT|SUITE) +#?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(
      tail,
    )
  if (
    !street || !city || !zip || !/^75\d{3}$/.test(zip[1]) ||
    !parts ||
    /^(?:P\.? ?O\.? ?BOX|N[ .\/-]?A|NO ADDRESS|TBD)\b/.test(street) ||
    (parts[1] &&
      !direction.test(parts[1]) &&
      / (?:ST|RD|DR|LN|CT|CV|AVE|BLVD|TRL|WAY|HWY|LOOP|PL|PKWY|CIR|TER)$/.test(street)) ||
    upper(a.situs_state) !== 'TX' ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    placeholder.test(city) ||
    (text(a.situs_zip) && (!zip || /^(00000|99999)$/.test(zip[1])))
  )
    throw Error('Missing or ambiguous Hunt CAD situs')
  const raw = street + (parts[1] ? ' ' + parts[1] : '') + (parts[2] ? ' #' + parts[2] : '')
  const address = streetParts(upper(a.situs_num), upper(a.situs_street_prefx), raw)
  const legal = [a.legal_desc, a.legal_desc2].map(upper).join(' ')
  const suites = [...legal.matchAll(/\b(?:STE|SUITE|APT|APARTMENT)\s+#?([A-Z0-9-]+)/g)]
  if (suites.some((m) => m[1] !== address.unit_identifier)) throw Error('Missing or conflicting suite')
  if (/\bCONDO(?:S|MINIUMS?)?\b/.test(legal) || address.unit_identifier || /\bUNIT +#?[A-Z0-9]/.test(legal)) {
    const units = [...legal.matchAll(/\bUNIT\s+#?([A-Z0-9-]+)/g)]
    if (!address.unit_identifier || units.some((m) => m[1] !== address.unit_identifier))
      throw Error('Missing or conflicting condo unit')
  }
  return {
    ...address,
    country_code: 'US',
    state_code: 'TX',
    county_name: 'Hunt',
    city_name: city || null,
    postal_code: zip?.[1] || null,
    plus_four_postal_code: zip?.[2] || null,
  }
}

function situsOf(x) {
  const street = [x.streetNum, x.streetPrefix, x.streetName, x.streetSuffix]
    .map(upper)
    .filter(Boolean)
    .join(' ')
  const line = [street, upper(x.streetSecondary)].filter(Boolean).join(' ')
  const formatted = [line, x.city, x.state, x.zip].map(upper).filter(Boolean).join(', ')
  if (
    upper(x.streetPrimary) !== street ||
    upper(x.fullSitus) !== formatted ||
    (x.country && !['US', 'USA', 'UNITED STATES'].includes(upper(x.country))) ||
    x.international ||
    (x.streetSecondary &&
      !/^(?:#|(?:APT|UNIT|STE|SUITE) +#?) *[A-Z0-9-]+$/.test(upper(x.streetSecondary)))
  )
    throw Error('Missing or conflicting property situs')
  const result = situs({
    situs_num: x.streetNum,
    situs_street_prefx: x.streetPrefix,
    situs_street: x.streetName,
    situs_street_sufix: [x.streetSuffix, x.streetSecondary].map(upper).filter(Boolean).join(' '),
    situs_city: x.city,
    situs_state: x.state,
    situs_zip: x.zip,
    legal_desc: x.legalDescription,
    legal_desc2: x.additionalLegal,
  })
  if ([x.mhSpaceNum, x.condoUnit].some((v) => upper(v) && upper(v) !== result.unit_identifier))
    throw Error('Conflicting property unit')
  return result
}


function verifyRoll(roll, id) {
  const year = Math.max(...roll.map(x => Number(x.pYear)))
  if (!Number.isInteger(year) || year < 1900 || year > new Date().getUTCFullYear() + 1)
    throw Error('Invalid roll year')
  const owners = roll.filter(x => Number(x.pYear) === year)
  const current = owners[0]
  const situs = situsOf(current)
  for (const row of roll) {
    if (String(row.pid) !== id || !/^\d{4}$/.test(row.pYear) || row.primarySitus !== 1 ||
        row.active !== 'Yes' || row.propType !== 'R' || row.inactive !== 0 ||
        (row.refID2 && row.refID2 !== 'R' + id) || (row.taxOfficeRef && row.taxOfficeRef !== id) ||
        (!row.refID2 && !row.taxOfficeRef) || !upper(row.geoID) || row.geoID !== current.geoID ||
        (row.simpleGeo && row.simpleGeo !== row.geoID.replace(/-/g, '')) ||
        ['lot', 'block', 'tract', 'asCode'].some(k => upper(row[k]) !== upper(current[k])))
      throw Error('Inconsistent Hunt real property')
    // An older plat may have the same street without any assigned number.
    // Only the newest roll can supply the property address.
    if (Number(row.pYear) < year && row.streetNum == null) {
      const street = [row.streetPrefix, row.streetName, row.streetSuffix].map(upper).filter(Boolean).join(' ')
      if (!street || upper(row.streetPrimary) !== street ||
          upper(row.fullSitus) !== [street, row.city, row.state, row.zip].map(upper).join(', ') ||
          street !== [current.streetPrefix, current.streetName, current.streetSuffix].map(upper).filter(Boolean).join(' ') ||
          ['city','state','zip'].some(k => upper(row[k]) !== upper(current[k])) ||
          row.streetSecondary || row.condoUnit || row.mhSpaceNum || situs.unit_identifier ||
          upper(row.legalDescription) !== upper(current.legalDescription)) throw Error('Conflicting older plat')
    } else if (JSON.stringify(situsOf(row)) !== JSON.stringify(situs)) throw Error('Conflicting roll address')
  }
  if (owners.some(row => ['legalDescription','additionalLegal','latitude','longitude','zoning','useCd','legalAcreage']
      .some(k => upper(row[k]) !== upper(current[k])))) throw Error('Conflicting current parcel details')
  if (!(Number(current.latitude) > 32.78 && Number(current.latitude) < 33.46 &&
      Number(current.longitude) > -96.35 && Number(current.longitude) < -95.75))
    throw Error('Missing or implausible Hunt parcel point')
  return { owners, current, situs }
}

async function acquireParcel({ input, tools, params }) {
  if (
    Object.keys(params || {}).length ||
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !/^[1-9]\d*$/.test(input.parcel_id)
  )
    throw Error('Expected only a string parcel_id')
  const id = input.parcel_id
  // The public portal initializes its anonymous session from the appraisal district name.
  // Keep it in memory for this fetch only. No session response or auth header is captured.
  const session = await tools.http.request({
    method: 'POST',
    url: cad + '/trueprodigy/cadpublic/auth/token',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ office: 'Hunt' }),
  })
  if (session.status !== 201) throw Error('Hunt CAD portal HTTP ' + session.status)
  const authorization = session.json().user?.token
  if (!authorization) throw Error('Missing Hunt CAD public session')
  const result = await tools.http.request({
    method: 'POST',
    url: cad + '/public/property/search',
    headers: { authorization, 'content-type': 'application/json' },
    body: JSON.stringify({ pid: { operator: '=', value: id } }),
  })
  if (result.status !== 200) throw Error('Hunt CAD search HTTP ' + result.status)
  const { results: rows, totalProperty } = result.json()
  if (
    !Array.isArray(rows) ||
    !rows.length ||
    totalProperty?.propertyCount !== rows.length ||
    rows.some(
      (x) =>
        String(x.pid) !== id || x.webSuppression !== 0 || x.confidential !== 0 || x.confidentialName,
    )
  )
    throw Error('Unavailable or inconsistent appraisal roll')
  verifyRoll(rows, id)
  await tools.capture.save('roll', result)

  const deeds = await tools.http.request({
    url: cad + '/public/property/' + id + '/deeds',
    headers: { authorization },
  })
  if (deeds.status === 204 && rows.every(x => !x.deedDt)) return
  if (deeds.status !== 200 || !Array.isArray(deeds.json().results))
    throw Error('Hunt CAD deed history unavailable')
  const history = deeds.json().results
  if (history.some((x) => x.pid != null && String(x.pid) !== id)) throw Error('Conflicting deed PID')
  await tools.capture.save('deeds', deeds)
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
