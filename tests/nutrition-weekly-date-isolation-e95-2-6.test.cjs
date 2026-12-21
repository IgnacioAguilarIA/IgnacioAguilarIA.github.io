'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const root=path.resolve(__dirname,'..');
const read=file=>fs.readFileSync(path.join(root,file),'utf8');

function localDateKey(value){
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Argentina/Cordoba',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(value);
  const map=Object.fromEntries(parts.map(part=>[part.type,part.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

function harness({start='2026-12-14T15:00:00.000Z',item=null,history=[]}={}){
  let now=new Date(start);
  let serverItem=item?{id:'food-1',meal_id:'meal-1',name:'Banana',quantity:100,unit:'g',calories_per_100g:89,protein_per_100g:1.1,carbs_per_100g:23,fat_per_100g:.3,...item}:null;
  let historyRows=history.slice();
  const listeners=new Map();
  const document={
    readyState:'loading',hidden:false,
    addEventListener(type,fn){if(!listeners.has(type))listeners.set(type,[]);listeners.get(type).push(fn)},
    dispatchEvent(){return true},getElementById(){return null}
  };
  const window={
    addEventListener(){},
    AgendaNutritionData:{
      async loadMealItems(){return serverItem?[{...serverItem}]:[]},
      async loadConsumptionHistory(){return historyRows.slice()},
      weightInGrams(row){return row.unit==='g'?Number(row.quantity):null},
      missingMacroMetrics(){return[]}
    }
  };
  class MockDate extends Date{
    constructor(...args){super(...(args.length?args:[now.getTime()]))}
    static now(){return now.getTime()}
  }
  class CustomEvent{constructor(type,options={}){this.type=type;this.detail=options.detail}}
  const localStorage={getItem(){return null},setItem(){},removeItem(){}};
  const context={window,document,localStorage,currentUser:{id:'user-1'},nutritionDay:0,nutritionMeals:[{id:'meal-1',day:0}],nutritionGoals:{calories:2000,protein:120,carbs:250,fat:70},DAYS:['Lunes','Martes','Miércoles','Jueves','Viernes','Sábado','Domingo'],
    console:{warn(){},error(){}},CustomEvent,Intl,Date:MockDate,Number,String,Object,Array,Set,Map,Promise,Boolean,JSON,RegExp,Math,Error,
    setTimeout(){return 1},clearTimeout(){},setInterval(){return 1}};
  vm.runInNewContext(read('js/55-nutrition-live-summary.js'),context,{filename:'js/55-nutrition-live-summary.js'});
  for(const fn of listeners.get('DOMContentLoaded')||[])fn();
  const fire=async(type,detail)=>{
    for(const fn of listeners.get(type)||[])await fn({type,detail});
    await new Promise(resolve=>setImmediate(resolve));
  };
  return{
    context,window,document,
    setNow(value){now=new Date(value)},
    setItem(value){serverItem=value?{id:'food-1',meal_id:'meal-1',name:'Banana',quantity:100,unit:'g',calories_per_100g:89,protein_per_100g:1.1,carbs_per_100g:23,fat_per_100g:.3,...value}:null},
    setHistory(rows){historyRows=rows.slice()},
    fire,
    totals(){return window.AgendaNutritionLiveSummary.getConsumedTotals(0)}
  };
}

const oldMonday='2026-12-14';
const newMonday='2026-12-21';
const oldStamp='2026-12-14T15:00:00.000Z';
const newStamp='2026-12-21T15:00:00.000Z';
const historyRow=(date,calories,protein=1,carbs=10,fat=2)=>({id:`h-${date}`,meal_item_id:'food-1',consumed_date:date,calories,protein_g:protein,carbs_g:carbs,fat_g:fat,item_snapshot:{}});

test('E95.2.6: el cache de consumo del primer lunes no se reutiliza el lunes siguiente aunque se conserve el mismo weekday',async()=>{
  const h=harness({start:oldStamp,item:{consumed:true,consumed_at:oldStamp,actual_consumed_quantity_g:100},history:[historyRow(oldMonday,89,1.1,23,.3)]});
  await h.fire('agenda:nutrition-meals-loaded',{day:0});
  assert.equal(h.totals().calories,89);
  assert.equal(h.totals().foodConsumed,1);

  // Simula una pestaña suspendida: no se dispara ni el intervalo ni visibilitychange.
  h.setNow(newStamp);
  const totals=h.totals();
  assert.equal(localDateKey(new Date(newStamp)),newMonday);
  assert.equal(totals.calories,0);
  assert.equal(totals.protein,0);
  assert.equal(totals.carbs,0);
  assert.equal(totals.fat,0);
  assert.equal(totals.foodConsumed,0);
});

test('E95.2.6: un consumed_at del lunes anterior no suma aunque el servidor siga devolviendo consumed=true',async()=>{
  const h=harness({start:newStamp,item:{consumed:true,consumed_at:oldStamp,actual_consumed_quantity_g:100},history:[historyRow(oldMonday,89,1.1,23,.3)]});
  await h.fire('agenda:nutrition-meals-loaded',{day:0});
  const totals=h.totals();
  assert.equal(totals.calories,0);
  assert.equal(totals.protein,0);
  assert.equal(totals.foodConsumed,0);
});

test('E95.2.6: al consumir el mismo alimento el segundo lunes solo cuenta el historial de la fecha nueva',async()=>{
  const h=harness({start:newStamp,item:{consumed:true,consumed_at:newStamp,actual_consumed_quantity_g:50},history:[
    historyRow(oldMonday,89,1.1,23,.3),
    historyRow(newMonday,44.5,.55,11.5,.15)
  ]});
  await h.fire('agenda:nutrition-meals-loaded',{day:0});
  const totals=h.totals();
  assert.equal(totals.calories,44.5);
  assert.equal(totals.protein,.55);
  assert.equal(totals.carbs,11.5);
  assert.equal(totals.fat,.15);
  assert.equal(totals.foodConsumed,1);
});

test('E95.2.6: un evento tardío de consumo del lunes anterior no puede reactivar macros en el lunes actual',async()=>{
  const h=harness({start:newStamp,item:{consumed:false,consumed_at:null},history:[]});
  await h.fire('agenda:nutrition-meals-loaded',{day:0});
  await h.fire('agenda:nutrition-meal-item-consumption-changed',{
    mealId:'meal-1',item:{id:'food-1',meal_id:'meal-1',consumed:true,consumed_at:oldStamp,actual_consumed_quantity_g:100}
  });
  const totals=h.totals();
  assert.equal(totals.calories,0);
  assert.equal(totals.foodConsumed,0);
});

test('E95.2.6: los módulos verifican cambio de fecha al volver a la pestaña o recuperar foco',()=>{
  const summary=read('js/55-nutrition-live-summary.js');
  const consumption=read('js/54-nutrition-consumption.js');
  const html=read('index.html');
  const sw=read('sw.js');
  assert.match(summary,/window\.addEventListener\?\.\('focus',checkDateRollover\)/);
  assert.match(summary,/window\.addEventListener\?\.\('pageshow',checkDateRollover\)/);
  assert.match(consumption,/function handleAppResume\(\)/);
  assert.match(consumption,/window\.addEventListener\('focus',handleAppResume\)/);
  assert.match(consumption,/window\.addEventListener\('pageshow',handleAppResume\)/);
  assert.match(html,/55-nutrition-live-summary\.js\?v=e95\.2\.6-calendar-date/);
  assert.match(html,/54-nutrition-consumption\.js\?v=e95\.2\.6-calendar-date/);
  assert.match(sw,/v20-e95-2-6-calendar-date/);
});
