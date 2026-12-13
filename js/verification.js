import { ABAN_COORDS, getAbanNowParts, hasEnsembleRange } from './station.js';
import { diffDaysIso } from './calendar.js';

export const metrics = {
  maxC: 'Максимум, °C', minC: 'Минимум, °C',
  precipMm: 'Осадки за сутки, мм', windMs: 'Максимальная скорость ветра, м/с'
};

// Lead = difference of local calendar dates. Receipt is not the model run time.
export function forecastRecords(ds) {
  if (!ds || ds.importedSnapshot || ds.isPartial || !ds.sourceType?.startsWith('live_')) return [];
  const timestamp = Date.parse(ds.receivedAtIso);
  if (!Number.isFinite(timestamp)) return [];
  const receivedDate = getAbanNowParts(timestamp).isoDate;
  return ds.days.flatMap(day => {
    const lead = diffDaysIso(day.isoDate,receivedDate);
    if (!day.hasForecast || day.isArchive || day.retainedAtIso || lead < 1 || lead > 7) return [];
    const models = {};
    for (const [name,model] of Object.entries(day.modelBreakdown || {})) {
      if (model.temperatureHours != null && model.temperatureHours < 24) continue;
      models[name] = { minC:model.minC, maxC:model.maxC, precipMm:model.precipMm, windMs:model.windMs };
    }
    const point = { minC:day.minC, maxC:day.maxC, precipMm:day.precipMm,
      windMs:day.windMs, precipProb5mm:day.precipProb5mm };
    if (!Object.keys(metrics).some(k => Number.isFinite(point[k]))) return [];
    if (hasEnsembleRange(day)) {
      point.minCInterval = [day.minP10C,day.minP90C];
      point.maxCInterval = [day.maxP10C,day.maxP90C];
    }
    return [{
      key: day.isoDate + '/' + lead, date:day.isoDate, lead, issuedAtIso:null,
      receivedAtIso:ds.receivedAtIso, source:ds.sourceType, lat:ABAN_COORDS.lat, lon:ABAN_COORDS.lon,
      models:{ ensemble:point, ...models, seasonal:{ minC:day.climMinC,maxC:day.climMaxC } }
    }];
  });
}

export function parseObservations(input,today) {
  if (!Array.isArray(input) || input.length===0) throw new Error('Нужен список завершённых суток с наблюдениями.');
  const seen = new Set();
  return input.map((row,i)=>{
    const date = row?.date;
    const stamp = Date.parse(date);
    const key = row?.station + '/' + date;
    const fail = message => { throw new Error('Строка ' + (i+1) + '. ' + message); };
    if (!Number.isFinite(stamp) || new Date(stamp).toISOString().slice(0,10)!==date || date>=today)
      fail('Нужна прошедшая дата в формате ГГГГ-ММ-ДД по Абану.');
    if (!['29485','local'].includes(row.station) || row.quality !== 'checked' || row.kind !== 'observation')
      fail('Укажите станцию и подтвердите, что это проверенное наблюдение.');
    if (seen.has(key)) fail('Повтор станции и даты.');
    seen.add(key);
    const observation = { key, date, station:row.station, quality:row.quality, kind:row.kind };
    for (const field of Object.keys(metrics)) {
      const v = row[field];
      if (v == null) continue;
      if (!Number.isFinite(v) || (field.endsWith('C') ? Math.abs(v)>100 : v<0)) fail('Недопустимое значение ' + field);
      observation[field]=v;
    }
    if (!Object.keys(metrics).some(k=>Number.isFinite(observation[k])) || observation.minC > observation.maxC)
      fail('Проверьте числа и границы температуры.');
    return observation;
  });
}

export function scoreForecasts(records,observations,{station,lead,field}) {
  const actual=new Map(observations.filter(o=>o.station===station && o.kind==='observation' &&
    o.quality==='checked' && Number.isFinite(o[field])).map(o=>[o.date,o[field]]));
  const groups=new Map();
  for(const record of records) {
    if(record.lead!==lead || !actual.has(record.date)) continue;
    const value=actual.get(record.date);
    for(const [model,point] of Object.entries(record.models)) {
      if(!Number.isFinite(point[field])) continue;
      if(!groups.has(model)) groups.set(model,[]);
      groups.get(model).push({date:record.date,predicted:point[field],value,interval:point[field+'Interval'],
        probability:point.precipProb5mm});
    }
  }
  return [...groups].map(([model,rows])=>{
    const n=rows.length;
    const dates=rows.map(r=>r.date).sort();
    const mean=fn=>rows.reduce((s,r)=>s+fn(r.predicted-r.value),0)/n;
    const intervals=rows.filter(r=>r.interval?.length===2 && r.interval.every(Number.isFinite));
    const probs=rows.filter(r=>Number.isFinite(r.probability));
    return { model,n,from:dates[0],to:dates.at(-1),
      mae:mean(Math.abs),bias:mean(x=>x),rmse:Math.sqrt(mean(x=>x*x)),
      intervalN:intervals.length,
      coverage:intervals.length ? intervals.filter(r=>r.value>=r.interval[0] && r.value<=r.interval[1]).length/intervals.length : null,
      hits: rows.filter(r=>r.predicted>=5 && r.value>=5).length,
      misses: rows.filter(r=>r.predicted<5 && r.value>=5).length,
      falseAlarms: rows.filter(r=>r.predicted>=5 && r.value<5).length,
      brierN:probs.length,
      brier:field==='precipMm' && probs.length ? probs.reduce((s,r)=>s+(r.probability/100-Number(r.value>=5))**2,0)/probs.length : null
    };
  });
}