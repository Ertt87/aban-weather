import test from 'node:test';
import assert from 'node:assert/strict';
import { findWorkWindows } from '../js/work-windows.js';
import { forecastRecords, parseObservations, scoreForecasts } from '../js/verification.js';
import { blendWindVectors } from '../js/physics.js';
import { aggregateEnsembleQuantiles } from '../js/quantiles.js';
import { buildUnifiedDataset, buildPentadSummary } from '../js/ensemble.js';
import { prepareForecast } from '../js/refresh.js';
import { saveDatasetCache, loadNearReserve, clearDatasetCache } from '../js/storage.js';

const today='2026-12-31', tomorrow='2027-01-01';
const clock={isoDate:today,hour:20};
const limits={duration:4,horizon:72,minC:-2,maxC:2,rain:0,gust:4};
const hour=h=>({hour:h,tempC:0,gustMs:3,gustReported:true,windMs:1,precipMm:0,humidity:75});
const days=[{isoDate:today,hasForecast:true,hours:[21,22,23].map(hour)},
  {isoDate:tomorrow,hasForecast:true,hours:[0,1].map(hour)}];

test('a five-hour window crosses New Year; a gap, estimate, stale row or explicit hazard splits it',()=>{
  const report=findWorkWindows(days,clock,limits);
  assert.deepEqual(report.matches.map(w=>[w.from,w.to,w.rain,w.gust]),[[{isoDate:today,hour:21},{isoDate:tomorrow,hour:2},0,3]]);
  assert.equal(report.covered,5);
  for(const patch of [{gustReported:false},{isSynthetic:true},{gustMs:null},{precipMm:null},
    {tempC:3},{precipMm:0.5},{weather:{icon:'freezing-rain'}},{weather:{icon:'thunder-hail'}}]){
    const copy=structuredClone(days);
    Object.assign(copy[0].hours[2],patch);
    assert.deepEqual(findWorkWindows(copy,clock,limits).matches,[],JSON.stringify(patch));
  }
  assert.equal(findWorkWindows([days[0],{...days[1],retainedAtIso:today}],clock,limits).matches.length,0);
  assert.equal(findWorkWindows(days,clock,{...limits,humidity:76}).matches.length,0);
  assert.throws(()=>findWorkWindows(days,clock,{...limits,minC:10}));
});

test('missing gusts are not derived from the wind speed and do not bias reported gusts',()=>{
  assert.equal(blendWindVectors([{speedMs:10}]).gustMs,null);
  assert.equal(blendWindVectors([{speedMs:2,gustMs:4},{speedMs:10}]).gustMs,4);
});

const sample={
  sourceType:'live_multi_ensemble',receivedAtIso:'2026-12-31T15:00:00Z',
  days:[{isoDate:today,hasForecast:true,maxC:2},{isoDate:tomorrow,hasForecast:true,maxC:5,minC:0,
    precipMm:0,precipProb5mm:20,windMs:2,modelBreakdown:{a:{maxC:8,minC:1}},climMaxC:10,
    temperatureRange:{kind:'ensemble'},maxP10C:1,maxP25C:2,maxP75C:5,maxP90C:7,
    minP10C:-2,minP25C:-1,minP75C:1,minP90C:2}]};
const obs={station:'29485',kind:'observation',date:tomorrow,quality:'checked',maxC:4,minC:0,precipMm:7,windMs:3};
const now='2027-01-02';

test('only advance, complete network snapshots enter the independent journal',()=>{
  assert.equal(forecastRecords(sample).length,1);
  assert.equal(forecastRecords(sample)[0].lead,1);
  for(const patch of [{importedSnapshot:true},{isPartial:true},{sourceType:'reference_wn3'},
    {days:sample.days.map(d=>({...d,retainedAtIso:today}))},{receivedAtIso:'2026-12-31T17:00:00Z'}]){
    assert.deepEqual(forecastRecords({...sample,...patch}),[]);
  }
});

test('verification separates horizons, stations, missing observations, zero, bias and interval coverage',()=>{
  const records=forecastRecords(sample);
  const facts=parseObservations([obs],now);
  const get=(field,lead=1,station='29485')=>scoreForecasts(records,facts,{field,lead,station});
  const [app,individual,season]=get('maxC');
  assert.deepEqual([app.n,app.bias,app.mae,app.rmse,app.coverage],[1,1,1,1,1]);
  assert.equal(individual.mae,4);
  assert.equal(season.mae,6);
  assert.equal(get('minC')[0].mae,0);
  assert.equal(get('windMs')[0].bias,-1);
  const rain=get('precipMm')[0];
  assert.equal(rain.misses,1);
  assert.ok(Math.abs(rain.brier-0.64)<0.00001);
  assert.deepEqual(get('windMs',2),[]);
  assert.deepEqual(get('windMs',1,'local'),[]);
  assert.deepEqual(scoreForecasts(records,[],{station:'29485',field:'maxC',lead:1}),[]);
});

test('journal refuses today, model analysis, duplicate and unverified observations',()=>{
  for(const patch of [{date:now},{station:'model'},{kind:'analysis'},{quality:'unchecked'},
    {precipMm:-1},{maxC:'3'},{maxC:-2},{date:'2026-02-31'}]){
    assert.throws(()=>parseObservations([{...obs,...patch}],now));
  }
  assert.throws(()=>parseObservations([obs,obs],now));
});

test('an independent near reserve survives JSON selection, keeps its time and is cleared with the cache',()=>{
  const ds=buildUnifiedDataset({fetchedAtIso:sample.receivedAtIso,openMeteoMulti:{daily:{
    time:[today,tomorrow],temperature_2m_min:[0,-1],temperature_2m_max:[2,4]}}});
  saveDatasetCache(ds);
  saveDatasetCache({...sample,importedSnapshot:true});
  const later={fetchedAtIso:'2026-12-31T15:15:00Z',ensemble35:{dailyQuantiles:[{isoDate:'2027-01-17',maxP50C:12}]}};
  const retained=prepareForecast(later,null,loadNearReserve()).forecast;
  assert.equal(retained.days[0].maxC,2);
  assert.equal(retained.days[1].maxC,4);
  saveDatasetCache(retained);
  assert.equal(loadNearReserve().receivedAtIso,ds.receivedAtIso);
  clearDatasetCache();
  assert.equal(loadNearReserve(),null);
});

test('P75 does not stitch unrelated providers or use an incomplete member',()=>{
  const a={source:'a',payload:{daily:{time:[today,tomorrow],precipitation_sum_member01:[1,1],precipitation_sum_member02:[3,null]}}};
  const b={source:'b',payload:{daily:{time:[today,tomorrow],precipitation_sum_member02:[null,8]}}};
  const series=aggregateEnsembleQuantiles([a,b]);
  assert.equal(series.dailyQuantiles[0].precipWindows[2],undefined);
  const ds=buildUnifiedDataset({fetchedAtIso:sample.receivedAtIso,ensemble35:series});
  assert.equal(buildPentadSummary(ds.days.slice(0,2))[0].precipP75Mm,null);
});
