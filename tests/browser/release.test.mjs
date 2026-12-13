import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { chromium } from 'playwright';
import { shellFiles, withManifest } from '../../tools/shell.mjs';

const worker = await readFile(new URL('../../sw.js', import.meta.url), 'utf8');
const mime = {js:'text/javascript',css:'text/css',html:'text/html',svg:'image/svg+xml',webmanifest:'application/manifest+json'};

async function serve(t, release) {
  const server = createServer((req,res) => {
    const path = req.url.split('?')[0].slice('/aban/'.length) || 'index.html';
    const body = path === 'sw.js' ? release.worker : release.files.get(path);
    res.writeHead(body == null ? 404 : 200, {
      'Content-Type': (mime[path.split('.').at(-1)] || 'text/plain') + '; charset=utf-8',
      'Cache-Control':'no-store',
    });
    res.end(body ?? '');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const browser = await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE});
  t.after(() => browser.close());
  return {origin:'http://127.0.0.1:'+server.address().port+'/aban/',context:await browser.newContext()};
}

test('a partial release never replaces A, two clients switch together to B and roll back to A', {timeout:40000}, async t => {
  function build(id) {
    const files=new Map([['index.html','<title>'+id+'</title>'],['js/app.js','// '+id],['js/config.js','// '+id]]);
    return {worker:withManifest(worker,files),files};
  }
  const live=build('A');
  const {context,origin}=await serve(t,live);
  const first=await context.newPage();
  await first.goto(origin);
  await first.evaluate(async()=>{
    await navigator.serviceWorker.register('./sw.js');
    await navigator.serviceWorker.ready;
  });
  await first.waitForFunction(()=>navigator.serviceWorker.controller);
  const second=await context.newPage();
  await second.goto(origin);
  const read = p => p.evaluate(()=>Promise.all(['js/app.js','js/config.js'].map(async f=>(await fetch(f)).text())));
  const update = async () => first.evaluate(async()=>{
    const reg=await navigator.serviceWorker.ready;
    const result=new Promise(resolve => reg.addEventListener('updatefound',()=>{
      const sw=reg.installing;
      sw.addEventListener('statechange',()=>{
        if (sw.state==='redundant' || sw.state==='installed') resolve(sw.state);
      });
    },{once:true}));
    await reg.update();
    return result;
  });
  Object.assign(live,build('B'));
  live.files.set('js/config.js','// A');
  assert.equal(await first.evaluate(async()=> (await fetch('js/app.js')).text()),'// A');
  assert.equal(await update(),'redundant');
  await context.setOffline(true);
  for(const page of [first,second]) assert.deepEqual(await read(page),['// A','// A']);
  for (const id of ['B','A']) {
    await context.setOffline(false);
    Object.assign(live,build(id));
    assert.equal(await update(),'installed');
    for (const page of [first,second]) await page.evaluate(()=>{
      window.changed=false;
      navigator.serviceWorker.addEventListener('controllerchange',()=>{window.changed=true},{once:true});
    });
    await first.evaluate(async()=> (await navigator.serviceWorker.ready).waiting.postMessage({type:'SKIP_WAITING'}));
    for(const page of [first,second]) await page.waitForFunction(()=>window.changed);
    await context.setOffline(true);
    for(const page of [first,second]) {
      assert.deepEqual(await read(page),['// '+id,'// '+id]);
      await page.reload();
      assert.equal(await page.title(),id);
    }
  }
});

test('the complete published asset graph boots offline under a Pages subpath', {timeout:25000}, async t=>{
  const {context,origin}=await serve(t,{worker,files:await shellFiles()});
  const page=await context.newPage();
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{
    localStorage.setItem('aban_ui_prefs_v4',JSON.stringify({sourceMode:'offline_cache'}));
  });
  await page.goto(origin);
  await page.waitForFunction(()=>navigator.serviceWorker.controller);
  await context.setOffline(true);
  await page.reload();
  await page.locator('#btnOpenSettings').click();
  await page.locator('#modalTabBtn-cache').click();
  assert.ok(await page.locator('#modalTabPanel-cache').isVisible());
  await page.waitForFunction(()=>document.querySelector('#shellStatus').textContent.includes('Версия оболочки'));
  assert.ok((await page.locator('#shellStatus').textContent()).includes(worker.match(/const RELEASE = '([^']+)'/)[1]));
  assert.deepEqual(errors,[]);
});