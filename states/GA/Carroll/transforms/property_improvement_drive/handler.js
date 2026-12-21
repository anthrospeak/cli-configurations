// Carrollton's issued building permit archive, linked at carrolltonga.com/licenses-permits/.
// File IDs identify the city's monthly reports. Never accept a caller-selected file.
const base = 'https://drive.usercontent.google.com/download';
const reports = {
  '2026-01': '1CbCWdJLJdhN2Y49E7GRVvcf_OVp8gBzm',
  '2026-03': '106OdhxILIT5hVBHJGk-TisuXTIHpXpKO',
  '2026-04': '1-XpjQ3s0DQGZLlF2sNXSL9T2gLa-iNKC',
  '2026-07': '1Muj2cj6bLFzj14JkK4fDnKukQzgdwm46',
  '2026-08': '1ssH9XX0kYLAAqCRCfmm-ipkHpNIJjkXU',
  '2026-09': '1ItoibnBbaEipF7xBUtqdF1YByex_Z51p',
  '2026-10': '1epjitWwSybO6VvFlRcHyfevbhEusUt4f',
  '2026-11': '1pkwjvg2V5E6--XbzSv9u2KWl4B-1bLmG',
};
function file(month) {
  if (!Object.hasOwn(reports, month))
    throw Error('No supported issue report for ' + month);
  return base + '?id=' + reports[month] + '&export=download';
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

function validDate(day) {
  return (
    typeof day === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(day) &&
    Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0, 10) === day
  );
}

