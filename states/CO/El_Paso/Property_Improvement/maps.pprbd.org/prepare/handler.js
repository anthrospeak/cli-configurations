async function permits(where, tools) {
  const query = {
    method: 'GET',
    url: 'https://maps.pprbd.org/server/rest/services/Permits_Full_B_WM/MapServer/0/query',
    multiValueQueryString: {
      where: [where],
      returnGeometry: ['false'],
      f: ['json'],
      outFields: [
        'OBJECTID,parcel,EPC_BOCC_DistrictNum,AddressLow,AddressHigh,StreetDir,StreetName,StreetType,StreetCity,StreetState,StreetZip,AddressSuite,PermitNum,PermitDate,PermitStatus,PermitDept,ProjectCode,ProjectDesc,IsResidential',
      ],
    },
  };
  let response = await tools.http.request(query);
  // ArcGIS may also return server errors inside a successful HTTP response.
  if (response.status >= 500 || (response.status === 200 && response.json().error?.code >= 500)) {
    response = await tools.http.request(query);
  }
  if (response.status !== 200) throw Error('PPRBD HTTP ' + response.status);
  const data = response.json();
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete permits response ' + (data.error?.message ?? 'or transfer limit'));
  return { rows: data.features.map(f => f.attributes), response };
}

// ArcGIS returns epoch milliseconds. Use Denver's local calendar date at issuance.
function issueDate(ms) {
  if (!Number.isFinite(ms)) throw Error('Missing permit date');
  const year = new Date(ms).getUTCFullYear();
  const sunday = (month, day, hour) => {
    const start = Date.UTC(year, month, day, hour);
    return start + ((7 - new Date(start).getUTCDay()) % 7) * 86400000;
  };
  const start = year >= 2007 ? sunday(2, 8, 9) : sunday(3, year >= 1987 ? 1 : 24, 9);
  const end = year >= 2007 ? sunday(10, 1, 8) : sunday(9, 25, 8);
  const offset = ms >= start && ms < end ? 6 : 7;
  return new Date(ms - offset * 3600000).toISOString().slice(0, 10);
}

function eligible(p) {
  return p.PermitDept === 'B' && p.EPC_BOCC_DistrictNum > 0 && p.StreetState === 'CO' &&
    typeof p.PermitNum === 'string' && /^[A-Z0-9]+$/.test(p.PermitNum);
}

export async function list({ tools, from, to, params = {} }) {
  if (Object.keys(params).length || from > to ||
      ![from, to].every(s => /^\d{4}-\d\d-\d\d$/.test(s) && new Date(s).toISOString().startsWith(s)))
    throw Error('Expected only valid permit dates');
  const next = new Date(Date.parse(to + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
  // The ArcGIS layer uses Mountain time for date literals.
  const { rows } = await permits("PermitDate >= DATE '" + from + "' AND PermitDate < DATE '" + next + "'", tools);
  const seen = new Set();
  const out = [];
  for (const row of rows) {
    if (!eligible(row)) continue;
    const day = issueDate(row.PermitDate);
    if (day < from || day > to) throw Error('Permit outside requested range');
    if (seen.has(row.PermitNum)) throw Error('Ambiguous permit number');
    seen.add(row.PermitNum);
    out.push({ request_identifier: row.PermitNum, issue_date: day });
  }
  return out;
}

export async function fetch({ input, tools, params = {} }) {
  const number = input.request_identifier;
  if (Object.keys(params).length || Object.keys(input).sort().join() !== 'issue_date,request_identifier' || typeof number !== 'string' || !/^[A-Z0-9]+$/.test(number))
    throw Error('Expected an unchanged PPRBD list row');
  const selected = await permits("PermitNum='" + number + "'", tools);
  const [permit] = selected.rows;
  if (selected.rows.length !== 1 || !eligible(permit) || permit.PermitNum !== number)
    throw Error('Missing or ambiguous building permit');
  if (issueDate(permit.PermitDate) !== input.issue_date) throw Error('Permit issue date mismatch');
  await tools.capture.save('permit', selected.response);
}
