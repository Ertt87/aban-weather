import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {buildUnifiedDataset,buildPentadSummary} from '../js/ensemble.js';
import {computeFieldOpsMetrics} from '../js/physics.js';
import {aggregateEnsembleQuantiles} from '../js/quantiles.js';
import {fetchAllWeatherSources,fetchCustomArchiveRange,getAbanTodayIso} from '../js/api.js';
import {prepareForecast,commitForecast} from '../js/refresh.js';
import {saveDatasetCache,loadDatasetCache,sanitizeDataset,saveArchiveSlice,loadArchiveSlice} from '../js/storage.js';
import {renderDiurnalChart} from '../js/charts.js';

const today='2026-12-13';
const fetchedAtIso=today+'T05:00:00Z';
const series=(n,fn)=>Array.from({length:n},(_,i)=>fn(i));
const date=i=>new Date(Date.parse(today)+86400000*i).toISOString().slice(0,10);
const time=series(49,i=>new Date(Date.parse(today)+3600000*i).toISOString().slice(0,16));
const daily={time:[today],temperature_2m_max:[-2],temperature_2m_min:[-2],precipitation_sum:[0.24],
  wind_speed_10m_max:[0],wind_gusts_10m_max:[0]};
const build=(multi,other={})=>buildUnifiedDataset({fetchedAtIso,openMeteoMulti:multi,...other});
const reopen=ds=>sanitizeDataset(JSON.parse(JSON.stringify(ds)));
const first=ds=>ds.days.find(d=>d.isoDate===today);

test('F01 • explicit WMO freezing drizzle and rain outrank estimated snow, including after restore',()=>{
  for(const code of [56,57,66,67]){
    const ds=build({daily:{...daily,weather_code:[code]}});
    for(const d of [first(ds),first(reopen(ds))]){
      assert.equal(d.dataQuality.roadRiskInputsAvailable,true);
      const road=computeFieldOpsMetrics(d).roadRisk;
      assert.equal(road.code,'freezing_rain',String(code));
      assert.notEqual(road.level,'low');
    }
  }
});
test('F01 • lone freezing event from a secondary model or Google is not suppressed',()=>{
  const sparse={time:[time[12]],weather_code_icon_seamless:[66],weather_code_ecmwf_ifs025:[0]};
  for(const ds of [build({daily,hourly:sparse}),build({daily},{google:{forecastHours:[
    {interval:{startTime:time[12]+'+07:00'},temperature:{degrees:-2},weatherCondition:{type:'FREEZING_RAIN'}}
  ]}})]){
    assert.equal(computeFieldOpsMetrics(first(reopen(ds))).roadRisk.code,'freezing_rain');
  }
});

test('F02 • temperature profile distinguishes thaw above frozen soil, layered soil and unknown depth',()=>{
  for(const profile of [[5,3,1,-1],[-19.6,0,0.2,-2],[-2,-1,-2,-3],[2,2,3,4],[-2,3,4,5]]){
    const hourly={time:[time[12]]};
    [0,6,18,54].forEach((depth,i)=>hourly['soil_temperature_'+depth+'cm']=[profile[i]]);
    const d=first(build({daily:{...daily,precipitation_sum:[20]}},{openMeteoCompanion:{hourly}}));
    const ground=computeFieldOpsMetrics(d).ground;
    assert.equal(ground.stateCode==='frozen_solid',profile.every(t=>t<0),profile.join('/'));
    assert.doesNotMatch(ground.detailRu,/несущая способность|проезд .*стабилен|переувлажнения нет/);
    if(profile[3]<0)assert.equal(ground.freezeDepthCm,null);
  }
  assert.equal(computeFieldOpsMetrics({soil54C:-2}).ground.stateCode,'unknown');
});

test('F03 • late-only result retains a separate timestamp for the nearby days on disk and in memory',()=>{
  const previous=build({daily});
  const bundle={fetchedAtIso:today+'T06:00:00Z',ensemble35:{dailyQuantiles:[{isoDate:date(20),maxP50C:7,minP50C:2}]}};
  const selected=prepareForecast(bundle,previous);
  const state=commitForecast(selected,saveDatasetCache,loadDatasetCache);
  for(const ds of [state.dataset,loadDatasetCache()]){
    assert.equal(first(ds).maxC,-2);
    assert.equal(first(ds).retainedAtIso,previous.receivedAtIso);
    assert.equal(ds.days.find(d=>d.isoDate===date(20)).hasForecast,true);
  }
  assert.equal(first(prepareForecast(bundle,{...previous,importedSnapshot:true}).dataset).hasForecast,false);
});

test('F04 • overnight snow after a clear evening is reflected in both description and icon',()=>{
  const hourly={time,temperature_2m:time.map(()=>-5),weather_code:time.map((_,i)=>i>=24&&i<32?73:0),
    precipitation:time.map((_,i)=>i>24&&i<=32?1:0)};
  const ds=build({daily:{...daily,weather_code:[0]},hourly});
  for(const d of [first(ds),first(reopen(ds))]){
    assert.equal(d.nextNightPrecipMm,8);
    assert.match(d.nextNightCond,/снег/i);
    assert.match(d.nextNightIconType,/snow/);
  }
});

