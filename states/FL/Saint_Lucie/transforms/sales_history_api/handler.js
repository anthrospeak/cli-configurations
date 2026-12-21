const tables = ['sale']
const optional = []
const api = 'https://api.paslc.gov/recordcarddata/api/re/'
function parcel(v) {
  const m = typeof v === 'string' && /^(\d{4})-?(\d{3})-?(\d{4})-?(\d{3})[-/]?(\d)$/.exec(v)
  if (!m || /^0+$/.test(m.slice(1).join(''))) throw Error('Expected a Saint Lucie parcel identifier')
  return m.slice(1).join('-')
}
function account(index, id) {
  if (
    index?.ParcelID !== id ||
    index.IsPersonalPropertyFlag !== false ||
    !Number.isSafeInteger(index.PropertyID) ||
    index.PropertyID <= 0 ||
    index.AccountNumber !== index.PropertyID ||
    !Number.isInteger(index.YearID) ||
    index.YearID < 1900
  )
    throw invalidSourceRecord;
  return String(index.PropertyID)
}
const clean = (v) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').toUpperCase() : '')
function situs(card) {
  const line = clean(card.SiteAddress),
    city = clean(card.SiteCity)
  const m =
    /^([1-9]\d*[A-Z]?) (?:(NE|NW|SE|SW|N|S|E|W) )?([A-Z0-9 '\-]+?) (RD|ST|TER|AVE|AV|CT|BLVD|DR|PL|WAY|LN|CIR|PKWY|TRL|HWY|SQ|LOOP|RUN|TRCE|CV|PATH|PT|PLZ|XING|WALK|BND|VW|LNDG|VIS|ISLE|KY|PASS)(?: (NE|NW|SE|SW|N|S|E|W))?(?: (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9-]+))?$/.exec(
      line,
    )
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    !/^[A-Z][A-Z '\-]+$/.test(city) ||
    /\b(?:UNIT|STE|SUITE|APT|PO BOX|LOT|BLDG)\b/.test(m[3]) ||
    /\b(?:UNKNOWN|NONE|NULL|NA|UNASSIGNED|UNAVAILABLE|NOT AVAILABLE|NO ADDRESS|NO SITUS|VACANT|PENDING|TBD|WITHHELD|REDACTED|EXEMPT|CONFIDENTIAL|TEST|UNNAMED)\b/.test(
      line + ' ' + city,
    ) ||
    (m[6] && /^[-0]+$/.test(m[6])) ||
    clean(card.SiteAddress2)
  )
    throw invalidSourceRecord;
  const suffix = m[4] === 'AV' ? 'AVE' : m[4]
  // Zip, City, State and Street1 on the card belong to the mailing address.
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    city_name: city,
    county_name: 'St. Lucie',
    state_code: 'FL',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
    route_number: null,
  }
}
function check(rows, index) {
  const c = rows.baserecordcard?.[0]
  if (rows.baserecordcard?.length !== 1 || c.ParcelID !== index.ParcelID)
    throw invalidSourceRecord;
  for (const [key, values] of Object.entries(rows)) {
    const ids = new Set()
    if (!Array.isArray(values) || !values.length) throw Error('Missing ' + key)
    for (const r of values) {
      if (
        r.PropertyID !== index.PropertyID ||
        !Number.isInteger(r.YearID) ||
        r.YearID < 1800 ||
        r.YearID > index.YearID ||
        (!['assessmentvalue', 'exemption'].includes(key) && r.YearID !== index.YearID) ||
        !Number.isSafeInteger(r.RowID) ||
        ids.has(r.RowID)
      )
        throw Error('Wrong account, year or repeated row in ' + key)
      ids.add(r.RowID)
    }
  }
  return situs(c)
}

