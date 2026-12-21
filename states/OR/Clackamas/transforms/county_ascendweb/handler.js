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
  if (!account.test(id) || caps.length !== 2)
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
  const statement = await page(1, "statement", "statement.aspx");
  if (identify(statement, id) !== raw || !$('a[href="statement.aspx"]').length)
    throw invalidSourceRecord;
  await emit(
    "file",
    {
      name: "Clackamas County detailed statement " + id,
      original_url: base + "statement.aspx",
    },
    "file_statement",
    "statement",
  );
  await link("property_has_file", "property", "file_statement");
  const taxes = new Map();
  const header =
    "Tax Year|Category|TCA/District|Charged|Minimum|Balance Due|Due Date";
  for (const row of rows(statement, "Grid", header)) {
    const [year, category, , charged] = row;
    if (row.length !== 7) throw invalidSourceRecord;
    if (category !== "Property Tax Principal") continue;
    const amount = money(charged);
    if (!/^(?:19|20)\d\d$/.test(year) || amount == null || taxes.has(+year))
      throw invalidSourceRecord;
    taxes.set(+year, {
      tax_year: +year,
      yearly_tax_amount: amount,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
      property_building_amount: null,
    });
  }
  if (!taxes.size) throw invalidSourceRecord;
  for (const [yr, category, , charged] of rows($, "Grid", header)) {
    if (
      category === "Property Tax Principal" &&
      taxes.get(+yr)?.yearly_tax_amount !== money(charged)
    )
      throw invalidSourceRecord;
  }
  // The value columns are ordinal. Require an independent match between current taxable
  // value times the rate and the statement principal before assigning calendar years.
  const current = Number($("#MainContent_mDifferentYear").val());
  const vals = keyed(
    rows(
      $,
      "PropertyValues",
      "Value Type|Tax Year 1|Tax Year 2|Tax Year 3|Tax Year 4|Tax Year 5",
    ),
  );
  const rate = Number(
    keyed(rows($, "TaxRate", "Description|Rate"))["Total Rate"],
  );
  const anchor = taxes.get(current);
  const taxable = money(vals["TVR Total"]?.[0]);
  if (
    anchor &&
    current === Math.max(...taxes.keys()) &&
    rate > 0 &&
    taxable > 0 &&
    Math.abs((taxable * rate) / 1000 - anchor.yearly_tax_amount) < 0.06
  ) {
    anchor.millage_rate = rate;
    for (let i = 0; i < 5; i++) {
      const tax = taxes.get(current - i);
      if (!tax) continue;
      for (const [key, column] of Object.entries({
        property_market_value_amount: "Real Mkt Total",
        property_building_amount: "Real Mkt Bldg",
        property_land_amount: "Real Mkt Land",
        property_assessed_value_amount: "AVR Total",
        property_taxable_value_amount: "TVR Total",
        property_exemption_amount: "Exempt",
      })) {
        const n = money(vals[column]?.[i]);
        if (n != null) tax[key] = n;
      }
      if (
        tax.property_land_amount != null &&
        tax.property_building_amount != null &&
        tax.property_market_value_amount !==
          tax.property_land_amount + tax.property_building_amount
      )
        throw invalidSourceRecord;
    }
  }
  for (const [year, tax] of taxes) {
    const name = await emit("tax", tax, "tax_" + year, "statement");
    if (tax.property_market_value_amount != null || tax.millage_rate)
      await link(
        "tax_has_source_http_request",
        name,
        "source_http_request_summary",
      );
    await link("property_has_tax", "property", name);
  }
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
  await emit("parcel", { parcel_identifier: id });
  await link("property_has_parcel", "property", "parcel");
  const acres = Number(ch.Acreage);
  if (acres > 0 && Number.isFinite(acres)) {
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
      lot_size_acre: acres,
      lot_area_sqft: Math.round(acres * 43560),
    });
    await link("property_has_lot", "property", "lot");
  }
  if (+stories > 0 && Number.isFinite(+stories)) {
    await emit("structure", {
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
      number_of_stories: +stories,
    });
    await link("property_has_structure", "property", "structure");
  }
  const parties = new Map();
  async function party(rawName) {
    if (parties.has(rawName)) return parties.get(rawName);
    if (
      !rawName ||
      /\b(?:ET AL|ESTATE|TRUST|TRUSTEE|TRUSTEES|HEIRS|AND|UNKNOWN|REDACTED|WITHHELD|CONFIDENTIAL|ET UX|FAMILY|TBD|NONE)\b|&/.test(
        rawName,
      )
    )
      return;
    const num = parties.size + 1;
    let key;
    if (/\b(?:INC|LLC|LP|LLP|CORP|LTD|COMPANY)\.?$/.test(rawName))
      key = await emit(
        "company",
        { name: rawName, sunbiz_document_number: null },
        "company_" + num,
      );
    else {
      // The roll prints family name first. Do not infer shared surnames.
      const m = /^([A-Z][A-Z'-]+) ([A-Z][A-Z'-]+)(?: ([A-Z]))?$/.exec(rawName);
      if (
        !m ||
        /\b(?:COUNTY|CITY|BANK|STATE|SCHOOL|DISTRICT|ASSOCIATION|CHURCH|FARMS|HOLDINGS|PROPERTIES|JR|SR|III|II)\b/.test(
          rawName,
        )
      )
        return;
      const title = (s) =>
        s.toLowerCase().replace(/(^|[-'])[a-z]/g, (c) => c.toUpperCase());
      key = await emit(
        "person",
        {
          first_name: title(m[2]),
          last_name: title(m[1]),
          middle_name: m[3] || null,
          prefix_name: null,
          suffix_name: null,
          birth_date: null,
          us_citizenship_status: null,
          veteran_status: null,
        },
        "person_" + num,
      );
    }
    parties.set(rawName, key);
    return key;
  }
  const owners = new Set();
  for (const [role, , name, mail] of rows(
    $,
    "Parties",
    "Role|Percent|Name|Address",
  )) {
    if (role !== "Owner") continue;
    const owner = await party(name);
    if (!owner) continue;
    if (owners.has(owner)) throw Error("Repeated owner");
    owners.add(owner);
    const type = owner.split("_")[0];
    await link(type + "_has_property", owner, "property");
    let address;
    try {
      address = site(mail);
    } catch {
      continue;
    }
    delete address.county_name;
    const key = await emit(
      "normalized_address",
      address,
      "normalized_address_mail_" + owners.size,
    );
    await link(type + "_has_mailing_address", owner, key);
  }
  const events = rows(
    $,
    "Events",
    "Effective Date|Entry Date-Time|Type|Remarks",
  );
  const types = {
    "Warranty Deed": "Warranty Deed",
    "Bargain & Sale": "Bargain and Sale Deed",
    "Personal Representative Deed": "Personal Representative Deed",
    "Quit Claim Deed": "Quitclaim Deed",
    "Quitclaim Deed": "Quitclaim Deed",
    "Special Warranty Deed": "Special Warranty Deed",
  };
  for (const [
    i,
    { data, instrument, filing, deedType, buyer, seller },
  ] of sales.entries()) {
    const sale = await emit("sales_history", data, "sales_history_" + (i + 1));
    await link("property_has_sales_history", "property", sale);
    if (instrument) {
      const names = new Set([types[deedType]].filter(Boolean));
      for (const [, , kind, remarks] of events) {
        if (kind !== "Recording Processed") continue;
        const m =
          /^Property Transfer Filing No\.: (\d+), (.+?), Recording No\.: (\S+)/.exec(
            remarks,
          );
        if (!m || m[3] !== instrument) continue;
        if (filing && m[1] !== filing)
          throw Error("Conflicting transfer filing");
        if (types[m[2]]) names.add(types[m[2]]);
      }
      if (names.size > 1) throw Error("Conflicting deed types");
      const deed = await emit(
        "deed",
        { instrument_number: instrument, deed_type: [...names][0] },
        "deed_" + (i + 1),
      );
      await link("sales_history_has_deed", sale, deed);
      await link("deed_has_file", deed, "file");
    }
    for (const who of new Set([await party(seller), await party(buyer)])) {
      if (who) await link("sales_history_has_" + who.split("_")[0], sale, who);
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