function iso(raw) {
  const [, m, d, y] = /^(\d\d?)\/(\d\d)\/(\d{4})$/.exec(raw) || [];
  const day = y + '-' + m?.padStart(2, '0') + '-' + d;
  if (!validDate(day)) throw Error('Invalid report date');
  return day;
}
function pages(bytes) {
  if (bytes.length > 2000000) throw Error('Unexpected file size');
  let pdf = '';
  for (let i = 0; i < bytes.length; i += 4096)
    pdf += String.fromCharCode(...bytes.subarray(i, i + 4096));
  if (!pdf.startsWith('%PDF-') || !pdf.trimEnd().endsWith('%%EOF'))
    throw Error('Invalid report PDF');
  const streams = new Map();
  const pattern =
    /\b(\d+) 0 obj\s*<<(?:\/Filter\s*\/FlateDecode\s*)?\/Length (\d+)\s*(?:\/Filter\s*\/FlateDecode\s*)?>>\s*stream\r?\n/g;
  let match;
  while ((match = pattern.exec(pdf))) {
    const start = pattern.lastIndex;
    pattern.lastIndex += Number(match[2]);
    if (
      streams.has(match[1]) ||
      !/^\s*endstream/.test(pdf.slice(pattern.lastIndex))
    )
      throw Error('Invalid stream');
    streams.set(match[1], bytes.subarray(start, pattern.lastIndex));
  }
  const refs = [...pdf.matchAll(/\/Contents \[?(\d+) 0 R\]?(?=\/|\s)/g)];
  if (
    !refs.length ||
    refs.length !== (pdf.match(/\/Type\s*\/Page\b/g) || []).length ||
    refs.length > 100
  )
    throw Error('Unexpected PDF pages');
  return refs.map(([_, ref], i) => {
    if (!streams.has(ref)) throw Error('Missing page stream');
    const text = Buffer.from(inflate(streams.get(ref))).toString();
    const lines = [...text.matchAll(/^\((.*)\) Tj\r?$/gm)].map((m) =>
      m[1].replace(/\\([()\\])/g, '$1'),
    );
    if (
      !lines[0]?.includes('PROJECT VALUATION AND FEE REPORT') ||
      Number(/PAGE:\s+(\d+)$/.exec(lines[0])?.[1]) !== i + 1 ||
      lines.length !== (text.match(/ T[jJ]/g) || []).length
    )
      throw Error('Incomplete page ' + (i + 1));
    return lines;
  });
}
function cents(value) {
  if (!/^\d{1,3}(?:,\d{3})*\.\d{2}$/.test(value))
    throw Error('Invalid amount ' + value);
  return Number(value.replace(/[,.]/g, ''));
}
function extract(bytes, month) {
  const sheets = pages(bytes),
    last = new Date(Date.parse(month + '-01') + 32 * 86400000);
  last.setUTCDate(0);
  const end = last.toISOString().slice(0, 10);
  const tail = sheets.at(-1).join('\n');
  const range = /ISSUED RANGE FROM:\s+(\S+) THROUGH\s+(\S+)/.exec(tail);
  if (
    !range ||
    iso(range[1]) !== month + '-01' ||
    iso(range[2]) !== end ||
    !tail.includes('*** END OF REPORT ***') ||
    !tail.includes('INCLUDE SEGMENTS: YES')
  )
    throw Error('Unexpected issue report');
  let total, current;
  const rows = new Map();
  let fees = 0,
    value = 0,
    segments = 0;
  for (const lines of sheets.slice(0, -1)) {
    const dates = /^ISSUED DATES:\s+(\S+) THRU\s+(\S+)$/.exec(lines[3]);
    if (!dates || iso(dates[1]) !== month + '-01' || iso(dates[2]) !== end)
      throw Error('Inconsistent date range');
    if (total) continue;
    if (
      lines[6]?.indexOf('LOCATION') !== 53 ||
      !lines[6].startsWith('PROJECT     ISSUE DATE') ||
      !lines[7].includes('SEG. CONT.')
    )
      throw invalidSourceRecord;
    for (const line of lines.slice(9)) {
      const start = /^(\d{8})\s+(\d\d?\/\d\d\/\d{4})\s/.exec(line);
      if (start) {
        const number = start[1],
          issued = iso(start[2]),
          site = line.slice(53, 82).trim(),
          type = line.slice(122).trim();
        if (
          rows.has(number) ||
          !issued.startsWith(month) ||
          ![
            'BLD RES',
            'BLD COM',
            'PAVE',
            'HVAC',
            'ELEC',
            'DEMO',
            'POOL',
            'PLUMB',
          ].includes(type)
        )
          throw invalidSourceRecord;
        current = {
          number,
          issued,
          site,
          type,
          segments: [],
          fees: 0,
          value: 0,
        };
        rows.set(number, current);
      } else if (line.includes('NUMBER OF PROJECTS:')) {
        total =
          /NUMBER OF PROJECTS:\s+(\d+)\s+VALUATION:\s+(\S+)\s+FEES:\s+(\S+)/.exec(
            line,
          );
        if (
          !total ||
          rows.size !== Number(total[1]) ||
          value !== cents(total[2]) ||
          fees !== cents(total[3])
        )
          throw invalidSourceRecord;
        break;
      } else if (/^ [A-Z0-9]+(?: [A-Z]+)?\s+\d\d?\/\d\d\/\d{4}/.test(line)) {
        const [_, date, amount, charge] =
          /^ .{11}\s*(\S+).*?\s+(\S+)\s+(\S+)$/.exec(line) || [];
        const code = line.slice(1, 12).trim(),
          contractor = line.slice(83, 93).trim();
        if (!current || !date) throw invalidSourceRecord;
        current.segments.push({ code, day: iso(date), contractor });
        fees += cents(charge);
        current.fees += cents(charge);
        value += cents(amount);
        current.value += cents(amount);
        segments++;
      } else if (line.startsWith(' SCOPE - ')) {
        if (current.scope) throw Error('Duplicate scope');
        current.scope = line.slice(9, 42).trim();
      } else if (line.startsWith(' FNBAS - ')) {
        const a = /^ FNBAS - (\S+)\s+HTDSP - (\S+)\s+STORY - (\S+)/.exec(line);
        if (!a || current.story != null || !/^\d+(?:\.\d+)?$/.test(a[3]))
          throw Error('Conflicting areas');
        current.story = Number(a[3]);
      } else if (line.includes('TOTAL VALUE')) {
        const parts = /TOTAL VALUE\s+(\S+) TOTAL FEE\s+(\S+)/.exec(line);
        if (
          !parts ||
          current.total ||
          cents(parts[1]) !== current.value ||
          cents(parts[2]) !== current.fees
        )
          throw Error('Segment sum conflict ' + current.number);
        current.total = true;
      }
    }
  }
  if (
    !total ||
    !segments ||
    !sheets
      .flat()
      .some(
        (line) =>
          line.trim().replace(/\s+/g, ' ') ===
          '*** TOTALS *** ' + segments + ' ' + total[2] + ' ' + total[3],
      )
  )
    throw Error('Missing project or segment recap');
  return rows;
}
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/;
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
const types =
  'Ave Plz Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Holw Hwy Knl Ln Lndg Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  );
