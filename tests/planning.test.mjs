import test from 'node:test';
import assert from 'node:assert/strict';
import { findWorkWindows } from '../js/work-windows.js';
import { forecastRecords, mergeForecastRecord, parseObservations, scoreForecasts } from '../js/verification.js';
import { blendWindVectors } from '../js/physics.js';
import { aggregateEnsembleQuantiles } from '../js/quantiles.js';
import { buildUnifiedDataset, buildPentadSummary } from '../js/ensemble.js';
import { prepareForecast } from '../js/refresh.js';
import { saveDatasetCache, loadNearReserve, clearDatasetCache, sanitizeDataset } from '../js/storage.js';
import { fetchAllWeatherSources } from '../js/api.js';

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
    precipMm:0,precipProb5mm:20,windMs:2,windMaxMs:2,windStat:'max',
    modelBreakdown:{a:{maxC:8,minC:1}},climMaxC:10,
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

test('R01 • work windows reject high wind against gust limit, low gust coverage and gust < wind before and after JSON',()=>{
  const startMs=Date.parse('2026-12-13T13:00:00Z');
  const times=Array.from({length:49},(_,i)=>new Date(startMs+i*3600000).toISOString().slice(0,16));
  const openMeteoMulti={hourly:{
    time:times,
    temperature_2m_ecmwf_ifs025:times.map(()=>0),
    temperature_2m_ecmwf_aifs025:times.map(()=>0),
    precipitation_ecmwf_ifs025:times.map(()=>0),
    precipitation_ecmwf_aifs025:times.map(()=>0),
    wind_speed_10m_ecmwf_ifs025:times.map(()=>2),
    wind_gusts_10m_ecmwf_ifs025:times.map(()=>4),
    wind_speed_10m_ecmwf_aifs025:times.map(()=>10),
    weather_code_ecmwf_ifs025:times.map(()=>0),
    weather_code_ecmwf_aifs025:times.map(()=>0),
  }};
  const ds=buildUnifiedDataset({fetchedAtIso:'2026-12-13T05:00:00Z',openMeteoMulti},{todayIso:'2026-12-13'});
  const reopened=sanitizeDataset(JSON.parse(JSON.stringify(ds)));
  const clock={isoDate:'2026-12-13',hour:12};
  for (const source of [ds,reopened]) {
    const at4=findWorkWindows(source.days,clock,{duration:4,horizon:48,minC:-2,maxC:2,rain:0,gust:4});
    assert.deepEqual(at4.matches,[]);
    assert.equal(at4.counts.outside,48);
    const at8=findWorkWindows(source.days,clock,{duration:4,horizon:48,minC:-2,maxC:2,rain:0,gust:8});
    assert.deepEqual(at8.matches,[]);
    assert.equal(at8.counts.missing,48);
  }
  const consistent=buildUnifiedDataset({
    fetchedAtIso:'2026-12-13T05:00:00Z',
    openMeteoMulti:{hourly:{
      ...openMeteoMulti.hourly,
      temperature_2m_icon_seamless:times.map(()=>0),
      precipitation_icon_seamless:times.map(()=>0),
      wind_speed_10m_icon_seamless:times.map(()=>2),
      wind_gusts_10m_icon_seamless:times.map(()=>4),
      temperature_2m_gfs_seamless:times.map(()=>0),
      precipitation_gfs_seamless:times.map(()=>0),
      wind_speed_10m_gfs_seamless:times.map(()=>2),
      wind_gusts_10m_gfs_seamless:times.map(()=>4),
      wind_speed_10m_ecmwf_aifs025:times.map(()=>3),
    }}
  },{todayIso:'2026-12-13'});
  assert.equal(findWorkWindows(consistent.days,clock,{duration:4,horizon:48,minC:-2,maxC:2,rain:0,gust:5}).matches.length,1);
});

