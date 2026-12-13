import test from 'node:test';
import assert from 'node:assert/strict';
import { buildUnifiedDataset, mergeArchiveDaysIntoDataset, computeDayWindowStats } from '../js/ensemble.js';
import { fetchAllWeatherSources, fetchCustomArchiveRange } from '../js/api.js';
import { calendarDaysAt } from '../js/snapshot.js';
import { readDatasetJsonFile, sanitizeDataset, saveMosCache, loadMosCache } from '../js/storage.js';

const date = '2026-12-31';
const fetchedAtIso = date + 'T05:00:00Z';
const time = Array.from({length:49}, (_,i) => new Date(Date.parse(date) + i*3600000).toISOString().slice(0,16));
const daily = {time:[date], temperature_2m_max:[7], temperature_2m_min:[-8]};
const build = (multi={daily},extra={}) => buildUnifiedDataset({fetchedAtIso,openMeteoMulti:multi,...extra});

test('night temperature, wind and precipitation share the same cross-year interval', () => {
  const hourly = {
    time, temperature_2m:time.map((_,i)=>i<8?12:i<24?0:-12),
    precipitation:time.map((_,i)=>i>24 && i<=32?1:0),
    wind_speed_10m:time.map((_,i)=>i<8?20:3),
  };
  const ds=build({hourly});
  for(const source of [ds,sanitizeDataset(ds)]) {
    const day=source.days.find(d=>d.isoDate===date);
    const night=computeDayWindowStats(day,'night');
    assert.deepEqual([night.avgC,night.minC,night.maxC,night.avgWindMs,night.sumPrecipMm],[-8,-12,0,3,8]);
    assert.equal(day.nextNightMinC,night.minC);
    assert.equal(computeDayWindowStats(source.days.find(d=>d.isoDate==='2027-01-01'),'night').avgC,null);
  }
  hourly.temperature_2m[25]=null;
  assert.equal(computeDayWindowStats(build({hourly}).days[0],'night').minC,null);
});

test('a daily temperature range does not create a current reading or a +3h prediction', () => {
  const {current,controlPoint,days}=build();
  assert.equal(current.hasMeasurements,false);
  assert.equal(current.tempC,null);
  assert.equal(controlPoint.next3hTempC,null);
  assert.equal(controlPoint.tempC,null);
  assert.equal(computeDayWindowStats(days[0]).avgC,null);
});

test('soil provenance is specific to each depth and survives reopening', () => {
  const ds=build({daily},{openMeteoCompanion:{hourly:{time:[time[12]],soil_temperature_0cm:[5]}}});
  for (const day of [ds.days[0],sanitizeDataset(ds).days[0]]){
    assert.deepEqual(day.dataQuality.soilEstimatedByDepth, {soil0C:false,soil6C:true,soil18C:true,soil54C:true});
    assert.equal(day.dataQuality.soilEstimated,true);
  }
});

test('duplicate days or hours are rejected, missing hours cannot produce a full-day sum', async () => {
  const day={isoDate:date,maxC:4,minC:-2,precipTimeBasis:'interval-start'};
  const h={hour:12,precipMm:1};
  for(const days of [[day,day],[{...day,hours:[h,{...h,hour:'12'}]}]]){
    await assert.rejects(readDatasetJsonFile(JSON.stringify({days})));
  }
  assert.equal(computeDayWindowStats({...day,hours:[h]}).sumPrecipMm,null);
});

test('merging historical daily rows preserves the original snapshot, avoids synthetic hours and keeps real archive in demo mode', () => {
  const original=build();
  const before=structuredClone(original);
  const row={isoDate:'2025-01-01',maxC:-12,minC:-22};
  const ds=mergeArchiveDaysIntoDataset(original,[row]);
  assert.deepEqual(original,before);
  assert.equal(ds.days[0].hours.length,0);
  const visible=calendarDaysAt({...ds,sourceType:'reference_wn3'},date);
  assert.equal(visible[0].maxC,-12);
  assert.equal(visible[1].hasForecast,false);
});

test('offline archives do not reach the transport when missing', async t => {
  let calls=0;
  t.mock.method(globalThis,'fetch', async()=>{calls++; return new Response(null,{status:503})});
  await assert.rejects(fetchCustomArchiveRange('1999-10-01','1999-10-05',{offline:true}), /кэш/i);
  assert.equal(calls,0);
});

test('MET Norway can be the sole usable source and empty ensemble is not a successful channel', async t => {
  const series=time.slice(0,24).map(hour=>({time:hour+'+07:00',data:{instant:{details:{air_temperature:5}}}}));
  t.mock.method(globalThis,'fetch',async url=>new URL(url).hostname==='api.met.no'
    ?Response.json({properties:{timeseries:series}}):new Response(null,{status:503}));
  const raw=await fetchAllWeatherSources({forceRefresh:true});
  assert.equal(raw.channels.ensemble35.status,'error');
  assert.equal(buildUnifiedDataset({...raw,fetchedAtIso}).days[0].maxC,5);
});

test('a previous live snapshot cannot resurrect synthetic readings, even with a current block', () => {
  const ds=build();
  delete ds.current.origin;
  Object.assign(ds.current,{hasMeasurements:true,tempC:24});
  ds.days[0].hours[12].tempC=24;
  const restored=sanitizeDataset(ds);
  assert.equal(restored.current.hasMeasurements,false);
  assert.equal(restored.days[0].hours[12].tempC,null);
  assert.equal(restored.controlPoint,undefined);
});

test('MOS cache is specific to station, model set and age; imported weights are ignored', t => {
  let record;
  const original=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable:true,
    value:{ getItem:()=>record, setItem:(_,raw)=>{ record=raw; } } });
  t.after(()=>{ if(original) Object.defineProperty(globalThis,'localStorage',original); else delete globalThis.localStorage; });
  const payload={hourly:{time:[date+'T00:00']}};
  saveMosCache(payload);
  assert.deepEqual(loadMosCache(),payload);
  const saved=JSON.parse(record);
  for(const patch of [{savedAtMs:Date.now()-3601000},{savedAtMs:Date.now()+3600000},{signature:'other'}]) {
    record=JSON.stringify({...saved,...patch});
    assert.equal(loadMosCache(),null);
  }
});

test('an archive-only station response cannot turn a missing morning into night coverage', () => {
  const ds=build({hourly:{time:time.slice(0,24), temperature_2m:time.map(()=>4)}});
  const day=ds.days[0];
  const later={...day,isoDate:'2027-01-02'};
  assert.equal(computeDayWindowStats(day,'night',later).temperatureHours,4);
  assert.equal(computeDayWindowStats(day,'night',later).avgC,null);
});

test('reopening intervals recalculates nighttime extrema rather than trusting derived values from a file',()=>{
  const ds=build({hourly:{time,temperature_2m:time.map((_,i)=>i>=24?-15:3)}});
  ds.days[0].nextNightStats.minC=31;
  assert.equal(sanitizeDataset(ds).days[0].nextNightStats.minC,-15);
});
