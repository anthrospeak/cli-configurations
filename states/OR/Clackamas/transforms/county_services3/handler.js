// Clackamas County GIS, CMap taxlots (ArcGIS item ba94373905a54b82b05946e164e38ec9).
const url =
  "https://services3.arcgis.com/I2eWXOndpF9m8oKC/arcgis/rest/services/Taxlots_CMap/FeatureServer/0/query";
const valid = (id) => typeof id === "string" && /^(?!00000000)\d{8}$/.test(id);
const clean = (s) => s.replace(/\s+/g, " ").trim();
const query = (id) => ({
  where: ["PARCEL_NUMBER='" + id + "'"],
  outFields: ["*"],
  returnGeometry: ["false"],
  f: ["json"],
});
function select(data, id) {
  const a = data.features?.[0]?.attributes;
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    a?.PARCEL_NUMBER !== id
  )
    throw invalidSourceRecord;
  if (
    !a.SITUS ||
    !a.SITUS_CITY ||
    !/^97\d{3}$/.test(a.SITUS_ZIP) ||
    clean(a.SITUS_FULL || "") !==
      clean([a.SITUS, a.SITUS_CITY, a.SITUS_ZIP].join(", "))
  )
    throw invalidSourceRecord;
  return a;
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
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const captures = input.captures.captures;
  const req = captures[0]?.request;
  const id = /^PARCEL_NUMBER='(\d{8})'$/.exec(
    req?.multiValueQueryString?.where?.[0],
  )?.[1];
  const wanted = query(id),
    actual = req?.multiValueQueryString;
  if (
    !id ||
    captures.length !== 1 ||
    captures[0].name !== "taxlot" ||
    req.method !== "GET" ||
    req.url !== url ||
    Object.keys(actual).length !== 4 ||
    Object.keys(wanted).some(
      (k) => JSON.stringify(actual[k]) !== JSON.stringify(wanted[k]),
    )
  )
    throw invalidSourceRecord;
  const a = select(JSON.parse(await readCapture("taxlot")), id);
  const address = site(a.SITUS + ", " + a.SITUS_CITY + ", OR " + a.SITUS_ZIP);
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: "rel_" + from + "_" + to });
  await writeJson("source_http_request", req);
  await link(
    "source_http_request_has_source_document",
    "source_http_request",
    input.capture_documents.taxlot,
  );
  async function emit(type, data) {
    await writeJson(type, data);
    await link(type + "_has_source_http_request", type, "source_http_request");
  }
  const prop = {
    parcel_identifier: id,
    property_type: "LandParcel",
    property_legal_description_text: null,
  };
  if (
    Number.isInteger(a.YEARBLT) &&
    a.YEARBLT >= 1700 &&
    a.YEARBLT <= new Date().getUTCFullYear() + 1
  ) {
    prop.property_structure_built_year = a.YEARBLT;
    prop.build_status = "Improved";
  }
  if (Number.isInteger(a.LIVING_AREA) && a.LIVING_AREA >= 10)
    prop.livable_floor_area = String(a.LIVING_AREA);
  await emit("property", prop);
  await emit("normalized_address", address);
  await link("property_has_address", "property", "normalized_address");
  await emit("file", {
    name: "Clackamas County GIS CMap taxlot " + a.TLNO,
    original_url: input.captures.sourceUrl.replaceAll("*", "%2A"),
  });
  await link("property_has_file", "property", "file");
  // CMap supplies only the last transfer and does not establish price allocation.
  const m = /^((?:19|20)\d\d-\d\d-\d\d) 00:00$/.exec(a.DOC_DATE);
  if (
    m &&
    a.DOC_NUMBER &&
    a.DOC_TYPE?.trim() &&
    new Date(m[1]).toISOString().slice(0, 10) === m[1] &&
    Date.parse(m[1]) <= Date.now() &&
    m[1] !== "1900-01-01"
  ) {
    await emit("sales_history", { ownership_transfer_date: m[1] });
    await link("property_has_sales_history", "property", "sales_history");
    await emit("deed", { instrument_number: a.DOC_NUMBER });
    await link("sales_history_has_deed", "sales_history", "deed");
    await link("deed_has_file", "deed", "file");
  }
  await emit("parcel", { parcel_identifier: id });
  await link("property_has_parcel", "property", "parcel");
  if (Number.isFinite(a.MAPACRES) && a.MAPACRES > 0) {
    await emit("lot", {
      lot_type: null,
      lot_length_feet: null,
      lot_width_feet: null,
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
      lot_size_acre: a.MAPACRES,
      lot_area_sqft: Math.round(a.MAPACRES * 43560),
    });
    await link("property_has_lot", "property", "lot");
  }
  const lot = /^([0-9]+[EW]\d{2}[A-Z]*)\s+(\d+)$/.exec(a.TLNO);
  if (lot && lot[1] === a.MAPNUMBER) {
    await emit("location", {
      lot: lot[2],
      section: null,
      township: null,
      range: null,
      block: null,
    });
    await link("property_has_location", "property", "location");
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
