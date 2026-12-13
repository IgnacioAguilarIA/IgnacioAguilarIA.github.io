/* Agenda FICH — E92: registro de cantidades realmente consumidas.
 * Capa aislada de Alimentación: conserva intacta la cantidad de la dieta y
 * registra los gramos reales en el historial de consumo existente.
 */
(function(){
  'use strict';

  const MODAL_ID='e92ActualConsumptionModal';
  let overlay=null;
  let opener=null;
  let activeMealId='';
  let activeItems=[];
  let activeOverrides=new Map();
  let searchResults=new Map();
  let busy=false;

  const $=(selector,root=document)=>root.querySelector(selector);
  const $$=(selector,root=document)=>[...root.querySelectorAll(selector)];
  const ownerId=()=>String((typeof currentUser!=='undefined'&&currentUser?.id)||'');
  const esc=value=>{const node=document.createElement('span');node.textContent=String(value??'');return node.innerHTML};
  const number=value=>{const n=Number(value);return Number.isFinite(n)?n:0};
  const round=value=>Math.round(number(value)*10)/10;
  const fmt=value=>{const n=round(value);return Number.isInteger(n)?String(n):n.toFixed(1)};

  function data(){return window.AgendaNutritionData||null}
  function consumption(){return window.AgendaNutritionConsumption||null}
  const METRICS={calories:{label:'calorías',unit:'kcal',field:'calories_per_100g'},protein:{label:'proteínas',unit:'g',field:'protein_per_100g'},carbs:{label:'carbohidratos',unit:'g',field:'carbs_per_100g'},fat:{label:'grasas',unit:'g',field:'fat_per_100g'}};
  function metricValue(item,key){const field=METRICS[key]?.field;if(!field)return null;if(missingMetrics(item).has(key))return null;const raw=item?.[field]??item?.[{calories:'calories',protein:'protein',carbs:'carbs',fat:'fat'}[key]];return raw!==null&&raw!==undefined&&String(raw).trim()!==''&&Number.isFinite(Number(raw))?Math.max(0,Number(raw)):null}
  // Los resultados de searchWithLocalFirst y Open Food Facts usan el contrato
  // público calories/protein/carbs/fat; los registros persistidos usan *_per_100g.
  // No se debe consultar missingMacroMetrics con el objeto público sin normalizar:
  // esa API espera el segundo contrato y, de otro modo, marca todos los nutrientes
  // disponibles como ausentes antes de generar la vista previa del sustituto.
  function rawSubstituteMetric(food,key){
    const aliases={
      calories:['calories_per_100g','caloriesPer100g','calories','kcal_per_100g','energy_kcal_per_100g'],
      protein:['protein_per_100g','proteinPer100g','protein'],
      carbs:['carbs_per_100g','carbsPer100g','carbs','carbohydrates_per_100g'],
      fat:['fat_per_100g','fatPer100g','fat']
    }[key]||[];
    for(const field of aliases){
      const raw=food?.[field];
      if(raw!==null&&raw!==undefined&&String(raw).trim()!==''&&Number.isFinite(Number(raw)))return Math.max(0,Number(raw));
    }
    const nutriments=food?.nutriments||food?.nutriments_100g||{};
    const nested={calories:['energy-kcal_100g','energy_kcal_100g','energy-kcal','energy_kcal'],protein:['proteins_100g','protein_100g'],carbs:['carbohydrates_100g','carbs_100g'],fat:['fat_100g']}[key]||[];
    for(const field of nested){
      const raw=nutriments?.[field];
      if(raw!==null&&raw!==undefined&&String(raw).trim()!==''&&Number.isFinite(Number(raw)))return Math.max(0,Number(raw));
    }
    return null;
  }
  function substituteMissingMetrics(food,values){
    const declared=Array.isArray(food?.nutrition_missing_fields)?food.nutrition_missing_fields:(Array.isArray(food?.nutritionMissing)?food.nutritionMissing:[]);
    const tokens=declared.map(value=>String(value||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/g,' ').trim());
    const aliases={
      calories:['caloria','calorias','calorie','calories','energia','energy','kcal'],
      protein:['proteina','proteinas','protein','proteins'],
      carbs:['carbohidrato','carbohidratos','carbohydrate','carbohydrates','carbs'],
      fat:['grasa','grasas','fat','fats']
    };
    const missing=new Set();
    for(const [key,terms] of Object.entries(aliases)){
      const explicit=tokens.some(value=>terms.some(term=>value===term||value.startsWith(term+' ')||value.includes(' '+term+' ')||value.endsWith(' '+term)));
      if(explicit||values[key]===null)missing.add(key);
    }
    const status=String(food?.nutritionQualityStatus||food?.nutrition_quality_status||'').toLowerCase();
    if(status==='incomplete'&&!declared.length)Object.keys(aliases).forEach(key=>missing.add(key));
    return missing;
  }
  function computeEquivalent(original,substitute,referenceGrams,metric='calories'){
    const grams=Number(referenceGrams),source=metricValue(original,metric),target=metricValue(substitute,metric);
    if(!Number.isFinite(grams)||grams<=0||source===null||target===null||source<=0||target<=0)return {ok:false,grams:null,reason:'Faltan datos fiables o el nutriente seleccionado vale cero; no se puede calcular una equivalencia.'};
    const result=source*grams/target;
    if(!Number.isFinite(result)||result<=0||result>50000)return {ok:false,grams:null,reason:'La cantidad equivalente supera el límite seguro o no se puede calcular.'};
    return {ok:true,grams:Math.round(result*10)/10,targetAmount:Math.round(source*grams/100*10)/10,metric};
  }
  function normalizeExtendedSubstitute(source){
    const obj=source?.extended_nutrients??source?.extendedNutrients??source?.nutrients??{};
    const pick=(...values)=>{for(const value of values)if(value!==null&&value!==undefined&&String(value).trim()!==''&&Number.isFinite(Number(value))&&Number(value)>=0)return Number(value);return null};
    return {fiber_g:pick(obj.fiber_g,obj.fiber,source?.fiber_per_100g,source?.fiber),sugars_g:pick(obj.sugars_g,obj.sugars),saturated_fat_g:pick(obj.saturated_fat_g,obj.saturated_fat),sodium_mg:pick(obj.sodium_mg,obj.sodium),calcium_mg:pick(obj.calcium_mg,obj.calcium),iron_mg:pick(obj.iron_mg,obj.iron),potassium_mg:pick(obj.potassium_mg,obj.potassium)};
  }
  function normalizeSubstitute(food){
    const source=food&&typeof food==='object'?food:{};
    const values={calories:rawSubstituteMetric(source,'calories'),protein:rawSubstituteMetric(source,'protein'),carbs:rawSubstituteMetric(source,'carbs'),fat:rawSubstituteMetric(source,'fat')};
    const sourceMissing=Array.isArray(source.nutrition_missing_fields)?source.nutrition_missing_fields:(Array.isArray(source.nutritionMissing)?source.nutritionMissing:[]);
    const missingMetricsSet=substituteMissingMetrics(source,values);
    const labels={calories:'Calorías',protein:'Proteínas',carbs:'Carbohidratos',fat:'Grasas'};
    const missing=[...new Set([...sourceMissing.map(String),...[...missingMetricsSet].map(key=>labels[key])])];
    return {name:String(source.name||source.food_name||'Alimento').trim(),brand:String(source.brand||''),calories_per_100g:values.calories??0,protein_per_100g:values.protein??0,carbs_per_100g:values.carbs??0,fat_per_100g:values.fat??0,fiber_per_100g:Number(source.fiber_per_100g??source.fiber)||0,extended_nutrients:normalizeExtendedSubstitute(source),nutrition_missing_fields:missing,nutrition_quality_status:String(source.nutritionQualityStatus||source.nutrition_quality_status||(missing.length?'incomplete':'legacy_unverified')),preparation_state:String(source.preparationState||source.preparation_state||'unspecified'),source:String(source.sourceType||source.source||'external'),sourceLabel:String(source.sourceLabel||source.data_source_label||source.source||'Origen no registrado'),sourceUrl:String(source.sourceUrl||source.data_source_url||source.source_url||''),catalog_id:source.catalogId||source.catalog_id||null,user_food_id:source.userFoodId||source.user_food_id||null,external_id:source.externalId||source.external_id||source.id||''};
  }
  function effectiveItem(index){const original=activeItems[index];const replacement=activeOverrides.get(index);return replacement?{...original,...replacement}:original}
  function macroValueLabel(value,key){return value===null?'dato faltante':`${fmt(value)} ${METRICS[key].unit}`}
  function plannedGrams(item){
    try{
      const result=data()?.weightInGrams?.(item);
      return result===null||result===undefined||!Number.isFinite(Number(result))?null:Number(result);
    }catch(_){return null}
  }
  function missingMetrics(item){
    const missing=new Set();
    try{for(const key of data()?.missingMacroMetrics?.(item)||[])missing.add(key)}catch(_){}
    const declared=Array.isArray(item?.nutrition_missing_fields)?item.nutrition_missing_fields:Array.isArray(item?.nutritionMissing)?item.nutritionMissing:[];
    const normalized=declared.map(value=>String(value||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/g,' ').trim());
    const aliases={calories:['caloria','calorias','calorie','calories','energy','kcal'],protein:['proteina','proteinas','protein','proteins'],carbs:['carbohidrato','carbohidratos','carbohydrate','carbohydrates','carbs'],fat:['grasa','grasas','fat','fats']};
    for(const [key,terms] of Object.entries(aliases))if(normalized.some(value=>terms.some(term=>value===term||value.startsWith(term+' ')||value.includes(' '+term+' ')||value.endsWith(' '+term))))missing.add(key);
    return missing;
  }
  function macroPreview(item,grams){
    const missing=missingMetrics(item),factor=grams/100;
    const effectiveMissing=grams===0?new Set():missing;
    const values={
      calories:effectiveMissing.has('calories')?null:round(number(item.calories_per_100g)*factor),
      protein:effectiveMissing.has('protein')?null:round(number(item.protein_per_100g)*factor),
      carbs:effectiveMissing.has('carbs')?null:round(number(item.carbs_per_100g)*factor),
      fat:effectiveMissing.has('fat')?null:round(number(item.fat_per_100g)*factor)
    };
    return {values,missing:effectiveMissing};
  }
  function formatMacros(values,missing){
    return [
      missing.has('calories')?'Calorías: dato faltante':`${fmt(values.calories)} kcal`,
      missing.has('protein')?'P: dato faltante':`P ${fmt(values.protein)} g`,
      missing.has('carbs')?'C: dato faltante':`C ${fmt(values.carbs)} g`,
      missing.has('fat')?'G: dato faltante':`G ${fmt(values.fat)} g`
    ].join(' · ');
  }
  function readCurrentHistory(items,owner){
    return (async()=>{
      try{
        const rows=await data()?.loadConsumptionHistory?.(1)||[];
        if(ownerId()!==owner)return;
        const map=new Map((Array.isArray(rows)?rows:[]).filter(row=>row?.meal_item_id).map(row=>[String(row.meal_item_id),row]));
        items.forEach(item=>{
          const row=map.get(String(item.id));
          if(!row||!item.consumed)return;
          item.consumption_history=row;
          const snapshot=row.item_snapshot&&typeof row.item_snapshot==='object'?row.item_snapshot:{};
          const storedOverride=snapshot.actual_food_override&&typeof snapshot.actual_food_override==='object'?snapshot.actual_food_override:null;
          if(storedOverride?.name&&!item.actual_food_override_pending){item.actual_food_override=storedOverride;}
          else if(!item.actual_food_override_pending)delete item.actual_food_override;
          if(String(row.unit||'').toLowerCase()==='g'&&Number.isFinite(Number(row.quantity)))item.actual_consumed_quantity_g=Number(row.quantity);
          else{
            const snapshot=row.item_snapshot&&typeof row.item_snapshot==='object'?row.item_snapshot:item;
            const weight=data()?.weightInGrams?.({...snapshot,quantity:row.quantity,unit:row.unit});
            if(weight!==null&&weight!==undefined&&Number.isFinite(Number(weight)))item.actual_consumed_quantity_g=Number(weight);
          }
        });
      }catch(_){/* Si el historial no responde, la cantidad planificada sigue visible como referencia. */}
    })();
  }
  function amountValue(item){
    if(item.consumed&&Number.isFinite(Number(item.actual_consumed_quantity_g)))return String(round(item.actual_consumed_quantity_g));
    const weight=plannedGrams(item);
    return weight===null?'':String(round(weight));
  }
  function prepLabel(item){
    const state=String(item.preparation_state||'').toLowerCase();
    if(state==='raw')return 'Crudo';
    if(state==='cooked')return 'Cocido';
    if(state==='prepared')return 'Preparado';
    return '';
  }
  function mealTitle(mealId){
    try{
      const meals=typeof nutritionMeals!=='undefined'&&Array.isArray(nutritionMeals)?nutritionMeals:[];
      const meal=meals.find(row=>String(row?.id||'')===String(mealId));
      return String(meal?.title||meal?.foods||'Comida planificada');
    }catch(_){return 'Comida planificada'}
  }
  function macroTotals(){
    const totals={calories:0,protein:0,carbs:0,fat:0};
    const incomplete=new Set();
    $$('.e92-quantity-input',overlay).forEach(input=>{
      const index=Number(input.dataset.index),item=effectiveItem(index);
      if(!item||item.__fallback)return;
      const raw=input.value.trim();
      if(!raw)return;
      const qty=Number(raw);
      if(!Number.isFinite(qty)||qty<0)return;
      const result=macroPreview(item,qty);
      Object.keys(totals).forEach(key=>{
        if(result.missing.has(key))incomplete.add(key);
        else totals[key]+=result.values[key];
      });
    });
    return {totals,incomplete};
  }
  function updatePreview(){
    if(!overlay)return;
    $$('.e92-quantity-input',overlay).forEach(input=>{
      const index=Number(input.dataset.index),item=effectiveItem(index);
      const host=$(`[data-e92-macro="${index}"]`,overlay);
      if(!item||!host)return;
      const raw=input.value.trim(),qty=Number(raw);
      if(!raw||!Number.isFinite(qty)||qty<0){host.textContent='Ingresá una cantidad válida para calcular los macros.';return}
      const result=macroPreview(item,qty);
      host.textContent=formatMacros(result.values,result.missing)+(result.missing.size?' · Datos incompletos':'');
    });
    const {totals,incomplete}=macroTotals();
    const total=$('[data-e92-total]',overlay);
    if(total){
      total.innerHTML=`<div><strong>${incomplete.has('calories')?'Datos incompletos':`${fmt(totals.calories)} kcal`}</strong><span>Calorías</span></div><div><strong>${incomplete.has('protein')?'Incompleto':`${fmt(totals.protein)} g`}</strong><span>Proteínas</span></div><div><strong>${incomplete.has('carbs')?'Incompleto':`${fmt(totals.carbs)} g`}</strong><span>Carbohidratos</span></div><div><strong>${incomplete.has('fat')?'Incompleto':`${fmt(totals.fat)} g`}</strong><span>Grasas</span></div>`;
    }
  }
  function close(){
    if(busy)return;
    const old=overlay;
    overlay=null;activeItems=[];activeMealId='';activeOverrides.clear();searchResults.clear();
    old?.remove();
    if(opener?.isConnected)opener.focus({preventScroll:true});
    opener=null;
  }
  function render(items,mealId){
    activeItems=items;activeMealId=String(mealId);activeOverrides=new Map();searchResults.clear();
    items.forEach((item,index)=>{if(item?.actual_food_override?.name)activeOverrides.set(index,normalizeSubstitute(item.actual_food_override))});
    const legacy=items.length>0&&items.every(item=>item.__fallback);
    const rows=items.map((item,index)=>{
      if(item.__fallback){
        return `<article class="e92-food-row e92-legacy-row"><div class="e92-food-info"><strong>${esc(item.name||'Comida completa')}</strong><p>Este registro antiguo no tiene ingredientes desglosados. Para conservar la precisión, se registra como una comida completa, sin inventar gramos por alimento.</p></div><span class="e92-legacy-state">${item.consumed?'Ya registrada':'Registro completo'}</span></article>`;
      }
      const plan=plannedGrams(item);
      const prep=prepLabel(item);
      const planText=plan===null?`Planificado: ${fmt(item.quantity)} ${item.unit||'unidad'} · sin equivalencia confirmada a gramos`:`Planificado: ${fmt(plan)} g${prep?` · ${prep}`:''}`;
      const selected=activeOverrides.get(index)||item.actual_food_override||null;
      if(selected)activeOverrides.set(index,normalizeSubstitute(selected));
      const current=selected?normalizeSubstitute(selected):item;
      const missing=missingMetrics(current);
      const missingText=missing.size?`Datos nutricionales incompletos: ${[...missing].join(', ')}.`:'Los macros se estiman con la ficha nutricional guardada del alimento.';
      const currentName=selected?`Se registrará: ${current.name}${current.brand?` · ${current.brand}`:''}`:`Alimento de la dieta: ${item.name||'Alimento'}`;
      const substitutionText=selected?`Reemplazo seleccionado para este consumo. La dieta conserva «${item.name||'Alimento'}».`:'Podés buscar una alternativa. La sustitución solo se guardará en el consumo real; el plan no cambia.';
      return `<article class="e92-food-row e94-food-row" data-e94-row="${index}"><div class="e92-food-copy"><div class="e92-food-name"><strong data-e94-current-name>${esc(current.name||item.name||'Alimento')}</strong>${prep?`<span>${esc(prep)}</span>`:''}</div><p class="e92-planned-amount">${esc(planText)}</p><p class="e94-substitution-state" data-e94-state>${esc(currentName)}</p><p class="e92-food-macros" data-e92-macro="${index}" aria-live="polite">${esc(missingText)}</p><div class="e94-substitution-tools"><button type="button" class="e94-substitution-toggle" data-e94-toggle="${index}" aria-expanded="false">${selected?'Cambiar sustituto':'Buscar sustituto'}</button>${selected?`<button type="button" class="e94-substitution-clear" data-e94-clear="${index}">Quitar sustituto</button>`:''}<div class="e94-substitution-panel" data-e94-panel="${index}" hidden><p>${esc(substitutionText)}</p><label>Igualar principalmente<select data-e94-metric="${index}"><option value="calories">Calorías</option><option value="protein">Proteínas</option><option value="carbs">Carbohidratos</option><option value="fat">Grasas</option></select></label><div class="e94-substitution-search"><input type="search" data-e94-search="${index}" maxlength="120" placeholder="Buscar alimento alternativo" aria-label="Buscar sustituto para ${esc(item.name||'alimento')}"><button type="button" data-e94-search-button="${index}">Buscar</button></div><div class="e94-substitution-results" data-e94-results="${index}" role="list"></div><p class="e94-equivalence-note" data-e94-note="${index}" aria-live="polite">La equivalencia es orientativa y solo iguala el nutriente seleccionado; los demás macros pueden variar.</p></div></div></div><label class="e92-grams-field"><span data-e94-amount-label>Consumido</span><span class="e92-grams-input-wrap"><input class="e92-quantity-input" data-index="${index}" type="number" inputmode="decimal" min="0" max="50000" step="0.1" value="${esc(amountValue(item))}" placeholder="Gramos" aria-label="Gramos consumidos de ${esc(current.name||item.name||'alimento')}" required><small>g</small></span></label></article>`;
    }).join('');
    overlay=document.createElement('div');
    overlay.id=MODAL_ID;
    overlay.className='e92-backdrop';
    overlay.innerHTML=`<section class="e92-dialog" role="dialog" aria-modal="true" aria-labelledby="e92-title" aria-describedby="e92-description" tabindex="-1"><header class="e92-head"><div><p class="e92-eyebrow">ALIMENTACIÓN · CONSUMO REAL</p><h2 id="e92-title">Registrar consumo</h2><p id="e92-description">Ajustá los gramos que realmente comiste. La planificación semanal y sus cantidades no se modificarán.</p></div><button type="button" class="e92-close" data-e92-close aria-label="Cerrar ventana">×</button></header>${legacy?`<div class="e92-legacy-note">Esta comida está guardada como un resumen antiguo sin desglose de alimentos. Podés mantener el registro completo, pero no es posible calcular cantidades individuales con precisión.</div>`:''}<div class="e92-food-list">${rows}</div>${legacy?`<div class="e92-legacy-actions">${items.some(item=>item.consumed)?'<button type="button" class="e92-secondary" data-e92-remove-full>Quitar consumo</button>':'<button type="button" class="e92-primary" data-e92-register-full>Registrar comida completa</button>'}</div>`:`<section class="e92-total-block" aria-live="polite"><div class="e92-total-heading"><strong>Totales de lo que vas a registrar</strong><span>Se sumarán al día de hoy</span></div><div class="e92-total-grid" data-e92-total></div></section>`}<p class="e92-error" data-e92-error role="alert" aria-live="assertive"></p><footer class="e92-actions"><button type="button" class="e92-secondary" data-e92-close>Cancelar</button>${legacy?'':'<button type="button" class="e92-primary" data-e92-save>Guardar consumo real</button>'}</footer><p class="e92-footnote">Ingresá 0 g cuando no hayas comido ese alimento. Los valores nutricionales incompletos se señalarán y no se tratarán como cero. Las equivalencias de sustitución son estimaciones informativas, no reemplazan las indicaciones de un profesional que supervise tu alimentación.</p></section>`;
    document.body.appendChild(overlay);
    overlay.addEventListener('click',event=>{if(event.target===overlay)close()});
    $$('[data-e92-close]',overlay).forEach(button=>button.addEventListener('click',close));
    $$('.e92-quantity-input',overlay).forEach(input=>input.addEventListener('input',updatePreview));
    $$('[data-e94-toggle]',overlay).forEach(button=>button.addEventListener('click',()=>{
      const index=Number(button.dataset.e94Toggle),panel=$(`[data-e94-panel="${index}"]`,overlay);if(!panel)return;
      panel.hidden=!panel.hidden;button.setAttribute('aria-expanded',String(!panel.hidden));
      if(!panel.hidden)$(`[data-e94-search="${index}"]`,overlay)?.focus({preventScroll:true});
    }));
    $$('[data-e94-search-button]',overlay).forEach(button=>button.addEventListener('click',()=>searchSubstitutes(Number(button.dataset.e94SearchButton))));
    $$('[data-e94-search]',overlay).forEach(input=>input.addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();searchSubstitutes(Number(input.dataset.e94Search))}}));
    $$('[data-e94-metric]',overlay).forEach(select=>select.addEventListener('change',()=>applyEquivalent(Number(select.dataset.e94Metric))));
    $$('[data-e94-clear]',overlay).forEach(button=>button.addEventListener('click',()=>clearSubstitute(Number(button.dataset.e94Clear))));
    $('[data-e92-save]',overlay)?.addEventListener('click',save);
    $('[data-e92-register-full]',overlay)?.addEventListener('click',()=>saveLegacy(true));
    $('[data-e92-remove-full]',overlay)?.addEventListener('click',()=>saveLegacy(false));
    overlay.addEventListener('keydown',event=>{
      if(event.key==='Escape'){event.preventDefault();close();return}
      if(event.key!=='Tab')return;
      const focusable=$$('button:not(:disabled),input:not(:disabled),[tabindex="0"]',overlay).filter(el=>!el.hidden);
      if(!focusable.length){event.preventDefault();overlay.querySelector('[role="dialog"]')?.focus();return}
      const first=focusable[0],last=focusable[focusable.length-1];
      if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus()}
      else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus()}
    });
    updatePreview();
    requestAnimationFrame(()=>{$('[data-e92-save]',overlay)?.focus({preventScroll:true})||$('[data-e92-register-full]',overlay)?.focus({preventScroll:true})||overlay.querySelector('[role="dialog"]')?.focus({preventScroll:true})});
  }
  async function searchSubstitutes(index){
    if(!overlay||busy||!activeItems[index])return;
    const query=$(`[data-e94-search="${index}"]`,overlay)?.value.trim()||'';
    const host=$(`[data-e94-results="${index}"]`,overlay),note=$(`[data-e94-note="${index}"]`,overlay);
    if(!query){if(note)note.textContent='Escribí el nombre del alimento que querés buscar.';return}
    if(host)host.textContent='Buscando primero en Mis alimentos y el catálogo propio…';
    try{
      const pack=await data()?.searchWithLocalFirst?.(query,window.AgendaFoodCatalog?.search);
      const results=Array.isArray(pack?.results)?pack.results:[];
      if(!overlay)return;
      const cleanResults=results.filter(food=>food&&String(food.name||food.food_name||'').trim()&&String(food.name||food.food_name).trim().toLocaleLowerCase('es-AR')!==String(activeItems[index].name||'').trim().toLocaleLowerCase('es-AR')).slice(0,12);
      searchResults.set(index,cleanResults);
      if(!host)return;
      if(!cleanResults.length){host.textContent='No encontré alternativas. Probá otra búsqueda o revisá la conexión.';return}
      host.innerHTML=cleanResults.map((food,i)=>{
        const normalized=normalizeSubstitute(food),missing=missingMetrics(normalized);
        const macroKeys=Object.keys(METRICS);
        const macros=macroKeys.map(key=>{
          const value=metricValue(normalized,key);
          const label=key==='calories'?'Kcal':key==='protein'?'Prot.':key==='carbs'?'Carb.':'Grasas';
          const display=missing.has(key)||value===null?'Sin dato':`${fmt(value)} ${METRICS[key].unit}`;
          return `<span class="e94-substitution-macro${missing.has(key)||value===null?' is-missing':''}"><b>${label}</b><strong>${esc(display)}</strong></span>`;
        }).join('');
        return `<button type="button" class="e94-substitution-result" data-e94-result="${i}"><span class="e94-substitution-result-name"><strong>${esc(normalized.name)}</strong><small>${esc(normalized.brand||normalized.sourceLabel||'')}</small></span><span class="e94-substitution-macros" aria-label="Información nutricional por 100 gramos">${macros}</span></button>`;
      }).join('');
      host.querySelectorAll('[data-e94-result]').forEach(button=>button.addEventListener('click',()=>selectSubstitute(index,Number(button.dataset.e94Result))));
      if(note)note.textContent=`${cleanResults.length} alternativa(s) encontradas. Revisá la procedencia y la información nutricional antes de elegir.`;
    }catch(error){if(host)host.textContent=error?.message||'No se pudo consultar el catálogo. La dieta no fue modificada.'}
  }
  function selectSubstitute(index,resultIndex){
    const result=searchResults.get(index)?.[resultIndex];if(!result)return;
    const normalized=normalizeSubstitute(result);
    if(!normalized.name||normalized.name==='Alimento')return;
    activeOverrides.set(index,normalized);
    const panel=$(`[data-e94-panel="${index}"]`,overlay),input=$(`.e92-quantity-input[data-index="${index}"]`,overlay),note=$(`[data-e94-note="${index}"]`,overlay);
    if(panel)panel.hidden=false;
    const toggle=$(`[data-e94-toggle="${index}"]`,overlay);if(toggle){toggle.textContent='Cambiar sustituto';toggle.setAttribute('aria-expanded','true')}
    const clearHost=$(`[data-e94-row="${index}"] .e94-substitution-tools`,overlay);
    if(clearHost&&!$(`[data-e94-clear="${index}"]`,overlay)){const clear=document.createElement('button');clear.type='button';clear.className='e94-substitution-clear';clear.dataset.e94Clear=String(index);clear.textContent='Quitar sustituto';clear.addEventListener('click',()=>clearSubstitute(index));toggle?.insertAdjacentElement('afterend',clear)}
    if(input)input.setAttribute('aria-label',`Gramos consumidos de ${normalized.name}`);
    const title=$(`[data-e94-current-name]`, $(`[data-e94-row="${index}"]`,overlay));if(title)title.textContent=normalized.name;
    const row=$(`[data-e94-row="${index}"]`,overlay),state=$('[data-e94-state]',row);if(state)state.textContent=`Se registrará: ${normalized.name}${normalized.brand?` · ${normalized.brand}`:''}`;
    const host=$(`[data-e94-results="${index}"]`,overlay);if(host)host.replaceChildren();
    applyEquivalent(index);
  }
  function applyEquivalent(index){
    const substitute=activeOverrides.get(index);if(!substitute||!overlay)return;
    const original=activeItems[index],metric=$(`[data-e94-metric="${index}"]`,overlay)?.value||'calories';
    const reference=plannedGrams(original),note=$(`[data-e94-note="${index}"]`,overlay),input=$(`.e92-quantity-input[data-index="${index}"]`,overlay);
    const result=computeEquivalent(original,substitute,reference,metric);
    if(result.ok){if(input)input.value=String(result.grams);if(note)note.textContent=`≈ ${fmt(result.grams)} g para igualar ${METRICS[metric].label} de la porción planificada (${fmt(reference)} g). Los otros macros pueden variar; podés ajustar la cantidad manualmente.`;}
    else if(note)note.textContent=`No se pudo estimar una cantidad equivalente: ${result.reason} Podés ingresar manualmente los gramos reales, siempre que conozcas la cantidad.`;
    updatePreview();
  }
  function clearSubstitute(index){
    activeOverrides.delete(index);
    const row=$(`[data-e94-row="${index}"]`,overlay),item=activeItems[index],input=$(`.e92-quantity-input[data-index="${index}"]`,overlay),toggle=$(`[data-e94-toggle="${index}"]`,row),clear=$(`[data-e94-clear="${index}"]`,row),title=$('[data-e94-current-name]',row),state=$('[data-e94-state]',row),note=$(`[data-e94-note="${index}"]`,row);
    if(input){const planned=plannedGrams(item);input.value=planned===null?'':String(round(planned));input.setAttribute('aria-label',`Gramos consumidos de ${item.name||'alimento'}`)}
    if(title)title.textContent=item.name||'Alimento';if(state)state.textContent=`Alimento de la dieta: ${item.name||'Alimento'}`;if(toggle)toggle.textContent='Buscar sustituto';if(clear)clear.remove();if(note)note.textContent='Sustituto quitado. Se registrará el alimento original de la dieta.';
    updatePreview();
  }

  function setBusy(value){
    busy=!!value;
    if(!overlay)return;
    $$('button,input',overlay).forEach(control=>{control.disabled=busy});
    overlay.classList.toggle('is-saving',busy);
    const saveButton=$('[data-e92-save]',overlay);
    if(saveButton&&busy)saveButton.textContent='Guardando…';
  }
  async function save(){
    if(busy||!overlay)return;
    const error=$('[data-e92-error]',overlay);
    const entries=[];
    for(const input of $$('.e92-quantity-input',overlay)){
      const index=Number(input.dataset.index),item=activeItems[index];
      const raw=input.value.trim(),amount=Number(raw);
      if(!item||!raw||!Number.isFinite(amount)||amount<0||amount>50000){
        error.textContent=`Revisá la cantidad de ${item?.name||'cada alimento'}. Ingresá un valor entre 0 y 50.000 gramos.`;
        input.focus();return;
      }
      entries.push({itemId:String(item.id),quantityG:round(amount),foodOverride:activeOverrides.get(index)||null});
    }
    const owner=ownerId(),mealId=activeMealId;
    if(!owner){error.textContent='Iniciá sesión para guardar el consumo en tu cuenta.';return}
    setBusy(true);error.textContent='';
    try{
      if(ownerId()!==owner)throw new Error('La cuenta activa cambió; no se guardó el consumo.');
      const result=await consumption()?.saveActualQuantities?.(mealId,entries);
      if(!result)throw new Error('No está disponible el guardado del consumo. Actualizá la página e intentá nuevamente.');
      if(ownerId()!==owner)throw new Error('La cuenta activa cambió durante el guardado.');
      if(!result.ok)throw new Error(`Se guardaron ${result.saved} alimento(s), pero ${result.failed} no pudieron confirmarse. Revisá el estado de sincronización e intentá nuevamente.`);
      window.showToast?.(result.saved?'Consumo real actualizado. La dieta planificada permanece igual.':'No hubo cambios en las cantidades consumidas.');
      if(result.pantrySyncWarnings)window.showToast?.('El consumo se guardó, pero falta instalar o completar la sincronización de despensa. Revisá la pestaña «Consumo real» y ejecutá la migración E94 si todavía no lo hiciste.');
      else if(result.pantrySyncIncomplete)window.showToast?.('El consumo se guardó. Parte del stock no tenía una coincidencia fiable o no alcanzó; revisá «Consumo real» en Despensa.');
      busy=false;close();
      consumption()?.refresh?.();
    }catch(err){
      if(overlay){error.textContent=err?.message||'No se pudo guardar el consumo. No se modificó la planificación.';}
    }finally{if(overlay)setBusy(false)}
  }
  async function saveLegacy(registerFull){
    if(busy||!overlay)return;
    const owner=ownerId(),mealId=activeMealId;
    const item=activeItems[0];
    if(!owner||!item)return;
    setBusy(true);
    const error=$('[data-e92-error]',overlay);
    try{
      const result=await consumption()?.saveActualQuantities?.(mealId,[{itemId:String(item.id),registerFull:!!registerFull,quantityG:registerFull?null:0}]);
      if(!result?.ok)throw new Error('No se pudo confirmar el registro. Intentá nuevamente.');
      busy=false;close();consumption()?.refresh?.();
      window.showToast?.(registerFull?'Comida completa registrada.':'Se quitó el consumo de la comida.');
    }catch(err){error.textContent=err?.message||'No se pudo guardar el consumo.'}
    finally{if(overlay)setBusy(false)}
  }
  async function open(mealId,button){
    if(busy||overlay)return;
    const api=consumption();
    if(!api?.getItems){window.showToast?.('No se pudo abrir el registro de consumo. Actualizá la página.');return}
    opener=button||document.activeElement;
    const owner=ownerId();
    try{
      const items=await api.getItems(String(mealId));
      if(ownerId()!==owner)return;
      if(!Array.isArray(items)||!items.length){window.showToast?.('Esta comida todavía no tiene alimentos para registrar.');return}
      await readCurrentHistory(items,owner);
      if(ownerId()!==owner)return;
      render(items,String(mealId));
    }catch(err){window.showToast?.(err?.message||'No se pudieron cargar los alimentos de esta comida.');}
  }
  function intercept(event){
    const button=event.target?.closest?.('.nutrition-consumption-toggle,.nutrition-consumption-all');
    if(!button||button.disabled)return;
    if(button.matches('.nutrition-consumption-all')&&/Marcar ninguno/i.test(button.textContent||''))return;
    const card=button.closest('.meal-card[data-meal-id]');
    if(!card)return;
    event.preventDefault();event.stopPropagation();event.stopImmediatePropagation?.();
    open(String(card.dataset.mealId||''),button);
  }
  document.addEventListener('click',intercept,true);
  window.AgendaNutritionActualConsumption={open,close,formatMacros,macroPreview,computeEquivalent,normalizeSubstitute};
})();