test('R02 • daily wind maximum and 24h mean are scored separately and never mixed under windMs',()=>{
  const hours=Array.from({length:24},(_,h)=>tomorrow+'T'+String(h).padStart(2,'0')+':00');
  const winds=hours.map((_,h)=>h===23?20:2);
  const ds=buildUnifiedDataset({
    fetchedAtIso:today+'T05:00:00Z',
    openMeteoMulti:{hourly:{
      time:hours,
      temperature_2m_ecmwf_ifs025:hours.map(()=>0),
      wind_speed_10m_ecmwf_ifs025:winds,
    }}
  },{todayIso:today});
  const day=ds.days.find(d=>d.isoDate===tomorrow);
  assert.equal(day.windMaxMs,20);
  assert.equal(day.windMs,20);
  assert.equal(day.windMeanMs,2.8);
  assert.equal(day.windStat,'max');

  const recs=forecastRecords(ds);
  const facts=parseObservations([{station:'29485',kind:'observation',date:tomorrow,quality:'checked',windMs:20,windMeanMs:2.8}],now);
  const maxScores=scoreForecasts(recs,facts,{station:'29485',lead:1,field:'windMs'});
  assert.equal(maxScores.find(r=>r.model==='ensemble').mae,0);
  assert.equal(maxScores.find(r=>r.model==='ecmwf_ifs025').mae,0);
  const meanScores=scoreForecasts(recs,facts,{station:'29485',lead:1,field:'windMeanMs'});
  assert.equal(meanScores.find(r=>r.model==='ensemble').mae,0);
  assert.equal(meanScores.find(r=>r.model==='ecmwf_ifs025').mae,0);

  const untyped=forecastRecords({
    sourceType:'live_multi_ensemble',receivedAtIso:today+'T05:00:00Z',
    days:[{isoDate:tomorrow,hasForecast:true,windMs:10,modelBreakdown:{a:{windMs:10}}}]
  });
  assert.deepEqual(untyped,[]);
  const partialWind=buildUnifiedDataset({
    fetchedAtIso:today+'T05:00:00Z',
    openMeteoMulti:{hourly:{
      time:hours.slice(0,12),
      temperature_2m_ecmwf_ifs025:hours.slice(0,12).map(()=>0),
      wind_speed_10m_ecmwf_ifs025:hours.slice(0,12).map(()=>10),
    }}
  },{todayIso:today});
  assert.deepEqual(forecastRecords(partialWind),[]);
});

test('R03 • incomplete 12h forecast does not enter daily temperature verification or block a full prior forecast',async t=>{
  t.mock.method(globalThis,'fetch',async url=>{
    const u=new URL(url);
    if (u.pathname.includes('currentConditions')) return Response.json({temperature:{degrees:20}});
    if (u.pathname.includes('forecast/hours') && !u.searchParams.get('pageToken')) {
      const startMs=Date.parse('2026-12-13T12:00:00+07:00');
      const forecastHours=Array.from({length:24},(_,i)=>({
        interval:{startTime:new Date(startMs+i*3600000).toISOString()},
        temperature:{degrees:20}
      }));
      return Response.json({forecastHours,nextPageToken:'page2'});
    }
    return new Response(null,{status:503});
  });
  const bundle=await fetchAllWeatherSources({mode:'google_wn3',apiKey:'dummy-not-a-key'});
  assert.equal(bundle.channels.google.status,'partial');
  assert.equal(bundle.isPartial,false);
  const partialDs=buildUnifiedDataset({...bundle,fetchedAtIso:'2026-12-13T03:00:00Z'},{todayIso:'2026-12-13'});
  const dec14=partialDs.days.find(d=>d.isoDate==='2026-12-14');
  assert.equal(dec14.minC,null);
  assert.equal(dec14.maxC,null);
  assert.equal(dec14.verification.minC,false);
  assert.deepEqual(forecastRecords(partialDs),[]);

  const fullHours=Array.from({length:24},(_,h)=>({
    interval:{startTime:`2026-12-14T${String(h).padStart(2,'0')}:00:00+07:00`},
    temperature:{degrees:h===0?5:15}
  }));
  const fullDs=buildUnifiedDataset({
    mode:'google_wn3',fetchedAtIso:'2026-12-13T06:00:00Z',
    google:{forecastHours:fullHours}
  },{todayIso:'2026-12-13'});
  const incoming=forecastRecords(fullDs);
  assert.equal(incoming.length,1);
  assert.equal(incoming[0].models.ensemble.minC,5);

  const precipOnly={
    key:'2026-12-14/1',date:'2026-12-14',lead:1,issuedAtIso:null,
    receivedAtIso:'2026-12-13T03:00:00Z',source:'live_google_wn3',
    models:{ensemble:{precipMm:2}}
  };
  const merged=mergeForecastRecord(precipOnly,incoming[0],'2026-12-13');
  assert.equal(merged.action,'put');
  assert.equal(merged.record.models.ensemble.precipMm,2);
  assert.equal(merged.record.models.ensemble.minC,5);
  assert.equal(mergeForecastRecord(merged.record,incoming[0],'2026-12-14').action,'skip');
  const facts=parseObservations([{station:'29485',kind:'observation',date:'2026-12-14',quality:'checked',minC:5}],'2026-12-15');
  assert.equal(scoreForecasts([merged.record],facts,{station:'29485',lead:1,field:'minC'})[0].mae,0);
});

