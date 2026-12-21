const text = v => String(v ?? '').trim().replace(/\s+/g, ' ')
const clean = v => text(v).toUpperCase()
const isGeo = v => /^[A-Z0-9]{5}-\d{2}-[A-Z0-9]{3}-[A-Z0-9]{4}-\d{2}$/.test(v)
const validId = v => typeof v === 'string' && (isGeo(v) || /^[1-9]\d{0,9}$/.test(v))

function situs(line, city, zip, legal) {
  const m = /^([1-9]\d*[A-Z]?) (?:([NS][EW]?|[EW]) )?([A-Z0-9][A-Z0-9 .'-]*?)(?: (?:#\s*|(?:APT|UNIT|STE|SUITE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(clean(line))
  if (!m) throw Error('Expected a numbered property street')
  const [, number, pre, raw, unit] = m
  const suffix = / (ST|RD|DR|LN|AVE|BLVD|PL|TRL|CT|CV|WAY|CIR|TER|PKWY|LOOP|HWY|EXPY)$/.exec(raw)
  const name = suffix ? raw.slice(0, suffix.index) : raw
  const route = /^(?:FM|CR|SH|(?:BUS )?HWY|STATE HIGHWAY|COUNTY ROAD) (\d+[A-Z]?)$/.exec(name)
  const postal = /^(7[5-9]\d{3})(?:-?(\d{4}))?$/.exec(zip)
  const invalid = /\b(?:NULL|NA|N A|UNKNOWN|UNK|UNNAMED|UNASSIGNED|TBD|INVALID|UNAVAILABLE|NONE|PENDING|UNDETERMINED|UNADDRESSED|CONFIDENTIAL|REDACTED|PLACEHOLDER|VACANT|TEST|NO (?:ADDRESS|SITUS|NAME|STREET)|NOT (?:ASSIGNED|APPLICABLE|AVAILABLE))\b|^X+$/
  if ([name, city, unit || ''].some(x => invalid.test(x)) || /^0+$/.test(unit) ||
      !/[A-Z]/.test(name) || (!route && /\b(?:[NS][EW]?|[EW]|APT|UNIT|STE|SUITE|BLDG|BUILDING|LOT|PMB|P\.?O\.? BOX|ST|RD|DR|LN|AVE|CT|BLVD)\b/.test(name)) ||
      (city && !/^[A-Z][A-Z '-]+$/.test(city)) || (zip && !postal))
    throw Error('Invalid or ambiguous situs')
  if ((/\bCONDO(?:S|MINIUMS?)?\b/.test(legal) && !unit) ||
      [...legal.matchAll(/\b(?:APT|UNIT|SUITE) #?([A-Z0-9-]+)/g)].some(x => x[1] !== unit))
    throw Error('Unresolved property unit')
  return {
    country_code: 'US', county_name: 'Hidalgo', state_code: 'TX', city_name: city || null,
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
        (isGeo(id) ? x.geoID !== id : String(x.pid) !== id) || !clean(x.geoID) || x.geoID !== results[0].geoID ||
        (x.simpleGeo && x.simpleGeo !== x.geoID.replace(/-/g, '')) ||
        (x.taxOfficeRef && x.taxOfficeRef !== x.geoID) ||
        x.webSuppression !== 0 || x.confidential !== 0 || x.confidentialName ||
        x.propType !== 'R' || x.active !== 'Yes' || x.inactive !== 0 || !x.pAccountID || !x.ownerID ||
        !/^\d{4}$/.test(x.pYear) || year < 1900 || year > new Date().getUTCFullYear() + 1 ||
        ![0,1].includes(x.valueReady)) throw Error('Conflicting or unavailable Hidalgo roll')
    const street = [x.streetNum, x.streetPrefix, x.streetName, x.streetSuffix].map(clean).filter(Boolean).join(' ')
    const line = [street, clean(x.streetSecondary)].filter(Boolean).join(' ')
    const full = [line, x.city, x.state, x.zip].map(clean).filter(Boolean).join(', ')
    const site = situs(line, clean(x.city), clean(x.zip), clean([x.legalDescription, x.additionalLegal].join(' ')))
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
    if (x.valueReady && (!current || year > Number(current.pYear))) current = x
  }
  if (!current) throw Error('No published roll')
  const owners = years.get(Number(current.pYear))
  if (owners.some(x => !(Number(x.ownerPct) > 0)) ||
      Math.abs(owners.reduce((sum, x) => sum + Number(x.ownerPct), 0) - 100) > 0.0001)
    throw Error('Incomplete current ownership')
  return { current, address, owners, years }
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
    if (!row.deedDt) continue
    const day = /^(\d{4}-\d\d-\d\d)(?: 00:00:00)?$/.exec(row.deedDt)?.[1]
    if (!day || day <= '1900-01-01' || !Number.isFinite(Date.parse(day)) ||
        Date.parse(day) > Date.now() || new Date(day).toISOString().slice(0,10) !== day)
      throw Error('Invalid deed date')
    // An affidavit records heirship, not the date title passed.
    if (row.deedType === 'AOH' && clean(row.deedDescription) === 'AFFIDAVIT OF HEIRSHIP') continue
    // Historical conversions require documentary references and different named parties.
    const documented = /[1-9]/.test(row.instrumentNum) || (/[1-9]/.test(row.volume) && /[1-9]/.test(row.page))
    if (row.deedType === 'CONV') {
      if (!documented || !clean(row.buyer) || !clean(row.seller) || clean(row.buyer) === clean(row.seller)) continue
    } else if (!['WD','GWD','WDV','SWD','QCD','GD','WIL','TD','DEED'].includes(row.deedType)) {
      throw Error('Unrecognized dated instrument')
    }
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
    body: JSON.stringify({ office: 'Hidalgo' }),
  })
  if (session.status !== 201) throw Error('HCAD portal HTTP ' + session.status)
  const authorization = session.json().user?.token
  if (!authorization) throw Error('Missing HCAD public session')
  const result = await tools.http.request({
    method: 'POST',
    url: cad + '/public/property/search',
    headers: { authorization, 'content-type': 'application/json' },
    body: JSON.stringify({ [isGeo(id) ? 'geoID' : 'pid']: { operator: '=', value: id } }),
  })
  if (result.status !== 200) throw Error('HCAD search HTTP ' + result.status)
  const { current } = rollOf(result.json(), id)
  const deeds = await tools.http.request({
    url: cad + '/public/property/' + current.pid + '/deeds',
    headers: { authorization },
  })
  if (deeds.status !== 200) throw Error('HCAD deed history unavailable')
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