function date(v) {
  if (
    !/^\d{4}-\d\d-\d\dT00:00:00$/.test(v) ||
    new Date(v + 'Z').toISOString().slice(0, 10) !== v.slice(0, 10)
  )
    throw invalidSourceRecord;
  return v.slice(0, 10)
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const req = {},
    rows = {}
  const index = JSON.parse(await readCapture('propertyindex'))
  const id = parcel(index.ParcelID),
    key = account(index, id)
  for (const capture of input.captures.captures) {
    const { request: r, name } = capture
    if (
      !['propertyindex', 'baserecordcard', ...tables].includes(name) ||
      req[name] ||
      r.method !== 'GET' ||
      r.url !== api + name + '/' + (name === 'propertyindex' ? id.replace(/-/g, '') : key) ||
      Object.keys(r.multiValueQueryString || {}).length
    )
      throw invalidSourceRecord;
    req[name] = r
    if (name !== 'propertyindex') rows[name] = JSON.parse(await readCapture(name))
  }
  if (!req.propertyindex || tables.some((t) => !optional.includes(t) && !rows[t]))
    throw invalidSourceRecord;
  const site = check(rows, index),
    card = rows.baserecordcard[0]
  if (
    /\b(?:UNK|UNDETERMINED|UNDEFINED|NOT ASSIGNED|NO SITE|NO STREET|NOT PROVIDED|NOT APPLICABLE|UNINCORPORATED|MULTIPLE|RESTRICTED)\b/.test(
      site.street_name + ' ' + site.city_name + ' ' + (site.unit_identifier || ''),
    ) ||
    /\b(?:ST|AVE|DR|RD|CT|BLVD|LN|TER) \d+\b/.test(site.street_name)
  )
    throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ name: 'rel_' + from + '_to_' + to, type, from, to })
  const source = (k) => 'source_http_request_' + k
  for (const [k, r] of Object.entries(req)) {
    await writeJson(source(k), r)
    await link('source_http_request_has_source_document', source(k), input.capture_documents[k])
  }
  async function emit(name, values, ...keys) {
    await writeJson(name, values)
    for (const k of keys)
      await link(name.replace(/_\d+$/, '') + '_has_source_http_request', name, source(k))
  }
  const base = 'baserecordcard'
  const single = card.LUC === '0100'
  const property = {
    parcel_identifier: id,
    property_type: single ? 'SingleFamily' : 'LandParcel',
    property_usage_type: single ? 'Residential' : undefined,
    property_legal_description_text: card.LegalDescription?.trim() || null,
    zoning: card.Zoning?.trim() || undefined,
  }
  await emit('property', property, base, 'propertyindex')
  const legal = clean(card.LegalDescription)
  const parts = /^(\d{1,2})\/(\d+[NS])\/(\d+[EW])$/.exec(card.SecTnRng)
  const block = legal.match(/\b(?:BLK|BLOCK) ([A-Z0-9-]+)\b/)?.[1]
  const lot =
    legal.match(/\bLOTS?\b/g)?.length !== 1 || /\b(?:FT|FEET|PART|PORTION) OF LOT\b/.test(legal)
      ? undefined
      : legal.match(/\bLOT ([A-Z0-9-]+)\b(?! (?:AND|THRU|TO)\b)/)?.[1]
  if (parts || block || lot) {
    await emit(
      'location',
      {
        section: parts?.[1] || null,
        township: parts?.[2] || null,
        range: parts?.[3] || null,
        block: block || null,
        lot: lot || null,
      },
      base,
    )
    await link('property_has_location', 'property', 'location')
  }
  await emit('normalized_address', site, base)
  await link('property_has_address', 'property', 'normalized_address')
  async function file(table, label) {
    await emit(
      'file',
      { name: 'Saint Lucie Property Appraiser ' + label + ' ' + id, original_url: req[table].url },
      table,
    )
    await link('property_has_file', 'property', 'file')
  }

  await file('sale', 'transfer history')
  const sold = new Set()
  const sales = [...(rows.sale || [])]
    .filter(
      (r) =>
        !(
          r.SaleDate === '1900-01-01T00:00:00' &&
          r.SalePrice === 0 &&
          !clean(r.DeedType) &&
          !r.Book &&
          !r.Page &&
          !clean(r.Grantor) &&
          !clean(r.NALCode)
        ),
    )
    .sort((a, b) => a.SeqNumber - b.SeqNumber)
  for (const [i, r] of sales.entries()) {
    const item = 'sales_history_' + (i + 1),
      when = date(r.SaleDate)
    if (
      sold.has(r.SeqNumber) ||
      !Number.isInteger(r.SeqNumber) ||
      !Number.isFinite(r.SalePrice) ||
      r.SalePrice < 0 ||
      +when.slice(0, 4) > card.YearID ||
      (i && sales[i - 1].SaleDate < r.SaleDate)
    )
      throw invalidSourceRecord;
    sold.add(r.SeqNumber)
    await emit(
      item,
      {
        ownership_transfer_date: when,
        purchase_price_amount:
          r.SalePrice > 0 && !/2 \+ IDs/i.test(r.NALCodeDescription) ? r.SalePrice : undefined,
      },
      'sale',
    )

    // One direct sale and one sale-file link are allowed in Sales History.
    if (!i) {
      await link('property_has_sales_history', 'property', item)
      await link('sales_history_has_file', item, 'file')
    }
  }
  if (!sales.length) throw noPublishedTransfer;
}

const invalidSourceRecord = Symbol("invalidSourceRecord")
const noPublishedTransfer = Symbol("noPublishedTransfer")

async function transformReport(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["assessmentvalue","building","exemption","permit","sfyi","sketchsubarea","totalarea"])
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
    captures.push({ ...item, name })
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
