import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { shellFiles } from '../../tools/shell.mjs';

const today='2026-12-13';
const types={js:'text/javascript',html:'text/html; charset=utf-8',css:'text/css',svg:'image/svg+xml'};
const files=await shellFiles();
const origin='http://127.0.0.1:41131';
const day={isoDate:today,maxC:12,minC:0};
const hours=Array.from({length:24},(_,hour)=>({hour,tempC:hour<8?12:0}));

test('restored views use the right interval, reference and precision', async t=>{
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE});
  t.after(()=>browser.close());
  async function open(data,mode='station'){
    const page=await browser.newPage({viewport:{width:390,height:844},serviceWorkers:'block',reducedMotion:'reduce'});
    t.after(()=>page.close());
    page.setDefaultTimeout(4500);
    await page.clock.setFixedTime(new Date('2026-12-13T05:00Z'));
    await page.route('**/*',route=>{
      const u=new URL(route.request().url());
      const path=u.pathname.slice(1)||'index.html';
      if (u.origin!==origin || !files.has(path))return route.fulfill({status:503});
      return route.fulfill({body:files.get(path),contentType:types[path.split('.').at(-1)]||'application/json'});
    });
    await page.addInitScript(({data,mode})=>{
      localStorage.setItem('aban_ui_prefs_v4',JSON.stringify({sourceMode:'offline_cache',pressureMode:mode}));
      localStorage.setItem('aban_weather_cache_v4',JSON.stringify({version:4,dataset:{days:[data]}}));
    },{data,mode});
    await page.goto(origin);
    return page;
  }
  await t.test('F05 • the daytime high excludes the previous morning', async()=>{
    const page=await open({...day,hours});
    assert.equal(await page.locator('#todayMaxBadge').textContent(),'+12.0°C');
    assert.equal(await page.locator('#inspectorDayTemp').textContent(),'0.0°C');
    assert.match(await page.locator('#dayIntervalTitle').textContent(),/08.*20/);
  });
  await t.test('F05 • a partial day is explicitly labelled as a calendar maximum',async()=>{
    const page=await open({...day,hours:hours.slice(0,10)});
    assert.match(await page.locator('#dayIntervalTitle').textContent(),/за сутки/);
    assert.equal(await page.locator('#inspectorDayTemp').textContent(),'+12.0°C');
  });
  await t.test('F10 • no humidity vs a real zero',async()=>{
    for (const value of [null,undefined,0]){
      const page=await open({...day,humidity:value});
      await page.locator('#tabBtn-precip').click();
      const summary=await page.locator('#activeChartSummaryText').textContent();
      assert.match(summary,value===0?/влажность 0%/:/влажность —/);
    }
  });
  for(const [mode,field] of [['msl','pressureStationMm'],['station','pressureMslMm']]){
    await t.test('F11 • missing '+mode+' pressure stays unknown in both chart and summary',async()=>{
      const page=await open({...day,[field]:740},mode);
      await page.locator('#tabBtn-wind').click();
      assert.match(await page.locator('#activeChartSummaryText').textContent(),/давление: нет данных/);
      assert.equal(await page.locator('#windChartWrapper [data-pressure-value]').count(),0);
      await page.locator('#btnOpenSettings').click();
      await page.locator(mode==='msl'?'#modalPressStation':'#modalPressMsl').click();
      await page.locator('#btnCloseSettings').click();
      assert.match(await page.locator('#activeChartSummaryText').textContent(),/740 мм/);
    });
  }
});