const suffix = (s) =>
  ({
    PLAZA: 'Plz',
    COVE: 'Cv',
    ROAD: 'Rd',
    DRIVE: 'Dr',
    LANE: 'Ln',
    STREET: 'St',
    TRAIL: 'Trl',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PARKWAY: 'Pkwy',
    AVENUE: 'Ave',
    HIGHWAY: 'Hwy',
    PLACE: 'Pl',
    BOULEVARD: 'Blvd',
  })[s] || types.find((t) => t.toUpperCase() === s);
function address(number, pre, name, type, post, unit, city, zip, state = 'GA') {
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    (type && !suffix(type)) ||
    (!type && !/^(?:GA |US )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^\d{5}(-\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_suffix_type: suffix(type) || null,
    unit_identifier: unit || null,
    city_name: city || null,
    state_code: state,
    country_code: 'US',
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    route_number:
      /^(?:GA |US )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
  };
}

function selected(rows, number, issued) {
  const r = rows.get(number);
  if (
    !r ||
    r.issued !== issued ||
    !r.scope ||
    !r.segments.length ||
    r.segments.filter((s) => s.code === r.segments[0].code).length !== 1 ||
    r.segments[0].code !== (r.type === 'PLUMB' ? 'PLB' : r.type) ||
    r.segments[0].day !== issued ||
    (r.segments.length > 1 && !r.total)
  )
    throw Error('Missing or conflicting building permit');
  const line = clean(r.site).replaceAll('.', '');
  // Do not treat a bare trailing letter, an apparent lot or a truncated field as a unit.
  const unit = /(?: UNIT | STE | SUITE | APT | # ?)([A-Z0-9-]+)$/.exec(line);
  const words = line.slice(0, unit?.index ?? line.length).split(' '),
    num = words.shift();
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : '';
  const post =
    direction.test(words.at(-1)) && words.length > 2 ? words.pop() : '';
  const type = suffix(words.at(-1)) ? words.pop() : '';
  if (line.length >= 28 || / (?:UNIT|STE|SUITE|APT|#)\s*$/i.test(line))
    throw invalidSourceRecord;
  const site = {
    ...address(num, pre, words.join(' '), type, post, unit?.[1] || '', '', ''),
    county_name: 'Carroll',
  };
  return { r, site };
}
async function mapPreparedRecord({
  input,
  readCaptureBytes,
  writeJson,
  writeRelationship,
}) {
  const [c, ...more] = input.captures.captures;
  const day = /^permit-(\d{4}-\d{2}-\d{2})$/.exec(c?.name)?.[1];
  const number = input.captures.request_identifier;
  const q = c?.request?.multiValueQueryString;
  if (
    more.length ||
    !validDate(day) ||
    typeof number !== 'string' ||
    !/^\d{8}$/.test(number) ||
    c.request.method !== 'GET' ||
    c.request.body != null ||
    c.request.url !== base ||
    !q ||
    Object.keys(q).length !== 2 ||
    JSON.stringify(q.id) !== JSON.stringify([reports[day.slice(0, 7)]]) ||
    JSON.stringify(q.export) !== '["download"]'
  )
    throw invalidSourceRecord;
  const month = day.slice(0, 7),
    href = file(month);
  const { r, site } = selected(
    extract(readCaptureBytes(c.name), month),
    number,
    day,
  );
  const link = (type, from, to) =>
    writeRelationship({ type, name: type + '_' + from + '_' + to, from, to });
  const req = 'source_http_request',
    permit = 'property_improvement';
  await writeJson(req, c.request);
  await link(
    'source_http_request_has_source_document',
    req,
    input.capture_documents[c.name],
  );
  async function emit(type, data) {
    await writeJson(type, data);
    await link(type + '_has_source_http_request', type, req);
  }
  const kind = {
    'BLD RES': 'ResidentialConstruction',
    'BLD COM': 'CommercialConstruction',
    DEMO: 'Demolition',
    POOL: 'PoolSpaInstallation',
    PLUMB: 'Plumbing',
    ELEC: 'Electrical',
    HVAC: 'MechanicalHVAC',
    PAVE: 'SiteDevelopment',
  };
  const special = {
    ADDITION: 'BuildingAddition',
    MOVE: 'StructureMove',
    DEMOLITION: 'Demolition',
    POOL: 'PoolSpaInstallation',
  };
  const action = {
    NEW: 'New',
    REPAIR: 'Repair',
    DEMOLITION: 'Remove',
    ALTERATION: 'Alteration',
    'ALTERATION (RENOVATION)': 'Alteration',
    ADDITION: 'Addition',
    'SERVICE CHANGE': 'Alteration',
  };
  // The project header prints OWNER even where a trade contractor is listed.
  // Only rely on explicit OWNER entries across all segment contractor columns.
  const owner = r.segments.every((s) => s.contractor === 'OWNER');
  await emit(permit, {
    permit_number: number,
    permit_issue_date: day,
    improvement_type: special[r.scope] ?? kind[r.type],
    improvement_action: action[r.scope] ?? null,
    improvement_status: 'Permitted',
    completion_date: null,
    contractor_type: null,
    ...(owner ? { is_owner_builder: true } : {}),
    fee: r.fees / 100,
  });
  await emit('normalized_address', site);
  await link('property_improvement_has_address', permit, 'normalized_address');
  await emit('file', {
    name: 'Carrollton issued permits ' + month,
    original_url: href,
    file_format: 'pdf',
    document_type: 'BuildingPermit',
  });
  await link('property_improvement_has_file', permit, 'file');
  if (r.story > 0 && Number.isFinite(r.story)) {
    await emit('structure', {
      architectural_style_type: null,
      attachment_type: null,
      exterior_wall_material_primary: null,
      exterior_wall_material_secondary: null,
      exterior_wall_condition: null,
      exterior_wall_insulation_type: null,
      flooring_material_primary: null,
      flooring_material_secondary: null,
      subfloor_material: null,
      flooring_condition: null,
      interior_wall_structure_material: null,
      interior_wall_surface_material_primary: null,
      interior_wall_surface_material_secondary: null,
      interior_wall_finish_primary: null,
      interior_wall_finish_secondary: null,
      interior_wall_condition: null,
      roof_covering_material: null,
      roof_underlayment_type: null,
      roof_structure_material: null,
      roof_design_type: null,
      roof_condition: null,
      roof_age_years: null,
      gutters_material: null,
      gutters_condition: null,
      roof_material_type: null,
      foundation_type: null,
      foundation_material: null,
      foundation_waterproofing: null,
      foundation_condition: null,
      ceiling_structure_material: null,
      ceiling_surface_material: null,
      ceiling_insulation_type: null,
      ceiling_height_average: null,
      ceiling_condition: null,
      exterior_door_material: null,
      interior_door_material: null,
      window_frame_material: null,
      window_glazing_type: null,
      window_operation_type: null,
      window_screen_material: null,
      primary_framing_material: null,
      secondary_framing_material: null,
      structural_damage_indicators: null,
      number_of_stories: r.story,
    });
    await link('property_improvement_has_structure', permit, 'structure');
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
