const valid = (id) => typeof id === "string" && /^[1-9]\d{5}$/.test(id);
const clean = (text) => (text ?? "").replace(/\s+/g, " ").trim();
function address(row) {
  const csz = /^([A-Z][A-Z '-]*), OR, (97\d{3})(?:-(\d{4}))?$/.exec(
    clean(row.SITUSCSZ),
  );
  const [number, pre, street, type, post, unit] = [
    row.STREETNUM,
    row.PRE_DIR,
    row.STREETNAME,
    row.STREETTYPE,
    row.POST_DIR,
    row.UNITNUM,
  ].map(clean);
  const dir = /^(?:N|S|E|W|NE|NW|SE|SW)?$/;
  const line = clean(row.SITUS);
  const base = [number, pre, street, type, post].filter(Boolean).join(" ");
  const extra = line.slice(base.length);
  if (
    !csz ||
    !line.startsWith(base) ||
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5}/.test(number) ||
    !dir.test(pre) ||
    !dir.test(post) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(street) ||
    !/[A-Z]/.test(street) ||
    !/^[A-Z]{2,6}$/.test(type) ||
    /\b(?:APT|STE|SUITE|UNIT|SPC|BLDG|BOX|LOT)\b/.test(street)
  )
    throw invalidSourceRecord;
  if (
    unit
      ? !/^[A-Z0-9-]+$/.test(unit) ||
        /^[-0]+$/.test(unit) ||
        ![
          " #",
          " # ",
          " UNIT ",
          " APT ",
          " STE ",
          " SUITE ",
          " SPC ",
          " ",
        ].some((p) => extra === p + unit)
      : !!extra
  )
    throw invalidSourceRecord;
  if (
    /\b(?:X+|UNKNOWN|UNK|N A|NA|ADDRESS|MISSING|NONE|NO NAME|UNNAMED|NULL|UNAVAILABLE|NO SITE|NO SITUS|UNASSIGNED|NOT ASSIGNED|NOT AVAILABLE|NOT APPLICABLE|UNDETERMINED|NONAME|INVALID|PENDING|WITHHELD|CONFIDENTIAL|REDACTED|TBA|TBD|VARIOUS|MULTIPLE|VACANT|PO BOX)\b/.test(
      (line + " " + csz[1]).replaceAll(".", ""),
    )
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_pre_directional_text: pre || null,
    street_name: street,
    street_suffix_type: type[0] + type.slice(1).toLowerCase(),
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
    city_name: csz[1],
    postal_code: csz[2],
    plus_four_postal_code: csz[3] || null,
    route_number: null,
    county_name: "Marion",
    state_code: "OR",
    country_code: "US",
  };
}
const url =
  "https://gis.co.marion.or.us/arcgis/rest/services/Public/Parcels/MapServer/0/query";
