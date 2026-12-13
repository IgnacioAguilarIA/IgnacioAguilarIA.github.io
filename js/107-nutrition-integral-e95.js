/* Agenda FICH — E95: seguimiento nutricional integral opcional por cuenta.
 * La vista permanece oculta por defecto. La preferencia show_extended_nutrition
 * se guarda en nutrition_preferences y queda aislada por user_id mediante RLS.
 */
(function(){
  'use strict';
  const PANEL_ID='nutritionIntegralE95Panel';
  const SETTINGS_ID='nutritionIntegralE95Settings';
  const CONFIG_BTN_ID='nutritionIntegralE95ConfigBtn';
  const PREF_COLUMN='show_extended_nutrition';
  const MIGRATION='sql/53-nutrition-integral-preferences-and-data-e95.sql';
  const TIME_ZONE='America/Argentina/Cordoba';
  const METRICS=[
    {key:'fiber_g',label:'Fibra',unit:'g',icon:'🌾'},
    {key:'sugars_g',label:'Azúcares',unit:'g',icon:'🍯'},
    {key:'saturated_fat_g',label:'Grasas saturadas',unit:'g',icon:'🥑'},
    {key:'sodium_mg',label:'Sodio',unit:'mg',icon:'🧂'},
    {key:'calcium_mg',label:'Calcio',unit:'mg',icon:'🥛'},
    {key:'iron_mg',label:'Hierro',unit:'mg',icon:'🫘'},
    {key:'potassium_mg',label:'Potasio',unit:'mg',icon:'🍌'}
  ];
  let enabled=false;
  let activeUid='';
  let busy=false;
  let migrationReady=true;
  let panel=null;
  let configButton=null;
  let modal=null;
  let refreshToken=0;
  let refreshTimer=null;

  const $=(selector,root=document)=>root.querySelector(selector);
  const esc=value=>{const node=document.createElement('span');node.textContent=String(value??'');return node.innerHTML};
  const num=value=>{if(value===null||value===undefined||String(value).trim()==='')return null;const n=Number(value);return Number.isFinite(n)&&n>=0?n:null};
  const ownerId=()=>{try{return typeof currentUser!=='undefined'&&currentUser?.id?String(currentUser.id):''}catch(_){return ''}};
  async function client(){
    try{if(window.sb?.from)return window.sb;if(typeof sb!=='undefined'&&sb?.from)return sb;if(typeof ensureSupabase==='function')return await ensureSupabase()}catch(_){return null}
    return null;
  }

  function normalizeNutrients(raw,fiberFallback=null){
    const source=raw&&typeof raw==='object'&&!Array.isArray(raw)?raw:{};
    const pick=(...values)=>{for(const value of values){const v=num(value);if(v!==null)return v}return null};
    const hasCanonicalFiber=Object.prototype.hasOwnProperty.call(source,'fiber_g');
    return {
      fiber_g:hasCanonicalFiber?num(source.fiber_g):pick(source.fiber,source.fibre,fiberFallback),
      sugars_g:pick(source.sugars_g,source.sugars,source.sugar),
      saturated_fat_g:pick(source.saturated_fat_g,source.saturated_fat,source['saturated-fat']),
      sodium_mg:pick(source.sodium_mg,source.sodium),
      calcium_mg:pick(source.calcium_mg,source.calcium),
      iron_mg:pick(source.iron_mg,source.iron),
      potassium_mg:pick(source.potassium_mg,source.potassium)
    };
  }
  function createAccumulator(){return {sum:0,known:0,missing:0,foods:0}}
  function createTotals(){return Object.fromEntries(METRICS.map(metric=>[metric.key,createAccumulator()]))}
  function addFood(totals,food,grams){
    const weight=num(grams);
    if(weight===null)return;
    const nutrients=normalizeNutrients(food?.extended_nutrients??food?.extendedNutrients,food?.fiber_per_100g??food?.fiber);
    for(const metric of METRICS){
      const target=totals[metric.key];target.foods++;
      if(weight===0){target.known++;continue}
      const value=nutrients[metric.key];
      if(value===null)target.missing++;
      else{target.known++;target.sum+=(value*weight/100)}
    }
  }
  function mergeTotals(target,source){
    for(const metric of METRICS){const a=target[metric.key],b=source[metric.key];a.sum+=b.sum;a.known+=b.known;a.missing+=b.missing;a.foods+=b.foods}
    return target;
  }
  function formatMetric(value,unit){
    const rounded=Math.round(value*10)/10;
    const shown=Number.isInteger(rounded)?String(rounded):rounded.toFixed(1);
    return `${shown} ${unit}`;
  }
  function metricDisplay(data,metric){
    if(!data||data.foods===0)return '—';
    if(data.known===0)return 'Sin dato';
    const formatted=formatMetric(data.sum,metric.unit);
    return data.missing>0?`Parcial · ${formatted}`:formatted;
  }
  function coverageDisplay(data){
    if(!data||data.foods===0)return 'Sin alimentos registrados';
    return `${data.known} de ${data.foods} alimentos con dato`;
  }
  function dateKey(date=new Date()){
    const parts=new Intl.DateTimeFormat('en-CA',{timeZone:TIME_ZONE,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(date);
    const map=Object.fromEntries(parts.map(part=>[part.type,part.value]));
    return `${map.year}-${map.month}-${map.day}`;
  }
  function dateRange(days=7){
    const [year,month,day]=dateKey().split('-').map(Number);
    const end=Date.UTC(year,month-1,day);const out=[];
    for(let offset=days-1;offset>=0;offset--){const d=new Date(end-offset*86400000);out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,'0')}-${String(d.getUTCDate()).padStart(2,'0')}`)}
    return out;
  }
  function dateLabel(key){
    const [y,m,d]=key.split('-').map(Number);
    return new Intl.DateTimeFormat('es-AR',{day:'2-digit',month:'short',timeZone:'UTC'}).format(new Date(Date.UTC(y,m-1,d,12)));
  }
  function gramsFromSnapshot(row,snapshot,dataApi){
    const candidates=[snapshot?.consumed_quantity_g,snapshot?.quantity_in_grams,snapshot?.actual_quantity_g];
    for(const candidate of candidates){const value=num(candidate);if(value!==null)return value}
    const quantity=row?.quantity??snapshot?.quantity;
    const unit=String(row?.unit||snapshot?.unit||'').toLowerCase();
    if(unit==='g'||unit==='gramos'||unit==='gram')return num(quantity);
    try{const grams=dataApi?.weightInGrams?.({...snapshot,quantity,unit});return num(grams)}catch(_){return null}
  }
  function historyTotals(rows){
    const byDate=new Map();
    for(const key of dateRange(7))byDate.set(key,createTotals());
    const api=window.AgendaNutritionData;
    for(const row of Array.isArray(rows)?rows:[]){
      const date=String(row?.consumed_date||'');if(!byDate.has(date))continue;
      const snapshot=row?.item_snapshot&&typeof row.item_snapshot==='object'?row.item_snapshot:{};
      const grams=gramsFromSnapshot(row,snapshot,api);
      if(grams===null)continue;
      addFood(byDate.get(date),snapshot,grams);
    }
    return byDate;
  }
  function currentDayIndex(){
    try{if(typeof getArgentinaWeekday==='function'){const n=Number(getArgentinaWeekday());if(Number.isInteger(n)&&n>=0&&n<=6)return n}}catch(_){ }
    const weekday=new Intl.DateTimeFormat('en-US',{timeZone:TIME_ZONE,weekday:'short'}).format(new Date());
    return ({Mon:0,Tue:1,Wed:2,Thu:3,Fri:4,Sat:5,Sun:6})[weekday]??0;
  }
  async function plannedTotals(uid){
    const totals=createTotals();const api=window.AgendaNutritionData;
    if(!api?.loadMealItems)return totals;
    const c=await client();if(!c?.from)throw new Error('Supabase no está disponible para consultar la planificación de hoy.');
    const {data:meals,error}=await c.from('nutrition_meals').select('id,day').eq('user_id',uid).eq('day',currentDayIndex());
    if(error)throw error;
    if(ownerId()!==uid)throw new Error('La cuenta activa cambió al cargar el seguimiento nutricional.');
    const batches=await Promise.all((Array.isArray(meals)?meals:[]).filter(meal=>meal?.id).map(async meal=>{
      const items=await api.loadMealItems(String(meal.id),uid);return Array.isArray(items)?items:[];
    }));
    if(ownerId()!==uid)throw new Error('La cuenta activa cambió al cargar el seguimiento nutricional.');
    batches.flat().forEach(item=>{
      let grams=num(item?.quantity_in_grams);
      if(grams===null){try{grams=num(api.weightInGrams?.(item))}catch(_){grams=null}}
      if(grams!==null)addFood(totals,item,grams);
    });
    return totals;
  }
  function renderDaily(planned,consumed){
    const host=$('#e95NutrientDaily');if(!host)return;
    host.innerHTML=METRICS.map(metric=>{
      const p=planned[metric.key],c=consumed[metric.key];
      return `<article class="e95-nutrient-card"><div class="e95-nutrient-title"><span aria-hidden="true">${metric.icon}</span><strong>${metric.label}</strong></div><div class="e95-nutrient-values"><div><small>Planificado</small><b>${esc(metricDisplay(p,metric))}</b><small>${esc(coverageDisplay(p))}</small></div><div><small>Consumido</small><b>${esc(metricDisplay(c,metric))}</b><small>${esc(coverageDisplay(c))}</small></div></div></article>`;
    }).join('');
  }
  function renderHistory(byDate){
    const host=$('#e95NutrientHistory');if(!host)return;
    const keys=[...byDate.keys()].reverse();
    if(!keys.some(key=>METRICS.some(metric=>byDate.get(key)[metric.key].foods>0))){host.innerHTML='<p class="e95-nutrient-empty">Todavía no hay registros de consumo suficientes para mostrar el historial.</p>';return}
    host.innerHTML=keys.map(key=>{
      const totals=byDate.get(key);const has=METRICS.some(metric=>totals[metric.key].foods>0);
      const cells=METRICS.map(metric=>`<div><small>${metric.label}</small><b>${esc(metricDisplay(totals[metric.key],metric))}</b></div>`).join('');
      return `<article class="e95-history-day ${has?'':'is-empty'}"><h4>${esc(dateLabel(key))}${key===dateKey()?' · Hoy':''}</h4>${has?`<div class="e95-history-grid">${cells}</div>`:'<p>Sin registros de consumo.</p>'}</article>`;
    }).join('');
  }
  function setStatus(message,state='info'){
    const host=$('#e95NutrientStatus');if(host){host.textContent=message||'';host.dataset.state=state;host.hidden=!message}
  }
  async function refresh(){
    if(!enabled||!activeUid||!panel||panel.hidden)return;
    const token=++refreshToken,uid=activeUid;
    setStatus('Actualizando datos nutricionales…','loading');
    try{
      const api=window.AgendaNutritionData;
      if(!api?.loadConsumptionHistory)throw new Error('El historial de consumo todavía no está disponible.');
      const [planned,history]=await Promise.all([plannedTotals(uid),api.loadConsumptionHistory(7)]);
      if(token!==refreshToken||ownerId()!==uid)return;
      const date=dateKey();
      const todays=history.filter(row=>String(row.consumed_date||'')===date);
      const consumed=createTotals();
      todays.forEach(row=>{
        const snapshot=row?.item_snapshot&&typeof row.item_snapshot==='object'?row.item_snapshot:{};
        const grams=gramsFromSnapshot(row,snapshot,api);
        if(grams!==null)addFood(consumed,snapshot,grams);
      });
      renderDaily(planned,consumed);
      renderHistory(historyTotals(history));
      setStatus('Los valores son informativos y dependen de la información disponible en cada alimento. «Sin dato» no equivale a cero.','info');
    }catch(error){
      if(token!==refreshToken||ownerId()!==uid)return;
      console.warn('Nutrición integral E95:',error);
      setStatus(error?.message||'No se pudo cargar el seguimiento nutricional.','error');
    }
  }
  function scheduleRefresh(){
    if(refreshTimer)clearTimeout(refreshTimer);
    refreshTimer=setTimeout(()=>{refreshTimer=null;refresh().catch(()=>{})},160);
  }
  function renderVisibility(){
    if(panel)panel.hidden=!enabled;
    if(configButton){configButton.textContent=enabled?'⚙ Nutrición integral · Activada':'⚙ Configurar nutrición integral';configButton.setAttribute('aria-pressed',enabled?'true':'false')}
    if(!enabled){refreshToken++;setStatus('','info')}
    else scheduleRefresh();
  }
  function closeModal(){if(modal){modal.remove();modal=null}document.body.style.overflow=''}
  function openSettings(){
    closeModal();
    const uid=ownerId();
    const migrationNote=!migrationReady?`<div class="e95-settings-warning">Para activar esta herramienta, primero ejecutá la migración <code>${MIGRATION}</code> en Supabase. La opción permanece desactivada hasta que la base esté preparada.</div>`:'';
    const signedNote=!uid?'<p class="e95-settings-note">Iniciá sesión para guardar esta preferencia en tu cuenta.</p>':'';
    const box=document.createElement('div');box.className='e95-settings-overlay';box.id=SETTINGS_ID;
    box.innerHTML=`<section class="e95-settings-modal" role="dialog" aria-modal="true" aria-labelledby="e95SettingsTitle"><header><div><h3 id="e95SettingsTitle">Nutrición integral</h3><p>Elegí si querés ver nutrientes adicionales además de tus macros habituales.</p></div><button type="button" class="e95-settings-close" aria-label="Cerrar">×</button></header><div class="e95-settings-body">${migrationNote}${signedNote}<label class="e95-settings-toggle"><input id="e95ShowNutrientsToggle" type="checkbox" ${enabled?'checked':''} ${!uid||!migrationReady||busy?'disabled':''}><span><strong>Mostrar seguimiento de nutrientes adicionales</strong><small>Fibra, azúcares, grasas saturadas, sodio, calcio, hierro y potasio.</small></span></label><p class="e95-settings-note">Desactivada por defecto. La elección se guarda en tu cuenta y no cambia la información de otros usuarios ni el resumen habitual de calorías y macros.</p><div id="e95SettingsStatus" class="e95-settings-status" role="status" aria-live="polite"></div><footer><button type="button" class="e95-settings-secondary" data-e95-cancel>Cancelar</button><button type="button" class="e95-settings-primary" id="e95SaveSetting" ${!uid||!migrationReady||busy?'disabled':''}>Guardar preferencia</button></footer></div></section>`;
    document.body.appendChild(box);modal=box;document.body.style.overflow='hidden';
    $('.e95-settings-close',box).addEventListener('click',closeModal);
    $('[data-e95-cancel]',box).addEventListener('click',closeModal);
    box.addEventListener('click',event=>{if(event.target===box)closeModal()});
    box.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();closeModal()}});
    $('#e95SaveSetting',box).addEventListener('click',saveSetting);
  }
  function isMissingColumnError(error){
    const code=String(error?.code||'');const message=String(error?.message||'').toLowerCase();
    return code==='42703'||code==='PGRST204'||message.includes(PREF_COLUMN)||message.includes('schema cache');
  }
  async function saveSetting(){
    const uid=ownerId();if(!uid||busy)return;
    const check=$('#e95ShowNutrientsToggle',modal);const next=!!check?.checked;
    const status=$('#e95SettingsStatus',modal);const button=$('#e95SaveSetting',modal);
    busy=true;if(button){button.disabled=true;button.textContent='Guardando…'}if(check)check.disabled=true;
    if(status)status.textContent='Guardando la preferencia en tu cuenta…';
    try{
      const c=await client();if(!c?.from)throw new Error('No se pudo conectar con Supabase.');
      const {data:existing,error:readError}=await c.from('nutrition_preferences').select('user_id').eq('user_id',uid).maybeSingle();
      if(readError)throw readError;
      if(ownerId()!==uid)throw new Error('La cuenta activa cambió. Volvé a abrir la configuración.');
      const payload={show_extended_nutrition:next,updated_at:new Date().toISOString()};
      const result=existing
        ?await c.from('nutrition_preferences').update(payload).eq('user_id',uid)
        :await c.from('nutrition_preferences').insert({user_id:uid,show_extended_nutrition:next});
      if(result?.error)throw result.error;
      if(ownerId()!==uid)throw new Error('La cuenta activa cambió durante el guardado.');
      migrationReady=true;enabled=next;activeUid=uid;renderVisibility();closeModal();
    }catch(error){
      console.warn('No se pudo guardar la preferencia E95:',error);
      if(isMissingColumnError(error))migrationReady=false;
      if(status)status.textContent=isMissingColumnError(error)?`La base todavía no reconoce la preferencia E95. Ejecutá ${MIGRATION} y volvé a intentar.`:(error?.message||'No se pudo guardar la preferencia.');
    }finally{
      busy=false;
      if(modal){const save=$('#e95SaveSetting',modal),toggle=$('#e95ShowNutrientsToggle',modal);if(save){save.disabled=!ownerId()||!migrationReady;save.textContent='Guardar preferencia'}if(toggle)toggle.disabled=!ownerId()||!migrationReady}
    }
  }
  async function loadSetting(){
    const uid=ownerId();activeUid=uid;enabled=false;migrationReady=true;renderVisibility();
    if(!uid){renderVisibility();return}
    const c=await client();if(!c?.from){setStatus('Supabase no está disponible para leer la preferencia. La herramienta permanece oculta.','error');return}
    try{
      const {data,error}=await c.from('nutrition_preferences').select(`${PREF_COLUMN}`).eq('user_id',uid).maybeSingle();
      if(ownerId()!==uid)return;
      if(error)throw error;
      enabled=data?.[PREF_COLUMN]===true;
      migrationReady=true;
      renderVisibility();
    }catch(error){
      if(ownerId()!==uid)return;
      console.warn('No se pudo leer la preferencia E95:',error);
      enabled=false;
      if(isMissingColumnError(error)){migrationReady=false;setStatus(`Para habilitar esta opción, ejecutá ${MIGRATION} en Supabase. El panel sigue oculto.`, 'warning');}
      else setStatus('No se pudo leer la preferencia de esta cuenta. La herramienta permanece oculta por seguridad.','error');
      renderVisibility();
    }
  }
  function installUi(){
    const actions=$('#nutritionPanel .nutrition-actions');if(!actions)return false;
    configButton=$('#'+CONFIG_BTN_ID);
    if(!configButton){
      // Compatibilidad con copias antiguas del HTML: crear el control si falta.
      configButton=document.createElement('button');configButton.id=CONFIG_BTN_ID;configButton.type='button';configButton.className='small-btn e95-nutrition-tool-btn';configButton.textContent='⚙ Configurar nutrición integral';configButton.title='Elegir si querés ver fibra, azúcares, sodio y minerales';actions.appendChild(configButton);
    }
    // El botón se declara en index.html para que E13/E15 lo agrupen de forma
    // determinista dentro de Más herramientas → Otras herramientas antes de
    // inicializar este módulo. Aquí solo conectamos su acción, sin duplicarlo.
    if(configButton.dataset.e95HandlerBound!=='1'){
      configButton.addEventListener('click',openSettings);
      configButton.dataset.e95HandlerBound='1';
    }
    if(!$('#'+PANEL_ID)){
      panel=document.createElement('section');panel.id=PANEL_ID;panel.className='e95-nutrition-integral';panel.hidden=true;
      panel.innerHTML=`<header class="e95-integral-head"><div><span class="e95-integral-kicker">SEGUIMIENTO OPCIONAL</span><h3>Nutrición integral</h3><p>Consultá fibra, azúcares, grasas saturadas, sodio y minerales sin modificar tu resumen habitual de macros.</p></div><button type="button" class="e95-integral-settings" id="e95InlineSettings">⚙ Preferencias</button></header><div id="e95NutrientStatus" class="e95-nutrient-status" role="status" aria-live="polite" hidden></div><section class="e95-integral-section"><h4>Hoy · planificado frente a consumido</h4><div id="e95NutrientDaily" class="e95-nutrient-grid"><p class="e95-nutrient-empty">Cargando nutrientes disponibles…</p></div></section><details class="e95-history-disclosure"><summary>Ver historial de los últimos 7 días</summary><div id="e95NutrientHistory" class="e95-history-list"><p class="e95-nutrient-empty">Cargando historial…</p></div></details><p class="e95-integral-footnote">Los valores dependen de la información disponible por alimento y pueden ser parciales. «Sin dato» no equivale a cero. Este panel es informativo y no establece objetivos ni recomendaciones personales.</p></section>`;
      const summary=$('#nutritionDaySummary');if(summary?.parentNode)summary.parentNode.insertBefore(panel,summary.nextSibling);else actions.parentNode?.insertBefore(panel,actions.nextSibling);
    }else panel=$('#'+PANEL_ID);
    $('#e95InlineSettings')?.addEventListener('click',openSettings);
    return true;
  }
  async function bindAuthChanges(){
    if(window.__agendaNutritionIntegralE95AuthBound)return;
    const c=await client();
    if(c?.auth?.onAuthStateChange&&!window.__agendaNutritionIntegralE95AuthBound){
      window.__agendaNutritionIntegralE95AuthBound=true;
      c.auth.onAuthStateChange(()=>setTimeout(()=>loadSetting().catch(()=>{}),0));
    }
  }
  function init(){
    if(!installUi())return;
    loadSetting().catch(()=>{});
    bindAuthChanges().catch(()=>{});
    const events=['agenda:nutrition-day-changed','agenda:nutrition-meal-items-saved','agenda:nutrition-meal-saved','agenda:nutrition-meal-item-consumption-changed','agenda:nutrition-additional-consumption-changed','agenda:nutrition-pantry-consumption-changed'];
    events.forEach(name=>document.addEventListener(name,scheduleRefresh));
    window.addEventListener('online',()=>{if(enabled) scheduleRefresh()});
  }

  window.AgendaNutritionIntegralE95Math={METRICS,normalizeNutrients,createTotals,addFood,mergeTotals,metricDisplay,coverageDisplay,historyTotals,formatMetric};
  window.AgendaNutritionIntegralE95={refresh,scheduleRefresh,openSettings,getEnabled:()=>enabled,getOwner:()=>activeUid};
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
})();
