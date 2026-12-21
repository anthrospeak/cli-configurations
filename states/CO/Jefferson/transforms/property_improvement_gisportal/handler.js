// This is a selected set of Amanda building permits on the county dashboard.
// The ArcGIS layer supplies calendar dates as epoch milliseconds.
const endpoint =
  'https://gisportal.jeffco.us/server2/rest/services/PZ_Dashboard_Permits_V7/MapServer/8/query';
const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const valid = (d) =>
  typeof d === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(d) &&
  Number.isFinite(Date.parse(d)) &&
  day(Date.parse(d)) === d;
function check(ok, why) {
  if (!ok) throw Error(why);
}
function where(date) {
  const next = day(Date.parse(date) + 86400000);
  return (
    "FOLDTYPELONG = 'Building Permit' AND ISSUEDATE >= DATE '" +
    date +
    "' AND ISSUEDATE < DATE '" +
    next +
    "'"
  );
}
function selection(row) {
  return (
    where(row.issue_date) +
    ' AND FOLDERRSN = ' +
    row.folder_rsn +
    " AND CASENUMBER = '" +
    row.request_identifier +
    "'"
  );
}
function rows(data) {
  check(
    !data.error && !data.exceededTransferLimit && Array.isArray(data.features),
    'Failed or truncated Jefferson permit search',
  );
  return data.features.map(({ attributes: p }) => {
    check(
      p?.FOLDTYPELONG === 'Building Permit' &&
        p.FOLDERTYPE === 'BP' &&
        typeof p.CASENUMBER === 'string' &&
        /^\d{2}-\d{6}BP$/.test(p.CASENUMBER) &&
        p.CASENUMBER === p.FOLDERYEAR + '-' + p.FOLDERSEQUENCE + p.FOLDERTYPE &&
        Number.isSafeInteger(p.FOLDERRSN) &&
        p.FOLDERRSN > 0 &&
        Number.isSafeInteger(p.ISSUEDATE) &&
        p.ISSUEDATE > 0,
      'Invalid permit identity',
    );
    for (const k of ['INDATE', 'FINALDATE']) {
      check(
        p[k] == null ||
          (Number.isSafeInteger(p[k]) &&
            p[k] > 0 &&
            (k === 'INDATE' ? day(p[k]) <= day(p.ISSUEDATE) : day(p[k]) >= day(p.ISSUEDATE))),
        'Conflicting permit dates',
      );
    }
    return p;
  });
}
function identify(p) {
  return {
    request_identifier: p.CASENUMBER,
    folder_rsn: String(p.FOLDERRSN),
    issue_date: day(p.ISSUEDATE),
  };
}
function situs(line) {
  check(typeof line === 'string', 'Missing permit situs');
  const text = line.trim().replace(/\s+/g, ' ').toUpperCase();
  const match =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 .'-]+?) (ST|AVE|BLVD|CIR|CT|DR|HWY|LN|LOOP|PKWY|PL|RD|TER|TRL|WAY)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9-]+))?$/.exec(
      text,
    );
  check(
    match &&
      /[A-Z]/.test(match[3]) &&
      !/\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|NULL|NONE|NOT ASSIGNED|NO ADDRESS|NO SITUS|UNDETERMINED|TBD|NA|VACANT|PENDING|PO BOX|BLDG|UNIT|APT|STE|SUITE|ST|AVE|BLVD|CIR|CT|DR|LN|PKWY|PL|RD|TER|TRL|WAY)\b/.test(
        match[3],
      ) &&
      !/^(UNKNOWN|NONE|TBD|NA|NULL|-)$/.test(match[6]),
    'Missing or ambiguous permit situs',
  );
  return {
    country_code: 'US',
    state_code: 'CO',
    county_name: 'Jefferson',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: match[1],
    street_pre_directional_text: match[2] || null,
    street_name: match[3],
    street_suffix_type: match[4][0] + match[4].slice(1).toLowerCase(),
    street_post_directional_text: match[5] || null,
    unit_identifier: match[6] || null,
    route_number: null,
  };
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures;
  check(captures.length === 1 && captures[0].name === 'permit', 'Expected one permit capture');
  const request = captures[0].request;
  const permits = rows(JSON.parse(await readCapture('permit')));
  check(permits.length === 1, 'Expected one Jefferson building permit');
  const p = permits[0],
    row = identify(p);
  const query = request.multiValueQueryString;
  const expected = { where: selection(row), outFields: '*', returnGeometry: 'false', f: 'json' };
  check(
    request.method === 'GET' &&
      request.url === endpoint &&
      Object.keys(query).length === 4 &&
      Object.entries(expected).every(
        ([k, v]) => Array.isArray(query[k]) && query[k].length === 1 && query[k][0] === v,
      ) &&
      (input.captures.request_identifier == null ||
        input.captures.request_identifier === p.CASENUMBER),
    'Permit capture identity conflict',
  );
  const address = situs(p.PROPERTYNAME);
  const work = p.WORKDESC || '';
  const scope = (p.FOLDERDESC || '').trim();
  const improvement = {
    permit_number: p.CASENUMBER,
    permit_issue_date: row.issue_date,
    application_received_date: p.INDATE == null ? null : day(p.INDATE),
    permit_close_date: p.FINALDATE == null ? null : day(p.FINALDATE),
    improvement_type: /\bResidential\b/i.test(work)
      ? 'ResidentialConstruction'
      : /\bCommercial\b/i.test(work)
        ? 'CommercialConstruction'
        : 'GeneralBuilding',
    improvement_status:
      {
        Active: 'Permitted',
        'Active Finals': 'InProgress',
        Cancelled: 'Cancelled',
        'On Hold': 'OnHold',
        Completed: 'Completed',
      }[p.STATUSDESC] || null,
    contractor_type: null,
    completion_date: null,
  };
  // The broad work category includes conversions and legalizations.
  if (/\b(?:converting|renovating|remodeling|conversion of)\b/i.test(scope))
    improvement.improvement_action = 'Alteration';
  else if (
    /\bnew\b/i.test(scope) &&
    /\b(dwelling|residence|construction|building|house)\b/i.test(scope)
  )
    improvement.improvement_action = 'New';
  await writeJson('source_http_request', request);
  await writeJson('normalized_address', address);
  await writeJson('property_improvement', improvement);
  async function link(type, from, to) {
    await writeRelationship({ type, name: 'rel_' + type, from, to });
  }
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.permit,
  );
  await link(
    'normalized_address_has_source_http_request',
    'normalized_address',
    'source_http_request',
  );
  await link(
    'property_improvement_has_source_http_request',
    'property_improvement',
    'source_http_request',
  );
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address');
}




export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input
  return mapPreparedRecord({ ...context, input })
}