function selector(id) {
  if (valid(id)) return "TAXACCT";
  if (typeof id === "string" && /^\d{3}[EW]\d{2}[A-D0]{2}\d{5}$/.test(id))
    return "TAXLOT";
  throw Error("Invalid Marion parcel selector");
}
const query = (id) => ({
  where: [selector(id) + "='" + id + "'"],
  outFields: ["*"],
  returnGeometry: ["false"],
  f: ["json"],
});
function select(data, id) {
  const row = data.features?.[0]?.attributes;
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    row?.[selector(id)] !== id ||
    !valid(row.TAXACCT) ||
    !clean(row.TAXLOT)
  )
    throw invalidSourceRecord;
  return { row, site: address(row) };
}
function transfers(row) {
  // One snapshot instrument. Sale price has no account-count or allocation field.
  if (!row.INSTNUM && !row.INSTDATE) return [];
  if (
    !clean(row.INSTTYPE) ||
    !Number.isSafeInteger(row.INSTDATE) ||
    row.INSTDATE % 86400000 ||
    row.INSTDATE > Date.now()
  )
    throw invalidSourceRecord;
  const iso = new Date(row.INSTDATE).toISOString().slice(0, 10);
  if (iso <= "1900-01-01" || iso === "1970-01-01") return [];
  // A dated deed may transfer ownership without a reported consideration.
  if (
    !["DEED", "WD", "B&S", "SWD", "QCD"].includes(row.INSTTYPE) &&
    !(row.SALEPRICE > 0 && row.INSTTYPE === "MI")
  )
    return [];
  const data = { ownership_transfer_date: iso };
  // New records can carry the transfer date without the old reel/page identifier.
  if (!clean(row.INSTNUM)) return [{ data }];
  if (!/^\d+$/.test(row.INSTNUM) || /^0+$/.test(row.INSTNUM))
    throw invalidSourceRecord;
  const deed = { instrument_number: row.INSTNUM };
  if (row.INSTTYPE === "WD") deed.deed_type = "Warranty Deed";
  if (row.INSTTYPE === "MI") deed.deed_type = "Miscellaneous";
  if (row.INSTTYPE === "B&S") deed.deed_type = "Bargain and Sale Deed";
  if (row.INSTTYPE === "SWD") deed.deed_type = "Special Warranty Deed";
  if (row.INSTTYPE === "QCD") deed.deed_type = "Quitclaim Deed";
  return [{ data, deed }];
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
  const id = /^TAX(?:LOT|ACCT)='([A-Z0-9]+)'$/.exec(q?.where?.[0])?.[1];
  if (
    captures[0].name !== "parcel" ||
    !id ||
    req.url !== url ||
    Object.keys(q).length !== 4 ||
    Object.entries(query(id)).some(
      ([k, v]) => JSON.stringify(v) !== JSON.stringify(q[k]),
    )
  )
    throw invalidSourceRecord;
  const { row, site } = select(JSON.parse(await readCapture("parcel")), id);
  const prop = {
    parcel_identifier: row[selector(id)],
    property_type: "LandParcel",
    property_legal_description_text: null,
  };
  const block = clean(row.BLOCK) || null,
    lot = clean(row.LOT) || null;
  if (clean(row.PLATNAME)) prop.subdivision = clean(row.PLATNAME);
  if (clean(row.ZONECODE)) prop.zoning = clean(row.ZONECODE);
  if (
    row.LIVINGAREA > 0 &&
    Number.isInteger(row.YEARBUILT) &&
    row.YEARBUILT >= 1700 &&
    row.YEARBUILT <= new Date().getUTCFullYear()
  )
    prop.property_structure_built_year = row.YEARBUILT;
  if (Number.isInteger(row.BLDGAREA) && row.BLDGAREA >= 10)
    prop.total_area = String(row.BLDGAREA);
  if (Number.isInteger(row.LIVINGAREA) && row.LIVINGAREA >= 10)
    prop.livable_floor_area = String(row.LIVINGAREA);
  if (
    prop.total_area ||
    prop.property_structure_built_year ||
    /\bIMPROVED\b/.test(row.PRPCLSDESC)
  )
    prop.build_status = "Improved";
  const title =
    "Marion County GIS tax lot " + row.TAXLOT + " / account " + row.TAXACCT;
  const taxlot = row.TAXLOT;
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
  const acres = row.ACRES,
    area = Math.round(acres * 43560),
    driveway = null;
  await emit("parcel", { parcel_identifier: prop.parcel_identifier });
  await link("property_has_parcel", "property", "parcel");
  if (
    Number.isInteger(area) &&
    area > 0 &&
    Number.isFinite(acres) &&
    acres > 0
  ) {
    await emit("lot", {
      lot_size_acre: acres,
      lot_area_sqft: area,
      lot_type: null,
      lot_length_feet: null,
      lot_width_feet: null,
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: driveway,
      driveway_condition: null,
      lot_condition_issues: null,
    });
    await link("property_has_lot", "property", "lot");
  }
  const sales = transfers(row);

  for (const [i, { data, deed }] of sales.entries()) {
    const sale = await emit("sales_history", data, "sales_history_" + (i + 1));
    await link("property_has_sales_history", "property", sale);
    if (deed) {
      const doc = await emit("deed", deed, "deed_" + (i + 1));
      await link("sales_history_has_deed", sale, doc);
      await link("deed_has_file", doc, "file");
    }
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
