import * as cheerio from "cheerio";
const valid = (id) => typeof id === "string" && /^[1-9]\d{5}$/.test(id);
const clean = (text) => (text ?? "").replace(/\s+/g, " ").trim();
function address(raw) {
  const s = clean(raw).toUpperCase();
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(NE|NW|SE|SW|N|E|S|W) )?([A-Z0-9][A-Z0-9 '.-]*?) (AVE|BLVD|CIR|CT|DR|HWY|LN|LOOP|PL|PKWY|RD|ST|TER|TRL|WAY|PLZ|PATH|SQ|ALY|PASS|RDG|VW|GLN|PARK|PT|CV|BND|HTS|RUN)(?: (NE|NW|SE|SW|N|E|S|W))?(?: (?:# ?|UNIT |STE |SUITE |APT |SPC )([A-Z0-9-]+))? ([A-Z][A-Z '-]*) OR (97\d{3})(?:-(\d{4}))?$/.exec(
      s,
    );
  const invalid =
    /\b(?:X+|UNKNOWN|UNK|N A|NA|ADDRESS|MISSING|NONE|NO NAME|UNNAMED|NULL|UNAVAILABLE|NO SITE|NO SITUS|UNASSIGNED|NOT ASSIGNED|NOT AVAILABLE|NOT APPLICABLE|UNDETERMINED|NONAME|INVALID|PENDING|WITHHELD|CONFIDENTIAL|REDACTED|TBA|TBD|VARIOUS|MULTIPLE|VACANT|PO BOX)\b/;
  if (
    !m ||
    /^9{5}/.test(m[1]) ||
    !/[A-Z]/.test(m[3]) ||
    /^[-0]+$/.test(m[6]) ||
    invalid.test(s.replaceAll(".", "")) ||
    /\b(?:N|S|E|W|SW|SE|NW|NE|APT|UNIT|STE|SUITE|SPC|BLDG|LOT|BOX)\b/.test(
      m[3] + " " + m[7],
    )
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    city_name: m[7],
    postal_code: m[8],
    plus_four_postal_code: m[9] || null,
    route_number: null,
    state_code: "OR",
    country_code: "US",
    county_name: "Marion",
  };
}
const base = "https://mcasr.co.marion.or.us/";
function field($, name) {
  const node = $('[id="ContentPlaceHolder1_' + name + '"]');
  if (node.length !== 1) throw Error("Missing or repeated " + name);
  return clean(node.text());
}
function identify($, id) {
  if (
    !valid(id) ||
    field($, "lblAccountID") !== id ||
    field($, "lblTaxAccountID") !== id ||
    field($, "lblTaxRollTypeFull") !== "Real Property" ||
    !field($, "lblTaxlotNumber")
  )
    throw invalidSourceRecord;
  for (const name of ["LandTaxAccountID", "ImprovementsTaxAccountID"]) {
    if ($("#ContentPlaceHolder1_" + name).length && field($, name) !== id)
      throw invalidSourceRecord;
  }
  const situs = $("#ContentPlaceHolder1_lblSitusAddress");
  if (
    clean(situs.parent().prev().text()) !== "Primary Situs Address:" ||
    situs.children().length
  )
    throw invalidSourceRecord;
  return address(field($, "lblSitusAddress"));
}
function table($, name, head, optional = false) {
  const t = $('table[summary="' + name + '"]');
  if (!t.length && optional) return [];
  const cells = t
    .find("thead th")
    .toArray()
    .map((c) => clean($(c).text()));
  if (t.length !== 1 || cells.join("|") !== head)
    throw Error("Unexpected " + name + " table");
  return t
    .find("tbody tr")
    .toArray()
    .map((tr) => {
      const row = $(tr).children("td").toArray();
      if (row.length !== cells.length) throw invalidSourceRecord;
      return row.map((el) => $(el));
    });
}
function money(s) {
  if (!/^\$(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d\d)?$/.test(s))
    throw Error("Invalid amount");
  return Number(s.replace(/[$,]/g, ""));
}
function date(s) {
  const m = /^(\d\d?)\/(\d\d?)\/(\d{4})$/.exec(s);
  if (!m) throw Error("Invalid transfer date");
  const iso = m[3] + "-" + m[1].padStart(2, "0") + "-" + m[2].padStart(2, "0");
  if (
    +m[3] < 1800 ||
    ["1899-12-30", "1900-01-01"].includes(iso) ||
    Date.parse(iso) > Date.now() ||
    new Date(iso).toISOString().slice(0, 10) !== iso
  )
    throw invalidSourceRecord;
  return iso;
}
function transfers($, id) {
  const result = [],
    seen = new Set();
  function lines(cell) {
    const clone = cell.clone();
    clone.find("br").replaceWith("|");
    const parts = clone.text().split("|").map(clean);
    if (parts.length !== 4) throw Error("Unexpected transfer fields");
    return parts;
  }
  for (const [, , sale, document] of table(
    $,
    "Owner History",
    "Grantee|Grantor|Sales Info|Deed Info",
    true,
  )) {
    const [sold, amount, , accounts] = lines(sale);
    const [recorded, ref, code, account] = lines(document);
    if (account && account !== id) throw invalidSourceRecord;
    if (!sold && !recorded && !amount && !ref) continue;
    const m = /^(\d{4}-\d+)(?: \((\d+)\))?$/.exec(ref);
    if (!m || seen.has(m[1])) throw Error("Missing or repeated deed reference");
    seen.add(m[1]);
    if (recorded) date(recorded);
    const data = { ownership_transfer_date: date(sold || recorded) };
    // Number of accounts is printed per sale. Never allocate a package amount.
    if (
      amount &&
      sold &&
      accounts === "1" &&
      sale.find('img[onmouseover*="Number of accounts included in sale"]')
        .length === 1 &&
      !/part total|not same as assessed|multi.?parcel|package/i.test(
        sale.html(),
      )
    ) {
      const price = money(amount);
      if (price > 0) data.purchase_price_amount = price;
    }
    result.push({ data });
  }
  return result.sort((a, b) =>
    b.data.ownership_transfer_date.localeCompare(
      a.data.ownership_transfer_date,
    ),
  );
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const captures = input.captures.captures;
  const req = captures[0]?.request;
  if (captures.length !== 1 || req?.method !== "GET")
    throw invalidSourceRecord;
  const q = req.multiValueQueryString;
  const id = q?.pid?.[0];
  if (
    captures[0].name !== "summary" ||
    req.url !== base + "PropertySummary.aspx" ||
    !valid(id) ||
    JSON.stringify(q) !== JSON.stringify({ pid: [id] })
  )
    throw invalidSourceRecord;
  const $ = cheerio.load(await readCapture("summary"));
  const site = identify($, id);
  const legal = field($, "lblSubdivision");
  const plat = /^(.+?)(?: BLOCK (\S+))? LOT (.+)$/.exec(legal);
  const block = plat?.[2] || null,
    lot = plat?.[3] || null;
  const prop = {
    parcel_identifier: field($, "lblAccountID"),
    property_type: "LandParcel",
    property_legal_description_text: legal || null,
  };
  if (plat) prop.subdivision = plat[1];
  if (field($, "lblZoning")) prop.zoning = field($, "lblZoning");
  const buildings = table(
    $,
    "Improvements and Structures",
    "ID|Type|Stat Class|Make/Model|Class|Area/Count|Year Built|Levy Code Area",
    true,
  ).map((r) => r.map((c) => clean(c.text())));
  const homes = buildings.filter(
    (r) =>
      r[1] === "RESIDENCE" &&
      Number(r[5]) > 0 &&
      !/other improvements/i.test(r[2]),
  );
  if (homes.length === 1) {
    prop.property_usage_type = "Residential";
    if (
      /^\d{4}$/.test(homes[0][6]) &&
      +homes[0][6] >= 1700 &&
      +homes[0][6] <= new Date().getUTCFullYear()
    )
      prop.property_structure_built_year = +homes[0][6];
  }
  if (buildings.some((r) => r[1] && Number(r[5]) > 0))
    prop.build_status = "Improved";
  const title =
    "Marion County Assessor property summary " +
    id +
    " / " +
    field($, "lblTaxlotNumber");
  const taxlot = field($, "lblTaxlotNumber");
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: "rel_" + from + "_" + to });
  await writeJson("source_http_request", req);
  await link(
    "source_http_request_has_source_document",
    "source_http_request",
    input.capture_documents[captures[0].name],
  );
  async function emit(type, data, name = type) {
    await writeJson(name, data);
    await link(type + "_has_source_http_request", name, "source_http_request");
    return name;
  }
  await emit("property", prop);
  await emit("normalized_address", site);
  await link("property_has_address", "property", "normalized_address");
  await emit("file", {
    name: title,
    original_url: input.captures.sourceUrl.replaceAll("*", "%2A"),
  });
  await link("property_has_file", "property", "file");
  // Marion map numbers start with township, range and section, followed by map subdivisions and tax lot.
  const map = /^(\d{2})(\d[EW])(0[1-9]|[12]\d|3[0-6])[A-D0]{2}\d{5}$/.exec(
    taxlot,
  );
  if (!map && !block && !lot)
    throw invalidSourceRecord;
  await emit("location", {
    block,
    lot,
    township: map ? String(+map[1]) + "S" : null,
    range: map?.[2] || null,
    section: map?.[3] || null,
  });
  await link("property_has_location", "property", "location");
  const sales = transfers($, id);
  if (!sales.length) throw noPublishedTransfer;
  for (const [i, { data }] of sales.entries()) {
    const sale = await emit("sales_history", data, "sales_history_" + (i + 1));
    // Only one primary sale and file link are allowed. Every transfer retains its own request link.
    if (i === 0) {
      await link("property_has_sales_history", "property", sale);
      await link("sales_history_has_file", sale, "file");
    }
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")
const noPublishedTransfer = Symbol("noPublishedTransfer")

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
    if (error === noPublishedTransfer) return context.skip('NO_QUALIFYING_SALE')
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
