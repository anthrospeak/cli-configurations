const base = 'https://taxcama.dconc.gov/camapwa/'
function parcel(summary, selector, id) {
  function label(name) {
    const matches = [...summary.matchAll(new RegExp('id="ctl00_PageHeader1_' + name + '"[^>]*>([^<]*)<', 'g'))]
    if (matches.length !== 1) throw Error('Missing or ambiguous parcel ' + name)
    return matches[0][1].trim()
  }
  const keys = [...summary.matchAll(/href="DeedDetails\.aspx\?PARCELPK=(\d+)"/g)]
  const reid = label('ReidLabelInfo')
  const pin = label('PinLabelInfo').replace(/-/g,'')
  const year = label('TaxYear')
  if (!summary.includes('Durham County Real Property Data') || !/^[1-9]\d{0,8}$/.test(reid) ||
      !/^\d{10}(?:\d{3})?$/.test(pin) || keys.length !== 1 || !/^20\d\d$/.test(year) ||
      (selector === 'PIN' ? pin : reid) !== id)
    throw invalidSourceRecord;
  return {reid,pin,year:Number(year),pk:keys[0][1],street:label('LocationAddressLabelInfo')}
}
function card(text, s) {
  const rows = [...text.matchAll(/^\s*var header = (\{.*\});\s*$/gm)]
  if (rows.length !== 1) throw invalidSourceRecord;
  const p = JSON.parse(rows[0][1])
  const street = [p.PhyaddrStrNum,p.PhyaddrDirPfx,p.PhyaddrStr,p.PhyaddrStrType,p.PhyaddrStrSfx].filter(Boolean).join(' ')
  if (p.IsPending !== false || p.Reid !== s.reid || p.Pin !== p.PinMap+p.PinBlock+p.PinLot ||
      (p.PinExt === '000' ? p.Pin : p.Pin+p.PinExt) !== s.pin || String(p.ParcelPk) !== s.pk ||
      !p.PhyaddrStr || !p.PhyaddrCity || !p.PhyaddrZip || p.PhyaddrState !== 'NC' ||
      p.LocationAddr !== s.street || street !== s.street || p.PhyaddrStrMisc)
    throw invalidSourceRecord;
  return p
}
const clean = s => String(s ?? '').trim().toUpperCase().replace(/\s+/g, ' ')
const title = s => s ? s.toLowerCase().replace(/(^|[ '-])[a-z]/g, c => c.toUpperCase()) : null
function checkText(s) {
  if (!/[A-Z]/.test(clean(s)) || /\b(UNKNOWN|UNASSIGNED|UNNAMED|UNAVAILABLE|NONE|NULL|NOT ASSIGNED|NO (ADDRESS|STREET|SITUS)|N\/?A|TBD|VACANT|PENDING|NOT AVAILABLE|NOT APPLICABLE|UNDETERMINED|PO BOX)\b/.test(clean(s)))
    throw invalidSourceRecord;
}
function address(num, pre, street, type, post, unit, city, state, zip, plus) {
  checkText(street)
  checkText(city)
  if (!/^[1-9]\d*[A-Z]?$/.test(num) || !/^[A-Z '-]+$/.test(city) || state !== 'NC' ||
      !/^2[78]\d{3}$/.test(zip) || (plus && !/^\d{4}$/.test(plus)) ||
      [pre,post].some(d => d && !/^(N|E|S|W|NE|NW|SE|SW)$/.test(d)))
    throw Error('Invalid Durham situs')
  return {
    street_number: num, street_pre_directional_text: pre || null, street_name: street,
    street_suffix_type: title(type), street_post_directional_text: post || null, unit_identifier: unit || null,
    city_name: city, county_name: 'Durham', state_code: state, country_code: 'US', postal_code: zip,
    plus_four_postal_code: plus || null, route_number: null,
  }
}
async function graph({input, writeJson, writeRelationship}, primary) {
  const key = n => 'source_http_request_' + n.replace(/-/g,'_')
  const link = (type,from,to) => writeRelationship({type,from,to,name:'rel_'+from+'_'+to})
  const requests = new Map()
  for (const {name,request} of input.captures.captures) {
    if (requests.has(name)) throw Error('Duplicate capture')
    requests.set(name,request)
    await writeJson(key(name),request)
    await link('source_http_request_has_source_document',key(name),input.capture_documents[name])
  }
  async function entity(type,data,name=type,source=primary) {
    await writeJson(name,data)
    await link(type+'_has_source_http_request',name,key(source))
    return name
  }
  return {link,entity,key,requests}
}
function location(description) {
  return {township:null,range:null,section:null,block:/\bBLK[:#]([A-Z0-9-]+)/.exec(description)?.[1] || null,
    lot:/\bLT#([A-Z0-9-]+)/.exec(description)?.[1] || null}
}

function extract(text,pattern) {
  const rows = [...text.matchAll(pattern)]
  if (rows.length !== 1) throw invalidSourceRecord;
  return JSON.parse(rows[0][1])
}
async function context(h) {
  const g = await graph(h,'prc')
  const {link,entity,key,requests} = g
  const summary = requests.get('summary'), prc = requests.get('prc')
  const q = summary?.multiValueQueryString
  const selector = Object.keys(q || {}).join()
  const id = q?.[selector]?.[0]
  if (requests.size !== 2 || summary?.url !== base+'PropertySummary.aspx' || summary.method !== 'GET' ||
      !['PIN','REID'].includes(selector) || q[selector].length !== 1 ||
      prc?.url !== base+'PrintPRC.aspx' || prc.method !== 'GET') throw invalidSourceRecord;
  const body = await h.readCapture('summary')
  const s = parcel(body,selector,id)
  if (prc.multiValueQueryString?.PARCELPK?.join() !== s.pk) throw Error('Wrong print card')
  const text = await h.readCapture('prc')
  const p = card(text,s)
  const cards = extract(text,/^\s*var sections = \{Buildings:(\[.*\]),\s*Header:/gm)
  const header = extract(text,/^\s*var sections = \{Buildings:.*,\s*Header: (\{.*\}) \}\s*;?\s*$/gm)
  if (JSON.stringify(header) !== JSON.stringify(p) || cards.length !== p.NumBuildings ||
      cards.some(c => c.IsSectioned || c.Building?.Reid !== p.Reid || c.Building.ParcelPk !== p.ParcelPk ||
        clean(c.Building.BldgAddr) !== clean(p.LocationAddr)))
    throw Error('Conflicting card or building')
  const b = cards.length === 1 ? cards[0].Building : null
  const addr = address(p.PhyaddrStrNum,p.PhyaddrDirPfx,p.PhyaddrStr,p.PhyaddrStrType,p.PhyaddrStrSfx,null,
    p.PhyaddrCity,p.PhyaddrState,p.PhyaddrZip,p.PhyaddrPlus)
  if (/\b(?:UNIT|APT|STE|SUITE)\b|#/.test(p.PhyaddrStr) || !/^[A-Z]+$/.test(p.PhyaddrStrType))
    throw invalidSourceRecord;
  await entity('normalized_address',addr)
  await link('normalized_address_has_source_http_request','normalized_address',key('summary'))
  const data = {parcel_identifier:p.Reid,property_legal_description_text:p.PropertyDescr || null,
    property_type:cards.length?'Building':'LandParcel',zoning:p.Zoning || null}
  if (/^(VAC )?RES\//.test(p.LandClass)) data.property_usage_type='Residential'
  if (b) {
    if (b.Units > 0) data.number_of_units = b.Units
    if (/^[12]\d{3}$/.test(b.YearBuilt)) data.property_structure_built_year = b.YearBuilt
    if (/^[12]\d{3}$/.test(b.EffYear)) data.property_effective_built_year = Number(b.EffYear)
    if (b.IncompleteCode === '100') data.build_status = 'Improved'
  }
  await entity('property',data)
  await link('property_has_source_http_request','property',key('summary'))
  await link('property_has_address','property','normalized_address')
  await entity('location',location(p.PropertyDescr))
  await link('property_has_location','property','location')
  await entity('file',{name:'Durham property card '+p.Reid,original_url:base+'PrintPRC.aspx?PARCELPK='+s.pk})
  await link('property_has_file','property','file')
  return {...g,p,b,s,text,body}
}

function dateOf(value) {
  const date = value?.slice(0,10)
  if (!/^\d{4}-\d\d-\d\d$/.test(date) || date <= '1900-01-01' ||
      new Date(date).toISOString().slice(0,10) !== date) throw invalidSourceRecord;
  return date
}
function transfers({text,p}) {
  const deeds = extract(text,/^\s*var deeds = (\[.*\]);\s*$/gm)
  const current = deeds.filter(d => d.Status === 'C')
  if (current.length !== 1 || current[0].Book !== p.DeedBook || current[0].Page !== p.DeedPage ||
      current[0].DeedDate !== p.DeedDate || clean(current[0].OwnerName.replace(/\s*\/\s*/g,';')) !== clean(p.PropertyOwner))
    throw Error('Unconfirmed current deed')
  const rows = []
  for (const [i,d] of deeds.entries()) {
    if (d.Reid !== p.Reid || d.Seq !== i || !Number.isFinite(d.SalePrice) || d.SalePrice < 0)
      throw Error('Invalid ownership history')
    // Conversion dates describe the system migration, not an ownership change.
    if (['CONVERT-CO/EFFECTIVE','SPL-SPLIT-PARCEL(S)'].includes(d.DeedType)) continue
    if (!['WAR-WARRANTY-DEED','EST-ESTATES','QCD-QUIT-CLAIM-DEED',
          'TRD-TRUSTEES-DEED','NWR-NON-WARRANT-DEED','DEED-MIGRATION-DEED'].includes(d.DeedType))
      throw invalidSourceRecord;
    const date = dateOf(d.DeedDate)
    const [year,month,day] = date.split('-')
    if (d.DeedDateString !== Number(month)+'/'+Number(day)+'/'+year ||
        rows.some(r => r.deed.Book === d.Book && r.deed.Page === d.Page && r.date === date))
      throw invalidSourceRecord;
    rows.push({date,price:d.SalePrice || null,deed:d})
  }
  for (const prefix of ['PkgSale','LandSale']) {
    const value = p[prefix+'Date'], price = p[prefix+'Price']
    if (!price && value === '0001-01-01T00:00:00') continue
    const date = dateOf(value)
    const matches = rows.filter(t => t.date === date)
    if (matches.length > 1 || !Number.isFinite(price) || price < 0) throw invalidSourceRecord;
    if (!matches.length) rows.push({date,price:price || null})
    else if (price && matches[0].price && matches[0].price !== price) throw invalidSourceRecord;
    else if (price) matches[0].price = price
  }
  return rows.sort((a,b) => a.date < b.date ? 1 : a.date > b.date ? -1 : 0)
}

async function mapPreparedRecord(h) {
  const ctx = await context(h)
  const rows = transfers(ctx)
  if (!rows.length) throw invalidSourceRecord;
  for (const [i,t] of rows.entries()) {
    const sale = await ctx.entity('sales_history',{ownership_transfer_date:t.date,purchase_price_amount:t.price ?? undefined},'sales_history_'+i)
    // The group permits only one direct property edge and one file edge.
    if (!i) {
      await ctx.link('property_has_sales_history','property',sale)
      await ctx.link('sales_history_has_file',sale,'file')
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
