// The transform runtime has no node:zlib. RFC 1950/1951 decoder with bounds.
function inflate(bytes) {
  if (
    (bytes[0] & 15) !== 8 ||
    bytes[0] > 120 ||
    bytes[1] & 32 ||
    (bytes[0] * 256 + bytes[1]) % 31
  )
    throw Error("Bad zlib header");
  let pos = 16;
  function bits(n) {
    if (pos + n > (bytes.length - 4) * 8) throw Error("Truncated page");
    const i = pos >> 3,
      offset = pos & 7;
    pos += n;
    return (
      ((bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16)) >>> offset) &
      ((1 << n) - 1)
    );
  }
  function tree(lengths) {
    const codes = [];
    let code = 0;
    for (let len = 1; len <= 15; len++) {
      const table = [];
      lengths.forEach((v, i) => {
        if (v === len) table[code++] = i;
      });
      codes[len] = table;
      code *= 2;
    }
    return () => {
      let n = 0;
      for (let i = 1; i <= 15; i++) {
        n = n * 2 + bits(1);
        if (codes[i][n] !== undefined) return codes[i][n];
      }
      throw Error("Invalid PDF Huffman code");
    };
  }
  const out = [];
  function append(c) {
    if (out.length >= 2000000 || c === undefined)
      throw Error("Invalid or oversized statement page");
    out.push(c);
  }
  let final;
  do {
    final = bits(1);
    const type = bits(2);
    if (type === 3) throw Error("Reserved block type");
    if (!type) {
      pos = (pos + 7) & ~7;
      let n = bits(16);
      if (bits(16) !== 65535 - n) throw Error("Stored block length");
      while (n--) append(bits(8));
      continue;
    }
    let literal, distance;
    if (type === 1) {
      literal = tree(
        Array.from({ length: 288 }, (_, i) =>
          i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8,
        ),
      );
      distance = tree(Array(32).fill(5));
    } else {
      const nl = bits(5) + 257,
        nd = bits(5) + 1,
        nc = bits(4) + 4;
      const sizes = [];
      for (const i of [
        16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15,
      ].slice(0, nc))
        sizes[i] = bits(3);
      const symbol = tree(sizes),
        lengths = [];
      while (lengths.length < nl + nd) {
        const k = symbol();
        if (k < 16) lengths.push(k);
        else {
          const n =
            k === 16 ? 3 + bits(2) : k === 17 ? 3 + bits(3) : 11 + bits(7);
          for (let i = 0; i < n; i++)
            lengths.push(k === 16 ? lengths[lengths.length - 1] : 0);
        }
      }
      literal = tree(lengths.slice(0, nl));
      distance = tree(lengths.slice(nl));
    }
    for (;;) {
      const k = literal();
      if (k === 256) break;
      if (k < 256) {
        append(k);
        continue;
      }
      if (k > 285) throw Error("Invalid length");
      const size =
        [
          3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51,
          59, 67, 83, 99, 115, 131, 163, 195, 227, 258,
        ][k - 257] + bits(k === 285 ? 0 : Math.max(0, ((k - 257) >> 2) - 1));
      const d = distance(),
        extra = (d >> 1) - 1;
      const back = d < 4 ? d + 1 : 1 + ((2 + (d & 1)) << extra) + bits(extra);
      for (let i = 0; i < size; i++) append(out[out.length - back]);
    }
  } while (!final);
  let a = 1,
    b = 0;
  for (const c of out) {
    a = (a + c) % 65521;
    b = (b + a) % 65521;
  }
  if (bytes.slice(-4).reduce((n, c) => n * 256 + c, 0) !== b * 65536 + a)
    throw Error("Page checksum failed");
  return binary(out);
}

function binary(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 4096)
    s += String.fromCharCode(...bytes.slice(i, i + 4096));
  return s;
}

