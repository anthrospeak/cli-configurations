const text = v => String(v ?? '').trim().replace(/\s+/g, ' ')
const clean = v => text(v).toUpperCase()
const validId = v => typeof v === 'string' && /^[1-9]\d{0,9}$/.test(v)

function situs(line, city, zip, legal) {
  const m = /^([1-9]\d*[A-Z]?) (?:([NS][EW]?|[EW]) )?([A-Z0-9][A-Z0-9 .'-]*?)(?: (?:#\s*|(?:APT|UNIT|STE|SUITE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(clean(line))
  if (!m) throw Error('Expected a numbered property street')
  const [, number, pre, raw, unit] = m
  const suffix = / (ST|RD|DR|LN|AVE|BLVD|PL|TRL|CT|CV|WAY|CIR|TER|PKWY|LOOP|HWY|EXPY)$/.exec(raw)
  const name = suffix ? raw.slice(0, suffix.index) : raw
  const route = /^(?:FM|CR|PR|PRIVATE ROAD|SH|(?:BUS )?HWY|STATE HIGHWAY|COUNTY ROAD) (\d+[A-Z]?)$/.exec(name)
  const postal = /^(7[5-9]\d{3})(?:-?(\d{4}))?$/.exec(zip)
  const invalid = /\b(?:NULL|UNLOCATED|NOT PROVIDED|NOT KNOWN|MULTIPLE|VARIOUS|MISSING|N[ .-]?A|T[ .-]?B[ .-]?D|UNKNOWN|UNK|UNNAMED|UNASSIGNED|TBD|INVALID|UNAVAILABLE|NONE|PENDING|UNDETERMINED|UNADDRESSED|CONFIDENTIAL|REDACTED|PLACEHOLDER|VACANT|TEST|NO (?:ADDRESS|SITUS|NAME|STREET)|NOT (?:ASSIGNED|APPLICABLE|AVAILABLE))\b|^X+$/
  if ([name, city, unit || ''].some(x => invalid.test(x)) || /^0+$/.test(unit) ||
      /^9{5,}/.test(number) || !/[A-Z]/.test(name) || (!route && /\b(?:[NS][EW]?|[EW]|APARTMENT|APT|UNIT|STE|SUITE|BLDG|BUILDING|LOT|PMB|P\.?O\.? BOX|ST|RD|DR|LN|AVE|CT|BLVD)\b/.test(name)) ||
      (city && !/^[A-Z][A-Z '-]+$/.test(city)) || (zip && !postal))
    throw Error('Invalid or ambiguous situs')
  if ((/\bCONDO(?:S|MINIUMS?)?\b/.test(legal) && !unit) ||
      [...legal.matchAll(/\b(?:APT|UNIT|SUITE) #?([A-Z0-9-]+)/g)].some(x => x[1] !== unit))
    throw Error('Unresolved property unit')
  return {
    country_code: 'US', county_name: 'Wise', state_code: 'TX', city_name: city || null,
    postal_code: postal?.[1] || null, plus_four_postal_code: postal?.[2] || null,
    street_number: number, street_pre_directional_text: pre || null, street_name: name,
    street_suffix_type: suffix ? suffix[1][0] + suffix[1].slice(1).toLowerCase() : null,
    street_post_directional_text: null, route_number: route?.[1] || null, unit_identifier: unit || null,
  }
}

// Check every year and owner independently. Only property columns may supply the situs.
function rollOf({ results, totalProperty }, id) {
  if (!validId(id) || !Array.isArray(results) || !results.length || results.length !== totalProperty?.propertyCount)
    throw Error('Missing or incomplete appraisal roll')
  const years = new Map()
  let address, current
  for (const x of results) {
    const year = Number(x.pYear)
    if (!Number.isSafeInteger(x.pid) || x.pid <= 0 || x.pid !== results[0].pid ||
        String(x.pid) !== id || !/^[A-Z0-9]{5}\.\w{4}\.\w{2}$/.test(x.geoID) || x.geoID !== results[0].geoID ||
        (x.simpleGeo && x.simpleGeo !== x.geoID) ||
        (x.taxOfficeRef && x.taxOfficeRef !== x.geoID) ||
        clean(x.refID2) !== clean(results[0].refID2) ||
        x.webSuppression !== 0 || x.confidential !== 0 || x.confidentialName ||
        x.propType !== 'R' || x.active !== 'Yes' || x.inactive !== 0 || !x.pAccountID || !x.ownerID ||
        !/^\d{4}$/.test(x.pYear) || year < 1900 || year > new Date().getUTCFullYear() + 1 ||
        ![0,1].includes(x.valueReady)) throw Error('Conflicting or unavailable Wise roll')
    const street = [x.streetNum, x.streetPrefix, x.streetName, x.streetSuffix].map(clean).filter(Boolean).join(' ')
    const line = [street, clean(x.streetSecondary)].filter(Boolean).join(' ')
    const full = [line, x.city, x.state, x.zip].map(clean).filter(Boolean).join(', ')
    // A literal 0 is the district's missing postal code, never a usable ZIP.
    const zip = clean(x.zip) === '0' ? '' : clean(x.zip)
    if (zip && !/^76\d{3}(?:-?\d{4})?$/.test(zip)) throw Error('Inconsistent Wise ZIP')
    const site = situs(line, clean(x.city), zip, clean([x.legalDescription, x.additionalLegal].join(' ')))
    if (x.primarySitus !== 1 || !clean(x.streetName) || street !== clean(x.streetPrimary) || full !== clean(x.fullSitus) ||
        clean(x.streetNum) !== site.street_number || clean(x.streetPrefix) !== clean(site.street_pre_directional_text) ||
        (x.streetSuffix && clean(x.streetSuffix) !== clean(site.street_suffix_type)) ||
        (clean(x.streetSecondary) && !site.unit_identifier) || x.mhSpaceNum ||
        (clean(x.condoUnit) && clean(x.condoUnit) !== site.unit_identifier) ||
        clean(x.state) !== 'TX' || x.international || (x.country && !['US','USA','UNITED STATES'].includes(clean(x.country))) ||
        (address && JSON.stringify(site) !== JSON.stringify(address))) throw Error('Conflicting property address')
    address = site
    const rows = years.get(year) || []
    if (rows.some(r => r.ownerID === x.ownerID || r.pAccountID === x.pAccountID ||
        ['valueReady','legalDescription','additionalLegal','legalAcreage','block','lot','tract','longitude',
          'latitude','zoning','deedDt','landValue','improvementValue','appraisedValue','marketValue']
          .some(k => clean(r[k]) !== clean(x[k])))) throw Error('Conflicting roll rows')
    rows.push(x)
    years.set(year, rows)
    if (x.valueReady) {
      const values = [x.landValue, x.improvementValue, x.marketValue, x.appraisedValue]
      if (!values.every(v => Number.isSafeInteger(v) && v >= 0) ||
          x.landValue + x.improvementValue !== x.marketValue || x.appraisedValue > x.marketValue)
        throw Error('Inconsistent valuation')
    }
    if (!current || year > Number(current.pYear)) current = x
  }
  if (!results.some(x => x.valueReady)) throw Error('No published roll')
  if (!(Number(current.latitude) > 32.98 && Number(current.latitude) < 33.45 &&
        Number(current.longitude) > -97.94 && Number(current.longitude) < -97.38))
    throw Error('Missing or inconsistent Wise coordinates')
  if (results.some(x => clean(x.deedDt) !== clean(current.deedDt))) throw Error('Conflicting last deed')
  const owners = years.get(Number(current.pYear))
  if (owners.some(x => !(Number(x.ownerPct) > 0)) ||
      Math.abs(owners.reduce((sum, x) => sum + Number(x.ownerPct), 0) - 100) > 0.0001)
    throw Error('Incomplete current ownership')
  return { current, address, owners, years }
}

const deedTypes = {
  WD: 'Warranty Deed', SP: 'Special Warranty Deed', QCD: 'Quitclaim Deed', GD: 'Gift Deed',
}

function transfers({ results }, id, current) {
  if (!Array.isArray(results)) throw Error('Missing deed history')
  const days = new Map()
  const seen = new Set()
  for (const row of results) {
    const key = String(row.deedID)
    if (!/^[1-9]\d*$/.test(key) || seen.has(key) || (row.pid != null && String(row.pid) !== id))
      throw Error('Invalid, duplicate or conflicting deed')
    seen.add(key)
    // Wise imported older deed rows as OT. Require a specific reference
    // and distinct transfer parties. Blank index stubs do not prove a transfer.
    const documented = /[1-9]/.test(row.instrumentNum) ||
      (/[1-9]/.test(row.volume || row.book) && /[1-9]/.test(row.page))
    const kind = clean(row.deedDescription)
    if (row.deedType === 'AH' && kind === 'AFFIDAVIT OF HEIRSHIP') continue
    if (row.deedType === 'OT' && kind === 'OT') {
      if (!documented || !clean(row.buyer) || !clean(row.seller) || [row.buyer, row.seller].some(v => /^(?:UNKNOWN|CONFIDENTIAL|REDACTED)$/.test(clean(v))) || clean(row.buyer) === clean(row.seller)) continue
    } else if (!Object.hasOwn(deedTypes, row.deedType) || kind !== clean(deedTypes[row.deedType])) {
      throw Error('Unverified or conflicting deed type')
    }
    const day = /^(\d{4}-\d\d-\d\d)(?: 00:00:00)?$/.exec(row.deedDt)?.[1]
    if (!day || day <= '1901-01-01' || !Number.isFinite(Date.parse(day)) ||
        Date.parse(day) > Date.now() || new Date(day).toISOString().slice(0,10) !== day)
      throw Error('Invalid deed date')
    if (!days.has(day)) days.set(day, [])
    days.get(day).push(row)
  }
  const dates = [...days.keys()].sort().reverse()
  if ((current.deedDt || dates.length) && current.deedDt?.split(' ')[0] !== dates[0])
    throw Error('Deed history conflicts with current roll')
  return { days, dates }
}

const cad = 'https://prod-container.trueprodigyapi.com'
async function acquireParcel({ input, tools, params }) {
  if (
    Object.keys(params || {}).length ||
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 || !Object.hasOwn(input, 'parcel_id') ||
    !validId(input.parcel_id)
  )
    throw Error('Expected only a string parcel_id')
  const id = input.parcel_id
  // The public portal initializes its anonymous session from the appraisal district name.
  // Keep it in memory for this fetch only. No session response or auth header is captured.
  const session = await tools.http.request({
    method: 'POST',
    url: cad + '/trueprodigy/cadpublic/auth/token',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ office: 'Wise' }),
  })
  if (session.status !== 201) throw Error('Wise CAD portal HTTP ' + session.status)
  const authorization = session.json().user?.token
  if (!authorization) throw Error('Missing Wise CAD public session')
  const result = await tools.http.request({
    method: 'POST',
    url: cad + '/public/property/search',
    headers: { authorization, 'content-type': 'application/json' },
    body: JSON.stringify({ pid: { operator: '=', value: id } }),
  })
  if (result.status !== 200) throw Error('Wise CAD search HTTP ' + result.status)
  const { current } = rollOf(result.json(), id)
  const deeds = await tools.http.request({
    url: cad + '/public/property/' + current.pid + '/deeds',
    headers: { authorization },
  })
  if (deeds.status === 204 && !current.deedDt) {
    await tools.capture.save('roll', result)
    return
  }
  if (deeds.status !== 200) throw Error('Wise CAD deed history unavailable')
  transfers(deeds.json(), String(current.pid), current)
  await tools.capture.save('roll', result)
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
