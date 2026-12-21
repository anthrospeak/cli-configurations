// Weber County Parcel Search. The Property cell is distinct from Owner and Mailing.
// Capture the two linked tabs of one public parcel. Do not request other services.
const base = 'https://webercountyutah.gov/parcelsearch/';
const pages = ['ownership-info', 'property-characteristics'];
const valid = (id) => typeof id === 'string' && /^(?!000000000)\d{9}$/.test(id);
const request = (name, id) => ({
  url: base + name + '.php',
  method: 'GET',
  multiValueQueryString: { id: [id] },
});
function publicPage(body, id) {
  const html = body.replace(/<!--[\s\S]*?-->/g, '');
  const ids = Array.from(
    html.matchAll(/Parcel\s*#:\s*<strong>\s*([^<]*?)\s*<\/strong>/gi),
    (m) => m[1],
  );
  // The public template includes an inactive privacy notice. Require it to be hidden.
  const visible = html.replace(
    /<div class="row" style="display:none">\s*<div class=" col-md-12">\s*<div class="text-center">\s*<strong>\s*Sorry, but this is a private parcel and therefore the information on this page is private\. Thank you\.\s*<\/strong>/g,
    '',
  );
  if (
    !valid(id) ||
    ids.length !== 2 ||
    ids.some((p) => p !== id) ||
    !/Weber County Parcel Search/.test(html) ||
    !/<\/html>/i.test(html) ||
    /private parcel|confidential|restricted|access denied|captcha|undergoing maintenance|sessionid|verificationtoken|csrf/i.test(
      visible,
    )
  )
    throw invalidSourceRecord;
  // Only the navigation tabs identify the current record. The Prior Parcel
  // Numbers section may link to unrelated, discontinued parcels.
  const tabs = html.split('<h3>Parcel #:')[0];
  for (const [, pin] of tabs.matchAll(
    /(?:current-taxes|ownership-info|tax-history|property-characteristics)\.php\?id=([^"'&\s]+)/g,
  ))
    if (pin !== id) throw invalidSourceRecord;
  return html;
}
function text(s) {
  return s
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, ' ')
    .trim();
}
function cell(html, label) {
  const rx = new RegExp(
    '<strong[^>]*>\\s*' +
      label +
      '\\s*</strong>\\s*</div>\\s*<div class="col-md-8">([\\s\\S]*?)</div>',
    'gi',
  );
  const values = Array.from(html.matchAll(rx), (m) => m[1]);
  if (values.length !== 1) throw Error('Missing or conflicting ' + label);
  return values[0];
}
function situs(html, id) {
  if (!html.split('<h3>Parcel #:')[0].includes(pages[1] + '.php?id=' + id))
    throw invalidSourceRecord;
  const lines = cell(html, 'Property')
    .split(/<br\s*\/?\s*>/i)
    .map(text)
    .filter(Boolean);
  if (lines.length !== 2) throw Error('Missing or ambiguous property street');
  const match = /^([A-Z][A-Z '-]*?)(?: (\d{5})(?:-?(\d{4}))?)?$/.exec(
    clean(lines[1]),
  );
  if (!match || (match[2] && !places[match[1]]?.includes(match[2])))
    throw Error('Invalid property locality');
  return siteOf({
    street: lines[0],
    city: match[1],
    zip: match[2] ? match[2] + (match[3] ? '-' + match[3] : '') : null,
  });
}
const places = {
  OGDEN: ['84401', '84403', '84404', '84405', '84414'],
  ROY: ['84067'],
  'WEST HAVEN': ['84401', '84404', '84315'],
  'NORTH OGDEN': ['84414', '84404'],
  EDEN: ['84310'],
  'SOUTH OGDEN': ['84403', '84405'],
  HOOPER: ['84315'],
  'PLAIN CITY': ['84404'],
  HUNTSVILLE: ['84317'],
  'WASHINGTON TERRACE': ['84405'],
  'PLEASANT VIEW': ['84414', '84404'],
  'FARR WEST': ['84404'],
  RIVERDALE: ['84405'],
  HARRISVILLE: ['84404', '84414'],
  'MARRIOTT SLATERVILLE': ['84404'],
  'MARRIOTT-SLATERVILLE': ['84404'],
  LIBERTY: ['84310'],
  UINTAH: ['84405', '84403'],
  TAYLOR: ['84401'],
  'WEST WEBER': ['84401'],
  'OGDEN VALLEY': ['84310', '84317'],
  WARREN: ['84404'],
  'WEST WARREN': ['84404'],
  REESE: ['84404'],
  'OGDEN VALLEY CITY': ['84310', '84317'],
};
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|UNDEVELOPED|NOT LISTED|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/;
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Holw Hwy Knl Ln Lndg Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  );
const suffix = (s) =>
  ({
    WAY: 'Way',
    TERRACE: 'Ter',
    COVE: 'Cv',
    ROAD: 'Rd',
    DRIVE: 'Dr',
    LANE: 'Ln',
    STREET: 'St',
    TRAIL: 'Trl',
    TRACE: 'Trce',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PARKWAY: 'Pkwy',
    AVENUE: 'Ave',
    HIGHWAY: 'Hwy',
    PLACE: 'Pl',
    BOULEVARD: 'Blvd',
  })[s] || types.find((t) => t.toUpperCase() === s);
function address(number, pre, name, type, post, unit, city, zip, state = 'UT') {
  const grid = /^[1-9]\d{0,4}$/.test(name) && /^[NSEW]$/.test(post) && !type;
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    (!/[A-Z]/.test(name) && !grid) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:BOX|AND|P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    /\b(?:RD|ST|LN|DR|AVE|CT|ROAD|LANE|DRIVE|STREET) \d/.test(name) ||
    (type && !suffix(type)) ||
    (!type &&
      !grid &&
      !/^(?:UT |US )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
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
      /^(?:UT |US )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
  };
}

function siteOf(a) {
  // The street sometimes repeats the separate unit. Check both before splitting the street.
  if (
    typeof a.street !== 'string' ||
    typeof a.city !== 'string' ||
    !Object.hasOwn(places, clean(a.city))
  )
    throw invalidSourceRecord;
  const line = clean(a.street).replace(/\.(?= |$)/g, '');
  const marker =
    /(?:^| )(?:UNIT |SUITE |STE |APT |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  const inline = marker.exec(line);
  const separate = clean(a.unit);
  const unit = marker.exec(separate)?.[1] || separate;
  if (inline && separate && inline[1] !== unit)
    throw invalidSourceRecord;
  if (
    separate &&
    !/^(?:(?:UNIT |SUITE |STE |APT |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(
      separate,
    )
  )
    throw invalidSourceRecord;

  const words = line.replace(marker, '').split(' '),
    number = words.shift();
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : '';
  const post =
    direction.test(words.at(-1)) && words.length >= 2 ? words.pop() : '';
  const type = suffix(words.at(-1)) ? words.pop() : '';
  return {
    ...address(
      number,
      pre,
      words.join(' '),
      type,
      post,
      unit || inline?.[1] || '',
      clean(a.city),
      a.zip,
      a.state,
    ),
    county_name: 'Weber',
  };
}

function rows(html) {
  return Array.from(html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi), (m) =>
    Array.from(m[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi), (c) =>
      text(c[1]),
    ),
  );
}
async function mapPreparedRecord(ctx) {
  const caps = ctx.input.captures.captures;
  if (caps.length !== pages.length)
    throw Error('Missing or extra Weber evidence');
  const id = caps[0].request?.multiValueQueryString?.id?.[0];
  const links = [];
  const link = (type, from, to) =>
    links.push({ type, from, to, name: [type, from, to].join('_') });
  async function entity(type, value, i = 0, suffix = '') {
    const name = type + suffix;
    await ctx.writeJson(name, value);
    await link(
      type + '_has_source_http_request',
      name,
      'source_http_request_' + i,
    );
    return name;
  }
  const raw = [];
  for (const [i, page] of pages.entries()) {
    const c = caps.find((c) => c.name === page),
      r = c?.request,
      q = r?.multiValueQueryString,
      doc = ctx.input.capture_documents?.[page];
    if (
      !doc ||
      !valid(id) ||
      c?.type !== 'html' ||
      c.path !== 'captures/' + c.archiveName + '.html' ||
      r?.method !== 'GET' ||
      r.url !== request(page, id).url ||
      Object.keys(r).length !== 3 ||
      Object.keys(q ?? {}).join() !== 'id' ||
      !Array.isArray(q.id) ||
      q.id.length !== 1 ||
      q.id[0] !== id
    )
      throw invalidSourceRecord;
    raw.push(publicPage(await ctx.readCapture(page), id));
    const source = 'source_http_request_' + i;
    await ctx.writeJson(source, r);
    await link('source_http_request_has_source_document', source, doc);
    const file = await entity(
      'file',
      {
        name: 'Weber County ' + page + ' ' + id,
        original_url: r.url + '?id=' + id,
      },
      i,
      '_' + i,
    );
    await link('property_has_file', 'property', file);
  }
  const [info, detail] = raw;
  const site = situs(info, id);
  const legal = text(
    /<strong>Legal Description<\/strong>\s*<\/div>\s*<div class="panel-body">([\s\S]*?)<\/div>/i.exec(
      info,
    )?.[1] ?? '',
  );
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal || null,
  };
  const location = {
    latitude: null,
    longitude: null,
    lot: null,
    block: null,
    section: null,
    township: null,
    range: null,
  };
  const lot =
    /^(?:ALL OF )?LOT ([A-Z0-9-]+)(?:,? (?:BLOCK|BLK) ([A-Z0-9-]+))?(?:,| )/i.exec(
      legal,
    );
  if (
    lot &&
    !/\b(?:AND|EXCEPT|LESS|PART|PT|PORTION|LOTS)\b|&|\bLOT\b.*\bLOT\b/i.test(
      legal,
    )
  ) {
    location.lot = lot[1];
    location.block = lot[2] || null;
  }
  await link(
    'property_has_location',
    'property',
    await entity('location', location),
  );
  await link(
    'property_has_address',
    'property',
    await entity('normalized_address', site),
  );

  await link(
    'property_has_parcel',
    'property',
    await entity('parcel', { parcel_identifier: id }),
  );
  const tables = Array.from(
    detail.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi),
    (m) => Object.fromEntries(rows(m[1]).filter((r) => r.length === 2)),
  );
  const summary = tables.filter((t) => t['Assessment Data Year:']);
  if (summary.length !== 1)
    throw Error('Missing or conflicting property characteristics');
  const land = summary[0],
    acres = /^([0-9]+(?:\.\d+)?) Acres?$/i.exec(land['Lot Size:']);
  const kind = /^(Residential|Commercial|Industrial|Agricultural)\b/.exec(
    land['Land Type:'],
  );
  if (kind) property.property_usage_type = kind[1];
  if (acres && Number(acres[1]) > 0)
    await link(
      'property_has_lot',
      'property',
      await entity(
        'lot',
        {
          lot_type: null,
          lot_length_feet: null,
          lot_width_feet: null,
          lot_area_sqft: null,
          landscaping_features: null,
          view: null,
          fencing_type: null,
          fence_height: null,
          fence_length: null,
          driveway_material: null,
          driveway_condition: null,
          lot_condition_issues: null,
          lot_size_acre: Number(acres[1]),
        },
        1,
      ),
    );
  const buildings = tables.filter((t) => t['Property Type:']);
  if (
    buildings.length !==
    (detail.match(/<strong>Building #\d+(?: - [^<]+)?<\/strong>/g) ?? []).length
  )
    throw Error('Incomplete building evidence');
  if (
    buildings.length === 1 &&
    buildings[0]['Property Type:'] === 'COMMERCIAL'
  ) {
    const building = buildings[0];
    if (building['Percent Complete:'] === '100%')
      property.build_status = 'Improved';
    const year = building['Year of Construction:'];
    if (
      /^\d{4}$/.test(year) &&
      Number(year) >= 1800 &&
      Number(year) <= Number(land['Assessment Data Year:'].slice(0, 4))
    )
      property.property_structure_built_year = Number(year);
  }
  const homes = buildings.filter((t) => t['Property Type:'] === 'RESIDENTIAL');
  // Accessory structures are separate on this tab. Never promote a detached shed.
  if (homes.length === 1) {
    const home = homes[0],
      year = home['Year of Construction:'],
      area = home['Gross Living Area (Above-Grade):'];
    if (
      /^\d{4}$/.test(year) &&
      Number(year) >= 1800 &&
      Number(year) <= Number(land['Assessment Data Year:'].slice(0, 4))
    )
      property.property_structure_built_year = Number(year);

    // Above-grade living area and finished basement are different spaces.
    // Only record an interior layout whose finished state is explicit.
    async function layout(type, sqft, index, finished) {
      if (!/^[1-9][0-9,]* ft 2$/.test(sqft)) return;
      const area = Number(sqft.split(' ')[0].replaceAll(',', ''));
      await link(
        'property_has_layout',
        'property',
        await entity(
          'layout',
          {
            ...{
              space_type: null,
              flooring_material_type: null,
              size_square_feet: null,
              has_windows: null,
              window_design_type: null,
              window_material_type: null,
              window_treatment_type: null,
              furnished: null,
              paint_condition: null,
              flooring_wear: null,
              clutter_level: null,
              visible_damage: null,
              countertop_material: null,
              cabinet_style: null,
              fixture_finish_quality: null,
              design_style: null,
              natural_light_quality: null,
              decor_elements: null,
              pool_type: null,
              pool_equipment: null,
              spa_type: null,
              safety_features: null,
              view_type: null,
              lighting_features: null,
              condition_issues: null,
              pool_condition: null,
              pool_surface_type: null,
              pool_water_quality: null,
            },
            space_type: type,
            space_type_index: '1',
            is_finished: finished,
            is_exterior: false,
            size_square_feet: area,
          },
          1,
          '_' + index,
        ),
      );
    }
    if (home['Percent Complete:'] === '100%')
      await layout('Living Area', area, 1, true);
    const finish = home['Basement Finish Percentage:'];
    if (finish === '0%' || finish === '100%')
      await layout(
        'Basement',
        home['Basement Square Feet:'],
        2,
        finish === '100%',
      );
    const stories = {
      'One Story': 1,
      'Two Story': 2,
      'Three Story': 3,
      'One and One Half': 1.5,
    }[home['Style:']];
    if (typeof stories === 'number')
      await link(
        'property_has_structure',
        'property',
        await entity(
          'structure',
          {
            ...{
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
            },
            number_of_stories: stories,
          },
          1,
        ),
      );
    if (home['Percent Complete:'] === '100%')
      property.build_status = 'Improved';
    if (
      /^0 ft 2$/.test(home['Basement Square Feet:']) &&
      /^[1-9][0-9,]* ft 2$/.test(area)
    )
      property.livable_floor_area = area.split(' ')[0].replaceAll(',', '');
  }
  await link(
    'property_has_source_http_request',
    'property',
    'source_http_request_1',
  );

  await entity('property', property);
  for (const edge of links) await ctx.writeRelationship(edge);
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


async function transformReport(context) {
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

// Read only this report's captures. Keep original request objects and map
// each local name back to the actual embedded document in the shared ZIP.
export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  const captures = [], names = new Map(), documents = Object.create(null)
  for (const item of archive.captures) {
    const parts = /^([cst]+)-(.+)$/.exec(item?.name)
    if (!parts || !item.request) return context.reject('INVALID_CAPTURE_METADATA')
    if (!parts[1].includes('c')) continue
    const name = parts[2]
    if (names.has(name)) return context.reject('DUPLICATE_CAPTURE')
    names.set(name, item.name)
    documents[name] = context.input.capture_documents?.[item.name]
    captures.push({ ...item, name, archiveName: item.name })
  }
  if (!captures.length) return context.reject('MISSING_REPORT')
  function resolve(name) {
    if (!names.has(name)) throw Error('UNKNOWN_CAPTURE')
    return names.get(name)
  }
  return transformReport({
    ...context,
    input: { ...context.input, capture_documents: documents, captures: { ...archive, captures } },
    readCapture: name => context.readCapture(resolve(name)),
    readCaptureBytes: name => context.readCaptureBytes(resolve(name)),
  })
}
