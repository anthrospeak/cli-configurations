const base = 'https://tax.brunsco.net/ITSNet/'
const clean = value => String(value ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
const valid = id => typeof id === 'string' && /^(?!0+$)\d{3}[A-Z0-9]{5,9}$/.test(id)
function amount(value) {
  if (!/^(?:[0-9]+|\d{1,3}(?:,\d{3})+)(?:\.\d\d)?$/.test(value)) throw Error('Missing or invalid amount')
  return Number(String(value).replace(/,/g, ''))
}
function fields(html, load) {
  const $ = load(html)
  const result = {}
  $('.info-row-label').each((_, el) => {
    const key = clean($(el).text()).replace(/ *:$/, '')
    if (Object.hasOwn(result, key)) throw Error('Duplicate field ' + key)
    result[key] = clean($(el).next('.info-row-text').text())
  })
  return result
}
function table(data) {
  if (!Array.isArray(data.rows) || data.rows.length !== data.numRecords || data.total > 1 ||
      data.rows.some(r => !Array.isArray(r.cell))) throw Error('Incomplete ITSNet table')
  return data.rows
}
const unknown = /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|TBD|VACANT|NONE|NULL|NA|N\/A|NO NAME|NO ADDRESS|NO SITUS|NOT ASSIGNED|UNDEFINED|NOT AVAILABLE|MULTIPLE|AND|OR|PO BOX|P O BOX)\b/
const suffixes = 'Rd Ln Ct Blvd Ave St Ter Cir Hwy Dr Pkwy Pl Trl Loop Way Run Path Walk Xing Rdg Trce Aly Sq Pt Ext Cv Bnd Drs Grv Lndg Pass Park Brg Gln Lk Vw Crk Hbr Row'.split(' ')
function address(raw) {
  // ITSNet prints postal city before ZIP and taxing jurisdiction after ZIP.
  const line = clean(raw)
  const m = /^(\d+[A-Z]?) (.+?) (\d{5})(?:-(\d{4}))?(?: [A-Z .'-]+)?$/.exec(line)
  if (!m || /^0+[A-Z]?$/.test(m[1]) || unknown.test(line) || /^(00000|99999)$/.test(m[3]))
    throw Error('Missing or ambiguous situs ' + line)
  const parts = m[2].split(' ')
  const dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const pre = dir.test(parts[0]) ? parts.shift() : null
  const i = parts.findLastIndex(p => suffixes.some(s => s.toUpperCase() === p))
  if (i < 1 || !/^[A-Z0-9 '-]+$/.test(parts.slice(0,i).join(' ')) ||
      /\b(?:UNIT|APT|STE|SUITE)\b/.test(parts.slice(0,i).join(' '))) throw Error('Ambiguous street')
  const suffix = suffixes.find(s => s.toUpperCase() === parts[i])
  const end = parts.slice(i+1)
  const post = dir.test(end[0]) ? end.shift() : null
  let unit = null
  if (/^(UNIT|STE|APT|SUITE|#)$/.test(end[0])) {
    end.shift()
    unit = end.shift() || ''
  } else if (end[0]?.startsWith('#')) unit = end.shift().slice(1)
  if (unit !== null && !/^(?!0+$)[A-Z0-9-]+$/.test(unit)) throw Error('Invalid unit')
  const city = end.join(' ')
  if (!/^[A-Z][A-Z '-]+$/.test(city) || /\b(?:APT|STE|UNIT|SUITE)\b/.test(city))
    throw Error('Ambiguous property city or unit')
  return { street_number:m[1], street_name:parts.slice(0,i).join(' '), street_suffix_type:suffix,
    street_pre_directional_text:pre, street_post_directional_text:post, unit_identifier:unit,
    city_name:city, postal_code:m[3], plus_four_postal_code:m[4] || null, county_name:'Brunswick',
    state_code:'NC', country_code:'US', route_number:null }
}
function checkStreet(raw, site) {
  if (!clean(raw)) return
  if (/\b\d{5}(?:-\d{4})?\b/.test(raw)) {
    if (JSON.stringify(address(raw)) !== JSON.stringify(site)) throw Error('Conflicting situs')
    return
  }
  // Legacy rows sometimes end with a two-letter district code.
  const street = clean([site.street_number, site.street_pre_directional_text, site.street_name,
    site.street_suffix_type, site.street_post_directional_text].filter(Boolean).join(' '))
  // Some historic addresses clip the suffix to two characters. Only an exact
  // prefix ending within a suffix, on an exact parcel ID, can corroborate a full
  // site already printed on the current record for this parcel.
  const legacy = clean(raw)
  if (!site.unit_identifier && !site.street_post_directional_text &&
      legacy.length === 19 && street.startsWith(legacy) &&
      legacy.split(' ').length === street.split(' ').length &&
      legacy.split(' ').at(-1).length >= 2 && street.length === legacy.length+1) return
  const rest = legacy.slice(street.length)
  if (site.unit_identifier || !clean(raw).startsWith(street) ||
      (rest && !/^ [A-Z]{2}$/.test(rest)) || /^ (?:NE|NW|SE|SW)$/.test(rest))
    throw Error('Conflicting legacy street or unit ' + raw)
}
async function collect(id,read,load) {
  const form = await read('search','TaxBillSearch/GetSearchTablePartial/',{ParcelNumber:id,ParcelSearch:'true'})
  if (!form.includes('PopulateTable("TaxBillSearch"')) throw Error('Expected tax bill search')
  const rows = table(JSON.parse(await read('bills','TaxBillSearch/GetSearchTableData',
    {Page:1,NumRows:100,Table:'TaxBillSearch'})))
  if (!rows.length) throw Error('No bills')
  rows.sort((a,b) => Number(b.cell[0]) - Number(a.cell[0]))
  const site = address(rows[0].cell[8])
  const taxes = []
  let legal
  for (const row of rows) {
    const [year,bill,account,,levy,,discovery,description,street] = row.cell
    if (!/^(19|20)\d\d$/.test(year) || !/^\d+$/.test(bill) || row.id !== year+'/'+bill ||
        discovery || taxes.some(t => t.tax_year === Number(year)) ||
        (description && description.split(/<br\s*\/?>/i)[0] !== id)) throw Error('Unexpected bill or parcel')
    const key = 'bill'+year
    const html = await read(key,'TaxBillSearch/ViewTaxBill',{taxYear:year,billNumber:bill})
    const b = fields(html,load)
    if (b['PARCEL NUMBER'] !== id || b['ACCOUNT NUMBER'] !== account ||
        b['YEAR-BILL NUMBER'] !== year+'-'+bill || amount(b['ORIGINAL LEVY']) !== amount(levy) ||
        (description && b.PIN && description.split(/<br\s*\/?>/i)[1] !== b.PIN))
      throw Error('Conflicting bill identity or levy ' + year)
    checkStreet(street,site)
    if (!taxes.length) legal = b['LEGAL DESCRIPTION'] || null
    const tax = {tax_year:Number(year), yearly_tax_amount:amount(levy),
      property_building_amount:amount(b['BUILDING VALUE']), property_land_amount:amount(b['LAND VALUE']),
      property_taxable_value_amount:amount(b['NET TAXABLE VALUATION']),
      property_exemption_amount:amount(b.EXEMPTION),
      monthly_tax_amount:null,period_start_date:null,period_end_date:null}
    // Parcel Value Total can include deferred value. Total Valuation is the
    // pre-exemption base on real-only bills, not a statement of market value.
    if (amount(b['PERSONAL VALUE']) === 0 && amount(b['TOTAL VALUATION']) ===
        tax.property_taxable_value_amount + tax.property_exemption_amount &&
        amount(b['TOTAL VALUATION']) === amount(b['TAXABLE VALUE'])) {
      tax.property_assessed_value_amount = amount(b['TOTAL VALUATION'])
    }
    taxes.push(tax)
  }
  return {site,legal,taxes}
}
async function acquireParcel({input, params, tools}) {
  const id = input?.parcel_id
  if (!valid(id) || Object.keys(input).join() !== 'parcel_id' || Object.keys(params || {}).length)
    throw Error('Expected only a Brunswick parcel_id string')
  async function read(name, path, json) {
    const r = await tools.http.request(json ? {method:'POST',url:base+path,json} : {method:'GET',url:base+path})
    if (r.status !== 200) throw Error(name + ' HTTP ' + r.status)
    if (/__VIEWSTATE|__RequestVerificationToken|captcha|sessionid|access_token|password/i.test(r.text()))
      throw Error('Unexpected stateful page')
    await tools.capture.save(name,r)
    return r.text()
  }
  await collect(id, read, tools.cheerio.load)
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
