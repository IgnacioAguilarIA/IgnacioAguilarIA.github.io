'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const root=path.resolve(__dirname,'..');
const read=file=>fs.readFileSync(path.join(root,file),'utf8');

function loadMathModule(){
  const window={};
  const document={readyState:'loading',addEventListener(){}};
  vm.runInNewContext(read('js/107-nutrition-integral-e95.js'),{window,document,console},{filename:'107-nutrition-integral-e95.js'});
  return window;
}
function loadPersistence(){
  const window={};
  const document={readyState:'loading',addEventListener(){}};
  vm.runInNewContext(read('js/49-nutrition-persistence.js'),{window,document,console},{filename:'49-nutrition-persistence.js'});
  return window.AgendaNutritionData;
}
function loadOpenFoodFacts(){
  const window={};
  vm.runInNewContext(read('js/48-openfoodfacts-adapter.js'),{window,console},{filename:'48-openfoodfacts-adapter.js'});
  return window.AgendaFoodCatalogOFF;
}

test('E95 deja la herramienta apagada y cerrada de forma predeterminada',()=>{
  const win=loadMathModule();
  assert.equal(win.AgendaNutritionIntegralE95.getEnabled(),false);
  const source=read('js/107-nutrition-integral-e95.js');
  assert.match(source,/let enabled=false/);
  assert.match(source,/select\(`\$\{PREF_COLUMN\}`\)\.eq\('user_id',uid\)/);
});

test('E95 conserva cero confirmado y diferencia datos desconocidos',()=>{
  const api=loadMathModule().AgendaNutritionIntegralE95Math;
  const zero=api.normalizeNutrients({fiber_g:0,sugars_g:null,sodium_mg:0});
  assert.equal(zero.fiber_g,0);
  assert.equal(zero.sugars_g,null);
  assert.equal(zero.sodium_mg,0);
  const totals=api.createTotals();
  api.addFood(totals,{extended_nutrients:{fiber_g:0,sugars_g:null}},50);
  assert.equal(api.metricDisplay(totals.fiber_g,api.METRICS[0]),'0 g');
  assert.equal(api.metricDisplay(totals.sugars_g,api.METRICS[1]),'Sin dato');
});

test('E95 no transforma la fibra explícitamente desconocida en cero',()=>{
  const api=loadMathModule().AgendaNutritionIntegralE95Math;
  const totals=api.createTotals();
  api.addFood(totals,{fiber:0,extended_nutrients:{fiber_g:null}},100);
  assert.equal(api.metricDisplay(totals.fiber_g,api.METRICS[0]),'Sin dato');
});

test('E95 la persistencia respeta un fiber_g canónico null aunque exista un fallback heredado',()=>{
  const api=loadPersistence();
  const normalized=api.normalizeExtendedNutrients({fiber_g:null},0);
  assert.equal(normalized.fiber_g,null);
});

test('E95 calcula nutrientes adicionales proporcionalmente al peso real',()=>{
  const api=loadMathModule().AgendaNutritionIntegralE95Math;
  const totals=api.createTotals();
  api.addFood(totals,{extended_nutrients:{fiber_g:8,sugars_g:10,saturated_fat_g:2,sodium_mg:400,calcium_mg:120,iron_mg:2,potassium_mg:300}},75);
  assert.equal(api.metricDisplay(totals.fiber_g,api.METRICS[0]),'6 g');
  assert.equal(api.metricDisplay(totals.sugars_g,api.METRICS[1]),'7.5 g');
  assert.equal(api.metricDisplay(totals.sodium_mg,api.METRICS[3]),'300 mg');
  assert.equal(api.metricDisplay(totals.calcium_mg,api.METRICS[4]),'90 mg');
});

test('E95 muestra valores parciales sin ocultar la cobertura nutricional',()=>{
  const api=loadMathModule().AgendaNutritionIntegralE95Math;
  const totals=api.createTotals();
  api.addFood(totals,{extended_nutrients:{fiber_g:5}},100);
  api.addFood(totals,{extended_nutrients:{fiber_g:null}},100);
  assert.equal(api.metricDisplay(totals.fiber_g,api.METRICS[0]),'Parcial · 5 g');
  assert.equal(api.coverageDisplay(totals.fiber_g),'1 de 2 alimentos con dato');
});

