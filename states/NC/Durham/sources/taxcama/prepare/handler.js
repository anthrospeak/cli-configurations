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
    throw Error('Unverified Durham parcel')
  return {reid,pin,year:Number(year),pk:keys[0][1],street:label('LocationAddressLabelInfo')}
}
function card(text, s) {
  const rows = [...text.matchAll(/^\s*var header = (\{.*\});\s*$/gm)]
  if (rows.length !== 1) throw Error('Missing or ambiguous property card')
  const p = JSON.parse(rows[0][1])
  const street = [p.PhyaddrStrNum,p.PhyaddrDirPfx,p.PhyaddrStr,p.PhyaddrStrType,p.PhyaddrStrSfx].filter(Boolean).join(' ')
  if (p.IsPending !== false || p.Reid !== s.reid || p.Pin !== p.PinMap+p.PinBlock+p.PinLot ||
      (p.PinExt === '000' ? p.Pin : p.Pin+p.PinExt) !== s.pin || String(p.ParcelPk) !== s.pk ||
      !p.PhyaddrStr || !p.PhyaddrCity || !p.PhyaddrZip || p.PhyaddrState !== 'NC' ||
      p.LocationAddr !== s.street || street !== s.street || p.PhyaddrStrMisc)
    throw Error('Mismatched parcel card or unresolved physical address')
  return p
}

async function acquireParcel({input,params,tools}) {
  const id = input?.parcel_id
  if (Object.keys(input || {}).join() !== 'parcel_id' || Object.keys(params || {}).length ||
      typeof id !== 'string' || !/^(?:[1-9]\d{0,8}|\d{10})$/.test(id))
    throw Error('Expected a Durham REID or ten digit PIN string only')
  const selector = id.length === 10 ? 'PIN' : 'REID'
  const summary = await tools.http.get(base+'PropertySummary.aspx?'+selector+'='+id)
  if (summary.status !== 200) throw Error('Parcel summary HTTP '+summary.status)
  const s = parcel(summary.text(),selector,id)
  const prc = await tools.http.get(base+'PrintPRC.aspx?PARCELPK='+s.pk)
  if (prc.status !== 200) throw Error('Print card HTTP '+prc.status)
  card(prc.text(),s)
  await tools.capture.save('summary',summary)
  await tools.capture.save('prc',prc)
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