const clean = (s) => s.replace(/\s+/g, " ").trim();
function site(raw) {
  const s = clean(raw).toUpperCase().replace(/\s+,/g, ",");
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|NE|NW|S|SE|SW|E|W) )?([A-Z0-9][A-Z0-9 '.-]*?)(?: (AVE|BLVD|CIR|CT|DR|HWY|LN|LOOP|PL|PKWY|RD|ST|TER|TRL|WAY|PLZ))?(?: (N|NE|NW|S|SE|SW|E|W))?(?:,? (?:# ?|UNIT |STE |SUITE |APT |SPC )([A-Z0-9-]+))?, ([A-Z '-]+), OR (97\d{3})(?:-(\d{4}))?$/.exec(
      s,
    );
  const route =
    m && /^(?:US |OR )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(m[3]);
  if (
    !m ||
    (!m[4] && !route) ||
    !/[A-Z]/.test(m[3]) ||
    !/[A-Z]/.test(m[7]) ||
    /^9{5,}/.test(m[1]) ||
    /^[-0]+$/.test(m[6]) ||
    /\b(?:N|S|W|E|NW|NE|SW|SE|APT|STE|SUITE|UNIT|BLDG|SPC|LOT|BOX)\b/.test(
      m[3],
    ) ||
    /\b(?:X+|ADDRESS|NO SITUS|NO SITE|UNNAMED|UNKNOWN|UNK|NO NAME|NONE|NULL|UNAVAILABLE|UNASSIGNED|NOT ASSIGNED|NOT APPLICABLE|NA|TBD|TBA|PENDING|WITHHELD|REDACTED|CONFIDENTIAL|VACANT|MULTIPLE|VARIOUS|UNDETERMINED|NOT AVAILABLE|UNADDRESSED|MISSING|NONAME|INVALID)\b/.test(
      s.replaceAll(".", ""),
    )
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4] ? m[4][0] + m[4].slice(1).toLowerCase() : null,
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    city_name: m[7],
    postal_code: m[8],
    plus_four_postal_code: m[9] || null,
    route_number: route?.[1] || null,
    state_code: "OR",
    country_code: "US",
    county_name: "Clackamas",
  };
}
// Published weekly PDF archive under https://www.orcity.org/220/2020-Permit-Applications.
// This is a catalog of report locations, never individual permit selectors.
const archive = [
  ["2020-04-06", "2020-04-10", "405/April-6-2020-to-April-10-2020-PDF"],
  ["2020-04-13", "2020-04-17", "406/April-13-2020-to-April-17-2020-PDF"],
  ["2020-04-20", "2020-04-24", "407/April-20-2020-to-April-24-2020-PDF"],
  ["2020-04-27", "2020-05-01", "408/April-27-2020-to-May-1-2020-PDF"],
];
const reportURL = (week) =>
  "https://www.orcity.org/DocumentCenter/View/" + week[2];
const valid = (d) =>
  typeof d === "string" &&
  /^\d{4}-\d\d-\d\d$/.test(d) &&
  Number.isFinite(Date.parse(d)) &&
  new Date(d).toISOString().slice(0, 10) === d;
