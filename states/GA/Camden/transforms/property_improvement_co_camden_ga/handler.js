// Camden County Planning & Development, Issued Permits with Valuation.
// The report accepts a start date and prints the corresponding month.
const url =
  'https://co-camden-ga.smartgovcommunity.com/Public/Report/RunReport';
const query = (month) => ({
  Id: ['35c628a8-78d0-41cf-9f2c-a07d01284878'],
  'START DATE': [month.slice(5) + '/01/' + month.slice(0, 4)],
});
const validDate = (day) =>
  typeof day === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(day) &&
  Number.isFinite(Date.parse(day)) &&
  new Date(day).toISOString().slice(0, 10) === day;
const clean = (s) => s.trim().replace(/\s+/g, ' ');
const permitPattern = /^(?:BP|MH|SP|EL|DEM)\d{4}-\d+$/;
const classes = {
  'BLD-RES-NEW': ['BP', 'ResidentialConstruction', 'New'],
  'BLD-RES-OTHER': ['BP', 'ResidentialConstruction'],
  'BLD-COM-NEW': ['BP', 'CommercialConstruction', 'New'],
  'BLD-COM-OTHER': ['BP', 'CommercialConstruction'],
  'MOBILE HOME': ['MH', 'MobileHomeRV'],
  ELECTRIC: ['EL', 'Electrical'],
  DEMOLITION: ['DEM', 'Demolition', 'Remove'],
  POOL: ['SP', 'PoolSpaInstallation'],
};

// Parse only the uncompressed text layout of this public report. Applicant
// contact information is in a different column and never supplies the site.
function extract(bytes, month) {
  let pdf = '';
  for (let i = 0; i < bytes.length; i += 4096)
    pdf += String.fromCharCode(...bytes.subarray(i, i + 4096));
  if (!pdf.startsWith('%PDF-1.3') || !pdf.trimEnd().endsWith('%%EOF'))
    throw Error('Missing or truncated permit report');
  const rows = [],
    seen = new Set();
  const label =
    'January February March April May June July August September October November December'.split(
      ' ',
    )[Number(month.slice(5)) - 1] +
    ' ' +
    month.slice(0, 4);
  let headers = [],
    row,
    page = 1,
    total = 0;
  for (const line of pdf.split(/\r?\n/)) {
    if (!line.startsWith('BT ')) continue;
    const m =
      /^BT \/F([34]) \d+ Tf 0 0 0 rg [\d.]+ TL ([\d.]+) ([\d.]+) Td \((.*)\) Tj T\* ET$/.exec(
        line,
      );
    if (!m) throw Error('Unsupported report text encoding');
    const x = Number(m[2]),
      y = Number(m[3]);
    const text = m[4].replace(/\\([\\()])/g, '$1');
    if (m[1] === '3') {
      if (text.startsWith('Report run on: ')) continue;
      headers.push(clean(text));
      const footer = /^Page (\d+) of (\d+)$/.exec(text);
      if (!footer) continue;
      if (
        Number(footer[1]) !== page ||
        (total && total !== Number(footer[2])) ||
        ![
          'Issued Permits with Valuation',
          label,
          'Issued',
          'Date',
          'Application Number',
          'Application Type/',
          'Site Address',
          'Parcel',
          'Primary Contractor',
          'Valuation',
        ].every((h) => headers.filter((t) => t === h).length === 1)
      )
        throw invalidSourceRecord;
      total = Number(footer[2]);
      page++;
      row = null;
      headers = [];
      continue;
    }
    if (x < 62) {
      const date = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(text);
      const issued = date && date[3] + '-' + date[1] + '-' + date[2];
      if (
        !validDate(issued) ||
        !issued.startsWith(month + '-') ||
        (row && y >= row.y) ||
        (rows.length && issued < rows.at(-1).issued)
      )
        throw invalidSourceRecord;
      row = {
        issued,
        y,
        page,
        number: '',
        type: '',
        address: '',
        pin: '',
        contractor: '',
        project: '',
      };
      rows.push(row);
    } else {
      if (!row || y > row.y) throw invalidSourceRecord;
      if (x < 156) {
        if (
          row.number ||
          y !== row.y ||
          seen.has(text) ||
          !/^[A-Z]+\d{4}-\d+$/.test(text)
        )
          throw invalidSourceRecord;
        row.number = text;
        seen.add(text);
      } else if (x < 296) {
        if (y === row.y) row.type += text;
        else {
          if (Math.abs(row.y - y - 9) > 0.1) row.wrapped = true;
          row.address += text;
        }
      } else if (x < 370) {
        if (row.pin || y !== row.y) row.ambiguous = true;
        row.pin += text;
      } else if (x < 522) {
        if (clean(text) === 'Project Name:') row.projectStart = true;
        else if (row.projectStart) row.project += text;
      } else if (x >= 556 && x < 687) row.contractor += text;
    }
  }
  if (
    !total ||
    page !== total + 1 ||
    headers.length ||
    row ||
    total !== (pdf.match(/\/Type\s*\/Page\b/g) || []).length ||
    rows.some((r) => !r.number || !r.type)
  )
    throw invalidSourceRecord;
  return rows;
}

