const sections = [["fpdbr_24", "Value History"], ["fpdbr_13", "Property Deed Transaction History"]]
const root = 'https://docs.oklahomacounty.org/AssessorWP5/'
const tidy = value => String(value ?? '').replace(/\s+/g, ' ').trim()
const cells = ($, tr) => $(tr).children('td,th').toArray().map(c => tidy($(c).text()))
function confirm($, account) {
  const links = $('a[href^="AN-R.asp?PropertyID="]')
  const row = cells($, links.closest('tr'))
  const key = /^AN-R\.asp\?PropertyID=(\d+)$/.exec(links.attr('href'))?.[1]
  if (links.length !== 1 || !key || row.length !== 5 || row[0] !== account ||
      row[1] !== key || row[4] !== 'A - Active' || !row[3])
    throw Error('Missing, ambiguous or inactive real account')
  return { key, street:row[3] }
}

function inspect($, id, record, number, totals) {
  if (/Database Results Wizard Error/i.test($('body').text())) throw Error('Assessor database error')
  const tr = $('tr').filter((_,r) => /^Account:/.test(tidy($(r).children().first().text())))
  const first = cells($, tr), second = cells($, tr.next('tr'))
  const city = second.at(-1)
  if (tr.length !== 1 || first[0] !== 'Account: ' + id || first.at(-2) !== 'Location:' ||
      first.at(-1) !== record.street || second[0] !== 'Building Name/Occupant:' ||
      !city || tidy($('a[title^="Google Maps"]').attr('href')).split('?q=')[1]?.split('&')[0] !== record.street + ',' + city)
    throw Error('Conflicting account or situs')
  const next = {}
  for (const [form, caption] of sections) {
    const table = $('table').filter((_,t) => tidy($(t).find('tr').first().text()).startsWith(caption))
    if (table.length !== 1) throw Error('Missing table ' + caption)
    const pager = table.find('form')
    const match = /\[(\d+)\/(\d+)\]/.exec(tidy(pager.text()))
    if (pager.length && (!match || pager.attr('name') !== form ||
        pager.find('input[name="PropertyID"]').attr('value') !== record.key))
      throw Error('Unknown history pagination')
    const current = match ? +match[1] : 1, total = match ? +match[2] : 1
    if (number === 1) totals[form] = total
    if (!total || total > 80 || totals[form] !== total || current !== Math.min(number,total))
      throw Error('Conflicting history page ' + caption + ' ' + number)
    if (current < total) next[form + '_PagingMove'] = ['  >   ']
  }
  return { next, city, first }
}

export async function fetch({input, params, tools}) {
  const id = input?.parcel_id
  if (typeof id !== 'string' || !/^R\d{9}$/.test(id) || Object.keys(input).length !== 1 || Object.keys(params || {}).length)
    throw Error('Expected only parcel_id, R followed by nine digits')
  async function get(path, query) {
    const response = await tools.http.request({url:root + path, method:'GET', multiValueQueryString:query})
    if (response.status !== 200) throw Error('Assessor HTTP ' + response.status)
    return [response, tools.cheerio.load(response.text())]
  }
  const [index, $] = await get('RealAccountConfirm.asp', {accountno:[id]})
  const record = confirm($,id)
  await tools.capture.save('account', index)
  const totals = {}
  let next = {}, city
  for (let n = 1; ; n++) {
    const [response, page] = await get('AN-R.asp',{PropertyID:[record.key], ...next})
    const state = inspect(page,id,record,n,totals)
    if (city && city !== state.city) throw Error('Conflicting property city')
    city = state.city
    await tools.capture.save('detail-' + n,response)
    if (n===1) {
      const seen=new Set()
      for (const a of page('a[href^="BLDG_Detail.asp"]').toArray()) {
        const b=cells(page,page(a).closest('tr'))
        if (b[2]==='Vacant') continue
        if (b[2]!=='Improved' || !/^[1-9]\d*$/.test(b[1]) || seen.has(b[1]) ||
            page(a).attr('href')!=='BLDG_Detail.asp?PropertyID='+record.key+'&BuildingSequence='+b[1])
          throw Error('Conflicting building link')
        seen.add(b[1])
        const [res,card]=await get('BLDG_Detail.asp',{PropertyID:[record.key],BuildingSequence:[b[1]]})
        const text=tidy(card('body').text())
        if (!text.includes(id) || !text.includes('Building Detail Results')) throw Error('Wrong building account')
        await tools.capture.save('building-'+b[1],res)
      }
    }
    next = state.next
    if (!Object.keys(next).length) break
  }
}