function iso(s) {
  const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(s);
  const date = m && m[3] + "-" + m[1] + "-" + m[2];
  if (!valid(date)) throw invalidSourceRecord;
  return date;
}
function pages(bytes) {
  const pdf = binary(bytes);
  if (!pdf.startsWith("%PDF-") || !pdf.trimEnd().endsWith("%%EOF"))
    throw Error("Incomplete report");
  const objects = new Map();
  for (const m of pdf.matchAll(/^(\d+) 0 obj\s*\n([\s\S]*?)^endobj/gm)) {
    if (objects.has(m[1])) throw Error("Duplicate PDF object");
    objects.set(m[1], m[2]);
  }
  const result = [];
  for (const page of objects.values()) {
    if (!/\/Type\/Page\b/.test(page)) continue;
    const ref = /\/Contents\[\s*(\d+) 0 R\s*\]/.exec(page)?.[1];
    const content = objects.get(ref) || "";
    const stream = /\/Length (\d+)\/Filter\[\/FlateDecode\]>>stream\r?\n/.exec(
      content,
    );
    if (!stream) throw Error("Unsupported report stream");
    const start = stream.index + stream[0].length;
    const decoded = inflate(
      Uint8Array.from(content.slice(start, start + Number(stream[1])), (c) =>
        c.charCodeAt(0),
      ),
    );
    result.push(decoded);
  }
  return result;
}
const kinds = {
  BELEC: "Electrical",
  BMECH: "MechanicalHVAC",
  BPLUM: "Plumbing",
  BCOMM: "CommercialConstruction",
  BRESI: "ResidentialConstruction",
};
function report(bytes, week) {
  const docs = pages(bytes),
    seen = new Set(),
    rows = [];
  const all = [];
  let total;
  for (const [i, page] of docs.entries()) {
    const head = /PERMITS ISSUED BY TYPE \\[(]([\d/]+) TO ([\d/]+)\\[)]/.exec(
      page,
    );
    if (!head || iso(head[1]) !== week[0] || iso(head[2]) !== week[1])
      throw Error("Wrong weekly report");
    if (!i) {
      if (!page.includes("FOR CITY OF OREGON CITY")) throw Error("Wrong city");
      continue;
    }
    if (
      !page.includes("(Page " + (i + 1) + " of " + docs.length + ")") ||
      !page.includes("(Issue Date)") ||
      !page.includes("(Main Address)")
    )
      throw invalidSourceRecord;
    // City exporter uses unrotated text matrices. Track the positions of all printed cells.
    let x, y;
    const cells = [];
    for (const line of page.split(/\r?\n/)) {
      const a = line.trim().split(/\s+/),
        op = a.pop();
      if (op === "Tm") {
        x = +a[4];
        y = +a[5];
      }
      if (op === "Td") {
        x += +a[0];
        y += +a[1];
      }
      if (op !== "Tj" && op !== "TJ") continue;
      const text = [...line.matchAll(/\(((?:\\.|[^\\()])*)\)/g)]
        .map((m) =>
          m[1].replace(/\\([0-7]{1,3}|.)/g, (_, v) =>
            /^\d/.test(v) ? String.fromCharCode(parseInt(v, 8)) : v,
          ),
        )
        .join("")
        .trim();
      if (text) cells.push({ x: Math.round(x), y: -y, text });
    }
    const t = cells.findIndex((c) => c.text === "GRAND TOTAL OF PERMITS:");
    if (t >= 0) total = Number(cells[t + 1]?.text);
    for (const c of cells)
      if (c.y > 102 && c.y < 575) all.push({ ...c, y: c.y + 600 * i });
  }
  const ids = all.filter(
    (c) => c.x === 18 && c.y > 102 && /^[A-Z]+-\d\d-\d+\*?$/.test(c.text),
  );
  for (const [j, cell] of ids.entries()) {
    const number = cell.text;
    if (seen.has(number)) throw Error("Duplicate permit number");
    seen.add(number);
    const kind = kinds[number.split("-")[0]];
    if (!kind || number.endsWith("*")) continue;
    const block = all.filter(
      (c) => c.y >= cell.y - 1.5 && c.y < (ids[j + 1]?.y ?? Infinity) - 1.5,
    );
    const dates = block.filter(
      (c) => c.x === 198 && /^\d\d\/\d\d\/\d{4}$/.test(c.text),
    );
    if (dates.length !== 1)
      throw Error("Missing or ambiguous issue date " + number);
    const when = dates[0].y;
    const col = (x) =>
      block
        .filter((c) => c.x === x && c.y < when - 2)
        .map((c) => c.text)
        .join(" ");
    const at = (x, y) =>
      block
        .filter((c) => c.x === x && Math.abs(c.y - y) < 0.5)
        .map((c) => c.text)
        .join(" ");
    const issue = iso(dates[0].text);
    if (issue < week[0] || issue > week[1]) throw Error("Issue outside report");
    const status = col(286),
      address = col(354),
      parcel = col(690),
      type = col(108),
      work = col(198);
    if (!["Issued", "Finaled"].includes(status) || !address || !parcel)
      continue;
    const fee = block.filter(
      (c) => c.x === 354 && /^\$[\d,]+\.\d\d$/.test(c.text),
    );
    if (fee.length !== 1) throw Error("Ambiguous fee " + number);
    const applied = iso(at(108, when)),
      final = at(438, when);
    if (applied > issue || (final && iso(final) < issue)) continue;
    try {
      site(address);
    } catch {
      continue;
    }
    rows.push({
      request_identifier: number,
      issue,
      applied,
      final: final ? iso(final) : null,
      address,
      parcel,
      type,
      work,
      status,
      fee: fee[0].text,
    });
  }
  if (!total || seen.size !== total)
    throw Error("City report count mismatch " + seen.size + " / " + total);
  return { rows, total };
}
async function mapPreparedRecord({
  input,
  readCaptureBytes,
  writeJson,
  writeRelationship,
}) {
  const caps = input.captures.captures,
    req = caps[0]?.request;
  const week = archive.find((w) => reportURL(w) === req?.url);
  if (
    !week ||
    caps.length !== 1 ||
    caps[0].name !== "report" ||
    req.method !== "GET" ||
    Object.keys(req.multiValueQueryString || {}).length
  )
    throw Error("Unexpected permit evidence");
  const r = report(await readCaptureBytes("report"), week).rows.find(
    (x) => x.request_identifier === input.captures.request_identifier,
  );
  if (!r) throw Error("Missing or conflicting issued permit");
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: "rel_" + from + "_" + to });
  async function emit(type, data) {
    await writeJson(type, data);
    await link(type + "_has_source_http_request", type, "source_http_request");
  }
  await writeJson("source_http_request", req);
  await link(
    "source_http_request_has_source_document",
    "source_http_request",
    input.capture_documents.report,
  );
  await emit("normalized_address", site(r.address));
  const actions = {
    New: "New",
    "New Single Family": "New",
    Replacement: "Replacement",
    Addition: "Addition",
    Alteration: "Alteration",
    Repair: "Repair",
    Demolition: "Remove",
  };
  await emit("property_improvement", {
    permit_number: r.request_identifier,
    permit_issue_date: r.issue,
    application_received_date: r.applied,
    contractor_type: null,
    completion_date: null,
    permit_close_date: r.final,
    fee: Number(r.fee.replace(/[$,]/g, "")),
    improvement_type: kinds[r.request_identifier.split("-")[0]],
    improvement_action: actions[r.work] || null,
    improvement_status: r.status === "Finaled" ? "Completed" : "Permitted",
  });
  await link(
    "property_improvement_has_address",
    "property_improvement",
    "normalized_address",
  );
  if (/^\d-\d[EW]-\d\d[A-Z]{0,2}\s*-\d{5}$/.test(r.parcel)) {
    await emit("parcel", { parcel_identifier: r.parcel });
    await link(
      "parcel_has_property_improvement",
      "parcel",
      "property_improvement",
    );
  }
  await emit("file", {
    name: "Oregon City permits issued " + week[0] + " to " + week[1],
    original_url: req.url,
    file_format: "pdf",
  });
  await link("property_improvement_has_file", "property_improvement", "file");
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