function site(value) {
  const line = clean(value).toUpperCase();
  const match =
    /^([1-9]\d{0,4}) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9 '-]*?) (RD|ROAD|ST|STREET|LN|LANE|CT|COURT|CIR|CIRCLE|DR|DRIVE|WAY|WYND|TRL|TRAIL|AVE|BLVD|PKWY|PL|LOOP|TER|HWY|HIGHWAY)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:UNIT |APT |STE |SUITE |#)([A-Z0-9]+))?$/.exec(
      line,
    );
  const route =
    /^([1-9]\d{0,4}) ((?:(?:GA|US) )?(?:HWY|HIGHWAY|SPUR) (\d+[A-Z]?))(?: (N|S|E|W|NORTH|SOUTH|EAST|WEST))?$/.exec(
      line,
    );
  const invalid =
    /\b(?:UNASSIGNED|UNKNOWN|UNK|MISSING|UNAVAILABLE|UNNAMED|TBD|TBA|NULL|NONE|ADDRESS|UNADDRESSED|NOT AVAILABLE|NOT ASSIGNED|NO STREET|NO SITE|VACANT|UNDEFINED|REDACTED|TEMPORARY|PARCEL|LOT|VARIOUS|MULTIPLE|PENDING|TEST|UNLISTED|NA|N A|PO BOX|P O BOX|AND|OR|BLDG|APT|UNIT|SUITE|STE|X+)\b/;
  if (
    (!match && !route) ||
    /^99999 /.test(line) ||
    (match &&
      (!/[A-Z]/.test(match[3]) ||
        invalid.test(match[3]) ||
        /\b(?:RD|ST|DR|CIR|LN|AVE|CT|WAY) \d/.test(match[3]) ||
        (match[6] && (invalid.test(match[6]) || /^0+$/.test(match[6])))))
  )
    throw Error('Incomplete or ambiguous site');
  const suffix =
    match &&
    ({
      HIGHWAY: 'HWY',
      ROAD: 'RD',
      STREET: 'ST',
      LANE: 'LN',
      COURT: 'CT',
      CIRCLE: 'CIR',
      DRIVE: 'DR',
      TRAIL: 'TRL',
    }[match[4]] ||
      match[4]);
  return {
    street_number: (match || route)[1],
    street_name: match
      ? match[3] + (suffix === 'WYND' ? ' WYND' : '')
      : route[2],
    street_pre_directional_text: match?.[2] || null,
    street_post_directional_text: match?.[5] || route?.[4]?.[0] || null,
    street_suffix_type:
      suffix && suffix !== 'WYND'
        ? suffix[0] + suffix.slice(1).toLowerCase()
        : null,
    unit_identifier: match?.[6] || null,
    route_number: route?.[3] || null,
    city_name: null,
    county_name: 'Camden',
    state_code: 'GA',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
  };
}
function mapped(row) {
  const spec = classes[row.type];
  if (
    !Object.hasOwn(classes, row.type) ||
    !permitPattern.test(row.number) ||
    !row.number.startsWith(spec[0])
  )
    throw invalidSourceRecord;
  if (
    row.ambiguous ||
    row.wrapped ||
    !/^(?![0 ]+$)\d{3}[A-Za-z]?(?:\d{2})? +\d{3}[A-Za-z]?\d{0,3}$/.test(row.pin)
  )
    throw invalidSourceRecord;
  const action = spec[2] || (/\bREPAIR\b/i.test(row.project) ? 'Repair' : null);
  const contractor = clean(row.contractor);
  const company =
    /^[A-Za-z0-9 .,'&()-]+$/.test(contractor) &&
    /\b(?:LLC|INC|LLP|LTD|CORP|COMPANY|CONSTRUCTION|ELECTRIC|PLUMBING|BUILDERS|ENTERPRISES|POOLS|SERVICES)\b/i.test(
      contractor,
    )
      ? contractor
      : null;
  return {
    address: site(row.address),
    company,
    page: row.page,
    pin: row.pin,
    permit: {
      permit_number: row.number,
      permit_issue_date: row.issued,
      improvement_type: spec[1],
      improvement_status: 'Permitted',
      improvement_action: action,
      contractor_type: null,
      completion_date: null,
    },
  };
}
function select(rows, number, issued) {
  const row = rows.find((r) => r.number === number);
  if (!row || row.issued !== issued)
    throw invalidSourceRecord;
  return mapped(row);
}

async function mapPreparedRecord({
  input,
  readCaptureBytes,
  writeJson,
  writeRelationship,
}) {
  const [capture, ...extra] = input.captures.captures;
  const day = /^issued-(\d{4}-\d\d-\d\d)$/.exec(capture?.name)?.[1];
  const number = input.captures.request_identifier;
  const q = capture?.request?.multiValueQueryString;
  const expected = validDate(day) && query(day.slice(0, 7));
  if (
    extra.length ||
    !validDate(day) ||
    typeof number !== 'string' ||
    !permitPattern.test(number) ||
    capture.request?.method !== 'GET' ||
    capture.request.url !== url ||
    capture.request.body != null ||
    !q ||
    Object.keys(q).length !== 2 ||
    Object.keys(expected).some(
      (k) =>
        !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== expected[k][0],
    )
  )
    throw invalidSourceRecord;
  const records = extract(readCaptureBytes(capture.name), day.slice(0, 7));
  const { permit, address, company, page, pin } = select(records, number, day);
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to });
  const source = 'source_http_request';
  await writeJson(source, capture.request);
  if (!input.capture_documents?.[capture.name])
    throw invalidSourceRecord;
  await link(
    'source_http_request_has_source_document',
    source,
    input.capture_documents[capture.name],
  );
  async function emit(name, data) {
    await writeJson(name, data);
    await link(name + '_has_source_http_request', name, source);
  }
  const improvement = 'property_improvement';
  await emit(improvement, permit);
  await emit('normalized_address', address);
  await link(
    'property_improvement_has_address',
    improvement,
    'normalized_address',
  );
  await emit('parcel', { parcel_identifier: pin });
  await link('parcel_has_property_improvement', 'parcel', improvement);
  if (company) {
    await emit('company', { name: company, sunbiz_document_number: null });
    await link('property_improvement_has_contractor', improvement, 'company');
  }
  await emit('file', {
    name: 'Camden County permit report ' + day.slice(0, 7) + ', page ' + page,
    original_url:
      url +
      '?Id=' +
      q.Id[0] +
      '&START%20DATE=' +
      encodeURIComponent(q['START DATE'][0]),
    file_format: 'pdf',
    document_type: 'BuildingPermit',
  });
  await link('property_improvement_has_file', improvement, 'file');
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
