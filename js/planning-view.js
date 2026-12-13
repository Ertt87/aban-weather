import { $ } from './display.js';
import { findWorkWindows, operations } from './work-windows.js';
import { workProfile } from './storage.js';
import { snapshotTimeText } from './snapshot.js';
import { getAbanNowParts, MODEL_META } from './station.js';
import { addDaysIso } from './calendar.js';
import { metrics, parseObservations, scoreForecasts, forecastRecords } from './verification.js';
import { saveForecasts, saveObservations, readJournal, clearJournal } from './verification-store.js';

function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function download(name,data) {
  const link = document.createElement('a');
  const url = URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
  link.href = url;
  link.download = name+'.json';
  link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

const label = ({isoDate,hour}) => isoDate.slice(5).split('-').reverse().join('.') + ' ' + String(hour).padStart(2,'0') + ':00';

export function createPlanningView(state) {
  const form = $('workForm');
  const operation = $('workOperation');
  const results = $('workResults');
  const coverage = $('workCoverage');
  let limits;
  operations.forEach((name,i)=>operation.add(new Option(name,String(i))));
  function restore() {
    limits = workProfile(operation.value);
    for (const input of form.querySelectorAll('[name]')) {
      input.value = limits?.[input.name] ?? (input.name==='horizon' ? '48' : '');
    }
    showWindows();
  }
  function showWindows() {
    results.replaceChildren();
    if (!limits) {
      coverage.textContent='Задайте длительность и пороги для этой операции.';
      return;
    }
    const ds=state.dataset;
    if (!ds || ds.importedSnapshot || ds.sourceType==='reference_wn3' || ds.isPartial) {
      coverage.textContent='Для расчёта нужен завершённый сетевой прогноз. Импорт и сезонные оценки не используются.';
      return;
    }
    try {
      const {matches,counts,covered,horizon}=findWorkWindows(ds.days,getAbanNowParts(),limits);
      const status=matches.length ? 'Подходящих по порогам интервалов: '+matches.length+'.' : 'Подтверждённых интервалов нет.';
      coverage.textContent = [status,'Данные за '+covered+' из '+horizon+' ч.',
        'Вне порогов: '+counts.outside+' ч. Опасные явления: '+counts.hazard+' ч. Пропуски: '+counts.missing+' ч.',
        ds.sourceLabel, snapshotTimeText(ds)].join(' ');
      for(const entry of matches) {
        const card=element('article','');
        const details=['Температура '+entry.minC+'…'+entry.maxC+' °C',
          'Сумма осадков '+entry.rain+' мм','Порывы до '+entry.gust+' м/с'];
        if(entry.wind!=null) details.push('Ветер до '+entry.wind+' м/с');
        if(entry.humidity!=null) details.push('Влажность от '+entry.humidity+'%');
        card.append(element('strong',label(entry.from)+' — '+label(entry.to)+' · '+entry.length+' ч'),
          ...details.map(v=>element('span',v)));
        results.append(card);
      }
    } catch(error) { coverage.textContent=error.message; }
  }
  operation.addEventListener('change',restore);
  form.addEventListener('input',()=>{
    limits=null;
    showWindows();
  });
  form.addEventListener('submit',event=>{
    event.preventDefault();
    limits=Object.fromEntries([...new FormData(form)].map(([k,v])=>[k,v===''?null:Number(v)]));
    if(limits.minC<=limits.maxC && limits.duration<=limits.horizon) workProfile(operation.value,limits);
    showWindows();
  });
  $('openWorkPanel').addEventListener('click',()=>{
    $('workPanel').open=true;
    $('workPanel').querySelector('summary').focus({preventScroll:true});
    $('fieldTools').scrollIntoView({block:'start'});
  });
  $('workPanel').addEventListener('toggle',()=>{ if ($('workPanel').open) showWindows(); });
  restore();

  const note=$('journalMessage');
  const metric=$('skillMetric');
  const lead=$('skillLead');
  const station=$('skillStation');
  const panel=$('skillPanel');
  for (let i=1;i<=7;i++)lead.add(new Option('День +'+i,String(i)));
  for (const [key,name] of Object.entries(metrics))metric.add(new Option(name,key));

  function unavailable() { note.textContent='Локальный журнал недоступен. Проверьте разрешение на хранение данных.'; }
  async function showScores() {
    if (!panel.open) return;
    try {
      const {forecasts,observations}=await readJournal();
      const rows=scoreForecasts(forecasts,observations,{
        field:metric.value,lead:Number(lead.value),station:station.value
      });
      const count=observations.filter(o=>o.station===station.value).length;
      $('skillCoverage').textContent='Записей прогноза: '+forecasts.length+'. Суток наблюдений на выбранной станции: '+count+'.';
      const root=$('skillResults');
      root.replaceChildren();
      if(!rows.length) {
        root.append(element('p','Пока нет совпадающих дат для этого показателя и срока. Оценка точности недоступна.'));
        return;
      }
      const wrap=element('div','');
      wrap.className='data-table-wrap';
      wrap.tabIndex=0;
      wrap.setAttribute('role','region');
      wrap.setAttribute('aria-label','Ошибки прогнозов по наблюдениям');
      const table=element('table','');
      table.className='data-table';
      const head=table.createTHead().insertRow();
      const rain=metric.value==='precipMm';
      const titles=['Модель','Период','Пар','MAE','Смещение','RMSE'];
      if(rain) titles.push('≥5 мм · попадания / пропуски / ложные','Брайер (пар)');
      if(metric.value.endsWith('C'))titles.push('Внутри P10–P90 (пар)');
      for(const title of titles)head.append(element('th',title));
      const body=table.createTBody();
      for(const row of rows) {
        const name=({ensemble:'Прогноз приложения',seasonal:'Сезонная оценка'})[row.model] ||
          MODEL_META[row.model]?.shortName || row.model;
        const values=[name,row.from+' — '+row.to,row.n,row.mae.toFixed(2),row.bias.toFixed(2),row.rmse.toFixed(2)];
        if(rain) values.push([row.hits,row.misses,row.falseAlarms].join(' / '),
          row.brier===null?'—':row.brier.toFixed(3)+' ('+row.brierN+')');
        if(metric.value.endsWith('C')) values.push(row.coverage===null?'—':Math.round(row.coverage*100)+'% ('+row.intervalN+')');
        const tr=body.insertRow();
        for(const val of values)tr.append(element('td',String(val)));
      }
      wrap.append(table);
      root.append(wrap);
    } catch { unavailable(); }
  }
  for(const select of [metric,lead,station]) select.addEventListener('change',showScores);
  panel.addEventListener('toggle',showScores);
  $('loadFacts').addEventListener('click',()=>$('observationsFile').click());
  $('observationsFile').addEventListener('change',async e=>{
    const file=e.currentTarget.files?.[0];
    if(!file)return;
    e.currentTarget.value='';
    let rows;
    try{
      rows=parseObservations(JSON.parse(await file.text()),getAbanNowParts().isoDate);
    }catch(error){
      note.textContent=error instanceof SyntaxError?'Не удалось прочитать JSON. Сверьтесь с шаблоном.':error.message;
      return;
    }
    try {
      await saveObservations(rows);
      station.value=rows[0].station;
      note.textContent='Принято строк: '+rows.length+'. Совпадающие даты и станции обновлены.';
      await showScores();
    }catch{unavailable()}
  });
  $('factsExample').addEventListener('click',()=>download('aban-observations',[
    {kind:'observation',station:station.value,date:addDaysIso(getAbanNowParts().isoDate,-1),
      quality:'unchecked',maxC:null,minC:null,precipMm:null,windMs:null,windMeanMs:null}
  ]));
  $('downloadJournal').addEventListener('click',async()=>{
    try{download('aban-verification',await readJournal())}catch{unavailable()}
  });
  const clear=$('clearJournal');
  let confirmTimer;
  clear.addEventListener('click',async()=>{
    if(!confirmTimer) {
      clear.textContent='Подтвердить удаление';
      confirmTimer=setTimeout(()=>{clear.textContent='Очистить журнал';confirmTimer=null},5000);
      return;
    }
    clearTimeout(confirmTimer);
    confirmTimer=null;
    clear.textContent='Очистить журнал';
    try {
      await clearJournal();
      note.textContent='Прогнозы и наблюдения удалены из журнала.';
      await showScores();
    } catch{unavailable()}
  });

  return {
    refresh() { if($('workPanel').open)showWindows(); },
    async capture(forecast) {
      try {
        await saveForecasts(forecastRecords(forecast),getAbanNowParts().isoDate);
        await showScores();
      } catch { unavailable(); }
    }
  };
}