test('F06 • P75 of a period is computed from complete member sums, never from daily percentiles',()=>{
  const data={time:series(5,date)};
  for(let i=0;i<5;i++)data['precipitation_sum_member0'+i]=series(5,j=>i===j?10:0);
  const ensemble35=aggregateEnsembleQuantiles([{source:'gfs',payload:{daily:data}}]);
  assert.ok(ensemble35.dailyQuantiles.every(d=>d.precipP75Mm===0));
  const ds=build(null,{ensemble35});
  for(const source of [ds,reopen(ds)]){
    const [five]=buildPentadSummary(source.days.slice(0,5));
    assert.equal(five.precipP75Mm,10);
  }
  const legacy=series(5,i=>({isoDate:date(i),dateStr:'1 янв',precipMm:0,precipP75Mm:4}));
  assert.equal(buildPentadSummary(legacy)[0].precipP75Mm,null);
});

test('F07 • an expired archive is available offline and survives a failed refresh',async t=>{
  const yesterday=getAbanTodayIso(-1),key='interval-start:'+yesterday+'__'+yesterday;
  const now=Date.now(), old=now-31*60000;
  t.mock.method(Date,'now',()=>old);
  saveArchiveSlice(key,{days:[{isoDate:yesterday,maxC:0,minC:-10}]});
  Date.now.mock.restore();
  let calls=0;
  t.mock.method(globalThis,'fetch',async()=>{calls++;return new Response(null,{status:503})});
  const offline=await fetchCustomArchiveRange(yesterday,yesterday,{offline:true});
  assert.equal(calls,0);
  assert.equal(offline.days[0].maxC,0);
  assert.equal(offline.stale,true);
  assert.equal(offline.savedAtMs,old);
  assert.equal((await fetchCustomArchiveRange(yesterday,yesterday)).stale,true);
  assert.ok(calls>0);
  assert.ok(loadArchiveSlice(key));
});

test('F08 • Google keeps usable pieces, distinguishes subrequests, and rejects current alone',async t=>{
  let mode='hours';
  t.mock.method(globalThis,'fetch',async url=>{
    const path=new URL(url).pathname;
    if(path.includes('currentConditions'))return Response.json({temperature:{degrees:-9}});
    if(path.includes('forecast/hours') && mode==='hours')return Response.json({forecastHours:[
      {interval:{startTime:time[12]+'+07:00'},temperature:{degrees:-10}}
    ]});
    if(path.includes('forecast/days') && mode==='days')return Response.json({forecastDays:[
      {displayDate:{year:2026,month:12,day:13},maxTemperature:{degrees:-8},minTemperature:{degrees:-15}}
    ]});
    return new Response(null,{status:503});
  });
  const run=()=>fetchAllWeatherSources({mode:'google_wn3',apiKey:'dummy-not-a-key'});
  const raw=await run();
  const ds=buildUnifiedDataset({...raw,fetchedAtIso});
  assert.equal(first(ds).hours[12].tempC,-10);
  assert.equal(ds.current.tempC,-9);
  assert.equal(raw.channels.google.status,'partial');
  assert.match(raw.channels.google.detail,/daily.*503/i);
  mode='days';
  const second=await run();
  assert.match(second.channels.google.detail,/hourly.*503/i);
  assert.equal(second.channels.google.status,'partial');
  mode='none';
  await assert.rejects(run);
});

test('F09 • sparse imported hours occupy real horizontal times and break the path',()=>{
  const d=first(reopen({days:[{isoDate:today,maxC:3,minC:1,hours:[0,1,23].map((h,i)=>({hour:h,tempC:i+1}))}]}));
  const svg=renderDiurnalChart({innerHTML:''},d);
  const xs=[...svg.matchAll(/<circle cx="([\d.]+)" cy="[\d.]+" r="(?:7|4.2)"[^>]*stroke-width="2.4"/g)].map(m=>Number(m[1]));
  assert.equal(xs.length,3);
  assert.ok(Math.abs((xs[2]-xs[1])/(xs[1]-xs[0])-22)<0.1,JSON.stringify(xs));
});

test('F12 • a 1940 archive identifies the model selection on each returned day',async t=>{
  const iso='1940-02-01';
  t.mock.method(globalThis,'fetch',async url=>{
    assert.equal(new URL(url).searchParams.get('models')??'best_match','best_match');
    return Response.json({daily:{time:[iso],temperature_2m_max:[1],temperature_2m_min:[-9]}});
  });
  const result=await fetchCustomArchiveRange(iso,iso);
  assert.match(result.sourceLabel,/Best Match/);
  assert.equal(result.days[0].archiveProvider,'open_meteo_archive_best_match');
});

test('F13 • the tab title contains text only',async()=>{
  const html=await readFile(new URL('../index.html',import.meta.url),'utf8');
  assert.match(html,/<title>Абан Метео<\/title>/);
});

test('R05 • unknown snow depth stays null in pentad summaries rather than turning into 0 cm',()=>{
  const base=i=>({isoDate:date(i),dateStr:`${13+i} дек`,hasForecast:true,maxC:0,minC:-5,precipMm:0});
  const unknown=buildPentadSummary(series(5,i=>base(i)));
  assert.equal(unknown[0].snowDepthCm,null);
  assert.equal(unknown[0].snowKnownDays,0);
  const realZero=buildPentadSummary(series(5,i=>({...base(i),snowDepthCm:0})));
  assert.equal(realZero[0].snowDepthCm,0);
  assert.equal(realZero[0].snowKnownDays,5);
  const mixed=buildPentadSummary([
    base(0),
    {...base(1),snowDepthCm:12.4},
    {...base(2),snowDepthCm:null}
  ]);
  assert.equal(mixed[0].snowDepthCm,12.4);
  assert.equal(mixed[0].snowKnownDays,1);
});
