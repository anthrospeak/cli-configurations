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
async function query(tools, filter) {
  const response = await tools.http.request({
    url: endpoint,
    method: 'GET',
    multiValueQueryString: {
      where: [filter],
      outFields: ['*'],
      returnGeometry: ['false'],
      f: ['json'],
    },
  });
  check(response.status === 200, 'Jefferson permits HTTP ' + response.status);
  return { response, permits: rows(response.json()) };
}
export async function list({ from, to, tools, params = {} }) {
  check(
    !Object.keys(params).length && valid(from) && valid(to) && from <= to,
    'Expected only an inclusive issue date range',
  );
  const found = [],
    seen = new Set(),
    folders = new Set();
  for (let ms = Date.parse(from); ms <= Date.parse(to); ms += 86400000) {
    const date = day(ms);
    const { permits } = await query(tools, where(date));
    for (const p of permits) {
      const row = identify(p);
      check(
        row.issue_date === date &&
          !seen.has(row.request_identifier) &&
          !folders.has(row.folder_rsn),
        'Duplicate or out-of-range permit',
      );
      seen.add(row.request_identifier);
      folders.add(row.folder_rsn);
      situs(p.PROPERTYNAME);
      found.push(row);
    }
  }
  return found;
}
export async function fetch({ input, tools, params = {} }) {
  check(
    !Object.keys(params).length &&
      input &&
      Object.keys(input).sort().join(',') === 'folder_rsn,issue_date,request_identifier' &&
      typeof input.folder_rsn === 'string' &&
      /^[1-9]\d{0,9}$/.test(input.folder_rsn) &&
      typeof input.request_identifier === 'string' &&
      /^\d{2}-\d{6}BP$/.test(input.request_identifier) &&
      valid(input.issue_date),
    'Expected an unchanged Jefferson permit list row',
  );
  const { response, permits } = await query(tools, selection(input));
  check(
    permits.length === 1 && selection(identify(permits[0])) === selection(input),
    'Missing or conflicting permit',
  );
  situs(permits[0].PROPERTYNAME);
  await tools.capture.save('permit', response);
}
