// One anonymous, live browser refresh. No synthetic responses or Google key.
// This is opt-in and deliberately separate from the deterministic CI suite.
import { chromium } from 'playwright';
import { shellFiles } from './shell.mjs';
import { OM_MODELS } from '../js/station.js';

const files = await shellFiles();
const host = 'http://127.0.0.1:47432';
const types = {js:'text/javascript',css:'text/css',html:'text/html; charset=utf-8',svg:'image/svg+xml'};
const browser = await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE});
try {
  const page = await browser.newPage({serviceWorkers:'block',viewport:{width:390,height:844},isMobile:true});
  const errors = [];
  const models = [];
  const dataChecks = [];
  page.on('pageerror',error=>errors.push(error.message));
  // Only the local app assets are intercepted. Provider requests use the real network.
  await page.route(host+'/**',route=>{
    const name=new URL(route.request().url()).pathname.slice(1)||'index.html';
    if(!files.has(name))return route.fulfill({status:404});
    return route.fulfill({body:files.get(name),contentType:types[name.split('.').at(-1)]||'application/json'});
  });
  page.on('response',response=>{
    const url=new URL(response.url());
    if(!response.ok() || url.hostname!=='api.open-meteo.com' || !url.searchParams.get('models')?.includes(','))return;
    dataChecks.push(response.json().then(({hourly={},hourly_units:units={}})=>{
      for(const id of OM_MODELS){
        const wire=id==='ecmwf_aifs025'?'ecmwf_aifs025_single':id;
        const key='temperature_2m_'+wire;
        const wind='wind_speed_10m_'+wire;
        const sample=Array.isArray(hourly[key])?hourly[key]:[];
        models.push({id,count:sample.length,missing:sample.filter(v=>!Number.isFinite(v)).length,
          valid:sample.length>0 && sample.length===hourly.time?.length && sample.some(Number.isFinite) &&
            units[key]==='°C' && units[wind]==='m/s',
          temperatureUnit:units[key]??null,windUnit:units[wind]??null});
      }
    }).catch(error=>errors.push(error.message)));
  });
  await page.goto(host);
  await page.waitForFunction(()=>!document.getElementById('refreshDataBtn').disabled,null,{timeout:65000});
  await Promise.all(dataChecks);
  const report=await page.evaluate(()=>{
    const ds=JSON.parse(localStorage.getItem('aban_weather_cache_v4'))?.dataset;
    const days=(ds?.days||[]).filter(day=>day.hasForecast&&!day.isArchive);
    const today=days.find(day=>day.offsetFromToday===0);
    return {
      received:ds?.receivedAtIso,channels:Object.fromEntries(Object.entries(ds?.channels||{})
        .filter(([,c])=>c.status!=='disabled').map(([k,c])=>[k,c.status])),
      forecastDays:days.length,
      todayHours:today?.hours.filter(h=>Number.isFinite(h.tempC)&&!h.isSynthetic).length||0,
      soil:[today?.soil0C,today?.soil6C,today?.soil18C,today?.soil54C],
      ground:document.getElementById('opsGroundLabel').textContent,
      road:document.getElementById('opsRoadLabel').textContent
    };
  });
  console.log(JSON.stringify({...report,models,errors},null,2));
  if (errors.length || models.length!==OM_MODELS.length || !models.every(m=>m.valid) ||
      report.todayHours!==24 || report.forecastDays<35 || Object.keys(report.channels).length!==6 ||
      Object.values(report.channels).some(status=>status!=='ok')) process.exitCode=1;
} finally {
  await browser.close();
}
