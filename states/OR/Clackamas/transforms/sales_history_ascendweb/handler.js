import * as cheerio from "cheerio";
const base = "https://ascendweb.clackamas.us/";
const account = /^(?!00000000)\d{8}$/;
const clean = (s) => s.replace(/\s+/g, " ").trim();
function identify($, id) {
  function field(name) {
    const node = $('[id="MainContent_m' + name + '"]');
    if (node.length !== 1) throw Error("Missing or repeated " + name);
    return clean(node.text());
  }
  if (
    !account.test(id) ||
    field("ParcelNumber") !== id ||
    field("SitusAddressLabel") !== "Property Address"
  )
    throw invalidSourceRecord;
  const raw = field("SitusAddress");
  if (
    !/^[1-9]\d*[A-Z]? .+, [A-Z '-]+, OR 97\d{3}(?:-\d{4})?$/.test(raw) ||
    /\b(?:UNKNOWN|NO SITUS|ADDRESS|TBD|NONE|UNASSIGNED|REDACTED|WITHHELD|UNAVAILABLE|VACANT|MULTIPLE|VARIOUS|PO BOX)\b/i.test(
      raw,
    )
  )
    throw invalidSourceRecord;
  return raw;
}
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
function rows($, id, header) {
  const t = $('[id="MainContent_m' + id + '"]');
  if (t.length !== 1) throw Error("Missing or repeated " + id);
  const out = [];
  t.find("tr").each((_, tr) => {
    const row = [];
    $(tr)
      .find("th,td")
      .each((_, el) => row.push(clean($(el).text())));
    out.push(row);
  });
  if (header && out.shift()?.join("|") !== header)
    throw Error("Unexpected columns in " + id);
  return out;
}
function keyed(data) {
  const result = {};
  for (const [k, ...values] of data) {
    if (!k || Object.hasOwn(result, k))
      throw Error("Missing or duplicate account field " + k);
    result[k] = values.length === 1 ? values[0] : values;
  }
  return result;
}
function money(s) {
  if (!s) return null;
  if (!/^\$(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d\d)?$/.test(s))
    throw Error("Unexpected currency");
  return Number(s.replace(/[$,]/g, ""));
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const caps = input.captures.captures;
  const id = /^summary-(\d{8})$/.exec(caps[0]?.name)?.[1];
  if (!account.test(id) || caps.length !== 1)
    throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: "rel_" + from + "_" + to });
  async function page(index, key, path) {
    const cap = caps[index],
      request = cap.request;
    if (
      cap.name !== key + "-" + id ||
      request.method !== "GET" ||
      request.url !== base + path ||
      Object.keys(request.multiValueQueryString || {}).length
    )
      throw invalidSourceRecord;
    const name = "source_http_request_" + key;
    await writeJson(name, request);
    await link(
      "source_http_request_has_source_document",
      name,
      input.capture_documents[cap.name],
    );
    return cheerio.load(await readCapture(cap.name));
  }
  async function emit(type, data, name = type, source = "summary") {
    await writeJson(name, data);
    await link(
      type + "_has_source_http_request",
      name,
      "source_http_request_" + source,
    );
    return name;
  }
  const $ = await page(0, "summary", "parcelinfo.aspx");
  const raw = identify($, id),
    address = site(raw);
  const info = keyed(rows($, "GeneralInformation")),
    ch = keyed(rows($, "PropertyCharacteristics"));
  if (
    !/^Active\b/.test(info.Status) ||
    info["Property Category"] !== "Land &/or Buildings"
  )
    throw Error("Inactive or unsupported property");
  const legal = info["Property Description"] || null;
  const prop = {
    parcel_identifier: id,
    property_type: "LandParcel",
    property_legal_description_text: legal,
  };
  const details = rows(
    $,
    "PropertyDetails",
    "Living Area Sq Ft|Manf Struct Size|Year Built|Improvement Grade|Stories|Bedrooms|Full Baths|Half Baths",
  );
  if (details.length !== 1 || details[0].length !== 8)
    throw Error("Expected one building detail row");
  const [area, , built, , stories] = details[0];
  const years = new Set(
    [built, ch["Year Built"]].filter((y) => y && y !== "0"),
  );
  if (years.size > 1) throw invalidSourceRecord;
  const year = [...years][0];
  if (
    /^(?:1[7-9]|20)\d{2}$/.test(year) &&
    +year <= new Date().getUTCFullYear() + 1
  ) {
    prop.property_structure_built_year = +year;
    prop.build_status = "Improved";
  }
  if (/^\d{2,}$/.test(area) && +area > 0) prop.livable_floor_area = area;
  if (/farmland/i.test(ch["Land Class Category"]))
    prop.property_usage_type = "Agricultural";
  else if (/Single family res/i.test(ch["Building Class Category"]))
    prop.property_usage_type = "Residential";
  await emit("property", prop);
  await emit("normalized_address", address);
  await link("property_has_address", "property", "normalized_address");
  const loc =
    /^Section (\d+) Township (\d+[NS]) Range (\d+[EW])(?: Quarter [A-Z]+)? TAX LOT (\d+)$/i.exec(
      legal,
    );
  if (loc) {
    await emit("location", {
      section: loc[1],
      township: loc[2],
      range: loc[3],
      lot: loc[4],
      block: null,
    });
    await link("property_has_location", "property", "location");
  }
  await emit("file", {
    name:
      "Clackamas County account " +
      id +
      " (" +
      info["Alternate Property #"] +
      ")",
    original_url: base + "parcelinfo.aspx",
  });
  await link("property_has_file", "property", "file");
  const sales = [],
    seen = new Set();
  for (const row of rows(
    $,
    "SalesHistory",
    "Sale Date|Entry Date|Recording Date|Recording Number|Sale Amount|Excise Number|Deed Type|Transfer Type|Grantor(Seller)|Grantee(Buyer)|Other Parcels",
  )) {
    if (row.length === 1 && /^No .*Found$/i.test(row[0])) continue;
    const [
      date,
      ,
      ,
      instrument,
      price,
      filing,
      deedType,
      ,
      seller,
      buyer,
      other,
    ] = row;
    const match = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(date);
    if (row.length !== 11 || !match || (instrument && seen.has(instrument)))
      throw invalidSourceRecord;
    const iso = match[3] + "-" + match[1] + "-" + match[2];
    if (
      +match[3] < 1800 ||
      iso === "1899-12-30" ||
      new Date(iso).toISOString().slice(0, 10) !== iso ||
      Date.parse(iso) > Date.now()
    )
      throw invalidSourceRecord;
    if (instrument) seen.add(instrument);
    const data = { ownership_transfer_date: iso };
    const paid = money(price);
    if (
      other === "No" &&
      paid > 0 &&
      !/\b(?:MULTI.?PARCEL|PACKAGE|MULTIPLE PARCELS)\b/i.test(row.join(" "))
    )
      data.purchase_price_amount = paid;
    sales.push({ data, instrument, filing, deedType, seller, buyer });
  }
  sales.sort((a, b) =>
    b.data.ownership_transfer_date.localeCompare(
      a.data.ownership_transfer_date,
    ),
  );

  if (!sales.length) throw noPublishedTransfer;
  for (const [i, { data }] of sales.entries()) {
    const sale = await emit("sales_history", data, "sales_history_" + (i + 1));
    // The Sales History schema permits one primary sale. Additional rows retain source links.
    if (!i) {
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
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["statement-#"])
  const captures = archive.captures.filter(capture => !other.has(capture.name.replace(/\d+/g, '#')))
  if (!captures.length) return context.reject('MISSING_REQUIRED_CAPTURE')
  const input = { ...context.input, captures: { ...archive, captures } }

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
