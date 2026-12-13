'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const root=path.resolve(__dirname,'..');
const read=file=>fs.readFileSync(path.join(root,file),'utf8');

function makeHarness(){
  const source=read('js/54-nutrition-consumption.js');
  const listeners=new Map();
  const timers=[];
  const values=new Map();
  let serverConsumed=false;
  let itemReads=0;
  let host={innerHTML:'',querySelectorAll(){return[]},querySelector(){return null}};
  const card={dataset:{mealId:'meal-1'},querySelector(selector){return selector==='.nutrition-consumption-panel'?host:null},querySelectorAll(){return[]}};
  const list={querySelectorAll(selector){return selector==='.meal-card[data-meal-id]'?[card]:[]}};
  const document={
    readyState:'loading',
    addEventListener(type,fn){if(!listeners.has(type))listeners.set(type,[]);listeners.get(type).push(fn)},
    dispatchEvent(){return true},
    getElementById(id){return id==='mealList'?list:null},
    createElement(){let text='';return{set textContent(v){text=String(v??'')},get innerHTML(){return text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;')}}}
  };
  const api={
    async loadMealItems(){itemReads++;return[{id:'food-1',meal_id:'meal-1',name:'Banana',quantity:100,unit:'g',calories_per_100g:89,protein_per_100g:1.1,carbs_per_100g:23,fat_per_100g:.3,consumed:serverConsumed,consumed_at:serverConsumed?'2026-12-13T12:00:00.000Z':null}]},
    async loadConsumptionHistory(){return[]},
    weightInGrams(item){return Number(item.quantity)},
    missingMacroMetrics(){return[]},
    async setMealItemConsumed(){return{ok:true,historyOk:true}},
    sanitizeActualFoodOverride(value){return value}
  };
  const window={AgendaNutritionData:api,addEventListener(){}};
  const localStorage={getItem(key){return values.has(key)?values.get(key):null},setItem(key,value){values.set(key,String(value))},removeItem(key){values.delete(key)}};
  class MutationObserver{constructor(fn){this.fn=fn}observe(){}}
  const context={window,document,localStorage,navigator:{onLine:true},currentUser:{id:'user-1'},MutationObserver,
    console:{warn(){},error(){},log(){}},CustomEvent:function(type,opts){this.type=type;this.detail=opts?.detail},
    setTimeout(fn,ms){timers.push({fn,ms});return timers.length},clearTimeout(id){const timer=timers[id-1];if(timer)timer.cancelled=true},setInterval(){return 1},Promise,Map,Set,Date,Math,Number,String,Object,Array,Boolean,JSON,RegExp,Error,Intl};
  vm.runInNewContext(source,context,{filename:'js/54-nutrition-consumption.js'});
  const fire=(type,detail)=>{for(const fn of listeners.get(type)||[])fn({type,detail})};
  const flushTimers=async()=>{const batch=timers.splice(0);for(const timer of batch){if(!timer.cancelled)timer.fn()}await new Promise(resolve=>setImmediate(resolve));await new Promise(resolve=>setImmediate(resolve))};
  return{window,context,document,api:window.AgendaNutritionConsumption,fire,flushTimers,setServerConsumed(value){serverConsumed=value},setPending(value){values.set('agendaNutritionPendingConsumption:user-1',JSON.stringify({'food-1':value}))},getItemReads(){return itemReads},getButtonMarkup(){return host.innerHTML},init(){for(const fn of listeners.get('DOMContentLoaded')||[])fn()}};
}

test('cross-device refresh: a confirmed meal reload invalidates stale button state and fetches fresh item states',async()=>{
  const h=makeHarness();
  const first=await h.api.getItems('meal-1');
  assert.equal(first[0].consumed,false);
  h.init();
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(h.getButtonMarkup(),/○ Consumir/);
  const initialReads=h.getItemReads();
  h.setServerConsumed(true);
  h.fire('agenda:nutrition-meals-loaded',{day:0,state:'success',userId:'user-1',meals:[{id:'meal-1'}]});
  await h.flushTimers();
  assert.ok(h.getItemReads()>initialReads,'the item rows must be read again from Supabase');
  assert.match(h.getButtonMarkup(),/✓ Consumido/);
  assert.match(h.getButtonMarkup(),/aria-pressed="true"/);
});

test('cross-device refresh: failed/stale meal loads do not discard a valid local cache',async()=>{
  const h=makeHarness();
  await h.api.getItems('meal-1');
  h.init();
  await new Promise(resolve=>setImmediate(resolve));
  const initialReads=h.getItemReads();
  h.setServerConsumed(true);
  h.fire('agenda:nutrition-meals-loaded',{day:0,state:'error',userId:'user-1',meals:[{id:'meal-1'}]});
  await h.flushTimers();
  assert.equal(h.getItemReads(),initialReads);
  assert.match(h.getButtonMarkup(),/○ Consumir/);
});

test('cross-device refresh: a different account cannot invalidate the active account cache',async()=>{
  const h=makeHarness();
  await h.api.getItems('meal-1');
  h.init();
  await new Promise(resolve=>setImmediate(resolve));
  const initialReads=h.getItemReads();
  h.setServerConsumed(true);
  h.fire('agenda:nutrition-meals-loaded',{day:0,state:'success',userId:'user-2',meals:[{id:'meal-1'}]});
  await h.flushTimers();
  assert.equal(h.getItemReads(),initialReads);
  assert.match(h.getButtonMarkup(),/○ Consumir/);
});


test('a local pending action keeps priority over a server snapshot until it is confirmed',async()=>{
  const h=makeHarness();
  await h.api.getItems('meal-1');
  h.init();
  await new Promise(resolve=>setImmediate(resolve));
  h.setServerConsumed(true);
  h.setPending({consumed:false,consumed_at:null,queued_at:'2026-12-13T12:01:00.000Z',meal_id:'meal-1'});
  h.fire('agenda:nutrition-meals-loaded',{day:0,state:'success',userId:'user-1',meals:[{id:'meal-1'}]});
  await h.flushTimers();
  assert.match(h.getButtonMarkup(),/○ Consumir/);
  assert.match(h.getButtonMarkup(),/aria-pressed="false"/);
});

test('a normal DOM rescan does not cancel a queued server-forced refresh',()=>{
  const source=read('js/54-nutrition-consumption.js');
  assert.match(source,/forceDecorateQueued=forceDecorateQueued\|\|forceRefresh===true/);
  assert.match(source,/const shouldForce=forceDecorateQueued/);
  assert.match(source,/decorate\(shouldForce\)/);
});

test('stale in-flight item loads cannot overwrite a newer forced server read',()=>{
  const source=read('js/54-nutrition-consumption.js');
  assert.match(source,/const loadVersions=new Map\(\)/);
  assert.match(source,/const isLatestLoad=\(\)=>loadVersions\.get\(mapKey\)===loadVersion&&uid\(\)===owner/);
  assert.match(source,/if\(isLatestLoad\(\)\)cache\.set\(mapKey,\{items\}\)/);
  assert.match(source,/loadVersions\.set\(key,\(loadVersions\.get\(key\)\|\|0\)\+1\)/);
});

test('auto-refresh invalidates only successful loads for the active user and selected day',()=>{
  const source=read('js/54-nutrition-consumption.js');
  const handler=source.slice(source.indexOf('function handleMealsLoaded'),source.indexOf('\n  function init()'));
  assert.match(handler,/detail\.state!=='success'/);
  assert.match(handler,/String\(detail\.userId\)!==owner/);
  assert.match(handler,/loadedDay!==selectedDay/);
  assert.match(handler,/meals\.forEach\(meal=>\{if\(meal\?\.id!=null\)invalidate/);
  assert.match(handler,/schedule\(true\)/);
});

test('the cross-device listener is wired to the existing meal refresh event',()=>{
  const source=read('js/54-nutrition-consumption.js');
  assert.match(source,/document\.addEventListener\('agenda:nutrition-meals-loaded',event=>handleMealsLoaded\(event\.detail\|\|\{\}\)\)/);
});