test('Open Food Facts normaliza minerales a mg por 100 g y conserva desconocidos',()=>{
  const api=loadOpenFoodFacts();
  const food=api.normalize({code:'e95-test',product_name:'Alimento prueba',nutriments:{'energy-kcal_100g':120,proteins_100g:5,carbohydrates_100g:10,fat_100g:3,fiber_100g:2,sugars_100g:4,'saturated-fat_100g':1,sodium_100g:.4,calcium_100g:.12,iron_100g:.003,potassium_100g:.3}});
  assert.equal(food.extendedNutrients.fiber_g,2);
  assert.equal(food.extendedNutrients.sugars_g,4);
  assert.equal(food.extendedNutrients.saturated_fat_g,1);
  assert.equal(food.extendedNutrients.sodium_mg,400);
  assert.equal(food.extendedNutrients.calcium_mg,120);
  assert.equal(food.extendedNutrients.iron_mg,3);
  assert.equal(food.extendedNutrients.potassium_mg,300);
  const missing=api.normalize({code:'e95-missing',product_name:'Sin minerales',nutriments:{}});
  assert.equal(missing.extendedNutrients.calcium_mg,null);
});

test('E95 suma nutrientes ampliados al calcular recetas y marca desconocidos',()=>{
  const api=loadPersistence();
  const result=api.calculateRecipe([
    {name:'A',quantity:100,unit:'g',calories_per_100g:100,protein_per_100g:5,carbs_per_100g:10,fat_per_100g:2,fiber_per_100g:4,extended_nutrients:{fiber_g:4,sugars_g:5,saturated_fat_g:1,sodium_mg:100,calcium_mg:50,iron_mg:1,potassium_mg:200}},
    {name:'B',quantity:100,unit:'g',calories_per_100g:80,protein_per_100g:3,carbs_per_100g:8,fat_per_100g:1,fiber_per_100g:2,extended_nutrients:{fiber_g:2,sugars_g:null,saturated_fat_g:0.5,sodium_mg:50,calcium_mg:30,iron_mg:0.5,potassium_mg:100}}
  ],200);
  assert.equal(result.extended_nutrients_per_100g.fiber_g,3);
  assert.equal(result.extended_nutrients_per_100g.sodium_mg,75);
  assert.equal(result.extended_nutrients_per_100g.sugars_g,null);
  assert.ok(result.extended_unknown_metrics.includes('sugars_g'));
});

test('E95 conserva la estructura de nutrientes desconocidos en una receta vacía',()=>{
  const api=loadPersistence();
  const result=api.calculateRecipe([]);
  assert.equal(result.extended_nutrients_per_100g.fiber_g,null);
  assert.equal(result.extended_nutrients_per_100g.potassium_mg,null);
  assert.equal(result.extended_unknown_metrics.length,7);
});

test('E95 declara el botón en index para que E13/E15 lo agrupen de forma determinista en Más herramientas',()=>{
  const html=read('index.html');
  const source=read('js/107-nutrition-integral-e95.js');
  const start=html.indexOf('<div class=\"nutrition-actions\">');
  const button=html.indexOf('id=\"nutritionIntegralE95ConfigBtn\"',start);
  const primary=html.indexOf('id=\"addMealBtn\"',start);
  assert.ok(start>=0 && button>start && primary>button,'el botón debe estar inicialmente en nutrition-actions antes de la acción primaria');
  assert.match(source,/configButton=\$\('#'\+CONFIG_BTN_ID\)/);
  assert.match(source,/configButton\.addEventListener\('click',openSettings\)/);
  assert.match(source,/configButton\.dataset\.e95HandlerBound!=='1'/);
  assert.match(read('js/68-nutrition-guided-layout-e13.js'),/content\.appendChild\(node\)/);
  assert.match(read('js/70-nutrition-task-hub-e15.js'),/return 'other'/);
  assert.match(source,/panel\.hidden=\!enabled/);
  assert.doesNotMatch(source,/nutritionIntegralE95OpenBtn/);
});

