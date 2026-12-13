import assert from 'node:assert/strict';
import test from 'node:test';
import { parse } from 'acorn';
import { readdir, readFile } from 'node:fs/promises';
import { shellFiles, withManifest } from '../tools/shell.mjs';
import { prepareForecast, commitForecast } from '../js/refresh.js';
import { pageFor, previousDays } from '../js/period.js';

test('all local modules form a DAG and the forecast core stays independent of the browser and storage', async () => {
  const folder = new URL('../js/', import.meta.url);
  const graph = new Map();
  for (const name of await readdir(folder)) {
    if (!name.endsWith('.js')) continue;
    const code = await readFile(new URL(name, folder), 'utf8');
    const {body} = parse(code, {ecmaVersion:'latest',sourceType:'module'});
    const dependencies = body.filter(n=>n.source && ['ImportDeclaration','ExportNamedDeclaration','ExportAllDeclaration'].includes(n.type))
      .map(n=>n.source.value.replace(/^\.\//,''));
    graph.set(name, {dependencies,code});
  }
  const visited = new Set();
  function visit(name, path) {
    assert.ok(graph.has(name), 'Unknown import ' + name);
    assert.ok(!path.includes(name), [...path,name].join(' -> '));
    if (visited.has(name)) return;
    visited.add(name);
    for(const child of graph.get(name).dependencies) visit(child,[...path,name]);
  }
  for (const root of ['ensemble.js','period.js','refresh.js','snapshot.js']) visit(root,[]);
  for (const name of visited) {
    assert.doesNotMatch(name,/^(app|api|storage|charts|.*-view)\.js$/);
    const code = graph.get(name).code.replace(/\/\/[^\n]*/g,'');
    assert.doesNotMatch(code,/\b(document|navigator|localStorage|sessionStorage|indexedDB|fetch|XMLHttpRequest)\b|\bwindow\.(?!isHourActive)/, name);
  }
  for(const name of graph.keys()) visit(name,[]);
});

test('the shipped worker identifies the complete release, including newly added modules', async () => {
  const source=await readFile(new URL('../sw.js',import.meta.url),'utf8');
  assert.equal(source, withManifest(source,await shellFiles()),'Run npm run shell after changing application files');
});

test('yesterday alone cannot replace a forecast and imported MOS never calibrates a new forecast', () => {
  const bundle = date=>({fetchedAtIso:'2026-12-31T05:00:00Z',openMeteoMulti:{daily:{
    time:[date],temperature_2m_max:[7],temperature_2m_min:[-8]
  }}});
  const imported={mos:{bestModelId:'ecmwf_ifs025',models:{ecmwf_ifs025:{dayBiasC:4,nightBiasC:0,samples:48}}}};
  const stale=bundle('2026-12-30');
  assert.throws(()=>prepareForecast(stale,imported), /прогноза/);
  assert.equal(prepareForecast({...stale,isPartial:true},imported),null);
  const ok=prepareForecast(bundle('2026-12-31'),imported);
  assert.equal(ok.forecast.days[0].maxC,7);
  const state=commitForecast(ok,()=>({ok:false}),()=>({cacheSavedAtIso:'2026-12-31T03:30:00Z'}));
  assert.equal(state.storageWarning.savedAt,'2026-12-31T03:30:00Z');
  const pending=prepareForecast({...bundle('2026-12-31'),isPartial:true},null);
  assert.equal(commitForecast(pending,()=>assert.fail('partial write')).storageWarning,null);
});

test('range paging has no holes and crosses neither date gaps nor pentad boundaries', () => {
  const days=Array.from({length:365},(_,index)=>({id:'d'+index,isoDate:new Date(Date.UTC(2025,0,1+index)).toISOString().slice(0,10)}));
  for(const group of [false,true]){
    const whole=[];
    const {size}=pageFor(days,days[0].id,group);
    for(let i=0;i<days.length;i+=size){
      const page=pageFor(days,days[i].id,group);
      assert.equal(page.start%5,0);
      whole.push(...page.days);
    }
    assert.deepEqual(whole,days);
  }
  assert.equal(previousDays(days,30).length,3);
  assert.equal(previousDays([days[0],days[2],days[3]],2).length,1);
});
