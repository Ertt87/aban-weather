import { mergeForecastRecord } from './verification.js';

// Journal is isolated from imported forecasts and the replaceable offline cache.
let opening;
function database() {
  if (!opening) opening = new Promise((resolve,reject) => {
    const request = indexedDB.open('aban-weather-verification',1);
    request.onupgradeneeded = () => {
      for (const name of ['forecasts','observations']) {
        const store = request.result.createObjectStore(name,{keyPath:'key'});
        store.createIndex('date','date');
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return opening;
}

async function transaction(names, mode, run) {
  const db = await database();
  return new Promise((resolve,reject) => {
    const tx = db.transaction(names,mode);
    tx.onabort = () => reject(tx.error);
    const result = run(tx);
    tx.oncomplete = () => resolve(result?.());
  });
}

export function saveForecasts(records, today) {
  if(!records.length) return Promise.resolve();
  return transaction(['forecasts'],'readwrite',tx=>{
    const store=tx.objectStore('forecasts');
    // Keep the FIRST eligible forecast for a station date and calendar lead, including across tabs.
    for (const row of records) {
      const read=store.get(row.key);
      read.onsuccess=()=>{
        const next=mergeForecastRecord(read.result,row,today);
        if(next.action==='add')store.add(next.record);
        else if(next.action==='put')store.put(next.record);
      };
    }
    const cutoff=new Date(Date.parse(today)-365*86400000).toISOString().slice(0,10);
    const old=store.index('date').openKeyCursor(IDBKeyRange.upperBound(cutoff,true));
    old.onsuccess=()=>{
      const cursor=old.result;
      if(cursor){store.delete(cursor.primaryKey);cursor.continue()}
    };
  });
}

export function saveObservations(rows) {
  return transaction(['observations'],'readwrite',tx=>{
    const store=tx.objectStore('observations');
    for(const row of rows)store.put(row);
  });
}

export function readJournal() {
  return transaction(['forecasts','observations'],'readonly',tx=>{
    const forecasts=tx.objectStore('forecasts').getAll();
    const observations=tx.objectStore('observations').getAll();
    return ()=>({forecasts:forecasts.result,observations:observations.result});
  });
}

export function clearJournal() {
  return transaction(['forecasts','observations'],'readwrite',tx=>{
    tx.objectStore('forecasts').clear();
    tx.objectStore('observations').clear();
  });
}