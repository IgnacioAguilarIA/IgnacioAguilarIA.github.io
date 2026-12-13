'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const root=path.resolve(__dirname,'..');
const read=file=>fs.readFileSync(path.join(root,file),'utf8');

function substitutionApi(){
  const document={readyState:'complete',addEventListener(){}};
  const window={AgendaNutritionData:{missingMacroMetrics(item){
    const fields={calories:'calories_per_100g',protein:'protein_per_100g',carbs:'carbs_per_100g',fat:'fat_per_100g'};
    const declared=Array.isArray(item?.nutrition_missing_fields)?item.nutrition_missing_fields:[];
    const aliases={calories:/calor|energ|kcal/i,protein:/protein/i,carbs:/carbo/i,fat:/gras/i};
    return Object.entries(fields).filter(([key,field])=>{
      const present=item?.[field]!==null&&item?.[field]!==undefined&&String(item[field]).trim()!==''&&Number.isFinite(Number(item[field]));
      return !present||declared.some(value=>aliases[key].test(String(value)));
    }).map(([key])=>key);
  }}};
  const context={window,document,Number,Math,String,Object,Array,Map,Set,Promise,JSON,RegExp,Error,Intl,Date,console};
  vm.runInNewContext(read('js/105-nutrition-actual-consumption-e92.js'),context,{filename:'105-nutrition-actual-consumption-e92.js'});
  return window.AgendaNutritionActualConsumption;
}

test('E94 estima gramos para igualar solo el macronutriente elegido',()=>{
  const api=substitutionApi();
  const original={calories_per_100g:165,protein_per_100g:31,carbs_per_100g:0,fat_per_100g:3.6};
  const substitute={calories_per_100g:120,protein_per_100g:20,carbs_per_100g:4,fat_per_100g:2};
  const calories=api.computeEquivalent(original,substitute,200,'calories');
  assert.equal(calories.ok,true);
  assert.equal(calories.grams,275);
  assert.equal(calories.metric,'calories');
  const protein=api.computeEquivalent(original,substitute,200,'protein');
  assert.equal(protein.ok,true);
  assert.equal(protein.grams,310);
  assert.notEqual(calories.grams,protein.grams);
});

test('E94 no inventa equivalencias si falta el dato, vale cero o excede el límite',()=>{
  const api=substitutionApi();
  assert.equal(api.computeEquivalent({calories_per_100g:null},{calories_per_100g:100},100,'calories').ok,false);
  assert.equal(api.computeEquivalent({protein_per_100g:12,nutrition_missing_fields:['Proteínas g']},{protein_per_100g:20},100,'protein').ok,false);
  assert.equal(api.computeEquivalent({protein_per_100g:0},{protein_per_100g:20},100,'protein').ok,false);
  assert.equal(api.computeEquivalent({fat_per_100g:90},{fat_per_100g:0.01},100,'fat').ok,false);
});

test('E94 normaliza el sustituto conservando procedencia, preparación y nutrientes faltantes',()=>{
  const api=substitutionApi();
  const food=api.normalizeSubstitute({name:'Tofu',brand:'Marca',calories:120,protein:14,carbs:3,fat:7,preparationState:'prepared',sourceType:'user_foods',sourceLabel:'Mi catálogo',nutritionMissing:['Fibra g'],id:'food-1'});
  assert.equal(food.name,'Tofu');
  assert.equal(food.brand,'Marca');
  assert.equal(food.preparation_state,'prepared');
  assert.equal(food.source,'user_foods');
  assert.equal(food.sourceLabel,'Mi catálogo');
  assert.deepEqual(Array.from(food.nutrition_missing_fields),['Fibra g']);
  assert.equal(food.external_id,'food-1');
});

test('E94.1 interpreta correctamente el contrato calories/protein/carbs/fat devuelto por la búsqueda',()=>{
  const api=substitutionApi();
  const normalized=api.normalizeSubstitute({name:'Pollo a la plancha',brand:'Ejemplo',calories:165,protein:31,carbs:0,fat:3.6,nutritionMissing:[],nutritionQualityStatus:'source_complete'});
  const preview=api.macroPreview(normalized,100);
  assert.equal(preview.missing.size,0);
  assert.deepEqual({...preview.values},{calories:165,protein:31,carbs:0,fat:3.6});
  assert.match(api.formatMacros(preview.values,preview.missing),/165 kcal/);
  assert.match(api.formatMacros(preview.values,preview.missing),/P 31 g/);
  assert.match(api.formatMacros(preview.values,preview.missing),/C 0 g/);
  assert.match(api.formatMacros(preview.values,preview.missing),/G 3\.6 g/);
});

test('E94.1 reconoce energía como calorías ausentes y no la muestra como cero confirmado',()=>{
  const api=substitutionApi();
  const normalized=api.normalizeSubstitute({name:'Producto incompleto',calories:0,protein:12,carbs:4,fat:3,nutritionMissing:['energía'],nutritionQualityStatus:'incomplete'});
  const preview=api.macroPreview(normalized,100);
  assert.equal(preview.missing.has('calories'),true);
  assert.equal(preview.missing.has('protein'),false);
  assert.equal(preview.values.protein,12);
  assert.match(api.formatMacros(preview.values,preview.missing),/Calorías: dato faltante/);
});

test('E94.1 renderiza macros separados por nutriente en los resultados de sustitución',()=>{
  const source=read('js/105-nutrition-actual-consumption-e92.js');
  assert.match(source,/e94-substitution-macros/);
  assert.match(source,/e94-substitution-macro/);
  assert.match(source,/missing\.has\(key\)\|\|value===null\?'Sin dato'/);
  assert.match(read('css/170-nutrition-substitution-pantry-e94.css'),/grid-template-columns:repeat\(4,minmax\(0,1fr\)\)/);
});

