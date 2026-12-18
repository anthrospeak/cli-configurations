const endpoint = 'https://ags.auroragov.org/aurora/rest/services/OpenData/MapServer/44/query';
const numberPattern = /^\d{2}-\d{7}-\d{3}-\d{2}$/;
const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const validDate = (d) =>
  typeof d === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(d) &&
  Number.isFinite(Date.parse(d)) &&
  day(Date.parse(d)) === d;
function usable(feature) {
  // Aurora spans several counties. Only include permit points within this
  // interior Arapahoe County rectangle, leaving border areas unsupported.
  const { x, y } = feature.geometry ?? {};
  const p = feature.attributes;
  const line = p?.Address?.trim().toUpperCase();
  return (
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    x >= -104.84 &&
    x <= -104.5 &&
    y >= 39.57 &&
    y <= 39.735 &&
    p?.FolderGroupDesc === 'Building' &&
    Number.isSafeInteger(p.FolderRSN) &&
    p.FolderRSN > 0 &&
    typeof p.Permit_ === 'string' &&
    numberPattern.test(p.Permit_) &&
    Number.isSafeInteger(p.IssueDate) &&
    p.IssueDate > 0 &&
    line &&
    /^[1-9]\d*[A-Z]? [A-Z0-9 .'-]+(?:\s+#[ ]*[A-Z0-9-]+)?$/.test(line) &&
    !/\b(?:UNKNOWN|UNASSIGNED|NONE|NULL|VACANT|TBD|UNAVAILABLE|UNDETERMINED|PENDING|NA|NOT ASSIGNED|NO (?:SITUS|ADDRESS)|PO BOX)\b/.test(
      line,
    )
  );
}
function selection(number, folder, issued) {
  const next = day(Date.parse(issued) + 86400000);
  return (
    "Permit_ = '" +
    number +
    "' AND FolderRSN = " +
    folder +
    " AND IssueDate >= DATE '" +
    issued +
    "' AND IssueDate < DATE '" +
    next +
    "'"
  );
}

async function query(tools, where, fields) {
  const response = await tools.http.request({
    url: endpoint,
    method: 'GET',
    multiValueQueryString: {
      where: [where],
      outFields: [fields],
      returnGeometry: ['true'],
      outSR: ['4326'],
      f: ['json'],
    },
  });
  if (response.status !== 200) throw Error('Aurora permit HTTP ' + response.status);
  const data = response.json();
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    (data.features.length && data.spatialReference?.wkid !== 4326)
  )
    throw Error('Incomplete Aurora permit response');
  return { response, features: data.features };
}
export async function list({ from, to, tools, params = {} }) {
  if (Object.keys(params).length || !validDate(from) || !validDate(to) || from > to)
    throw Error('Expected only an inclusive issue date range');
  const rows = [];
  const seen = new Set();
  // The layer uses UTC dates and has a 2,000-feature response limit.
  for (let ms = Date.parse(from); ms <= Date.parse(to); ms += 86400000) {
    const issued = day(ms);
    const where =
      "IssueDate >= DATE '" + issued + "' AND IssueDate < DATE '" + day(ms + 86400000) + "'";
    const { features } = await query(
      tools,
      where,
      'Permit_,FolderRSN,IssueDate,FolderGroupDesc,Address',
    );
    for (const feature of features) {
      if (!usable(feature)) continue;
      const p = feature.attributes;
      if (day(p.IssueDate) !== issued || seen.has(p.Permit_))
        throw Error('Conflicting permit or issue date');
      seen.add(p.Permit_);
      rows.push({
        request_identifier: p.Permit_,
        folder_rsn: String(p.FolderRSN),
        issue_date: issued,
      });
    }
  }
  return rows;
}
export async function fetch({ input, tools, params = {} }) {
  const { request_identifier: number, folder_rsn: folder, issue_date: issued } = input;
  if (
    Object.keys(params).length ||
    Object.keys(input).sort().join(',') !== 'folder_rsn,issue_date,request_identifier' ||
    typeof number !== 'string' ||
    !numberPattern.test(number) ||
    typeof folder !== 'string' ||
    !/^[1-9]\d{0,9}$/.test(folder) ||
    !validDate(issued)
  )
    throw Error('Expected an unchanged Aurora permit list row');
  const { features, response } = await query(tools, selection(number, folder, issued), '*');
  const p = features[0]?.attributes;
  if (
    features.length !== 1 ||
    !usable(features[0]) ||
    p.Permit_ !== number ||
    String(p.FolderRSN) !== folder ||
    day(p.IssueDate) !== issued
  )
    throw Error('Missing or conflicting Aurora permit');
  await tools.capture.save('permit', response);
}
