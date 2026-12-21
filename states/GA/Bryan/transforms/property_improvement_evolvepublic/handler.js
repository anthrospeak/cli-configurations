const base = 'https://evolvepublic.infovisionsoftware.com/bryancounty/';
const url = base + 'default.aspx';
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ');
const upper = (s) => clean(s).toUpperCase();
const validDay = (s) =>
  typeof s === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().slice(0, 10) === s;
const next = (d) =>
  new Date(Date.parse(d) + 86400000).toISOString().slice(0, 10);
const us = (d) => d.replace(/^(\d{4})-(\d\d)-(\d\d)$/, '$2/$3/$1');
function action(el, re) {
  const target = /^javascript:__doPostBack\('([^']+)',''\)$/.exec(
    el.attr('href'),
  )?.[1];
  if (!target || !re.test(target) || el.length !== 1)
    throw Error('Ambiguous Evolve action');
  return target;
}
function results($, from, to) {
  const count = /^(\d+) permits? listed\.$/.exec(
    clean($('#LB_SearchItems').text()),
  );
  if (
    !count ||
    $('#TB_SearchText1').attr('value') !== us(from) ||
    $('#TB_SearchText2').attr('value') !== us(next(to)) ||
    $('#DL_SearchType option[selected]').attr('value') !== 'Date Range'
  )
    throw invalidSourceRecord;
  const found = [],
    seen = new Set();
  $('#GV_SearchResults a[id^="GV_SearchResults_LBT_ResultsLine1_"]').each(
    (i, el) => {
      const title = /^(\d{9}) \(([^()]+)\)$/.exec(clean($(el).text()));
      const row = $(el).closest('tr');
      const street = clean(row.find('a[id*="ResultsLine2_"]').text());
      const target = action(
        row.find('a[id*="ResultsDetails_"]'),
        /^GV_SearchResults\$ctl\d+\$LBT_ResultsDetails$/,
      );
      if (!title || seen.has(title[1]))
        throw Error('Duplicate or malformed permit in Evolve');
      seen.add(title[1]);
      found.push({
        key: { from, to, permit_number: title[1], status: title[2], street },
        target,
      });
    },
  );
  if (Number(count[1]) !== found.length)
    throw Error('Incomplete results. Narrow the date range');
  return found;
}
function field($, table, label, optional = false) {
  const cells = $(table + ' tr')
    .filter((_, tr) => clean($(tr).find('td').first().text()) === label)
    .find('td');
  if (optional && cells.length === 0) return '';
  if (cells.length !== 2) throw Error('Missing or duplicate ' + label);
  return clean(cells.eq(1).text());
}
function detail($, key) {
  const site = field($, '#GV_PermitDetails', 'Site Address');
  const location = field($, '#GV_PermitDetails', 'Location Desc', true);
  const parcel = field($, '#GV_PermitGIS', 'Parcel No');
  const id = field($, '#GV_PermitDetails', 'ID');
  if (
    field($, '#GV_PermitDetails', 'Permit Num') !== key.permit_number ||
    !/^\d+$/.test(id) ||
    $('#PN_PermitDetails').attr('permit') !== id ||
    !/^[1-9]\d*[A-Z]? .+/i.test(site) ||
    upper(site) !== upper(key.street) ||
    (location && upper(location) !== upper(site)) ||
    !/^(?=.*[1-9])[A-Z0-9]+(?:[ -][A-Z0-9]+)*$/.test(parcel)
  )
    throw invalidSourceRecord;
  const docs = $('#GV_PermitDocuments tr').filter(
    (_, tr) => clean($(tr).find('td').eq(2).text()) === 'Permit',
  );
  const target = action(
    docs.find('a[id*="PermitDocumentView_"]'),
    /^GV_PermitDocuments\$ctl\d+\$LBT_PermitDocumentView$/,
  );
  const certificates = $('#GV_PermitDocuments tr').filter(
    (_, tr) =>
      clean($(tr).find('td').eq(2).text()) ===
      'Permit Certificate of Occupancy',
  );
  if (
    $('#GV_PermitDocuments tr').find('a[id*="PermitDocumentView_"]').length !==
    1 + certificates.length
  )
    throw invalidSourceRecord;
  const certificate = certificates.length
    ? {
        target: action(
          certificates.find('a[id*="PermitDocumentView_"]'),
          /^GV_PermitDocuments\$ctl\d+\$LBT_PermitDocumentView$/,
        ),
        date: clean(certificates.find('td').eq(1).text()),
      }
    : null;
  return {
    site,
    parcel,
    id,
    target,
    certificate,
    date: clean(docs.find('td').eq(1).text()),
  };
}
function documentUrl(html) {
  const paths = [
    ...html.matchAll(
      /window\.open\("(tempview\/\d+_(?:Report_Permit|PermitDocument_\d+)_\d+(?:pdf)?\.pdf)"/gi,
    ),
  ];
  if (paths.length !== 1) throw Error('Missing or ambiguous public permit PDF');
  return base + paths[0][1];
}
// Bounded DEFLATE decoder for the PDF page streams in the standalone CLI runtime.
function inflate(bytes) {
  if ((bytes[0] & 15) !== 8 || bytes[1] & 32)
    throw Error('Unexpected PDF compression');
  let cursor = 2,
    bits = 0,
    count = 0;
  const output = new Uint8Array(512 * 1024);
  let length = 0;
  function read(width) {
    while (count < width) {
      if (cursor >= bytes.length) throw Error('Short PDF stream');
      bits |= bytes[cursor++] << count;
      count += 8;
    }
    const value = bits & ((1 << width) - 1);
    bits >>>= width;
    count -= width;
    return value;
  }
  // Canonical Huffman codes, in DEFLATE transmission order.
  function decoder(widths) {
    const max = Math.max(...widths);
    const table = new Uint32Array(1 << max);
    let code = 0;
    for (let n = 1; n <= max; n++) {
      code <<= 1;
      for (let symbol = 0; symbol < widths.length; symbol++) {
        if (widths[symbol] !== n) continue;
        let reversed = 0;
        for (let i = 0; i < n; i++)
          reversed = (reversed << 1) | ((code >> i) & 1);
        for (let i = reversed; i < table.length; i += 1 << n)
          table[i] = (symbol << 5) | n;
        code++;
      }
    }
    return () => {
      while (count < max) {
        if (cursor >= bytes.length) throw Error('Truncated code');
        bits |= bytes[cursor++] << count;
        count += 8;
      }
      const entry = table[bits & (table.length - 1)];
      if (!entry) throw Error('Bad Huffman code');
      bits >>>= entry & 31;
      count -= entry & 31;
      return entry >>> 5;
    };
  }
  let final;
  do {
    final = read(1);
    const kind = read(2);
    if (kind === 0) {
      read(count % 8);
      const size = read(16);
      if ((size ^ read(16)) !== 65535 || length + size > output.length)
        throw Error('Bad stored block');
      for (let i = 0; i < size; i++) output[length++] = read(8);
      continue;
    }
    let literal, distance;
    if (kind === 1) {
      literal = decoder(
        Array.from({ length: 288 }, (_, i) =>
          i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8,
        ),
      );
      distance = decoder(Array(32).fill(5));
    } else if (kind === 2) {
      const nl = read(5) + 257,
        nd = read(5) + 1,
        nc = read(4) + 4;
      const order = [
        16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15,
      ];
      const widths = Array(19).fill(0);
      for (let i = 0; i < nc; i++) widths[order[i]] = read(3);
      const next = decoder(widths),
        lengths = [];
      while (lengths.length < nl + nd) {
        const symbol = next();
        if (symbol < 16) lengths.push(symbol);
        else {
          const n =
            symbol === 16
              ? 3 + read(2)
              : symbol === 17
                ? 3 + read(3)
                : 11 + read(7);
          for (let i = 0; i < n; i++)
            lengths.push(symbol === 16 ? lengths.at(-1) : 0);
        }
      }
      literal = decoder(lengths.slice(0, nl));
      distance = decoder(lengths.slice(nl));
    } else throw Error('Bad block type');
    while (true) {
      const key = literal();
      if (key === 256) break;
      if (length >= output.length) throw Error('PDF stream too large');
      if (key < 256) {
        output[length++] = key;
        continue;
      }
      const l = key - 257;
      const shift = (l >> 2) - 1;
      const size =
        l < 8
          ? l + 3
          : l === 28
            ? 258
            : 3 + ((4 + (l & 3)) << shift) + read(shift);
      const d = distance();
      const extra = (d >> 1) - 1;
      const back = d < 4 ? d + 1 : 1 + ((2 + (d & 1)) << extra) + read(extra);
      if (back > length || length + size > output.length || d >= 30 || l > 28)
        throw Error('Invalid PDF back-reference');
      for (let j = 0; j < size; j++) {
        output[length] = output[length - back];
        length++;
      }
    }
  } while (!final);
  return output.subarray(0, length);
}

import * as cheerio from 'cheerio';

function iso(value) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
  const d = m && [m[3], m[1].padStart(2, '0'), m[2].padStart(2, '0')].join('-');
  if (!validDay(d) || d < '1990-01-01') throw Error('Invalid Evolve date');
  return d;
}
function latin(bytes) {
  let output = '';
  for (let i = 0; i < bytes.length; i += 4096)
    output += String.fromCharCode(...bytes.subarray(i, i + 4096));
  return output;
}
// Evolve's native reports use one Flate stream per page and absolutely positioned
// fields. Read the first page by label and coordinates, never the signature block.
function page(bytes) {
  const pdf = latin(bytes);
  const ref = /\/Contents\s*\[\s*(\d+) 0 R\s*\]/.exec(pdf);
  if (!ref || !pdf.startsWith('%PDF-') || !pdf.trimEnd().endsWith('%%EOF'))
    throw Error('Incomplete Evolve PDF');
  const header = new RegExp(
    '\\n' +
      ref[1] +
      ' 0 obj\\s*<<\\s*/Length (\\d+)\\s*/Filter \\[ /FlateDecode \\]\\s*>>\\s*stream\\r?\\n',
  ).exec(pdf);
  if (!header) throw Error('Unsupported PDF stream');
  const start = header.index + header[0].length,
    end = start + Number(header[1]);
  if (!/^\s*endstream/.test(pdf.slice(end, end + 24)))
    throw Error('Truncated Evolve document');
  const content = latin(inflate(bytes.subarray(start, end)));
  let x, y;
  const data = [];
  for (const line of content.split(/\r?\n/)) {
    const point = /^(1 0 0 1 )?(-?[\d.]+) (-?[\d.]+) (Tm|Td)$/.exec(
      line.trim(),
    );
    if (point) {
      x = (point[4] === 'Tm' ? 0 : x) + Number(point[2]);
      y = (point[4] === 'Tm' ? 0 : y) - Number(point[3]);
    } else if (/ Tj$/.test(line)) {
      const text = /^\((.*)\) Tj$/.exec(line);
      if (!text || !Number.isFinite(x + y))
        throw Error('Unsupported permit text encoding');
      const value = clean(text[1].replace(/\\([()\\])/g, '$1'));
      if (value) data.push({ x, y, value });
    } else if (/ (?:TJ|Tm|Td|TD)$/.test(line))
      throw Error('Unsupported permit positioning');
  }
  return data;
}
function only(a, label) {
  if (a.length !== 1) throw Error('Missing or ambiguous ' + label);
  return a[0];
}
function report(bytes, info, key) {
  const items = page(bytes);
  function read(label, offset) {
    const a = only(
      items.filter((t) => t.value === label),
      label,
    );
    return only(
      items.filter(
        (t) => Math.abs(t.y - a.y) < 3 && Math.abs(t.x - a.x - offset) < 4,
      ),
      label + ' value',
    ).value;
  }
  const date = iso(read('Issued Date', 60));
  if (
    read('Permit #', 60) !== key.permit_number ||
    upper(read('Job Address', 72)) !== upper(info.site) ||
    read('Parcel ID', 72) !== info.parcel ||
    date !== iso(info.date) ||
    date < key.from ||
    date > key.to ||
    !items.some((t) => t.value === 'Bryan County')
  )
    throw invalidSourceRecord;
  const category = read('Category', 72);
  const fees = items
    .filter((t) => t.x > 500 && /^\$[\d,]+\.\d{2}$/.test(t.value))
    .sort((a, b) => a.y - b.y)
    .map((t) => Number(t.value.replace(/[$,]/g, '')));
  const fee = fees.pop();
  if (
    !fees.length ||
    !Number.isFinite(fee) ||
    Math.abs(fees.reduce((a, b) => a + b, 0) - fee) > 0.001
  )
    throw Error('Unreconciled permit fees');

  if (!items.some((t) => t.value === upper(category) + ' PERMIT'))
    throw invalidSourceRecord;
  const scope = items.some((t) => t.value === 'Scope of Work')
    ? read('Scope of Work', 78)
    : '';
  const description = items
    .filter(
      (t) =>
        Math.abs(t.x - 99) < 1 &&
        t.y > 172 &&
        t.y < items.find((i) => i.value === 'Permit Details').y,
    )
    .map((t) => t.value)
    .join(' ');
  const work = upper(description);
  if (/\b(?:UNIT|SUITE|APT|STE) #?[A-Z]?\d+\b/.test(work))
    throw invalidSourceRecord;
  const result = { date, category, fee, scope, work };
  if (category === 'Residential New Construction') {
    function numeric(label) {
      const text = read(label, 78);
      if (!/^\d+(,\d{3})*$/.test(text)) throw Error('Unexpected ' + label);
      return Number(text.replace(/,/g, ''));
    }
    const total = numeric('Total Sq Ft'),
      heated = numeric('Heated Sq Ft'),
      stories = numeric('Stories');
    if (!heated || !stories || total !== heated + numeric('Unheated Sq Ft'))
      throw Error('Inconsistent floor areas or stories');
    Object.assign(result, {
      total,
      heated,
      stories,
      subdivision: read('Subdiv/Lot', 62).split('/')[0].trim(),
      water: read('Water Type', 70),
      sewer: read('Sewer Type', 70),
      heating: read('Heating', 74),
    });
  }
  return result;
}
function checkCertificate(bytes, key, info, permit) {
  const items = page(bytes);
  function read(label, x) {
    const a = only(
      items.filter((t) => t.value === label + ':'),
      label,
    );
    return only(
      items.filter((t) => Math.abs(t.y - a.y) < 2 && Math.abs(t.x - x) < 2),
      label + ' value',
    ).value;
  }
  if (
    !items.some((t) => t.value === 'Certificate of Occupancy') ||
    read('Permit Number', 209) !== key.permit_number ||
    upper(read('Site Address', 209)) !== upper(info.site) ||
    read('Tax Map ID', 552) !== info.parcel ||
    iso(read('Permit Issued Date', 552)) !== permit.date ||
    read('Permit Type', 552) !== permit.category ||
    Number(read('Total Sq Ft', 552)) !== permit.total ||
    iso(read('CO Date', 552)) !== iso(info.certificate.date) ||
    iso(info.certificate.date) < permit.date
  )
    throw invalidSourceRecord;
  return read('Contractor', 209);
}
function form(req, fields) {
  if (
    req.method !== 'POST' ||
    req.url !== url ||
    typeof req.body !== 'string' ||
    req.multiValueQueryString
  )
    throw Error('Wrong permit form');
  const values = {};
  for (const pair of req.body.split('&')) {
    const [k, v, ...extra] = pair.split('=');
    if (Object.hasOwn(values, k) || v === undefined || extra.length)
      throw Error('Bad form field');
    values[k] = decodeURIComponent(v);
  }
  const keys = [
    ...fields,
    '__EVENTTARGET',
    '__EVENTARGUMENT',
    '__VIEWSTATE',
    '__VIEWSTATEENCRYPTED',
    '__VIEWSTATEGENERATOR',
    '__EVENTVALIDATION',
  ];
  if (
    keys.length !== Object.keys(values).length ||
    !keys.every((k) => Object.hasOwn(values, k)) ||
    values.__EVENTARGUMENT
  )
    throw Error('Changed form keys');
  return values;
}
function evidence(ctx) {
  const cs = ctx.input.captures.captures;
  const req = (n) =>
    only(
      cs.filter((c) => c.name === n),
      n,
    ).request;
  const bytes = (n) => ctx.readCaptureBytes(n);
  const html = (n) => bytes(n).toString();
  const fields = ['DL_SearchType', 'TB_SearchText1', 'TB_SearchText2'];
  const grid = form(req('grid'), [...fields, 'BT_Search']);
  const pageForm = form(req('detail'), fields);
  const from = iso(grid.TB_SearchText1),
    to = new Date(Date.parse(iso(grid.TB_SearchText2)) - 86400000)
      .toISOString()
      .slice(0, 10);
  if (
    from > to ||
    grid.DL_SearchType !== 'Date Range' ||
    grid.BT_Search !== 'Search' ||
    grid.__EVENTTARGET ||
    fields.some((k) => grid[k] !== pageForm[k])
  )
    throw invalidSourceRecord;
  const index = cheerio.load(html('grid'));
  const { key } = only(
    results(index, from, to).filter((i) => i.target === pageForm.__EVENTTARGET),
    'selected permit',
  );
  const $ = cheerio.load(html('detail'));
  const info = detail($, key);
  const tables = (dom) =>
    ['Details', 'Inspections', 'Contacts', 'Documents', 'GIS'].map((k) =>
      clean(dom('#GV_Permit' + k).text()),
    );
  if (cs.length !== (info.certificate ? 6 : 4))
    throw Error('Unexpected permit evidence');
  function verify(action, doc, target) {
    if (
      form(req(action), []).__EVENTTARGET !== target ||
      req(doc).method !== 'GET' ||
      req(doc).url !== documentUrl(html(action)) ||
      req(doc).body != null ||
      req(doc).multiValueQueryString ||
      JSON.stringify(tables(cheerio.load(html(action)))) !==
        JSON.stringify(tables($)) ||
      JSON.stringify(detail(cheerio.load(html(action)), key)) !==
        JSON.stringify(info)
    )
      throw Error('Unexpected attachment or permit detail');
  }
  verify('viewer', 'pdf', info.target);
  const permit = report(bytes('pdf'), info, key);
  if (info.certificate) {
    verify('attachment', 'certificate', info.certificate.target);
    if (!req('certificate').url.includes('_PermitDocument_' + info.id + '_'))
      throw invalidSourceRecord;
    permit.contractor = checkCertificate(
      bytes('certificate'),
      key,
      info,
      permit,
    );
  }
  return { $, key, info, permit };
}
function address(site) {
  const text = upper(site);
  const parts =
    /^([1-9]\d{0,5}[A-Z]?) ([A-Z0-9][A-Z0-9 '.-]*?) (DR|LN|RD|ST|WAY|CT|CIR|TRL|BLVD|AVE|PL|LOOP|PKWY|PT|CV|RUN|BND|TER|WALK|PATH)(?: (?:UNIT |SUITE |APT |STE |# ?)([A-Z0-9]+))?$/.exec(
      text,
    );
  if (
    !parts ||
    /^9{5}/.test(text) ||
    !/[A-Z]/.test(parts[2]) ||
    /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|UNAVAILABLE|UNLOCATED|UNDETERMINED|NOT PROVIDED|NOT AVAILABLE|NOT APPLICABLE|NO STREET|NOT KNOWN|UNDEFINED|PENDING|NONAME|MISSING|NO NAME|NO ADDRESS|NOT ASSIGNED|PO BOX|P O BOX|VACANT|UNADDRESSED|VARIOUS|MULTIPLE|NONE|NULL|UNK|NA|N A|TBD|TBA|TEST|REDACTED|X+)\b/.test(
      text.replaceAll('.', ''),
    ) ||
    /\b(?:LOT|UNIT|APT|BLDG|BUILDING|STE|SUITE|TRLR|PARCEL)\b/.test(parts[2]) ||
    /^(?:0+|UNIT|APT|SUITE|STE)$/.test(parts[4] || '')
  )
    throw invalidSourceRecord;
  const pre = /^(N|S|E|W|NE|NW|SE|SW) (.+)$/.exec(parts[2]);
  return {
    street_number: parts[1],
    street_name: pre?.[2] || parts[2],
    street_pre_directional_text: pre?.[1] || null,
    street_post_directional_text: null,
    street_suffix_type: parts[3][0] + parts[3].slice(1).toLowerCase(),
    unit_identifier: parts[4] || null,
    city_name: null,
    state_code: 'GA',
    county_name: 'Bryan',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
    route_number: null,
  };
}
function rows($, table, header) {
  const list = [];
  $('#GV_Permit' + table + ' tr').each((i, tr) => {
    const row = $(tr)
      .find(i ? 'td' : 'th')
      .toArray()
      .map((td) => clean($(td).text()));
    if (row.length !== 3 || (!i && row.join('/') !== header))
      throw invalidSourceRecord;
    if (i) list.push(row);
  });
  return list;
}
const structureFields = [
  'architectural_style_type',
  'attachment_type',
  'exterior_wall_material_primary',
  'exterior_wall_material_secondary',
  'exterior_wall_condition',
  'exterior_wall_insulation_type',
  'flooring_material_primary',
  'flooring_material_secondary',
  'subfloor_material',
  'flooring_condition',
  'interior_wall_structure_material',
  'interior_wall_surface_material_primary',
  'interior_wall_surface_material_secondary',
  'interior_wall_finish_primary',
  'interior_wall_finish_secondary',
  'interior_wall_condition',
  'roof_covering_material',
  'roof_underlayment_type',
  'roof_structure_material',
  'roof_design_type',
  'roof_condition',
  'roof_age_years',
  'gutters_material',
  'gutters_condition',
  'roof_material_type',
  'foundation_type',
  'foundation_material',
  'foundation_waterproofing',
  'foundation_condition',
  'ceiling_structure_material',
  'ceiling_surface_material',
  'ceiling_insulation_type',
  'ceiling_height_average',
  'ceiling_condition',
  'exterior_door_material',
  'interior_door_material',
  'window_frame_material',
  'window_glazing_type',
  'window_operation_type',
  'window_screen_material',
  'primary_framing_material',
  'secondary_framing_material',
  'structural_damage_indicators',
];
const utilityFields = [
  'cooling_system_type',
  'heating_system_type',
  'public_utility_type',
  'sewer_type',
  'water_source_type',
  'plumbing_system_type',
  'plumbing_system_type_other_description',
  'electrical_panel_capacity',
  'electrical_wiring_type',
  'hvac_condensing_unit_present',
  'electrical_wiring_type_other_description',
  'solar_panel_type',
  'solar_panel_type_other_description',
  'smart_home_features',
  'smart_home_features_other_description',
  'hvac_unit_condition',
  'hvac_unit_issues',
];
const empty = (fields) => Object.fromEntries(fields.map((k) => [k, null]));
async function mapPreparedRecord(ctx) {
  const { $, key, info, permit } = evidence(ctx);
  const { writeJson, writeRelationship, input } = ctx;
  const site = address(info.site);
  const link = (type, from, to) =>
    writeRelationship({
      type,
      name: 'relationship_' + from + '_' + to,
      from,
      to,
    });
  for (const c of input.captures.captures) {
    const doc = input.capture_documents?.[c.name];
    if (!doc) throw Error('Missing embedded ' + c.name);
    const req = 'source_http_request_' + c.name;
    await writeJson(req, c.request);
    await link('source_http_request_has_source_document', req, doc);
  }
  async function entity(type, value, sources, suffix = '') {
    const name = type + suffix;
    await writeJson(name, value);
    for (const source of sources)
      await link(
        type + '_has_source_http_request',
        name,
        'source_http_request_' + source,
      );
    return name;
  }
  const categories = {
    'Residential Electrical': 'Electrical',
    'Residential Solar': 'Solar',
    'Residential New Construction': 'ResidentialConstruction',
  };
  const status = { Completed: 'Completed', Issued: 'Permitted', Expired: null };
  if (
    !Object.hasOwn(categories, permit.category) ||
    !Object.hasOwn(status, key.status)
  )
    throw invalidSourceRecord;
  const type = categories[permit.category];
  const record = {
    permit_number: key.permit_number,
    permit_issue_date: permit.date,
    improvement_type: type,
    improvement_status: status[key.status],
    fee: permit.fee,
    completion_date: null,
    contractor_type: null,
  };
  if (
    type === 'ResidentialConstruction' ||
    (type === 'Solar' && /^INSTALLATION OF SOLAR/.test(permit.work))
  )
    record.improvement_action = 'New';
  else if (/\breplacement\b/i.test(permit.scope))
    record.improvement_action = 'Replacement';
  else if (/\bREMOVE\b.+\bAND ADD\b/.test(permit.work))
    record.improvement_action = 'Alteration';
  const inspections = rows($, 'Inspections', 'Name/Status/Date');
  const contacts = rows($, 'Contacts', 'Type/Name/Organization');
  const related = [
    'detail',
    'pdf',
    ...(info.certificate ? ['certificate'] : []),
  ];
  const improvement = 'property_improvement';
  const contractors = new Map();
  for (const [role, person, org] of contacts) {
    if (role === 'General Contractor')
      record.contractor_type = 'GeneralContractor';
    else if (!['Electrical', 'Mechanical', 'Plumbing'].includes(role)) continue;
    if (
      !org ||
      upper(person) === upper(org) ||
      !/\b(?:LLC|INC|ELECTRIC|MECHANICAL|PLUMBING|PARTNERS|CONSTRUCTION|CORP)\b/i.test(
        org,
      )
    )
      continue;
    contractors.set(upper(org), { name: org, role });
  }
  if (
    permit.contractor &&
    contractors.get(upper(permit.contractor))?.role !== 'General Contractor'
  )
    throw invalidSourceRecord;
  const children = [];
  let seq = 0;
  for (const { name, role } of contractors.values()) {
    const company = await entity(
      'company',
      { name, sunbiz_document_number: null },
      role === 'General Contractor' && permit.contractor
        ? ['detail', 'certificate']
        : ['detail'],
      '_' + ++seq,
    );
    children.push(['property_improvement_has_contractor', company]);
  }
  const statuses = {
    Approved: 'Passed',
    'Not Approved': 'Failed',
    Scheduled: 'Scheduled',
    Cancelled: 'Cancelled',
    Pending: 'Pending',
  };
  const final = [];
  for (const [i, [label, outcome, time]] of inspections.entries()) {
    if (!label || !Object.hasOwn(statuses, outcome))
      throw Error('Unreviewed inspection');
    const inspection = {
      permit_number: key.permit_number,
      inspection_status: statuses[outcome],
    };
    if (['Approved', 'Not Approved'].includes(outcome)) {
      inspection.completed_date = iso(time);
      if (
        outcome === 'Approved' &&
        label ===
          (type === 'ResidentialConstruction'
            ? 'Building Final'
            : 'Electrical Res Final')
      )
        final.push(inspection.completed_date);
    } else if (outcome === 'Scheduled') inspection.scheduled_date = iso(time);
    children.push([
      'property_improvement_has_inspection',
      await entity('inspection', inspection, ['detail'], '_' + (i + 1)),
    ]);
  }
  if (final.length) {
    record.final_inspection_date = final.sort().at(-1);
    if (
      record.final_inspection_date < permit.date ||
      (info.certificate &&
        record.final_inspection_date > iso(info.certificate.date))
    )
      throw invalidSourceRecord;
  }
  await entity(
    improvement,
    record,
    input.captures.captures.map((c) => c.name),
  );
  for (const [relationship, child] of children)
    await link(relationship, improvement, child);
  await link(
    'property_improvement_has_address',
    improvement,
    await entity('normalized_address', site, ['grid', ...related]),
  );
  await link(
    'parcel_has_property_improvement',
    await entity('parcel', { parcel_identifier: info.parcel }, related),
    improvement,
  );
  const property = {
    parcel_identifier: info.parcel,
    property_legal_description_text: null,
    property_type: 'LandParcel',
    property_usage_type: 'Residential',
  };
  if (type === 'ResidentialConstruction') {
    Object.assign(property, {
      property_type: 'Building',
      area_under_air: String(permit.heated),
      total_area: String(permit.total),
    });
    if (permit.subdivision) property.subdivision = permit.subdivision;
    if (info.certificate) property.build_status = 'Improved';
    await link(
      'property_improvement_has_structure',
      improvement,
      await entity(
        'structure',
        { ...empty(structureFields), number_of_stories: permit.stories },
        ['pdf'],
      ),
    );
    const utility = empty(utilityFields);
    if (permit.water === 'County Water') utility.water_source_type = 'Public';
    if (permit.sewer === 'County Sewer') utility.sewer_type = 'Public';
    if (permit.heating === 'Electric') {
      utility.heating_system_type = 'Electric';
      utility.heating_fuel_type = 'Electric';
    }
    if (Object.values(utility).some(Boolean))
      await link(
        'property_improvement_has_utility',
        improvement,
        await entity('utility', utility, ['pdf']),
      );
  }
  await link(
    'property_has_property_improvement',
    await entity('property', property, related),
    improvement,
  );
  for (const name of info.certificate ? ['pdf', 'certificate'] : ['pdf']) {
    const title = name === 'pdf' ? 'Permit' : 'Certificate of Occupancy';
    const file = await entity(
      'file',
      {
        name: 'Bryan County GA ' + title + ' ' + key.permit_number,
        original_url: input.captures.captures.find((c) => c.name === name)
          .request.url,
        file_format: 'pdf',
      },
      [name],
      '_' + name,
    );
    await link('property_improvement_has_file', improvement, file);
  }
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
