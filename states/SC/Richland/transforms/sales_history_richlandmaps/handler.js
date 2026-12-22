import { load } from 'cheerio'

const clean = (s) => s.trim().toUpperCase().replace(/\s+/g, ' ')
function street(s) {
  const words = {
    STREET: 'ST',
    ROAD: 'RD',
    AVENUE: 'AVE',
    DRIVE: 'DR',
    LANE: 'LN',
    COURT: 'CT',
    BOULEVARD: 'BLVD',
    CIRCLE: 'CIR',
    TRAIL: 'TRL',
    PLACE: 'PL',
  }
  return clean(s)
    .replace(/\./g, '')
    .replace(/\b[A-Z]+$/, (w) => words[w] || w)
}
function address(line, city, state, zip) {
  const parts = street(line).split(' ')
  const number = parts.shift()
  const direction = /^(N|S|E|W|NE|NW|SE|SW)$/
  const pre = parts.length > 2 && direction.test(parts[0]) ? parts.shift() : null
  const post = parts.length > 1 && direction.test(parts.at(-1)) ? parts.pop() : null
  const suffix =
    'St Ave Way Ln Ct Dr Rd Hwy Blvd Cir Ter Trl Pl Pt Path Run Loop Pkwy Sq Aly Xing Cv Rdg Pass Bnd Grv Ext Walk Gln Hts'
      .split(' ')
      .find((v) => v.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  if (
    !/^\d+[A-Z]?$/.test(number) ||
    !parts.length ||
    !/[A-Z]/.test(parts.join(' ')) ||
    !/^[A-Z0-9 '\-]+$/.test(parts.join(' ')) ||
    /\b(?:APT|STE|UNIT|SUITE)\b|#/.test(line) ||
    !/^[A-Z '\-]+$/.test(city) ||
    !/^\d{5}(-\d{4})?$/.test(zip)
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: state,
    city_name: city,
    street_number: number,
    street_name: parts.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix ?? null,
    route_number: null,
    unit_identifier: null,
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
  }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const request = (name) => input.captures.captures.find((c) => c.name === name).request
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  async function source(name) {
    const key = 'source_http_request_' + name.replace(/-/g, '_')
    await writeJson(key, request(name))
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
    return key
  }
  async function emit(type, key, entity, src) {
    await writeJson(key, entity)
    await link(type + '_has_source_http_request', key, src)
  }
  const $ = load(await readCapture('parcel'), { xmlMode: true })
  if ($('Parcel').length !== 1) throw invalidSourceRecord;
  const field = (k) => {
    const el = $('Parcel > ' + k)
    if (el.length > 1) throw Error('Ambiguous GIS field ' + k)
    return el.text().trim()
  }
  const id = field('TMS'),
    site = street(field('Address'))
  const req = request('parcel')
  if (
    !/^R\d{5}-\d\d-\d\d[A-Z]?$/.test(id) ||
    field('OptedOut') !== '0' ||
    req.method !== 'GET' ||
    req.url !== 'https://richlandmaps.com/apps/api/GetParcelData.php' ||
    req.multiValueQueryString.taxId.join() !== id
  )
    throw invalidSourceRecord;
  // GIS supplies the city/ZIP in its situs slug. Never borrow mailing locality.
  const slug = clean(field('Zillow_Addr')).match(/^(\d+[A-Z]?)-(.+?)-([A-Z '\-]+)-SC-(\d{5})$/)
  if (
    !slug ||
    slug[1] !== field('Address_Nu') ||
    !Number.parseInt(slug[1], 10) ||
    !field('Address_Na') ||
    /\b(UNKNOWN|UNASSIGNED|UNAVAILABLE|NONE|NULL|TBD|VACANT|NO ADDRESS|N\/A|NOT AVAILABLE)\b/.test(
      site + ' ' + slug[3],
    ) ||
    !/^[A-Z][A-Z '\-]*$/.test(slug[3]) ||
    /\b(?:NA|UNNAMED|NOT ASSIGNED|NO NAME|NO SITUS|REDACTED|WITHHELD|ADDRESS UNKNOWN)\b/.test(
      site + ' ' + slug[3],
    ) ||
    /^(00000|99999)$/.test(slug[4]) ||
    street(slug[1] + ' ' + slug[2]) !== site ||
    street([field('Address_Nu'), field('Address_Di'), field('Address_Na')].join(' ')) !== site
  )
    throw invalidSourceRecord;
  const situs = { ...address(site, slug[3], 'SC', slug[4]), county_name: 'Richland' }
  const parcelSource = await source('parcel')
  await emit('normalized_address', 'normalized_address', situs, parcelSource)
  const legal =
    ['Legal_Desc', 'Legal_De_1', 'Legal_De_2', 'Legal_De_3']
      .map(field)
      .filter((x) => x && x !== 'NA')
      .join(' ') || null
  const year = Number(field('Bldg1_YrBu'))
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
  }
  if (Number.isInteger(year) && year >= 1000 && year < 9999) {
    property.property_structure_built_year = year
    property.build_status = 'Improved'
  }
  const sub = legal?.match(/#SU:?\s*([^#]+)(?:#|$)/)?.[1].trim()
  if (sub) property.subdivision = sub
  const zoning = [field('Zoning_Pri'), field('Zoning_Sec')].filter(Boolean).join(', ')
  if (zoning) property.zoning = zoning
  await emit('property', 'property', property, parcelSource)
  await link('property_has_address', 'property', 'normalized_address')
  const location = {
    lot: legal?.match(/^LOT\s+([\w-]+)/i)?.[1] ?? null,
    block: legal?.match(/\bBLOCK\s+([\w-]+)/i)?.[1] ?? null,
    township: null,
    section: null,
    range: null,
  }
  await emit('location', 'location', location, parcelSource)
  await link('property_has_location', 'property', 'location')
  await emit(
    'file',
    'file',
    { name: 'Richland GIS parcel transfer history', original_url: req.url + '?taxId=' + id },
    parcelSource,
  )
  await link('property_has_file', 'property', 'file')
  // MarkSeries is not chronological. Preserve each transfer, including
  // nominal amounts. A zero with no qualification supplies only a date.
  const series = field('MarkSeries')
  const sales = (series ? series.split('‡') : [])
    .map((text) => {
      const fields = text.split('†')
      const [date, price, code] = fields
      const parts = date.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)
      if (fields.length !== 3 || !parts || !/^\d+(?:\.\d+)?$/.test(price))
        throw invalidSourceRecord;
      const iso = [parts[3], parts[1].padStart(2, '0'), parts[2].padStart(2, '0')].join('-')
      if (new Date(iso + 'T00:00:00Z').toISOString().slice(0, 10) !== iso)
        throw invalidSourceRecord;
      const item = { ownership_transfer_date: iso }
      if (Number(price) > 0) item.purchase_price_amount = Number(price)
      if (code === 'Q') item.sale_type = 'TypicallyMotivated'
      return item
    })
    .sort((a, b) => b.ownership_transfer_date.localeCompare(a.ownership_transfer_date))
  const lastDate = field('Last_Sale_')
  const lastPrice = field('Last_Sale1').replace(/[$,]/g, '')
  if (lastDate && lastDate !== 'NA') {
    if (!sales.length) throw noPublishedTransfer;
    const date = new Date(lastDate + ' UTC').toISOString().slice(0, 10)
    if (
      date !== sales[0].ownership_transfer_date ||
      !sales.some(
        (sale) =>
          sale.ownership_transfer_date === date &&
          (!lastPrice || lastPrice === 'NA' || (sale.purchase_price_amount ?? 0) === Number(lastPrice)),
      )
    )
      throw invalidSourceRecord;
  }
  if (!sales.length) throw noPublishedTransfer;
  for (const [i, sale] of sales.entries()) {
    const key = 'sales_history_' + (i + 1)
    await emit('sales_history', key, sale, parcelSource)
    if (i === 0) {
      await link('property_has_sales_history', 'property', key)
      await link('sales_history_has_file', key, 'file')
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
  const other = new Set(["layer"])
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
