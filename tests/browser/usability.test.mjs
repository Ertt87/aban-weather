import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, firefox, webkit } from 'playwright';
import axe from 'axe-core';
import { shellFiles } from '../../tools/shell.mjs';

const files=await shellFiles();
const origin='http://127.0.0.1:47831';
const date='2026-12-31';
const times=Array.from({length:49},(_,i)=>new Date(Date.parse(date)+i*3600000).toISOString().slice(0,16));
const props={
  time:times,
  temperature_2m:times.map((_,i)=>i<8?12:i<24?0:-12),
  precipitation:times.map((_,i)=>i>24 && i<=32?1:0),
  relative_humidity_2m:times.map(()=>80),
  wind_speed_10m:times.map(()=>3),
  wind_direction_10m:times.map(()=>225),
  wind_gusts_10m:times.map(()=>6),
  weather_code:times.map(()=>3),
  pressure_msl:times.map(()=>1020),
};
const hourly=Object.fromEntries(Object.entries(props).flatMap(([key,val])=>key==='time'?[[key,val]]:
  ['ecmwf_ifs025','ecmwf_aifs025_single','icon_seamless','gfs_seamless'].map(m=>[key+'_'+m,val])));
const types={js:'text/javascript',css:'text/css',html:'text/html; charset=utf-8',svg:'image/svg+xml'};

async function openDashboard(browser,width,engine) {
  const page=await browser.newPage({viewport:{width,height:900}, timezoneId:'Europe/London',
    isMobile:width<500 && engine!=='firefox',hasTouch:width<500,
    reducedMotion:'reduce',serviceWorkers:'block'});
  page.setDefaultTimeout(8000);
  await page.route('**/*', r=>{
    const url=new URL(r.request().url());
    if (url.origin===origin) {
      const path=url.pathname.slice(1)||'index.html';
      if (files.has(path)) return r.fulfill({body:files.get(path),contentType:types[path.split('.').at(-1)]||'application/json'});
    }
    if (url.hostname==='api.open-meteo.com' && url.searchParams.get('models')?.includes(',')) return r.fulfill({json:{hourly}});
    if (url.hostname==='archive-api.open-meteo.com') {
      const start=Date.parse(url.searchParams.get('start_date'));
      const end=Date.parse(url.searchParams.get('end_date'));
      const days=Array.from({length:Math.min(500,(end-start)/86400000+1)},(_,i)=>new Date(start+i*86400000).toISOString().slice(0,10));
      return r.fulfill({json:{daily:{time:days,temperature_2m_max:days.map(()=>7),temperature_2m_min:days.map(()=>0)}}});
    }
    return r.fulfill({status:503});
  });
  await page.clock.setFixedTime(new Date('2026-12-31T05:00:00Z'));
  return page;
}

async function checkAccessibility(page,view) {
  const errors=await page.evaluate(async()=>{
    const result=await window.axe.run(document,{
      runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}
    });
    return result.violations.map(v=>[v.id, v.nodes[0].target, v.nodes[0].failureSummary]);
  });
  assert.deepEqual(errors,[],view+' '+JSON.stringify(errors));
}

