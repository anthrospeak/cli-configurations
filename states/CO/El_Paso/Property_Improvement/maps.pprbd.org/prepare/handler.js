function parcelId(input) {
  const id = input.parcel_id ?? input.request_identifier ?? input.parcel?.parcel_identifier;
  if (typeof id !== 'string' || !/^\d{10}$/.test(id))
    throw Error('Expected a ten-digit El Paso schedule number');
  if (
    [input.request_identifier, input.parcel?.parcel_identifier].some(
      (value) => value != null && value !== id,
    )
  ) {
    throw Error('Conflicting parcel identifiers');
  }
  if (input.county && input.county !== 'El Paso') throw Error('Unexpected county');
  return id;
}

function seeds({ params }) {
  const rows = params.rows ?? params.parcel_ids?.map((parcel_id) => ({ parcel_id }));
  if (!Array.isArray(rows) || !rows.length) throw Error('Supply params.rows or params.parcel_ids');
  return rows.map((row) => ({ ...row, request_identifier: parcelId(row) }));
}

async function permits(input, tools) {
  const id = parcelId(input);
  const query = {
    method: 'GET',
    url: 'https://maps.pprbd.org/server/rest/services/Permits_Full_B_WM/MapServer/0/query',
    multiValueQueryString: {
      where: ["parcel='" + id + "'"],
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
  if (
    !data.features.every(
      (f) =>
        f.attributes.parcel === id &&
        f.attributes.PermitDept === 'B' &&
        f.attributes.EPC_BOCC_DistrictNum > 0,
    )
  ) {
    throw Error('Unexpected permit or parcel');
  }
  const rows = data.features
    .map((f) => f.attributes)
    .sort((a, b) => b.PermitDate - a.PermitDate || b.OBJECTID - a.OBJECTID);
  return { rows, response };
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

// Each Property Improvement group has one permit-to-address link.
export async function list({ params, tools, from, to }) {
  const out = [];
  for (const seed of seeds({ params })) {
    const { rows } = await permits(seed, tools);
    for (const row of rows) {
      const day = issueDate(row.PermitDate);
      if (day >= from && day <= to) out.push({ ...seed, permit_number: row.PermitNum });
    }
  }
  return out;
}

export async function fetch({ input, tools }) {
  const { rows, response } = await permits(input, tools);
  const number = input.permit_number ?? rows[0]?.PermitNum;
  if (!/^[A-Z0-9]+$/.test(number) || rows.filter((r) => r.PermitNum === number).length !== 1) {
    throw Error('Missing or ambiguous building permit');
  }
  await tools.capture.save('permit-' + number.toLowerCase(), response);
  await captureSitus(parcelId(input), tools);
}

async function captureSitus(id, tools) {
  const base = 'https://property.spatialest.com/co/elpaso/';
  const home = await tools.http.get(base);
  if (home.status !== 200) throw Error('Assessor homepage HTTP ' + home.status);
  const token = tools.cheerio.load(home.text())('meta[name="csrf-token"]').attr('content');
  if (!token) throw Error('Assessor session unavailable');
  const response = await tools.http.request({
    url: base + 'api/v1/recordcard/' + id,
    method: 'GET',
    headers: {
      Referer: base,
      Accept: 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
      'X-CSRF-TOKEN': token,
    },
  });
  if (response.status !== 200) throw Error('Assessor record HTTP ' + response.status);
  const card = response.json();
  if (card.id !== id || card.parcel?.header?.par !== id || !card.active)
    throw Error('Inactive or mismatched parcel');
  await tools.capture.save('card', response);
}
