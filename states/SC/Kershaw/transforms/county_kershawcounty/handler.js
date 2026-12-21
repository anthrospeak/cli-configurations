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
function address(number, pre, name, type, post, unit, city, zip, state = 'SC') {
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:BOX|AND|P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    /\b(?:RD|ST|LN|DR|AVE|CT|ROAD|LANE|DRIVE|STREET) \d/.test(name) ||
    (type && !suffix(type)) ||
    (!type && !/^(?:SC |US )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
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
      /^(?:SC |US )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
  };
}

function siteOf(a) {
  // The street sometimes repeats the separate unit. Check both before splitting the street.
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
  if (a.property_type === 'condo' && !unit && !inline)
    throw invalidSourceRecord;
  const words = line.replace(marker, '').split(' '),
    number = words.shift();
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : '';
  const post =
    direction.test(words.at(-1)) && words.length > 2 ? words.pop() : '';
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
    county_name: 'Kershaw',
  };
}

const url = 'https://kershawcounty.qpaybill.com/Taxes/TaxesDetailsType4.aspx';
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  let latestYear,
    acres,
    acresSource,
    seq = 0,
    id,
    address,
    source;
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + ++seq, from, to });
  async function emit(type, key, value, ref = source) {
    await writeJson(key, value);
    await link(type + '_has_source_http_request', key, ref);
  }
  const billKeys = new Set(),
    receipts = new Set();
  const descriptions = [];
  const bills = input.captures.captures
    .slice()
    .sort((a, b) => b.name.localeCompare(a.name));
  for (const { name, request, type, path } of bills) {
    if (type !== 'html' || path !== 'captures/' + name + '.html')
      throw invalidSourceRecord;
    const q = request.multiValueQueryString;
    const receipt = q?.receiptNo?.[0],
      rec = q?.recID?.[0];
    if (
      Object.keys(q || {})
        .sort()
        .join() !== 'recID,receiptNo' ||
      request.url !== url ||
      request.method !== 'GET' ||
      !/^\d+$/.test(receipt) ||
      !/^\d+$/.test(rec) ||
      Object.keys(request).length !== 3 ||
      receipts.has(receipt) ||
      q.receiptNo.length !== 1 ||
      q.recID.length !== 1
    )
      throw Error('Invalid or duplicate receipt request');
    receipts.add(receipt);
    const html = await readCapture(name);
    if (
      !html.includes(
        'action="./TaxesDetailsType4.aspx?receiptNo=' +
          receipt +
          '&amp;recID=' +
          rec +
          '"',
      )
    )
      throw Error('Wrong public tax detail record');
    function field(k) {
      const tags = [
        ...html.matchAll(
          new RegExp(
            '<span id="ctl00_MainContent_lbl' + k + '"[^>]*>([^<]*)</span>',
            'g',
          ),
        ),
      ];
      if (tags.length > 1) throw Error('Duplicate tax field ' + k);
      return tags[0]?.[1].trim() || '';
    }
    function amount(k) {
      const raw = field(k);
      if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{2})?$/.test(raw))
        throw Error('Missing or invalid ' + k);
      return Number(raw.replace(/[$,]/g, ''));
    }
    const pin = field('MapNo');
    const year = field('TaxYr');
    if (
      !/^(?!000-00-00-000$)\d{3}-\d{2}-\d{2}-\d{3}[A-Z]?$/.test(pin) ||
      name !== 'bill-' + pin.toLowerCase() + '-' + year + '-' + receipt ||
      field('RecordType') !== 'Real Estate' ||
      !html.includes('Kershaw County') ||
      field('ReceiptNo') !== receipt ||
      !/^20\d\d$/.test(year) ||
      [
        id,
        input.captures.request_identifier,
        input.parcel?.parcel_identifier,
      ].some((v) => v != null && v !== pin) ||
      (field('ReceiptAccount') && field('ReceiptAccount') !== receipt) ||
      (field('ReceiptTaxYear') && field('ReceiptTaxYear') !== year)
    )
      throw invalidSourceRecord;
    id = pin;
    // A parcel may have separate land and manufactured home receipts
    // for one tax year. Never combine or discard distinct receipt numbers.
    const row = year + '_' + receipt;
    billKeys.add(row);
    source = 'source_http_request_' + row;
    await writeJson(source, request);
    await link(
      'source_http_request_has_source_document',
      source,
      input.capture_documents[name],
    );
    if (billKeys.size === 1) {
      await emit('property', 'property', {
        parcel_identifier: id,
        property_type: 'LandParcel',
        property_legal_description_text: null,
      });
      await emit('parcel', 'parcel', { parcel_identifier: id });
      await link('property_has_parcel', 'property', 'parcel');
      latestYear = year;
    }
    // Report only the most recent roll's positive acreage, once per
    // parcel. A separate building receipt may show zero acres.
    if (year === latestYear && field('Acres')) {
      const raw = field('Acres').replaceAll(',', '');
      if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(raw))
        throw Error('Malformed acreage');
      if (Number(raw) > 0) {
        if (acres && acres !== Number(raw))
          throw Error('Inconsistent current acreage');
        acres = Number(raw);
        acresSource = source;
      }
    }

    // Only the dedicated property address can supply the situs. Older
    // bills carry only a description, sometimes with a historical suffix.
    const site = field('PropAddress');
    if (site) {
      if (field('PropAddressDesc') !== 'Property Address')
        throw invalidSourceRecord;
      const current = siteOf({ street: site, state: 'SC' });
      if (address && JSON.stringify(address) !== JSON.stringify(current))
        throw invalidSourceRecord;
      if (!address) await writeJson('normalized_address', current);
      address = current;
      await link(
        'normalized_address_has_source_http_request',
        'normalized_address',
        source,
      );
    }
    // Model/year descriptions have a second serial/code line. These are
    // not street numbers. Check all numbered descriptions after reading
    // every dedicated property address, even if a newer bill lacks one.
    const description = field('Desc').replace(/ +AD#\d+-\d+$/, '');
    const model =
      /^(?:19|20)\d{2} [A-Z]+ {2,}[A-Z]+$/.test(description) &&
      /^\d+ +[A-Z0-9]+$/.test(field('Desc2'));
    if (!model && /^\d/.test(description)) {
      const street = description.replace(/ - ([NSEW])$/, ' $1');
      descriptions.push({ year, prior: siteOf({ street, state: 'SC' }) });
    }
    const components = (kind) => {
      const keys = [
        ...html.matchAll(
          new RegExp('id="ctl00_MainContent_lbl(' + kind + '[0-9]+)"', 'g'),
        ),
      ]
        .map((m) => m[1])
        .filter((k) => field(k));
      return keys.length ? keys.reduce((n, k) => n + amount(k), 0) : null;
    };
    const land = components('Land'),
      building = components('Building');
    if (
      land !== null &&
      building !== null &&
      Math.abs(land + building - amount('MarketVal')) > 1
    )
      throw invalidSourceRecord;
    const millage = (k) => {
      const raw = field(k).split('/')[1]?.trim();
      if (!raw) return 0;
      if (!/^\d+(?:\.\d*)?$/.test(raw)) throw Error('Invalid levy');
      return Number(raw);
    };
    const key = 'tax_' + row,
      file = 'file_' + row;
    // Total Taxes can include late collection costs and penalties. Keep the annual bill, including regular fees.
    const net =
      amount('TotalTaxes') -
      (field('Penalty') ? amount('Penalty') : 0) -
      (field('Cost') ? amount('Cost') : 0);
    const charges = ['CountyTax', 'CityTax', 'Fees'].reduce(
      (n, k) => n + amount(k),
      0,
    );
    const credits = ['Residential', 'Homestead', 'Other', 'LocalOpts'].reduce(
      (n, k) => n + amount(k),
      0,
    );
    if (Math.abs(charges - credits - net) > 0.005)
      throw Error('Inconsistent annual taxes for ' + year);
    await emit('tax', key, {
      tax_year: +year,
      property_land_amount: land,
      property_building_amount: building,
      property_assessed_value_amount: amount('Assmt'),
      property_market_value_amount: amount('MarketVal'),
      yearly_tax_amount: Math.round(net * 100) / 100,
      millage_rate:
        Math.round((millage('District') + millage('City')) * 10000) / 10000 ||
        null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    });
    await link('property_has_tax', 'property', key);
    // The receipt itemizes tax credits, not deductions from the assessed base.
    if (field('Residential') && amount('Residential') > 0) {
      await emit('tax_exemption', 'tax_exemption_residential_' + row, {
        tax_year: +year,
        exemption_value: amount('Residential'),
        exemption_type: null,
      });
    }
    if (field('Homestead') && amount('Homestead') > 0) {
      await emit('tax_exemption', 'tax_exemption_' + row, {
        tax_year: +year,
        exemption_type: 'Homestead',
        exemption_value: amount('Homestead'),
      });
    }
    await emit('file', file, {
      name: 'Kershaw County real estate tax receipt ' + receipt,
      original_url: url + '?receiptNo=' + receipt + '&recID=' + rec,
    });
    await link('property_has_file', 'property', file);

    const notice = html.match(
      /href="([^"]+)" id="ctl00_MainContent_SavePdfLink"/,
    )?.[1];
    if (notice) {
      const ref = notice.match(/^PDF\/(\d+_\d+)\/\1_(\d+)_\d+_(\d{8})\.pdf$/);
      if (
        !ref ||
        ref[2] !== receipt ||
        !html.includes(
          'src="' +
            notice +
            '" id="ctl00_MainContent_PdfBillPresentmentIFrame"',
        )
      )
        throw invalidSourceRecord;
      const noticeFile = 'file_notice_' + row;
      await emit('file', noticeFile, {
        name: 'Kershaw County property tax notice ' + receipt,
        file_format: 'pdf',
        original_url: url.slice(0, url.lastIndexOf('/') + 1) + notice,
      });
      await link('property_has_file', 'property', noticeFile);
    }
  }
  if (acres) {
    await emit(
      'lot',
      'lot',
      {
        lot_size_acre: acres,
        lot_area_sqft: null,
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
      },
      acresSource,
    );
    await link('property_has_lot', 'property', 'lot');
  }
  if (!address) throw invalidSourceRecord;
  const directions = new Map();
  for (const { year, prior } of descriptions) {
    for (const [key, value] of Object.entries(prior)) {
      // Some older descriptions include a directional omitted on newer
      // bills. Preserve the dedicated situs and reject opposing directions.
      if (
        key === 'street_post_directional_text' ||
        key === 'street_pre_directional_text'
      ) {
        if (!value) continue;
        if (!directions.has(key)) directions.set(key, address[key] || value);
        if (directions.get(key) === value) continue;
      }
      if (value !== address[key])
        throw invalidSourceRecord;
    }
  }
  await emit('location', 'location', {
    latitude: null,
    longitude: null,
    township: null,
    range: null,
    section: null,
    block: null,
    lot: null,
  });
  await link('property_has_location', 'property', 'location');
  await link('property_has_address', 'property', 'normalized_address');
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
