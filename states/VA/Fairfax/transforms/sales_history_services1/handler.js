// Tables of the same Fairfax County DTA assessment record. PARID spacing is significant.
const tables = {
  legal: 'Legal_Data',
  parcel: 'Parcels_Data',
  sales: 'Sales_Data',
}
const base =
  'https://services1.arcgis.com/ioennV6PpG5Xodq0/arcgis/rest/services/Tax_Administration_Real_Estate_'
const endpoint = (name) => base + tables[name] + '/FeatureServer/0/query'
const validId = (id) =>
  typeof id === 'string' &&
  /^\d{4}[ T][A-Z0-9 -]{3,24}[A-Z0-9]$/.test(id) &&
  !/^0{4} /.test(id)
function check(data, name, id) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw invalidSourceRecord;
  const rows = data.features.map((f) => f.attributes)
  if (['legal', 'parcel', 'assessment'].includes(name) && rows.length !== 1)
    throw invalidSourceRecord;
  if (
    rows.some((r) => r.PARID !== id || !Number.isSafeInteger(r.OBJECTID)) ||
    new Set(rows.map((r) => r.OBJECTID)).size !== rows.length
  )
    throw invalidSourceRecord;
  return rows
}

const clean = (s) => s?.trim().replace(/\s+/g, ' ').toUpperCase() || ''
function address(r, legal, usage) {
  const city = clean(r.CITYNAME),
    street = clean(r.ADRSTR),
    zip = clean(r.ZIP1)
  const bad =
    /\b(?:UNKNOWN|UNK|UNNAMED|UNASSIGNED|UNAVAILABLE|UNDETERMINED|VACANT|VARIOUS|TBD|NONE|NULL|MULTIPLE|UNDEFINED|NO ADDRESS|NOT AVAILABLE|NOT ASSIGNED|PO BOX)\b/
  const number = String(r.ADRNO)
  if (
    !/^[1-9]\d{0,5}$/.test(number) ||
    clean(r.ADRPRE) ||
    !street ||
    /\b(?:ST|AVE|DR|LN|CT|RD|BLVD|CIR) \d+\b/.test(street) ||
    !/^[A-Z0-9 '-]+$/.test(street) ||
    !/[A-Z]/.test(street) ||
    bad.test(street) ||
    /\b(?:APT|UNIT|SUITE|STE)\b/.test(street) ||
    !city ||
    !/[A-Z]/.test(city) ||
    !/^[A-Z '-]+$/.test(city) ||
    bad.test(city) ||
    /^(?:CITY OF |.* CITY$)/.test(city) ||
    !/^(?:20|22)\d{3}(?:-\d{4})?$/.test(zip) ||
    !/^[1-9A-Z][A-Z0-9]{4}$/.test(clean(r.TAXDIST)) ||
    /\bCITY OF (FAIRFAX|FALLS CHURCH|ALEXANDRIA)\b/.test(clean(r.TAXDIST_DESC))
  )
    throw invalidSourceRecord;
  const suffix = clean(r.ADRSUF)
  const street_suffix_type =
    'Rds Blvd Lk Pike Ky Vw Curv Psge Ldg Mt Un Mdw Via Cor Kys Vl Pr Cv Isle Lgt Hbr Btm Hl Mews Hls Pnes Lgts Strm Hwy Trwy Skwy Is Est Vws Ave Exts Cvs Row Rte Fall Gtwy Wls Clb Frk Cpe Fwy Knls Rdg Jct Rst Spgs Cir Crst Expy Smt Trfy Cors Land Uns Jcts Ways Trl Way Trlr Aly Spg Pkwy Cmn Dr Grns Oval Cirs Pt Shls Vly Hts Clf Flt Mall Frds Cyn Lndg Mdws Rd Xrds Ter Prt Radl Grvs Rdgs Inlt Trak Byu Vlgs Ctr Ml Cts Arc Bnd Riv Flds Mtwy Msn Shrs Rue Crse Cres Anx Drs Sts Holw Vlg Prts Sta Fld Xrd Wall Tpke Ft Bg Knl Plz St Cswy Bgs Rnch Frks Ln Mtn Ctrs Orch Iss Brks Br Fls Trce Park Gdns Rpds Shl Lf Rpd Lcks Gln Pl Path Vis Lks Run Frg Brg Sqs Xing Pln Glns Blfs Plns Dl Clfs Ext Pass Gdn Brk Grn Mnr Cp Pne Spur Opas Upas Tunl Sq Lck Ests Shr Dm Mls Wl Mnrs Stra Frgs Frst Flts Ct Mtns Frd Nck Ramp Vlys Pts Bch Loop Byp Cmns Fry Walk Hbrs Dv Hvn Blf Grv Crk'
      .split(' ')
      .find((s) => s.toUpperCase() === suffix)
  const pre = clean(r.ADRDIR),
    post = clean(r.ADRSUF2)
  if (
    !street_suffix_type ||
    [pre, post].some((d) => d && !/^(?:[NS][EW]?|[EW])$/.test(d))
  )
    throw Error('Unsupported street type or direction')
  // A legal unit and a house number suffix are distinct unless explicitly corroborated.
  const extra = clean(r.ADRADD)
  const units = [
    ...legal.matchAll(/\b(?:UNIT|UN|APT|SUITE|STE)\s+#?([A-Z0-9-]+)\b/g),
  ].map((m) => m[1])
  if (
    new Set(units).size > 1 ||
    /\b(?:UNITS|APTS)\b|\b(?:UNIT|UN|APT|SUITE|STE)\s+#?[A-Z0-9-]+(?:[,&/]|\s+(?:&|AND|THRU|TO|\d+|[A-Z])\b)/.test(
      legal,
    )
  )
    throw invalidSourceRecord;
  const unit = units[0]
  if (
    unit &&
    (bad.test(unit) ||
      /^0+$/.test(unit) ||
      !/^([A-Z0-9]+-)*[A-Z0-9]+$/.test(unit))
  )
    throw invalidSourceRecord;
  if (
    (/\b(?:CONDO|CONDOMINIUM|APT|UNIT|UN|STE|SUITE)\b/.test(
      legal + ' ' + usage,
    ) &&
      !unit) ||
    (extra &&
      (!/^[A-Z]$/.test(extra) ||
        !unit ||
        (unit !== extra && unit !== number + '-' + extra)))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'VA',
    county_name: 'Fairfax',
    city_name: city,
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
    street_number: number,
    street_name: street,
    street_suffix_type,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
    route_number: null,
  }
}

async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const captures = input.captures.captures
  const id = captures
    .find((c) => c.name === 'legal')
    ?.request.multiValueQueryString.where[0].match(/^PARID='([^']+)'$/)?.[1]
  if (
    !validId(id) ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    ) ||
    captures.length !== Object.keys(tables).length
  )
    throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  const data = {}
  for (const name of Object.keys(tables)) {
    const request = captures.find((c) => c.name === name)?.request
    if (
      request?.url !== endpoint(name) ||
      request.method !== 'GET' ||
      request.multiValueQueryString.where?.length !== 1 ||
      request.multiValueQueryString.where[0] !== "PARID='" + id + "'" ||
      Object.keys(request.multiValueQueryString).length !== 4 ||
      request.multiValueQueryString.outFields?.join() !== '*' ||
      request.multiValueQueryString.returnGeometry?.join() !== 'false' ||
      request.multiValueQueryString.f?.join() !== 'json'
    )
      throw invalidSourceRecord;
    data[name] = check(JSON.parse(await readCapture(name)), name, id)
    const key = 'source_http_request_' + name
    await writeJson(key, request)
    await link(
      'source_http_request_has_source_document',
      key,
      input.capture_documents[name],
    )
  }
  const [l] = data.legal,
    [p] = data.parcel
  // The assessed values table carries its own finalized year, independently of the working roll.
  if (
    !Number.isInteger(l.TAXYR) ||
    l.TAXYR < 1900 ||
    Object.entries(data).some(
      ([name, rows]) =>
        !['assessment', 'dwelling'].includes(name) &&
        rows.some((r) => r.TAXYR !== l.TAXYR),
    )
  )
    throw invalidSourceRecord;
  async function emit(type, key, value, ...sources) {
    await writeJson(key, value)
    for (const source of sources)
      await link(
        type + '_has_source_http_request',
        key,
        'source_http_request_' + source,
      )
    if (
      type !== 'property' &&
      (type !== 'sales_history' || key === 'sales_history')
    )
      await link(
        'property_has_' + (type === 'normalized_address' ? 'address' : type),
        'property',
        key,
      )
  }
  const legal = [l.LEGAL1, l.LEGAL2, l.LEGAL3]
    .map(clean)
    .filter(Boolean)
    .join(' ')
  const usage = clean(p.LUC_DESC)
  const site = address(l, legal, usage)
  const prop = {
    parcel_identifier: l.PARID,
    property_type: 'LandParcel',
    property_legal_description_text: legal || null,
  }
  const sources = ['legal', 'parcel']
  if (/^TOWNHOUSE IN /.test(usage))
    Object.assign(prop, {
      property_type: 'Townhouse',
      structure_form: 'TownhouseRowhouse',
    })
  if (usage === 'SINGLE-FAMILY, DETACHED')
    Object.assign(prop, {
      property_type: 'SingleFamily',
      structure_form: 'SingleFamilyDetached',
    })
  if (/^DUPLEX,/.test(usage))
    Object.assign(prop, { property_type: 'Duplex', structure_form: 'Duplex' })
  if (
    /^(GARDEN STYLE CONDOMINIUM|(?:HIGH|MEDIUM) RISE APARTMENTS CONDO)/.test(
      usage,
    )
  )
    Object.assign(prop, {
      property_type: 'Condominium',
      ownership_estate_type: 'Condominium',
      structure_form: 'ApartmentUnit',
    })
  if (prop.property_type !== 'LandParcel')
    prop.property_usage_type = 'Residential'
  if (usage === 'VACANT LAND')
    Object.assign(prop, {
      build_status: 'VacantLand',
      property_type: 'VacantLand',
    })
  if (
    /^(?:SUPER REGIONAL CENTER|OTHER RETAIL|GENERAL MED\/HI RISE OFF|LOW RISE OFFICE)/.test(
      usage,
    )
  ) {
    if (usage.includes('OFF')) prop.property_type = 'Building'
    prop.property_usage_type = usage.startsWith('SUPER REGIONAL')
      ? 'ShoppingCenterRegional'
      : usage.includes('OFF')
        ? 'OfficeBuilding'
        : 'RetailStore'
  }
  if (Number.isInteger(p.LIVUNIT) && p.LIVUNIT > 0) {
    prop.number_of_units = p.LIVUNIT
    if (p.LIVUNIT <= 4)
      prop.number_of_units_type = ['One', 'Two', 'Three', 'Four'][p.LIVUNIT - 1]
  }
  if (p.ZONING_DESC?.trim()) prop.zoning = p.ZONING_DESC.trim()
  const lot = legal.match(
    /\b(?:LT|LOT) ([A-Z0-9-]+)(?= (?:SEC|SECTION|BLK|BLOCK)\b|$)/,
  )?.[1]
  const block = legal.match(/\b(?:BLK|BLOCK) ([A-Z0-9-]+)\b/)?.[1]
  if (lot && /^.+? (?:LT|LOT) /.test(legal))
    prop.subdivision = legal.split(/ (?:LT|LOT) /)[0]
  await emit('property', 'property', prop, ...sources)
  await emit(
    'normalized_address',
    'normalized_address',
    site,
    'legal',
    'parcel',
  )
  await emit(
    'location',
    'location',
    {
      lot: lot || null,
      block: block || null,
      section: null,
      township: null,
      range: null,
    },
    'legal',
  )

  async function fileFor(source, label) {
    const query = Object.entries(
      captures.find((c) => c.name === source).request.multiValueQueryString,
    )
      .map(
        ([k, [v]]) =>
          k +
          '=' +
          encodeURIComponent(v).replace('*', '%2A').replace(/'/g, '%27'),
      )
      .join('&')
    const key = 'file_' + source
    await emit(
      'file',
      key,
      {
        name: 'Fairfax County DTA ' + label + ' ' + id + '.json',
        original_url: endpoint(source) + '?' + query,
      },
      source,
    )
    return key
  }
  const salesFile = await fileFor('sales', 'sales history')
  if (!data.sales.length) throw invalidSourceRecord;
  const deeds = new Set()
  for (const [i, s] of data.sales
    .sort((a, b) => b.SALEDT - a.SALEDT || a.OBJECTID - b.OBJECTID)
    .entries()) {
    if (!Number.isSafeInteger(s.SALEDT) || s.SALEDT % 86400000 !== 0)
      throw Error('Invalid transfer date')
    const date = new Date(s.SALEDT).toISOString().slice(0, 10)
    if (
      date <= '1900-01-01' ||
      date === '1970-01-01' ||
      Number(date.slice(0, 4)) > s.TAXYR
    )
      throw invalidSourceRecord;
    const sale = { ownership_transfer_date: date }
    const note = clean(s.SALEVAL_DESC)
    if (
      /ER+ONEOUS TRANSFER/.test(note) ||
      (s.PRICE != null &&
        (!Number.isSafeInteger(s.PRICE) ||
          s.PRICE < 0 ||
          (s.PRICE > 0 && note.includes('NO CONSIDERATION'))))
    )
      throw invalidSourceRecord;
    if (
      s.PRICE > 0 &&
      !/MULTI|BULK|PORTFOLIO|MORE THAN|INVALID|PARTIAL INTEREST|TWO OR MORE/.test(
        note,
      )
    )
      sale.purchase_price_amount = s.PRICE
    if (note === 'TRANSFER TO/FROM RELOCATION COMPANY')
      sale.sale_type = 'RelocationSale'
    const ref = [s.BOOK?.trim(), s.PAGE?.trim()]
    if (ref.every(Boolean)) {
      const k = ref.join('/')
      if (deeds.has(k)) throw Error('Repeated deed reference')
      deeds.add(k)
    }
    // Sales History permits just one property link. Keep every older row linked to its request.
    const key = i ? 'sales_history_' + (i + 1) : 'sales_history'
    await emit('sales_history', key, sale, 'sales')

    if (!i) await link('sales_history_has_file', key, salesFile)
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
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["addition","assessment","commercial","dwelling","land"])
  const captures = archive.captures.filter(capture => !other.has(capture.name))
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
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
