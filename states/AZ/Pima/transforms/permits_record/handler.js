// Parse only the situs printed on this record. No city or ZIP is inferred.
function normalize(raw, separateUnit) {
  const suffixes = {
    RD: 'Rd',
    TE: 'Ter',
    TER: 'Ter',
    PW: 'Pkwy',
    PK: 'Pkwy',
    BV: 'Blvd',
    LOOP: 'Loop',
    SQ: 'Sq',
    CV: 'Cv',
    PT: 'Pt',
    PS: 'Pass',
    PASS: 'Pass',
    ST: 'St',
    AV: 'Ave',
    AVE: 'Ave',
    BL: 'Blvd',
    BLVD: 'Blvd',
    DR: 'Dr',
    WY: 'Way',
    WAY: 'Way',
    LN: 'Ln',
    CT: 'Ct',
    PL: 'Pl',
    CI: 'Cir',
    CIR: 'Cir',
    TR: 'Trl',
    TRL: 'Trl',
    LP: 'Loop',
    PKWY: 'Pkwy',
    HY: 'Hwy',
    HWY: 'Hwy',
  }

  const clean = (s) =>
    String(s ?? '')
      .toUpperCase()
      .replace(/\./g, '')
      .trim()
      .replace(/\s+/g, ' ')
  const line = clean(raw)
  const unitPattern = /(?:,?\s+)(?:UNIT\s+|APT\s+|STE\s+|SUITE\s+|#\s*)([A-Z0-9-]+)$/
  const printed = unitPattern.exec(line)?.[1]
  const unit = clean(separateUnit).replace(/^(?:UNIT |APT |STE |SUITE |#\s*)/, '')
  if ((unit && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit)) || (printed && unit && printed !== unit))
    throw invalidSourceRecord;
  const words = line.replace(unitPattern, '').split(' ')
  const number = words.shift()
  const dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const pre = dir.test(words[0]) ? words.shift() : null
  const post = dir.test(words.at(-1)) ? words.pop() : null
  const suffix =
    words.length > 1 && Object.hasOwn(suffixes, words.at(-1)) ? suffixes[words.pop()] : null
  const street = words.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !/^[A-Z0-9][A-Z0-9 '\-]*$/.test(street) ||
    !/[A-Z]/.test(street) ||
    /\b(?:UNKNOWN|NOT ASSIGNED|NONE|TBD|NA|UNASSIGNED|UNNAMED|VACANT|UNIT|APT|STE|SUITE|PO BOX)\b/.test(
      street,
    ) ||
    words.some((word) => dir.test(word)) ||
    (!suffix && words.length === 1 && Object.hasOwn(suffixes, street)) ||
    words.slice(1).some((word) => Object.hasOwn(suffixes, word))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: street,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: printed || unit || null,
    route_number: null,
    city_name: null,
    county_name: 'Pima',
    state_code: 'AZ',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
  }
}
function features(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    !data.features.length
  )
    throw invalidSourceRecord;
  return data.features
}

function date(value) {
  return Number.isFinite(value) ? new Date(value).toISOString().slice(0, 10) : null
}

function permitType(row) {
  const work = [row.TYPE, row.WORKCLASS].join(' ')
  if (/solar/i.test(work)) return 'Solar'
  if (/fenc/i.test(work)) return 'Fencing'
  if (/\b(?:pool|spa)\b/i.test(work)) return 'PoolSpaInstallation'
  if (/demolition/i.test(work)) return 'Demolition'
  if (/electrical/i.test(work)) return 'Electrical'
  if (/plumbing/i.test(work)) return 'Plumbing'
  if (/mechanical|hvac/i.test(work)) return 'MechanicalHVAC'
  if (/addition/i.test(work)) return 'BuildingAddition'
  return /new dwelling/i.test(work) ? 'ResidentialConstruction' : null
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const data = JSON.parse(await readCapture('permits'))
  const permits = features(data)
  const row = permits[0].attributes
  const number = row.NUMBER?.trim()
  if (
    permits.length !== 1 ||
    !number ||
    input.captures.request_identifier !== number ||
    !Number.isSafeInteger(row.ISSUEDATE) ||
    row.ISSUEDATE <= 0
  )
    throw invalidSourceRecord;
  const recordsCaptured = input.captures?.captures
  const capture = recordsCaptured?.[0]
  const query = capture?.request?.multiValueQueryString?.where
  if (
    recordsCaptured?.length !== 1 ||
    capture.name !== 'permits' ||
    capture.request?.url !==
      'https://gis.tucsonaz.gov/arcgis/rest/services/PublicMaps/PermitsCode/MapServer/85/query' ||
    capture.request.method !== 'GET' ||
    capture.request.multiValueQueryString?.outFields?.length !== 1 ||
    capture.request.multiValueQueryString.outFields[0] !== '*' ||
    !Array.isArray(query) ||
    query.length !== 1 ||
    query[0] !== "NUMBER='" + number + "'"
  )
    throw invalidSourceRecord;
  const address = normalize(row.ADDRESS, row.UNITORSUITE)
  if (
    (row.APPLYDATE != null &&
      (!Number.isSafeInteger(row.APPLYDATE) ||
        row.APPLYDATE <= 0 ||
        row.APPLYDATE > row.ISSUEDATE)) ||
    (row.COMPLETEDATE != null &&
      (!Number.isSafeInteger(row.COMPLETEDATE) || row.COMPLETEDATE < row.ISSUEDATE))
  )
    throw invalidSourceRecord;
  const statuses = {
    issued: 'Permitted',
    complete: 'Completed',
    completed: 'Completed',
    canceled: 'Cancelled',
    cancelled: 'Cancelled',
    'on hold': 'OnHold',
  }
  const work = [row.TYPE, row.WORKCLASS].join(' ')
  const action = /\bnew dwelling\b/i.test(work)
    ? 'New'
    : /\breplacement\b/i.test(work)
      ? 'Replacement'
      : /\brepair\b/i.test(work)
        ? 'Repair'
        : /\balteration\b/i.test(work)
          ? 'Alteration'
          : /\baddition\b/i.test(work)
            ? 'Addition'
            : null
  const improvement = {
    permit_number: number,
    improvement_type: permitType(row),
    improvement_action: action,
    application_received_date: date(row.APPLYDATE),
    permit_issue_date: date(row.ISSUEDATE),
    improvement_status: statuses[row.STATUS?.trim().toLowerCase()] ?? null,
    completion_date: date(row.COMPLETEDATE),
    contractor_type: null,
  }
  await writeJson('normalized_address', address)

  await writeJson('property_improvement', improvement)
  await writeRelationship({
    type: 'property_improvement_has_address',
    name: 'rel_improvement_address',
    from: 'property_improvement',
    to: 'normalized_address',
  })

  async function link(type, from, to) {
    await writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  }
  const requestName = 'source_http_request_' + capture.name
  await writeJson(requestName, capture.request)
  const doc = input.capture_documents?.[capture.name]
  if (doc) await link('source_http_request_has_source_document', requestName, doc)
  const cite = (kind, name = kind) => link(kind + '_has_source_http_request', name, requestName)
  await cite('normalized_address')
  await cite('property_improvement')
  // The project valuation is not the permit fee, and the expiry date is not a close date.
  if (row.PRO_URL === 'https://pro.tucsonaz.gov/activity_search/' + number) {
    await writeJson('file', { name: 'Tucson permit ' + number, original_url: row.PRO_URL })
    await link('property_improvement_has_file', 'property_improvement', 'file')
    await cite('file')
  }
  if (!/^\d{8}[A-Z0-9]$/.test(row.PARCEL)) return
  await writeJson('parcel', { parcel_identifier: row.PARCEL })
  await cite('parcel')
  await writeRelationship({
    type: 'parcel_has_property_improvement',
    name: 'rel_parcel_improvement',
    from: 'parcel',
    to: 'property_improvement',
  })
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input

  // Validate the complete record before any host writes. Host failures propagate.
  const pending = []
  try {
    await mapPreparedRecord({
      ...context, input,
      writeJson: (...args) => { pending.push(['writeJson', args]) },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]) },
    })
  } catch (error) {
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
