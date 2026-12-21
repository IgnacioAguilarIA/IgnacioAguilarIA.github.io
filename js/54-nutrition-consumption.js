(function(){
  'use strict';

  const $=id=>document.getElementById(id);
  const cache=new Map();
  let observer=null;
  let renderTimer=null;
  let activeDateKey='';
  const pendingFlushes=new Map();
  const expiredResetFlushes=new Map();
  const expiredResetBacklog=new Map();
  const itemSyncLocks=new Map();
  const loadVersions=new Map();
  let decorateVersion=0;
  let forceDecorateQueued=false;

  function uid(){return String((typeof currentUser!=='undefined'&&currentUser?.id)||'guest')}
  function cacheKey(mealId,userId=uid()){return `${String(userId)}::${String(mealId)}`}
  function localItemsKey(mealId,userId=uid()){return `agendaNutritionMealItemsCache:${String(userId)}:${String(mealId)}`}
  function queueKey(userId=uid()){return `agendaNutritionPendingConsumption:${String(userId)}`}
  function fallbackKey(itemId,userId=uid()){return `agendaNutritionConsumed:${String(userId)}:${String(itemId)}`}
  function dateKeyInCordoba(value=new Date()){
    const d=value instanceof Date?value:new Date(value);if(!Number.isFinite(d.getTime()))return '';
    const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Argentina/Cordoba',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(d);
    const map=Object.fromEntries(parts.map(p=>[p.type,p.value]));return `${map.year}-${map.month}-${map.day}`;
  }
  function readFallback(itemId,userId=uid()){
    try{
      const key=fallbackKey(itemId,userId);
      const raw=localStorage.getItem(key);
      if(raw==='0'||!raw)return false;
      // Los valores heredados sin fecha no permiten distinguir el día del consumo.
      // Se descartan para no resucitar un consumo de una jornada anterior.
      if(raw==='1'){clearFallback(itemId,userId);return false;}
      const [value,date]=raw.split('|');
      if(value==='1'&&date===dateKeyInCordoba(new Date()))return true;
      if(value==='1'&&date)clearFallback(itemId,userId);
      return false;
    }catch(_){return false}
  }
  function writeFallback(itemId,value,userId=uid()){try{localStorage.setItem(fallbackKey(itemId,userId),`${value?'1':'0'}|${dateKeyInCordoba(new Date())}`)}catch(_){}}
  function clearFallback(itemId,userId=uid()){try{localStorage.removeItem(fallbackKey(itemId,userId))}catch(_){}}
  function readPending(userId=uid()){try{const v=JSON.parse(localStorage.getItem(queueKey(userId))||'{}');return v&&typeof v==='object'&&!Array.isArray(v)?v:{}}catch(_){return {}}}
  function writePending(queue,userId=uid()){try{localStorage.setItem(queueKey(userId),JSON.stringify(queue));return true}catch(_){return false}}
  function writeItemCache(mealId,items,userId=uid()){try{localStorage.setItem(localItemsKey(mealId,userId),JSON.stringify({saved_at:Date.now(),items:(items||[]).map(x=>({...x,persisted:!!x.persisted}))}));}catch(_){}}
  function readItemCache(mealId,userId=uid()){try{const parsed=JSON.parse(localStorage.getItem(localItemsKey(mealId,userId))||'null');return Array.isArray(parsed?.items)?parsed.items:[]}catch(_){return []}}
  function notifySync(status,message,userId=uid()){try{document.dispatchEvent(new CustomEvent('agenda:nutrition-consumption-sync-status',{detail:{status,message,userId:String(userId||'')}}))}catch(_){}}
  function sameQueueEntry(a,b){
    if(!a&&!b)return true;
    if(!a||!b)return false;
    return String(a.queued_at||'')===String(b.queued_at||'')
      &&!!a.consumed===!!b.consumed
      &&String(a.consumed_at||'')===String(b.consumed_at||'')
      &&String(a.meal_id||'')===String(b.meal_id||'')
      &&String(a.actual_quantity_g??'')===String(b.actual_quantity_g??'')
      &&JSON.stringify(a.actual_food_override??null)===JSON.stringify(b.actual_food_override??null);
  }
  function withItemSyncLock(userId,itemId,operation){
    const key=`${String(userId)}::${String(itemId)}`;
    const previous=itemSyncLocks.get(key)||Promise.resolve();
    const task=previous.catch(()=>{}).then(operation);
    const tracked=task.finally(()=>{if(itemSyncLocks.get(key)===tracked)itemSyncLocks.delete(key)});
    itemSyncLocks.set(key,tracked);
    return tracked;
  }
  function reflectSyncedConsumption(owner,id,entry){
    for(const [key,value] of cache.entries()){
      if(!key.startsWith(`${owner}::`))continue;
      const rows=value?.items;
      if(Array.isArray(rows)){
        const item=rows.find(x=>String(x.id)===String(id));
        if(item){item.consumed=!!entry.consumed;item.consumed_at=entry.consumed?entry.consumed_at:null;if(entry.consumed&&Number.isFinite(Number(entry.actual_quantity_g)))item.actual_consumed_quantity_g=Number(entry.actual_quantity_g);else if(!entry.consumed)delete item.actual_consumed_quantity_g;if(entry.consumed&&entry.actual_food_override)item.actual_food_override=entry.actual_food_override;else delete item.actual_food_override;delete item.actual_food_override_pending;writeItemCache(String(item.meal_id||key.slice(key.indexOf('::')+2)),rows,owner)}
      }
    }
  }
  function queuePending(item,next,userId=uid(),queuedAt=new Date().toISOString(),expectedPrevious=undefined,actualQuantityG=null,actualFoodOverride=null){
    const queue=readPending(userId);const id=String(item.id);
    // If another operation changed this item while a request was in flight, keep
    // that newer queue entry instead of overwriting it with an older failed request.
    if(expectedPrevious!==undefined&&!sameQueueEntry(queue[id]||null,expectedPrevious||null)){
      if(uid()===userId)notifySync('pending','Hay un cambio de consumo más reciente pendiente de sincronización.',userId);
      return true;
    }
    const safeOverride=next?window.AgendaNutritionData?.sanitizeActualFoodOverride?.(actualFoodOverride):null;
    queue[id]={consumed:!!next,consumed_at:next?new Date(queuedAt).toISOString():null,queued_at:String(queuedAt),meal_id:String(item.meal_id||''),...(next&&Number.isFinite(Number(actualQuantityG))?{actual_quantity_g:Number(actualQuantityG)}:{}),...(next?{actual_food_override:safeOverride||null}:{})};
    if(next){item.actual_food_override=safeOverride||null;item.actual_food_override_pending=true;}else{delete item.actual_food_override;delete item.actual_food_override_pending;}
    if(!writePending(queue,userId)){if(uid()===userId)notifySync('error','No se pudo guardar localmente el cambio pendiente de consumo.',userId);return false}
    if(uid()===userId)notifySync('pending',navigator.onLine?'Cambio de consumo pendiente de sincronización.':'Sin conexión: el cambio quedó guardado en este dispositivo.',userId);
    return true;
  }
  function rememberExpiredConsumption(item,userId=uid()){
    if(!item?.id)return;
    const owner=String(userId||'');
    const key=`${owner}::${String(item.id)}`;
    expiredResetBacklog.set(key,{userId:owner,itemId:String(item.id),mealId:String(item.meal_id||''),consumedAt:item.consumed_at||null});
  }
  async function flushExpiredConsumptionResets(){
    const owner=uid();
    const reset=window.AgendaNutritionData?.resetExpiredMealItemConsumption;
    if(!navigator.onLine||owner==='guest'||typeof reset!=='function')return;
    if(expiredResetFlushes.has(owner))return expiredResetFlushes.get(owner);
    const task=(async()=>{
      const entries=[...expiredResetBacklog.entries()].filter(([,entry])=>entry.userId===owner);
      for(const [key,entry] of entries){
        if(uid()!==owner)return;
        try{
          await withItemSyncLock(owner,entry.itemId,async()=>{
            if(uid()!==owner)return;
            const latest=expiredResetBacklog.get(key);
            if(!latest||latest.consumedAt!==entry.consumedAt)return;
            // Una acción local más reciente tiene prioridad. La cola normal la
            // sincroniza; el restablecimiento vencido no debe pisarla.
            if(readPending(owner)[entry.itemId])return;
            const result=await reset(entry.itemId,entry.consumedAt,owner);
            if(uid()!==owner)return;
            if(result?.ok===false&&!result?.skipped)throw new Error('Supabase no confirmó el restablecimiento del consumo vencido.');
            if(expiredResetBacklog.get(key)?.consumedAt===entry.consumedAt)expiredResetBacklog.delete(key);
            if(result?.reset===true)reflectSyncedConsumption(owner,entry.itemId,{consumed:false,consumed_at:null});
            else if(entry.mealId){invalidate(entry.mealId,owner);schedule();}
          });
        }catch(err){
          if(uid()===owner)notifySync('warning',`Un consumo anterior sigue pendiente de restablecimiento y se reintentará: ${err?.message||'error de sincronización'}`,owner);
        }
      }
    })();
    expiredResetFlushes.set(owner,task);
    try{return await task}finally{if(expiredResetFlushes.get(owner)===task)expiredResetFlushes.delete(owner)}
  }

  async function flushPending(){
    const owner=uid();
    if(!navigator.onLine||owner==='guest'||!window.AgendaNutritionData?.setMealItemConsumed)return;
    if(pendingFlushes.has(owner))return pendingFlushes.get(owner);
    const task=(async()=>{
      const initial=readPending(owner);const ids=Object.keys(initial);if(!ids.length)return;
      let saved=0,failed=null,needsAnotherPass=false;
      for(const id of ids){
        if(uid()!==owner)return;
        try{
          const outcome=await withItemSyncLock(owner,id,async()=>{
            if(uid()!==owner)return {state:'account-changed'};
            // Read the latest value only after acquiring the per-item lock.
            const before=readPending(owner);const entry=before[id];
            if(!entry)return {state:'already-removed'};
            // Una marca pendiente de ayer no puede reactivarse al recuperar conexión.
            // Se restablece con una actualización condicional que conserva el historial.
            if(entry.consumed&&(!entry.consumed_at||dateKeyInCordoba(entry.consumed_at)!==dateKeyInCordoba(new Date()))){
              const reset=window.AgendaNutritionData?.resetExpiredMealItemConsumption;
              if(typeof reset!=='function')throw new Error('No está disponible el restablecimiento seguro de consumos vencidos.');
              const result=await reset(id,entry.consumed_at||null,owner);
              if(result?.ok===false&&!result?.skipped)throw new Error('Supabase no confirmó el restablecimiento de una acción de consumo vencida.');
              if(uid()!==owner)return {state:'account-changed'};
              const after=readPending(owner);
              if(!sameQueueEntry(after[id]||null,entry))return {state:'superseded'};
              delete after[id];
              if(!writePending(after,owner))throw new Error('El servidor restableció el consumo vencido, pero no se pudo actualizar la cola local.');
              clearFallback(id,owner);
              expiredResetBacklog.delete(`${owner}::${id}`);
              if(result?.reset===true)reflectSyncedConsumption(owner,id,{consumed:false,consumed_at:null});
              else if(entry.meal_id){invalidate(entry.meal_id,owner);schedule();}
              return {state:'saved',entry:{...entry,consumed:false,consumed_at:null}};
            }
            const actualQuantityG=entry.actual_quantity_g!==undefined&&Number.isFinite(Number(entry.actual_quantity_g))?Number(entry.actual_quantity_g):null;
            const result=await window.AgendaNutritionData.setMealItemConsumed(id,!!entry.consumed,entry.consumed_at,entry.queued_at,owner,actualQuantityG,entry.actual_food_override||null);
            if(result?.pantrySyncWarning)notifySync('warning',result.pantrySyncWarning,owner);
            if(uid()!==owner)return {state:'account-changed'};
            if(result?.ok===false||result?.skipped)throw new Error('Supabase no confirmó el cambio.');
            // The row can be saved even if the history upsert failed; do not drop its retry.
            if(result?.historyOk===false)throw new Error(`El consumo se guardó, pero falta confirmar el historial: ${result.historyError||'error de historial'}`);
            const after=readPending(owner);
            if(!sameQueueEntry(after[id]||null,entry))return {state:'superseded'};
            delete after[id];
            if(!writePending(after,owner))throw new Error('Supabase recibió el cambio, pero no se pudo actualizar la cola local. El reintento se conserva si el navegador puede escribir el almacenamiento.');
            clearFallback(id,owner);
            reflectSyncedConsumption(owner,id,entry);
            return {state:'saved',entry};
          });
          if(outcome?.state==='account-changed')return;
          if(outcome?.state==='superseded'){needsAnotherPass=true;continue}
          if(outcome?.state==='saved')saved++;
        }catch(err){failed=err;break}
      }
      // Never overwrite the live queue with a stale in-memory snapshot. Each item
      // is removed only after comparing it with the exact entry confirmed by server.
      if(uid()!==owner)return;
      const remaining=readPending(owner);const remainingIds=Object.keys(remaining);const remainingCount=remainingIds.length;
      if(!failed&&remainingIds.some(id=>!ids.includes(id)))needsAnotherPass=true;
      if(remainingCount)notifySync('pending',`Quedan ${remainingCount} cambio(s) de consumo pendientes. ${failed?.message||''}`.trim(),owner);
      else if(saved)notifySync('saved','Los cambios de consumo pendientes se sincronizaron con tu cuenta.',owner);
      if(saved){try{document.dispatchEvent(new CustomEvent('agenda:nutrition-consumption-queue-flushed',{detail:{saved,userId:owner}}))}catch(_){}}
      if(needsAnotherPass&&remainingCount&&navigator.onLine)setTimeout(()=>{if(uid()===owner)flushPending().catch(()=>{})},250);
    })();
    pendingFlushes.set(owner,task);
    try{return await task}finally{if(pendingFlushes.get(owner)===task)pendingFlushes.delete(owner)}
  }
  function findMeal(mealId){
    const list=(typeof nutritionMeals!=='undefined'&&Array.isArray(nutritionMeals))?nutritionMeals:[];
    return list.find(m=>String(m?.id||'')===String(mealId))||null;
  }
  function makeFallbackItem(meal,owner=uid()){
    if(!meal)return null;
    const id=`fallback-meal:${String(meal.id||'')}`;
    const label=String(meal.foods||meal.title||'Comida').trim()||'Comida';
    return {
      id,
      meal_id:String(meal.id||''),
      name:label,
      quantity:100,
      unit:'plan',
      calories_per_100g:Number(meal.calories)||0,
      protein_per_100g:Number(meal.protein_g)||0,
      carbs_per_100g:Number(meal.carbs_g)||0,
      fat_per_100g:Number(meal.fat_g)||0,
      fiber_per_100g:0,
      consumed:readFallback(id,owner),
      consumed_at:null,
      __fallback:true
    };
  }
  function esc(v){const d=document.createElement('div');d.textContent=v??'';return d.innerHTML}
  function fmt(v){const n=Math.round((Number(v)||0)*10)/10;return Number.isInteger(n)?String(n):n.toFixed(1)}
  function grams(item){return window.AgendaNutritionData?.weightInGrams?window.AgendaNutritionData.weightInGrams(item):((String(item?.unit||'g')==='g')?Math.max(0,Number(item?.quantity)||0):null)}
  function missingMetrics(item){
    try{const helper=window.AgendaNutritionData?.missingMacroMetrics;if(typeof helper==='function')return helper(item)}catch(_){}
    const fields=Array.isArray(item?.nutrition_missing_fields)?item.nutrition_missing_fields:(Array.isArray(item?.nutritionMissing)?item.nutritionMissing:[]);
    const normalized=fields.map(value=>String(value||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/g,' ').trim());
    const aliases={calories:['caloria','calorias','calorie','calories','energy','kcal'],protein:['proteina','proteinas','protein','proteins'],carbs:['carbohidrato','carbohidratos','carbohydrate','carbohydrates','carbs'],fat:['grasa','grasas','fat','fats']};
    if(String(item?.nutrition_quality_status||item?.nutritionQualityStatus||'').toLowerCase()==='incomplete'&&!fields.length)return ['calories','protein','carbs','fat'];
    return Object.keys(aliases).filter(key=>normalized.some(name=>aliases[key].some(alias=>name===alias||name.startsWith(alias+' ')||name.includes(' '+alias+' ')||name.endsWith(' '+alias))));
  }

  async function getItems(mealId,force=false){
    if(!mealId)return [];
    const owner=uid();
    const mapKey=cacheKey(mealId,owner);
    if(!force&&cache.has(mapKey)){
      const entry=cache.get(mapKey);
      if(entry?.promise)return entry.promise;
      const cached=Array.isArray(entry?.items)?entry.items:[];
      let changed=false;const today=dateKeyInCordoba(new Date());const pendingNow=readPending(owner);
      cached.forEach(item=>{
        if(item.__fallback){
          const fallbackConsumed=readFallback(item.id,owner);
          if(!!item.consumed!==fallbackConsumed){item.consumed=fallbackConsumed;item.consumed_at=null;changed=true;}
        }
        if(item.persisted&&item.consumed&&(!item.consumed_at||dateKeyInCordoba(item.consumed_at)!==today)){
          if(!pendingNow[String(item.id)])rememberExpiredConsumption(item,owner);
          item.consumed=false;item.consumed_at=null;delete item.actual_consumed_quantity_g;delete item.actual_food_override;delete item.consumption_history;changed=true;
        }
      });
      if(changed)writeItemCache(mealId,cached,owner);
      if(Object.keys(pendingNow).length)flushPending().catch(()=>{});
      if(expiredResetBacklog.size)flushExpiredConsumptionResets().catch(()=>{});
      return cached;
    }
    const loadVersion=(loadVersions.get(mapKey)||0)+1;
    loadVersions.set(mapKey,loadVersion);
    const isLatestLoad=()=>loadVersions.get(mapKey)===loadVersion&&uid()===owner;
    const loader=(async()=>{
      try{
        const raw=await window.AgendaNutritionData?.loadMealItems?.(String(mealId),owner) || [];
        if(uid()!==owner)throw new Error('La cuenta activa cambió durante la recuperación de los alimentos.');
        const pending=readPending(owner);
        const cachedById=new Map(readItemCache(mealId,owner).map(item=>[String(item.id),item]));
        let items=(Array.isArray(raw)?raw:[]).map(item=>{
          const queued=pending[String(item.id)];
          const hasServerState=typeof item.consumed==='boolean';
          if(hasServerState&&!queued)clearFallback(item.id,owner);
          // Backfill idempotente: conserva el día histórico, sin sumar nuevamente el
          // alimento al resumen de hoy si se había marcado en una fecha anterior.
          if(item.consumed&&item.consumed_at&&window.AgendaNutritionData?.recordConsumptionHistory){
            window.AgendaNutritionData.recordConsumptionHistory(item,item.consumed_at,owner).catch(err=>{if(uid()===owner)notifySync('warning',`No se pudo actualizar el historial de consumo. Revisá sql/07-nutrition-advanced.sql. ${err?.message||''}`,owner)});
          }
          const stamp=queued?(queued.consumed_at||null):(item.consumed_at||null);
          const sameDay=!!stamp&&dateKeyInCordoba(stamp)===dateKeyInCordoba(new Date());
          if(item.persisted!==false&&item.consumed&&(!item.consumed_at||dateKeyInCordoba(item.consumed_at)!==dateKeyInCordoba(new Date()))&&!queued){
            rememberExpiredConsumption(item,owner);
          }
          const queuedToday=!!queued?.consumed&&sameDay;
          const serverToday=!!item.consumed&&sameDay;
          const consumed=queued?(queuedToday): (hasServerState?serverToday:readFallback(item.id,owner));
          const cached=cachedById.get(String(item.id));
          const actual=queued&&queued.actual_quantity_g!==undefined?Number(queued.actual_quantity_g):Number(cached?.actual_consumed_quantity_g);
          const withActual=consumed&&Number.isFinite(actual)?{actual_consumed_quantity_g:actual}:{};
          const queuedHasOverride=!!queued&&Object.prototype.hasOwnProperty.call(queued,'actual_food_override');
          const actualFoodOverride=consumed?(queuedHasOverride?queued.actual_food_override:(cached?.actual_food_override||null)):null;
          const normalized={...item,...withActual,...(queuedHasOverride?{actual_food_override:actualFoodOverride||null,actual_food_override_pending:true}:(actualFoodOverride?{actual_food_override:actualFoodOverride}:{})),persisted:true,consumed,consumed_at:consumed?stamp:null};
          if(!consumed){delete normalized.actual_consumed_quantity_g;delete normalized.actual_food_override;delete normalized.actual_food_override_pending;delete normalized.consumption_history;}
          return normalized;
        });
        // Una respuesta online vacía es autoritativa: no resucitamos alimentos
        // que fueron eliminados y permanecen solo en una copia local antigua.
        if(!items.length){const fallback=makeFallbackItem(findMeal(mealId),owner);if(fallback)items=[fallback]}
        if(isLatestLoad())cache.set(mapKey,{items});
        if(isLatestLoad()&&items.some(x=>x.persisted))writeItemCache(mealId,items,owner);
        if(uid()===owner&&Object.keys(pending).length)flushPending().catch(()=>{});
        if(uid()===owner&&expiredResetBacklog.size)flushExpiredConsumptionResets().catch(()=>{});
        return items;
      }catch(err){
        console.warn('No se pudieron cargar los alimentos consumibles; se intenta usar la copia local:',err);
        const pending=readPending(owner);
        const today=dateKeyInCordoba(new Date());
        let items=readItemCache(mealId,owner).map(item=>{
          const queued=pending[String(item.id)];const requested=queued?!!queued.consumed:!!item.consumed;
          const stamp=queued?(queued.consumed_at||null):(item.consumed_at||null);
          if(item.persisted&&item.consumed&&(!item.consumed_at||dateKeyInCordoba(item.consumed_at)!==today)&&!queued)rememberExpiredConsumption(item,owner);
          const consumed=item.persisted?requested&&!!stamp&&dateKeyInCordoba(stamp)===today:(queued?requested&&!!stamp&&dateKeyInCordoba(stamp)===today:(item.__fallback?readFallback(item.id,owner):requested));
          const normalized={...item,persisted:!!item.persisted,consumed,consumed_at:consumed?stamp:null};
          if(consumed&&queued?.actual_quantity_g!==undefined&&Number.isFinite(Number(queued.actual_quantity_g)))normalized.actual_consumed_quantity_g=Number(queued.actual_quantity_g);
          if(consumed&&queued?.actual_food_override)normalized.actual_food_override=queued.actual_food_override;
          if(!consumed){delete normalized.actual_consumed_quantity_g;delete normalized.actual_food_override;delete normalized.actual_food_override_pending;delete normalized.consumption_history;}
          return normalized;
        });
        if(items.length){notifySync('pending','Mostrando los alimentos guardados en este dispositivo; falta confirmar la sincronización.',owner)}else{const fallback=makeFallbackItem(findMeal(mealId),owner);items=fallback?[fallback]:[];notifySync('warning','No se pudieron recuperar los alimentos detallados; se muestra el resumen de respaldo de la comida.',owner)}
        if(isLatestLoad())cache.set(mapKey,{items});
        if(uid()===owner&&expiredResetBacklog.size)flushExpiredConsumptionResets().catch(()=>{});
        return items;
      }
    })();
    cache.set(mapKey,{items:[],promise:loader});
    return loader;
  }

  function invalidate(mealId,userId=uid()){
    if(!mealId)return;
    const key=cacheKey(mealId,userId);
    cache.delete(key);
    // Invalidate in-flight reads too: a response started before the refresh must
    // never overwrite the newer server state in the per-meal cache.
    loadVersions.set(key,(loadVersions.get(key)||0)+1);
  }
  function emitChange(detail){try{document.dispatchEvent(new CustomEvent('agenda:nutrition-meal-item-consumption-changed',{detail}));}catch(_){}}
  function setPanelBusy(card,busy){card?.querySelectorAll?.('.nutrition-consumption-toggle,.nutrition-consumption-all').forEach(button=>{button.disabled=!!busy})}

  function summarize(items){
    const list=Array.isArray(items)?items:[];
    const consumed=list.filter(x=>x.consumed===true).length;
    return {total:list.length,consumed};
  }

  function renderCardItems(card,items){
    if(!card)return;
    let host=card.querySelector('.nutrition-consumption-panel');
    if(!items.length){if(host)host.remove();return;}
    if(!host){
      host=document.createElement('div');
      host.className='nutrition-consumption-panel';
      card.querySelector('.meal-card-head')?.insertAdjacentElement('afterend',host);
    }
    const info=summarize(items);
    host.innerHTML=`
      <div class="nutrition-consumption-head">
        <div><strong>🍽️ Alimentos de esta comida</strong><span>${info.consumed}/${info.total} consumidos</span></div>
        <button type="button" class="nutrition-consumption-all" data-consumption-action="toggle-all">${info.consumed===info.total?'↺ Marcar ninguno':'✓ Registrar comida'}</button>
      </div>
      <div class="nutrition-consumption-list">
        ${items.map((item,i)=>{
          const checked=!!item.consumed;
          const qty=Number(item.quantity)||0;
          const unit=item.unit||'g';
          const actualFood=checked&&item.actual_food_override?{...item,...item.actual_food_override}:item;
          const calories=Number(actualFood.calories_per_100g)||0;
          const protein=Number(actualFood.protein_per_100g)||0;
          const carbs=Number(actualFood.carbs_per_100g)||0;
          const fat=Number(actualFood.fat_per_100g)||0;
          const weight=item.__fallback?null:grams(item);
          const actual=Number(item.actual_consumed_quantity_g);
          const hasActual=checked&&Number.isFinite(actual)&&actual>=0;
          const factor=item.__fallback?1:(hasActual?actual/100:(weight===null?0:weight/100));
          const prep=item.preparation_state&&item.preparation_state!=='unspecified'?(item.preparation_state==='raw'?' · Crudo':item.preparation_state==='cooked'?' · Cocido':' · Preparado'):'';
          const qtyLabel=item.__fallback?'Plan completo':`${fmt(qty)} ${esc(unit)}${weight!==null?` (≈ ${fmt(weight)} g)`:''}${prep}`;
          const missing=new Set(missingMetrics(actualFood));
          const plannedMacros=(!item.__fallback&&weight===null&&!hasActual)?'Sin equivalencia confirmada a gramos. Podés ingresar manualmente lo que consumiste.': [
            missing.has('calories')?'Calorías: dato faltante':`${fmt(calories*factor)} kcal`,
            missing.has('protein')?'Proteínas: dato faltante':`P ${fmt(protein*factor)} g`,
            missing.has('carbs')?'Carbohidratos: dato faltante':`C ${fmt(carbs*factor)} g`,
            missing.has('fat')?'Grasas: dato faltante':`G ${fmt(fat*factor)} g`
          ].join(' · ')+(missing.size?' · Datos incompletos':'');
          const sourceLabel=String(actualFood.data_source_label||actualFood.sourceLabel||'').trim();
          const replacementLabel=checked&&item.actual_food_override?.name?`Sustituto registrado: ${esc(item.actual_food_override.name)}${item.actual_food_override.brand?` · ${esc(item.actual_food_override.brand)}`:''} · `:'';
          const macroLabel=checked
            ? `${replacementLabel}${hasActual?`${fmt(actual)} g realmente consumidos · `:''}${plannedMacros}${sourceLabel?` · Procedencia: ${esc(sourceLabel)}`:''}`
            : `${qtyLabel} · ${plannedMacros}${sourceLabel?` · Procedencia: ${esc(sourceLabel)}`:''} · Pendiente`;
          return `<div class="nutrition-consumption-item ${checked?'is-consumed':''}">
            <span class="nutrition-consumption-check" aria-hidden="true">${checked?'✓':''}</span>
            <span class="nutrition-consumption-name"><strong>${esc(item.name||'Alimento')}</strong><small>${macroLabel}</small></span>
            <button type="button" class="nutrition-consumption-toggle" data-consumption-index="${i}" aria-pressed="${checked?'true':'false'}">${checked?'✓ Consumido':'○ Consumir'}</button>
          </div>`;
        }).join('')}
      </div>`;

    host.querySelectorAll('[data-consumption-index]').forEach(button=>{
      button.addEventListener('click',async event=>{
        event.preventDefault();
        event.stopPropagation();
        const index=Number(button.dataset.consumptionIndex);
        if(!Number.isInteger(index)||!items[index]||button.disabled)return;
        button.disabled=true;
        try{await toggleItem(card,items[index],!items[index].consumed)}finally{button.disabled=false}
      });
    });
    host.querySelector('[data-consumption-action="toggle-all"]')?.addEventListener('click',async event=>{
      event.preventDefault();
      event.stopPropagation();
      const button=event.currentTarget;
      if(button?.disabled)return;
      const next=info.consumed!==info.total;
      if(button)button.disabled=true;
      try{await toggleAll(card,items,next)}finally{if(button)button.disabled=false}
    });
  }

  async function persistItemConsumption(item,next,owner=uid(),actualQuantityG=null,actualFoodOverride=null){
    if(uid()!==owner)throw new Error('La cuenta activa cambió antes de sincronizar el consumo.');
    if(!(item.persisted&&item.id)){if(item.id)writeFallback(item.id,!!next,owner);return {ok:true,local:true}}
    return withItemSyncLock(owner,item.id,async()=>{
      if(uid()!==owner)throw new Error('La cuenta activa cambió antes de sincronizar el consumo.');
      const operationStartedAt=new Date().toISOString();
      const pendingAtStart=readPending(owner)[String(item.id)]||null;
      if(navigator.onLine){
        try{
          const save=window.AgendaNutritionData?.setMealItemConsumed;
          if(typeof save!=='function')throw new Error('No está disponible el guardado del estado de consumo.');
          const result=await save(item.id,!!next,null,operationStartedAt,owner,actualQuantityG,actualFoodOverride);
          if(result?.pantrySyncWarning)notifySync('warning',result.pantrySyncWarning,owner);
          if(uid()!==owner)throw new Error('La cuenta cambió durante el guardado del consumo; el cambio seguirá pendiente para la cuenta original.');
          if(result?.ok===false||result?.skipped)throw new Error('No se pudo confirmar el guardado del estado de consumo.');
          if(result?.historyOk===false){
            if(!queuePending(item,next,owner,operationStartedAt,pendingAtStart,actualQuantityG,actualFoodOverride))throw new Error(`El consumo se guardó, pero no se pudo conservar un reintento del historial: ${result.historyError||'error de historial'}`);
            notifySync('warning',`Consumo guardado; el historial sigue pendiente y se reintentará. Revisá sql/07-nutrition-advanced.sql. ${result.historyError||''}`.trim(),owner);
            return {ok:true,pending:true,historyPending:true};
          }
          // Do not erase an entry written by a newer operation while this request ran.
          const queue=readPending(owner);
          if(!sameQueueEntry(queue[String(item.id)]||null,pendingAtStart)) {
            notifySync('pending','El consumo se guardó, pero hay un cambio más reciente pendiente de sincronización.',owner);
            return {ok:true,pending:true,superseded:true};
          }
          if(pendingAtStart){delete queue[String(item.id)];if(!writePending(queue,owner))throw new Error('El consumo se guardó, pero no se pudo actualizar la cola local.');}
          clearFallback(item.id,owner);
          if(!Object.keys(readPending(owner)).length)notifySync('saved','Consumo sincronizado con tu cuenta.',owner);
          return {ok:true,pantrySyncWarning:result?.pantrySyncWarning||null,pantrySync:result?.pantrySync||null};
        }catch(err){
          if(!queuePending(item,next,owner,operationStartedAt,pendingAtStart,actualQuantityG,actualFoodOverride))throw err;
          return {ok:true,pending:true,error:err};
        }
      }
      if(!queuePending(item,next,owner,operationStartedAt,pendingAtStart,actualQuantityG,actualFoodOverride))throw new Error('No se pudo guardar el cambio sin conexión.');
      return {ok:true,pending:true};
    });
  }

  async function toggleItem(card,item,next,actualQuantityG=null,actualFoodOverride=null){
    const owner=uid();
    const previous=!!item.consumed;
    const previousAt=item.consumed_at||null;
    const previousActual=item.actual_consumed_quantity_g;
    const previousOverride=item.actual_food_override?{...item.actual_food_override}:null;
    item.consumed=!!next;
    item.consumed_at=item.consumed?new Date().toISOString():null;
    if(item.consumed&&actualQuantityG!==null&&actualQuantityG!==undefined&&Number.isFinite(Number(actualQuantityG))){item.actual_consumed_quantity_g=Number(actualQuantityG);delete item.consumption_history;}
    if(item.consumed){
      if(actualFoodOverride){const safe=window.AgendaNutritionData?.sanitizeActualFoodOverride?.(actualFoodOverride);if(safe)item.actual_food_override=safe;else delete item.actual_food_override;}
      else delete item.actual_food_override;
    }else{delete item.actual_consumed_quantity_g;delete item.actual_food_override;delete item.consumption_history;}
    renderCardItems(card,cache.get(cacheKey(card.dataset.mealId,owner))?.items||[]);
    writeItemCache(card.dataset.mealId,cache.get(cacheKey(card.dataset.mealId,owner))?.items||[],owner);
    setPanelBusy(card,true);
    emitChange({mealId:String(card.dataset.mealId||''),itemId:item.id?String(item.id):null,item:{...item},consumed:item.consumed});
    try{
      const persisted=await persistItemConsumption(item,item.consumed,owner,actualQuantityG,actualFoodOverride);
      item.pantry_sync_warning=persisted?.pantrySyncWarning||null;
      item.pantry_sync_result=persisted?.pantrySync||null;
      if(uid()!==owner)return false;
    }catch(err){
      if(uid()!==owner)return false;
      item.consumed=previous;
      item.consumed_at=previousAt;
      if(previousActual!==undefined)item.actual_consumed_quantity_g=previousActual;else delete item.actual_consumed_quantity_g;
      if(previousOverride)item.actual_food_override=previousOverride;else delete item.actual_food_override;
      if(item.id){if(item.persisted)clearFallback(item.id,owner);else writeFallback(item.id,previous,owner)}
      renderCardItems(card,cache.get(cacheKey(card.dataset.mealId,owner))?.items||[]);
      writeItemCache(card.dataset.mealId,cache.get(cacheKey(card.dataset.mealId,owner))?.items||[],owner);
      emitChange({mealId:String(card.dataset.mealId||''),itemId:item.id?String(item.id):null,item:{...item},consumed:previous,rollback:true});
      console.warn('No se pudo guardar el estado consumido:',err);
      try{window.showToast?.('No se pudo guardar el estado de consumo. Se revirtió el cambio.')}catch(_){ }
      return false;
    }finally{
      setPanelBusy(card,false);
    }
    return true;
  }

  async function saveActualQuantities(mealId,entries){
    const owner=uid();
    const id=String(mealId||'');
    if(!id||!Array.isArray(entries))throw new Error('No se pudo identificar la comida que querés registrar.');
    const card=[...document.querySelectorAll('#mealList .meal-card[data-meal-id]')].find(node=>String(node.dataset.mealId)===id);
    if(!card)throw new Error('La comida ya no está disponible en la lista. Actualizá Alimentación e intentá nuevamente.');
    const items=await getItems(id);
    if(uid()!==owner)throw new Error('La cuenta activa cambió; no se guardó el consumo.');
    const byId=new Map(items.map(item=>[String(item.id),item]));
    let saved=0,failed=0,pantrySyncWarnings=0,pantrySyncIncomplete=0;
    for(const entry of entries){
      if(uid()!==owner)throw new Error('La cuenta activa cambió durante el registro.');
      const item=byId.get(String(entry?.itemId||''));
      if(!item)continue;
      if(item.__fallback){
        if(entry?.registerFull&&!item.consumed){if(await toggleItem(card,item,true,null,null))saved++;else failed++;}
        else if(entry?.quantityG===0&&item.consumed){if(await toggleItem(card,item,false,null,null))saved++;else failed++;}
        continue;
      }
      const amount=Number(entry?.quantityG);
      if(!Number.isFinite(amount)||amount<0||amount>50000){failed++;continue;}
      const next=amount>0;
      const safeOverride=next?window.AgendaNutritionData?.sanitizeActualFoodOverride?.(entry?.foodOverride):null;
      const priorOverride=item.actual_food_override?window.AgendaNutritionData?.sanitizeActualFoodOverride?.(item.actual_food_override):null;
      const overrideChanged=JSON.stringify(safeOverride||null)!==JSON.stringify(priorOverride||null);
      const previousAmount=Number(item.actual_consumed_quantity_g);
      const alreadySame=next&&item.consumed&&Number.isFinite(previousAmount)&&Math.abs(previousAmount-amount)<0.0001&&!overrideChanged;
      if(alreadySame||(!next&&!item.consumed))continue;
      const ok=await toggleItem(card,item,next,next?amount:null,safeOverride);
      if(ok){saved++;if(item.pantry_sync_warning)pantrySyncWarnings++;else if(['partial','unmatched'].includes(String(item.pantry_sync_result?.status||'')))pantrySyncIncomplete++;}else failed++;
    }
    return {ok:failed===0,saved,failed,pantrySyncWarnings,pantrySyncIncomplete};
  }

  async function toggleAll(card,items,next){
    const owner=uid();
    const previous=items.map(item=>({item,consumed:!!item.consumed,consumed_at:item.consumed_at||null}));
    const stamp=next?new Date().toISOString():null;
    items.forEach(item=>{item.consumed=!!next;item.consumed_at=stamp});
    renderCardItems(card,items);writeItemCache(card.dataset.mealId,items,owner);setPanelBusy(card,true);
    emitChange({mealId:String(card.dataset.mealId||''),bulk:true,items:items.map(item=>({...item})),consumed:!!next});
    try{
      for(const item of items){await persistItemConsumption(item,next,owner);if(uid()!==owner)return;}
      writeItemCache(card.dataset.mealId,items,owner);
    }catch(err){
      if(uid()!==owner)return;
      previous.forEach(entry=>{entry.item.consumed=entry.consumed;entry.item.consumed_at=entry.consumed_at});
      previous.forEach(entry=>{if(entry.item.id){if(entry.item.persisted)clearFallback(entry.item.id,owner);else writeFallback(entry.item.id,entry.consumed,owner)}});
      renderCardItems(card,items);writeItemCache(card.dataset.mealId,items,owner);
      emitChange({mealId:String(card.dataset.mealId||''),bulk:true,items:items.map(item=>({...item})),consumed:null,rollback:true});
      console.warn('No se pudo conservar localmente todo el cambio de consumo:',err);
      try{window.showToast?.('No se pudo guardar localmente el cambio completo. Se revirtieron los cambios no conservados.')}catch(_){ }
    }finally{setPanelBusy(card,false)}
  }

  async function decorate(forceRefresh=false){
    const pass=++decorateVersion;
    const list=$('mealList');
    if(!list)return;
    const owner=uid();
    const cards=[...list.querySelectorAll('.meal-card[data-meal-id]')];
    let historyByItem=new Map();
    try{
      const rows=await window.AgendaNutritionData?.loadConsumptionHistory?.(1)||[];
      if(uid()!==owner||pass!==decorateVersion)return;
      historyByItem=new Map((Array.isArray(rows)?rows:[]).filter(row=>row?.meal_item_id).map(row=>[String(row.meal_item_id),row]));
    }catch(_){/* El panel sigue disponible cuando el historial no está accesible. */}
    for(const card of cards){
      if(uid()!==owner||pass!==decorateVersion)return;
      const mealId=String(card.dataset.mealId||'');
      if(!mealId)continue;
      const items=await getItems(mealId,forceRefresh);
      if(uid()!==owner||pass!==decorateVersion)return;
      items.forEach(item=>{
        const history=historyByItem.get(String(item.id));
        if(history&&item.consumed){
          item.consumption_history=history;
          const snapshot=history.item_snapshot&&typeof history.item_snapshot==='object'?history.item_snapshot:{};
          if(snapshot.actual_food_override?.name&&!item.actual_food_override_pending)item.actual_food_override=snapshot.actual_food_override;
          else if(!item.actual_food_override_pending)delete item.actual_food_override;
          if(String(history.unit||'').toLowerCase()==='g'&&Number.isFinite(Number(history.quantity)))item.actual_consumed_quantity_g=Number(history.quantity);
          else delete item.actual_consumed_quantity_g;
        }else if(!item.consumed){delete item.consumption_history;delete item.actual_consumed_quantity_g;delete item.actual_food_override;}
      });
      writeItemCache(mealId,items,owner);
      if(items.length)renderCardItems(card,items);
      else card.querySelector('.nutrition-consumption-panel')?.remove();
    }
  }

  function checkDateRollover(){
    const today=dateKeyInCordoba(new Date());
    if(!today)return false;
    if(!activeDateKey){activeDateKey=today;return false;}
    if(today===activeDateKey)return false;
    activeDateKey=today;
    // Descarta la caché del estado de consumo al cambiar de fecha calendario,
    // incluso cuando el día semanal vuelve a repetirse siete días después.
    cache.clear();
    schedule(true);
    return true;
  }
  function handleAppResume(){
    checkDateRollover();
    if(navigator.onLine){
      flushPending().catch(()=>{});
      flushExpiredConsumptionResets().catch(()=>{});
    }
  }

  function schedule(forceRefresh=false){
    // A normal DOM mutation must not downgrade a server-forced refresh that was
    // queued by agenda:nutrition-meals-loaded moments earlier.
    forceDecorateQueued=forceDecorateQueued||forceRefresh===true;
    clearTimeout(renderTimer);
    renderTimer=setTimeout(()=>{
      renderTimer=null;
      const shouldForce=forceDecorateQueued;
      forceDecorateQueued=false;
      decorate(shouldForce).catch(()=>{});
    },40);
  }

  function handleMealsLoaded(detail={}){
    const owner=uid();
    if(detail.state!=='success')return;
    if(detail.userId&&String(detail.userId)!==owner)return;
    const loadedDay=Number(detail.day);
    const selectedDay=typeof nutritionDay!=='undefined'?Number(nutritionDay):null;
    if(Number.isInteger(loadedDay)&&Number.isInteger(selectedDay)&&loadedDay!==selectedDay)return;
    const meals=Array.isArray(detail.meals)?detail.meals:[];
    meals.forEach(meal=>{if(meal?.id!=null)invalidate(String(meal.id),owner)});
    // The main refresh updates macros from history; force the independent item
    // cache to read the same server snapshot so each Consumir button follows it.
    schedule(true);
  }

  function init(){
    const list=$('mealList');
    if(!list){setTimeout(init,250);return}
    if(!observer){
      observer=new MutationObserver(records=>{
        // Los cambios internos del panel de consumo los provoca este mismo módulo.
        // Ignorarlos evita que el MutationObserver reconstruya el botón justo
        // después de presionarlo, lo que lo dejaba prácticamente imposible de usar.
        const relevant=records.some(record=>{
          const target=record.target?.closest?.('.nutrition-consumption-panel');
          if(target)return false;
          return [...(record.addedNodes||[]),...(record.removedNodes||[])].some(node=>{
            if(node.nodeType!==1)return true;
            return !node.closest?.('.nutrition-consumption-panel');
          });
        });
        if(relevant)schedule();
      });
      observer.observe(list,{childList:true,subtree:true});
    }
    document.addEventListener('agenda:nutrition-meals-loaded',event=>handleMealsLoaded(event.detail||{}));
    document.addEventListener('agenda:nutrition-meal-items-saved',event=>{
      const owner=uid();
      if(event.detail?.userId&&String(event.detail.userId)!==owner)return;
      invalidate(event.detail?.mealId);
      const queue=readPending(owner);(event.detail?.removedIds||[]).forEach(id=>{delete queue[String(id)];clearFallback(id,owner)});writePending(queue,owner);
      schedule();
    });
    window.addEventListener('online',()=>{cache.clear();schedule(true);handleAppResume()});
    window.addEventListener('offline',()=>notifySync('pending','Sin conexión: los cambios de consumo se conservarán localmente mientras sea posible.',uid()));
    document.addEventListener('visibilitychange',()=>{if(!document.hidden)handleAppResume()});
    window.addEventListener('focus',handleAppResume);
    window.addEventListener('pageshow',handleAppResume);
    if(window.sb?.auth?.onAuthStateChange&&!window.__agendaNutritionConsumptionAuthBound){window.__agendaNutritionConsumptionAuthBound=true;window.sb.auth.onAuthStateChange(()=>{cache.clear();setTimeout(schedule,0)})}
    activeDateKey=dateKeyInCordoba(new Date());
    setInterval(()=>{
      checkDateRollover();
      if(navigator.onLine&&Object.keys(readPending()).length)flushPending().catch(()=>{});
      if(navigator.onLine&&expiredResetBacklog.size)flushExpiredConsumptionResets().catch(()=>{});
    },60000);
    document.addEventListener('agenda:nutrition-meal-items-restored',event=>{invalidate(event.detail?.mealId);schedule()});
    document.addEventListener('agenda:nutrition-meal-deleted',event=>{
      const owner=uid();
      if(event.detail?.userId&&String(event.detail.userId)!==owner)return;
      const mealId=String(event.detail?.mealId||'');if(!mealId)return;
      const queue=readPending(owner);for(const [id,entry] of Object.entries(queue)){if(String(entry?.meal_id||'')===mealId)delete queue[id]}
      writePending(queue,owner);cache.delete(cacheKey(mealId,owner));try{localStorage.removeItem(localItemsKey(mealId,owner))}catch(_){}
      if(!Object.keys(queue).length)notifySync('saved','Comida eliminada y cambios pendientes depurados.',owner);
    });
    decorate().catch(()=>{});
  }

  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
  window.AgendaNutritionConsumption={refresh:schedule,invalidate,flushPending,getItems,saveActualQuantities};
})();