for(const [name,engine] of Object.entries({chromium,webkit,firefox})){
  test(name+' • responsive layout, focus, overnight chart and archive navigation', {timeout:120000}, async t=>{
    const browser=await engine.launch(name==='chromium'?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE}:{});
    t.after(()=>browser.close());
    for(const width of [390,1440]){
      await t.test(width+'px',async()=>{
        const page=await openDashboard(browser,width,name);
        const errors=[];
        page.on('pageerror',e=>errors.push(e.message));
        try{
          await page.goto(origin);
          const el=id=>page.locator('#'+id);
          await page.waitForFunction(()=>document.querySelector('#liveStatusText').textContent==='АНСАМБЛЬ');
          const fits=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth + 1));
          await fits();
          const audit=name==='chromium';
          if(audit){
            await page.evaluate(axe.source);
            await checkAccessibility(page,'main');
          }
          await el('openWorkPanel').click();
          assert.equal(await el('workPanel').evaluate(d=>d.open),true);
          for(const [name,value] of Object.entries({duration:3,minC:-5,maxC:2,rain:0,gust:8})) {
            await page.locator('#workForm [name='+name+']').fill(String(value));
          }
          await page.locator('#workForm button').click();
          assert.match(await el('workResults').textContent(),/31\.12 13:00.*01\.01 00:00/);
          await el('workOperation').selectOption('1');
          assert.equal(await page.locator('#workForm [name=gust]').inputValue(),'');
          await el('workOperation').selectOption('0');
          assert.equal(await page.locator('#workForm [name=gust]').inputValue(),'8');
          await el('skillPanel').locator('summary').click();
          await page.waitForFunction(()=>document.querySelector('#skillCoverage').textContent.includes('Записей прогноза:'));
          assert.match(await el('skillResults').textContent(),/нет совпадающих дат/);
          if(audit)await checkAccessibility(page,'planning');
          await fits();
          await el('workPanel').locator('summary').click();
          await el('skillPanel').locator('summary').click();
          await el('btnOpenSettings').focus();
          await el('btnOpenSettings').press('Enter');
          assert.equal(await el('btnCloseSettings').evaluate(b=>b===document.activeElement),true);
          if (audit) await checkAccessibility(page,'settings');
          await el('modalTabBtn-general').press('ArrowRight');
          assert.equal(await el('modalTabBtn-diagnostics').getAttribute('aria-selected'),'true');
          if(audit) await checkAccessibility(page,'diagnostics');
          await el('modalTabBtn-diagnostics').press('ArrowRight');
          if(audit) await checkAccessibility(page,'cache');
          await page.keyboard.press('Escape');
          assert.equal(await el('btnOpenSettings').evaluate(b=>b===document.activeElement),true);
          await el('drawerToggleTrigger').click();
          await el('windowBtn-night').click();
          assert.equal(await el('diurnalWindowAvgTemp').textContent(),'-8.0°C');
          assert.equal(await el('inspectorNightTemp').textContent(),'-12.0°C');
          assert.equal(await el('inspectorNightPrecip').textContent(),'8.0 мм');
          const card=await el('forecastStripContainer').locator('button').first().textContent();
          assert.match(card,/Ночь 20–08 ч/);
          assert.match(card,/-12\.0°/);
          assert.match(card,/8\.0 мм/);
          assert.match(await el('windowHoursCount').textContent(),/12\/12/);
          await page.evaluate(()=>Object.defineProperty(navigator,'share',{
            value:async ({text})=>{ window.testSummary=text; }
          }));
          await el('btnShareSummary').click();
          const summary=await page.evaluate(()=>window.testSummary);
          assert.match(summary,/утро следующего дня .*0\.0°C \/ -12\.0°C.*8\.0 мм/);
          assert.deepEqual(await page.locator('#diurnalChartContainer [tabindex][data-hour]').evaluateAll(nodes=>nodes.map(n=>Number(n.dataset.hour))),
            [20,21,22,23,0,1,2,3,4,5,6,7]);
          await page.locator('#diurnalChartContainer [data-hour="23"][tabindex]').press('ArrowRight');
          assert.match(await el('selectedHourTitle').textContent(),/Следующие сутки.*00:00/);
          assert.equal(await page.evaluate(()=>document.activeElement.dataset.hour),'0');
          for(const key of ['precip','wind','ops']){
            await el('tabBtn-'+key).click();
            assert.equal(await el('tabBtn-'+key).getAttribute('aria-selected'),'true');
            if(audit && key!=='ops') await checkAccessibility(page,key);
          }
          assert.match(await el('operationalTableBody').locator('tr').first().textContent(),/-8\.0°/);
          if(audit) await checkAccessibility(page,'table and filters');
          await el('inputStartDate').evaluate(e=>{e.value='2022-01-01';e.dispatchEvent(new Event('change'))});
          await page.waitForFunction(()=>document.querySelector('#inspectorIndexCounter').textContent.endsWith('/ 14'));
          await el('inputEndDate').evaluate(e=>{e.value='2022-12-31';e.dispatchEvent(new Event('change'))});
          await page.waitForFunction(()=>document.querySelector('#inspectorIndexCounter').textContent.endsWith('/ 365'));
          assert.equal(await el('forecastStripContainer').locator('button').count(),35);
          assert.ok(await page.evaluate(()=>document.querySelectorAll('*').length < 3000));
          await el('pageForward').click();
          assert.equal(await el('pageDate').inputValue(),'2022-02-05');
          await el('pageDate').evaluate(e=>{e.value='2022-12-31';e.dispatchEvent(new Event('change'))});
          assert.match(await el('inspectorIndexCounter').textContent(),/365 \/ 365/);
          await el('btnNextDay').click();
          assert.equal(await el('pageDate').inputValue(),'2022-01-01');
          if(width===390){
            await page.setViewportSize({width:320,height:800});
            await page.evaluate(()=>{document.documentElement.style.fontSize='200%'});
            await fits();
          }
          assert.deepEqual(errors,[]);
        }finally{await page.close()}
      });
    }
  });
}

