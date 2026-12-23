// County of Los Angeles, Office of the Assessor. Assessor Parcel Data (Rolls 2006 - 2010).
// https://www.arcgis.com/home/item.html?id=55c3da503af4434cbebccd14449bedb0
export async function fetch({ input, params, tools }) {
  if (!input || input.request_identifier !== 'roll_2006_2010' ||
      Object.keys(input).some(key => !['request_identifier', 'run'].includes(key)) ||
      ('run' in input && (typeof input.run !== 'string' || !/^bulk-[a-f0-9]{40}$/.test(input.run))) ||
      Object.keys(params ?? {}).length) throw Error('Expected the Los Angeles bulk roll selector');
  await tools.capture.download('roll', {
    url: 'https://apps.gis.lacounty.gov/static/hub/Assessor/Assessor_Parcel_Roll_2006_2010.zip',
  });
}