test('R04 • Google 07-07 ForecastDay is never mixed with 00-24 calendar verification across midnight or New Year',()=>{
  const makeGoogleHours=(dateIso,fn)=>Array.from({length:24},(_,h)=>({
    interval:{startTime:`${dateIso}T${String(h).padStart(2,'0')}:00:00+07:00`},
    temperature:{degrees:fn(h)}
  }));
  const ds=buildUnifiedDataset({
    mode:'google_wn3',
    fetchedAtIso:'2026-12-13T05:00:00Z',
    google:{
      forecastDays:[{
        displayDate:{year:2026,month:12,day:14},
        interval:{startTime:'2026-12-14T07:00:00+07:00',endTime:'2026-12-15T07:00:00+07:00'},
        maxTemperature:{degrees:5},minTemperature:{degrees:-20}
      }],
      forecastHours:[
        ...makeGoogleHours('2026-12-14',()=>5),
        ...makeGoogleHours('2026-12-15',h=>h<7?-20:5)
      ]
    }
  },{todayIso:'2026-12-13'});
  for (const snapshot of [ds,sanitizeDataset(JSON.parse(JSON.stringify(ds)))]) {
    const dec14=snapshot.days.find(d=>d.isoDate==='2026-12-14');
    assert.equal(dec14.minC,5);
    assert.equal(dec14.period07to07.minC,-20);
    assert.equal(dec14.period07to07.basis,'07-07');
    const recs=forecastRecords(snapshot);
    const facts=parseObservations([{station:'29485',kind:'observation',date:'2026-12-14',quality:'checked',minC:5}],'2026-12-15');
    const scores=scoreForecasts(recs,facts,{station:'29485',lead:1,field:'minC'});
    assert.equal(scores.find(s=>s.model==='ensemble').mae,0);
    assert.equal(scores.find(s=>s.model==='google_wn3').mae,0);
  }

  const nyDs=buildUnifiedDataset({
    mode:'google_wn3',
    fetchedAtIso:'2026-12-30T05:00:00Z',
    google:{
      forecastDays:[{
        displayDate:{year:2026,month:12,day:31},
        interval:{startTime:'2026-12-31T07:00:00+07:00',endTime:'2027-01-01T07:00:00+07:00'},
        maxTemperature:{degrees:6},minTemperature:{degrees:-10}
      }],
      forecastHours:[
        ...makeGoogleHours('2026-12-31',()=>-10),
        ...makeGoogleHours('2027-01-01',h=>h<7?6:-10)
      ]
    }
  },{todayIso:'2026-12-30'});
  const dec31=nyDs.days.find(d=>d.isoDate==='2026-12-31');
  assert.equal(dec31.maxC,-10);
  assert.equal(dec31.period07to07.maxC,6);

  const dailyOnly07=buildUnifiedDataset({
    mode:'google_wn3',
    fetchedAtIso:'2026-12-13T05:00:00Z',
    google:{forecastDays:[{
      displayDate:{year:2026,month:12,day:14},
      interval:{startTime:'2026-12-14T07:00:00+07:00',endTime:'2026-12-15T07:00:00+07:00'},
      maxTemperature:{degrees:5},minTemperature:{degrees:-20}
    }]}
  },{todayIso:'2026-12-13'});
  const onlyDay=dailyOnly07.days.find(d=>d.isoDate==='2026-12-14');
  assert.equal(onlyDay.minC,null);
  assert.equal(onlyDay.period07to07.minC,-20);
  assert.deepEqual(forecastRecords(dailyOnly07),[]);
});
