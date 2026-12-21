import * as cheerio from 'cheerio';
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ');
const upper = (v) => clean(v).toUpperCase();
const street = (v) => upper(v).replace(/ (?:STE |UNIT |APT |#\s*)/, ' #');
function validSite(site, city) {
  return (
    /^[1-9]\d*[A-Z]? [A-Z0-9 #.'-]+$/.test(site) &&
    /^[A-Z][A-Z '-]*$/.test(city) &&
    !/\b(?:UNKNOWN|UNASSIGNED|NONE|NULL|VACANT|TBD|UNAVAILABLE|UNDETERMINED|PENDING|NA|NOT ASSIGNED|NO (?:SITUS|ADDRESS)|ADDRESS UNKNOWN)\b/.test(
      site + ' ' + city,
    ) &&
    !/\b(?:PO BOX|P O BOX)\b/.test(site) &&
    (!site.includes('#') ||
      (/ #([A-Z0-9-]+)$/.test(site) && site.indexOf('#') === site.lastIndexOf('#')))
  );
}
function address(site, city, zip, state = 'CO', county = 'Arapahoe') {
  const parts = street(site).split(' ');
  const number = parts.shift();
  const unit = parts.at(-1)?.startsWith('#') ? parts.pop().slice(1) : null;
  const dir = /^(?:N|E|S|W|NE|NW|SE|SW)$/;
  const pre = dir.test(parts[0]) ? parts.shift() : null;
  const post = dir.test(parts.at(-1)) ? parts.pop() : null;
  const suffix =
    'Aly Ave Blvd Cir Ct Dr Hwy Ln Loop Pkwy Pl Rd St Ter Trl Way Path Pass Pt Run Vw Xing Grv Sq Cv Cres'
      .split(' ')
      .find((x) => x.toUpperCase() === parts.at(-1));
  if (suffix) parts.pop();
  if (
    /\b(?:NOT AVAILABLE|NOT APPLICABLE|UNDEVELOPED|NO NAME|UNNAMED|UNDETERMINED|MULTIPLE|VARIOUS|TBA|TBD|UNADDRESSED|NO STREET|NO ADDRESS|NOT ASSIGNED|TO BE DETERMINED|UNDEFINED|REDACTED|WITHHELD)\b/.test(
      upper(site) + ' ' + upper(city),
    ) ||
    parts.some((v) => /^(?:UNIT|APT|STE|SUITE)$/.test(v))
  )
    throw invalidSourceRecord;
  const postal = clean(zip).match(/^(\d{5})(?:-(\d{4}))?$/);
  if (
    !/^\d+[A-Z]?$/.test(number) ||
    !validSite(street(site), upper(city)) ||
    !parts.length ||
    !/[A-Z]/.test(parts.join(' ')) ||
    parts.some((v) => dir.test(v) || v.includes('#')) ||
    (zip != null && !postal)
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: state,
    ...(county ? { county_name: county } : {}),
    city_name: upper(city),
    postal_code: postal?.[1] ?? null,
    plus_four_postal_code: postal?.[2] ?? null,
    street_number: number,
    street_pre_directional_text: pre,
    street_name: parts.join(' '),
    street_suffix_type: suffix ?? null,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
  };
}
function amount(s) {
  const v = clean(s).replace(/^\$/, '');
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(v)) throw Error('Unexpected number ' + s);
  return Number(v.replace(/,/g, ''));
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures;
  const requests = new Map();
  let seq = 0;
  async function link(type, from, to) {
    await writeRelationship({ type, from, to, name: 'rel_' + ++seq });
  }
  for (const c of captures) {
    if (requests.has(c.name)) throw Error('Duplicate source');
    const key = 'source_http_request_' + requests.size;
    await writeJson(key, c.request);
    requests.set(c.name, key);
  }
  async function entity(type, name, data, ...keys) {
    await writeJson(name, data);
    for (const key of keys) {
      if (!requests.has(key)) throw Error('Missing source ' + key);
      await link(type + '_has_source_http_request', name, requests.get(key));
    }
  }
  const request = (key) => captures.find((c) => c.name === key)?.request;

  if (captures.length !== 2) throw invalidSourceRecord;
  const years = [];
  let pin, id;
  for (const [key, page] of [
    ['bill', 'ReReport.aspx'],
    ['prior', 'PrevYear.aspx'],
  ]) {
    const req = request(key);
    const html = cheerio.load(await readCapture(key));
    const field = (k) => {
      const node = html('#ContentPlaceHolder1_lbl' + k);
      if (node.length > 1) throw Error('Duplicate ' + k);
      return clean(node.text());
    };
    if (key === 'bill') {
      id = field('AIN');
      pin = field('PIN');
    }
    const title = field('Payable').match(/^Property Taxes for (\d{4}) Payable (\d{4})$/);
    if (
      !title ||
      +title[2] !== +title[1] + 1 ||
      !/^\d{4}-\d{2}-\d-\d{2}-\d{3}$/.test(id) ||
      !/^03\d{7}$/.test(pin) ||
      req?.url !== 'https://taxsearch.arapahoegov.com/' + page ||
      req.method !== 'GET' ||
      req.multiValueQueryString?.PIN?.length !== 1 ||
      req.multiValueQueryString.PIN[0] !== pin ||
      field('PIN') !== pin ||
      field('AIN') !== id
    )
      throw invalidSourceRecord;
    if (key === 'bill') {
      const site = address(field('Address'), field('City'));
      await entity('normalized_address', 'normalized_address', site, key);
      await entity(
        'property',
        'property',
        {
          parcel_identifier: id,
          property_type: 'LandParcel',
          property_legal_description_text: null,
        },
        key,
      );
      await link('property_has_address', 'property', 'normalized_address');
      // Tax requires a location link. Neither bill publishes plat or survey details.
      await entity(
        'location',
        'location',
        { block: null, section: null, township: null, range: null },
        key,
      );
      await link('property_has_location', 'property', 'location');
    } else if (field('Address') || field('City')) throw invalidSourceRecord;
    // Use assessed tax before separate fees, payments, interest or assessments.
    const tax = {
      tax_year: +title[1],
      property_building_amount: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
      yearly_tax_amount: amount(field('OrigTaxAmt')),
      millage_rate: Number(
        (1000 * amount(field(key === 'bill' ? 'Milllevy' : 'TaxRate'))).toFixed(6),
      ),
    };
    if (key === 'bill') {
      const first = field('FirstAssmtTax'),
        second = field('SecondAssmtTax');
      if (
        first &&
        second &&
        Math.abs(amount(first) + amount(second) - tax.yearly_tax_amount) > 0.001
      )
        throw invalidSourceRecord;
      tax.property_taxable_value_amount = amount(field('TaxableValue'));
      if (field('TaxableSchoolValue'))
        tax.school_taxable_value_amount = amount(field('TaxableSchoolValue'));
    }

    years.push(tax.tax_year);
    const name = 'tax_' + tax.tax_year;
    await entity('tax', name, tax, key);
    await link('property_has_tax', 'property', name);
    const file = 'file_' + tax.tax_year;
    await entity(
      'file',
      file,
      { name: 'Arapahoe County tax detail ' + tax.tax_year, original_url: req.url + '?PIN=' + pin },
      key,
    );
    await link('property_has_file', 'property', file);
    await link('tax_has_file', name, file);
  }
  if (years[0] !== years[1] + 1) throw invalidSourceRecord;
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