test('E95 guarda la preferencia en nutrition_preferences filtrada por el usuario activo',()=>{
  const source=read('js/107-nutrition-integral-e95.js');
  assert.match(source,/from\('nutrition_preferences'\)\.select\(`\$\{PREF_COLUMN\}`\)\.eq\('user_id',uid\)/);
  assert.match(source,/update\(payload\)\.eq\('user_id',uid\)/);
  assert.match(source,/insert\(\{user_id:uid,show_extended_nutrition:next\}\)/);
  assert.match(source,/show_extended_nutrition/);
  assert.match(source,/async function bindAuthChanges\(\)/);
  assert.match(source,/c\.auth\.onAuthStateChange/);
  assert.match(source,/let enabled=false/);
});

test('E95.2.2 sincroniza los estados de consumo y renueva el cache del cliente',()=>{
  const html=read('index.html');
  assert.match(html,/css\/171-nutrition-integral-e95\.css\?v=e95\.2\.1/);
  assert.match(html,/js\/107-nutrition-integral-e95\.js\?v=e95\.2\.1/);
  assert.match(html,/js\/54-nutrition-consumption\.js\?v=e95\.2\.2-sync/);
  assert.match(read('sw.js'),/agenda-fich-v98-shell-v16-e95-2-2-sync/);
});

test('E95 amplía la persistencia, los snapshots y las exportaciones',()=>{
  const persistence=read('js/49-nutrition-persistence.js');
  assert.match(persistence,/extended_nutrients:extendedNutrientsOf\(food\)/);
  assert.match(persistence,/snapshot\.extended_nutrients=normalizeExtendedNutrients\(replacement\.extended_nutrients/);
  assert.match(persistence,/item_snapshot/);
  assert.match(persistence,/nutrition_missing_fields/);
  assert.match(persistence,/extended_nutrients,updated_at/);
  assert.match(read('js/59-nutrition-routine-tools.js'),/extended_nutrients/);
});

test('E95 SQL define preferencia opt-in y columnas JSONB aditivas sin tocar Entrenamiento',()=>{
  const sql=read('sql/53-nutrition-integral-preferences-and-data-e95.sql');
  assert.match(sql,/show_extended_nutrition boolean not null default false/i);
  assert.match(sql,/food_catalog[\s\S]*extended_nutrients jsonb not null default '\{\}'::jsonb/i);
  assert.match(sql,/user_foods[\s\S]*extended_nutrients jsonb not null default '\{\}'::jsonb/i);
  assert.match(sql,/nutrition_meal_items[\s\S]*extended_nutrients jsonb not null default '\{\}'::jsonb/i);
  assert.match(sql,/nutrition_recipes[\s\S]*extended_nutrients_per_100g jsonb not null default '\{\}'::jsonb/i);
  assert.match(sql,/no modifica datos existentes ni tablas de Entrenamiento/i);
  assert.doesNotMatch(sql,/training_|workout_|exercise_/i);
});

test('E95 tiene un postcheck de solo lectura para columnas, valor por defecto y RLS',()=>{
  const sql=read('sql/54-nutrition-integral-postcheck-e95.sql');
  assert.match(sql,/information_schema\.columns/i);
  assert.match(sql,/relrowsecurity/i);
  assert.match(sql,/show_extended_nutrition/i);
  assert.doesNotMatch(sql,/\b(alter|update|delete|insert)\s+(table|into)?\b/i);
});

test('E95 mantiene la vista habitual de macros como presentación independiente',()=>{
  const html=read('index.html');
  const panel=read('js/107-nutrition-integral-e95.js');
  assert.match(html,/id="nutritionDaySummary"/);
  assert.match(panel,/summary\.parentNode\.insertBefore\(panel,summary\.nextSibling\)/);
  assert.match(panel,/panel\.hidden=true/);
  assert.match(panel,/Sin dato.*no equivale a cero/);
});