test('E94 carga el módulo aislado, sus estilos y actualiza la caché',()=>{
  const html=read('index.html');
  assert.match(html,/170-nutrition-substitution-pantry-e94\.css\?v=e94\.1/);
  assert.ok(html.includes('./js/49-nutrition-persistence.js?v=e94'));
  assert.ok(html.includes('./js/54-nutrition-consumption.js?v=e95.2.2-sync'));
  assert.ok(html.includes('./js/66-nutrition-pantry.js?v=e94'));
  assert.match(html,/105-nutrition-actual-consumption-e92\.js\?v=e94\.1/);
  assert.ok(fs.existsSync(path.join(root,'css/170-nutrition-substitution-pantry-e94.css')));
  assert.match(read('sw.js'),/agenda-fich-v98-shell-v16-e95-2-2-sync/);
});

test('E94 conserva las sustituciones pendientes offline sin que el historial anterior las sobrescriba',()=>{
  const consumption=read('js/54-nutrition-consumption.js');
  const dialog=read('js/105-nutrition-actual-consumption-e92.js');
  assert.match(consumption,/actual_food_override_pending=true/);
  assert.match(consumption,/Object\.prototype\.hasOwnProperty\.call\(queued,'actual_food_override'\)/);
  assert.match(consumption,/actual_food_override:actualFoodOverride\|\|null/);
  assert.match(dialog,/else if\(!item\.actual_food_override_pending\)delete item\.actual_food_override/);
});

test('E94 sustituye solo datos de consumo real y conserva los datos originales del alimento planificado',()=>{
  const source=read('js/49-nutrition-persistence.js');
  assert.match(source,/function historySnapshot\(item,meal,consumedAt,ownerUid=currentUserId\(\),actualQuantityG=null\)/);
  assert.match(source,/snapshot\.planned_food_name/);
  assert.match(source,/snapshot\.actual_food_override=replacement/);
  assert.match(source,/food_name:text\(food\?\.name\)/);
  assert.match(source,/syncActualConsumptionToPantry\(c,uid,historyId,false\)/);
  assert.match(source,/const pantrySync=!preserveExisting&&historyId\?await syncActualConsumptionToPantry/);
});

test('E94 restablece inventario al quitar o reemplazar un consumo y mantiene idempotencia por historial',()=>{
  const persistence=read('js/49-nutrition-persistence.js');
  const migration=read('sql/51-nutrition-pantry-actual-consumption-e94.sql');
  assert.match(persistence,/nutrition_pantry_remove_actual_consumption/);
  assert.match(persistence,/nutrition_pantry_sync_actual_consumption/);
  assert.match(migration,/unique\(user_id, history_id\)/i);
  assert.match(migration,/source_signature/);
  assert.match(migration,/if found and v_link\.source_signature = v_signature and not coalesce\(p_force,false\) then/i);
  assert.match(migration,/Reversión de asignación anterior de consumo real/);
  assert.match(migration,/Reversión de consumo real eliminado/);
});

test('E94 descuenta solo coincidencias conservadoras y conserva inventario no negativo',()=>{
  const migration=read('sql/51-nutrition-pantry-actual-consumption-e94.sql');
  assert.match(migration,/nutrition_pantry_normalize_text\(i\.name\).*nutrition_pantry_normalize_text\(v_name\)/s);
  assert.match(migration,/nutrition_pantry_normalize_text\(i\.brand\).*nutrition_pantry_normalize_text\(v_brand\)/s);
  assert.match(migration,/coalesce\(i\.preparation_state,'unspecified'\) = v_prep/);
  assert.match(migration,/nutrition_pantry_unit_dimension\(i\.unit\) = 'mass'/);
  assert.match(migration,/order by i\.expires_on asc nulls last/);
  assert.match(migration,/if v_after < 0 then raise exception/);
  assert.match(migration,/when 'partial' then/);
  assert.match(migration,/else v_status := 'unmatched'/);
});

test('E94 aplica RLS de lectura y limita escritura mediante funciones SECURITY DEFINER',()=>{
  const migration=read('sql/51-nutrition-pantry-actual-consumption-e94.sql');
  const postcheck=read('sql/52-nutrition-pantry-actual-consumption-postcheck-e94.sql');
  assert.match(migration,/enable row level security/i);
  assert.match(migration,/for select to authenticated using \(auth\.uid\(\) = user_id\)/i);
  assert.match(migration,/revoke all privileges on table[\s\S]*from public, anon, authenticated/i);
  assert.match(migration,/language plpgsql security definer/i);
  assert.match(migration,/auth\.uid\(\)/);
  assert.match(postcheck,/authenticated_can_insert/);
  assert.match(postcheck,/authenticated_can_update/);
  assert.match(postcheck,/sync_rpc_exists/);
});

test('E94 transforma Uso de comidas en referencia y añade Consumo real sin descontar el plan dos veces',()=>{
  const pantry=read('js/66-nutrition-pantry.js');
  const start=pantry.indexOf('async function renderPlanned(uid)');
  const end=pantry.indexOf('async function renderActualConsumption(uid)',start);
  assert.ok(start>=0&&end>start);
  const planned=pantry.slice(start,end);
  assert.match(planned,/solo de referencia/i);
  assert.match(planned,/no se ofrece un descuento/i);
  assert.doesNotMatch(planned,/Confirmar uso de ingredientes/);
  assert.match(pantry,/id:'actual'.*Consumo real|actual.*Consumo real/s);
  assert.match(pantry,/else if\(activeTab==='actual'\)await renderActualConsumption\(uid\)/);
  assert.match(pantry,/nutrition_pantry_sync_actual_consumption/);
  assert.match(pantry,/Reintentar con stock actual/);
});