test('the journal pairs only prior forecasts with checked observations, across reloads', async t=>{
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE});
  t.after(()=>browser.close());
  const page=await openDashboard(browser,390,'chromium');
  await page.goto(origin);
  const panel=page.locator('#skillPanel summary');
  await panel.click();
  await page.waitForFunction(()=>/Записей прогноза: [1-9]/.test(document.querySelector('#skillCoverage').textContent));
  await page.clock.setFixedTime(new Date('2027-01-02T05:00:00Z'));
  await page.reload();
  await panel.click();
  const upload=quality=>page.locator('#observationsFile').setInputFiles({
    name:'station.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify([
      {kind:'observation',station:'29485',date:'2027-01-01',maxC:-10,quality}
    ]))
  });
  await upload('unchecked');
  await page.waitForFunction(()=>document.querySelector('#journalMessage').textContent.includes('подтвердите'));
  await upload('checked');
  await page.locator('#skillResults tbody tr').first().waitFor();
  assert.match(await page.locator('#skillResults').textContent(),/Прогноз приложения.*2\.00-2\.002\.00/);
  await page.locator('#skillStation').selectOption('local');
  await page.waitForFunction(()=>document.querySelector('#skillResults').textContent.includes('нет совпадающих'));
  await page.locator('#clearJournal').click();
  await page.locator('#clearJournal').click();
  await page.waitForFunction(()=>document.querySelector('#skillCoverage').textContent.includes('Записей прогноза: 0'));
  const journalR03=await page.evaluate(async()=>{
    const {saveForecasts,readJournal,clearJournal}=await import('./js/verification-store.js');
    await saveForecasts([{
      key:'2027-01-03/1',date:'2027-01-03',lead:1,issuedAtIso:null,
      receivedAtIso:'2027-01-02T03:00:00Z',source:'live_google_wn3',
      models:{ensemble:{precipMm:2}}
    }],'2027-01-02');
    await saveForecasts([{
      key:'2027-01-03/1',date:'2027-01-03',lead:1,issuedAtIso:null,
      receivedAtIso:'2027-01-02T06:00:00Z',source:'live_google_wn3',
      models:{ensemble:{precipMm:9,minC:5,maxC:15}}
    }],'2027-01-02');
    await saveForecasts([{
      key:'2027-01-03/1',date:'2027-01-03',lead:1,issuedAtIso:null,
      receivedAtIso:'2027-01-02T09:00:00Z',source:'live_google_wn3',
      models:{ensemble:{precipMm:1,minC:-8,maxC:20}}
    }],'2027-01-03');
    const saved=(await readJournal()).forecasts.find(r=>r.key==='2027-01-03/1');
    await clearJournal();
    return saved?.models?.ensemble;
  });
  assert.deepEqual(journalR03,{precipMm:2,minC:5,maxC:15});
});
