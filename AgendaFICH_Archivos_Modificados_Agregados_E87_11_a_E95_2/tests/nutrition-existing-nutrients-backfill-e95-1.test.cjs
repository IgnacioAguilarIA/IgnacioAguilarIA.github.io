const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const sql55 = fs.readFileSync(path.join(root, 'sql/55-backfill-existing-extended-nutrients-e95-1.sql'), 'utf8');
const sql56 = fs.readFileSync(path.join(root, 'sql/56-export-meal-foods-missing-nutrients-e95-1.sql'), 'utf8');

test('E95.1 backfill runs transactionally and has explicit schema preconditions', () => {
  assert.match(sql55, /\nbegin;\s*\n/i);
  assert.match(sql55, /commit;\s*$/i);
  assert.match(sql55, /raise exception 'E95\.1 no puede continuar/i);
  for (const column of ['food_catalog.extended_nutrients', 'user_foods.extended_nutrients', 'nutrition_meal_items.extended_nutrients', 'nutrition_recipes.extended_nutrients_per_100g']) {
    const [table, name] = column.split('.');
    assert.match(sql55, new RegExp(`\('${table}','${name}'\)`));
  }
});

test('catalog fiber is copied only from the exact existing fiber_per_100g field', () => {
  assert.match(sql55, /set extended_nutrients = f\.extended_nutrients \|\| jsonb_build_object\('fiber_g', f\.fiber_per_100g\)/);
  assert.match(sql55, /not \(f\.extended_nutrients \? 'fiber_g'\)/);
  assert.match(sql55, /f\.extended_nutrients->'fiber_g' = 'null'::jsonb/);
});

test('personal foods inherit values only through their exact catalog_id', () => {
  assert.match(sql55, /left join public\.food_catalog fc on fc\.id = uf\.catalog_id/);
  assert.match(sql55, /uf\.catalog_id is not null or uf\.fiber_per_100g is not null/);
  assert.match(sql55, /jsonb_strip_nulls\(uf\.extended_nutrients\)/);
});

test('meal items copy catalog and user-food data without crossing account boundaries', () => {
  assert.match(sql55, /left join public\.food_catalog fc on fc\.id = mi\.catalog_id/);
  assert.match(sql55, /uf\.id = mi\.user_food_id\s+and uf\.user_id = mi\.user_id/);
  assert.match(sql55, /mi\.extended_nutrients is distinct from m\.nutrients/);
});

test('backfill does not use fuzzy food-name matching', () => {
  assert.doesNotMatch(sql55, /normalize_food_search|similarity\s*\(|ilike|%\s*\|\|/i);
  assert.doesNotMatch(sql55, /join public\.food_catalog fc on lower\(/i);
});

test('historical consumption snapshots remain unchanged', () => {
  assert.doesNotMatch(sql55, /update\s+public\.nutrition_consumption_history/i);
  assert.doesNotMatch(sql55, /update\s+public\.nutrition_recipe_preparation_history/i);
  assert.match(sql55, /No modifica nutrition_consumption_history/i);
});

test('recipe metrics require complete nutrient coverage and reliable ingredient weights', () => {
  assert.match(sql55, /ingredient_count = known_count/);
  assert.match(sql55, /ingredient_count = known_weight_count/);
  assert.match(sql55, /nutrition_recipes_complete_ingredient_calculation/);
  assert.match(sql55, /coalesce\(max\(nullif\(ri\.finished_weight_g, 0\)\), max\(nullif\(ri\.total_weight_g, 0\)\)\)/);
  assert.match(sql55, /jsonb_strip_nulls\(r\.extended_nutrients_per_100g\)/);
  assert.doesNotMatch(sql55, /r\.fiber_per_100g\s+then jsonb_build_object\('fiber_g'/i);
});

test('recipe gram conversions use explicit stored weights or explicit conversion factors', () => {
  assert.match(sql55, /quantity_in_grams/);
  assert.match(sql55, /density_g_per_ml/);
  assert.match(sql55, /grams_per_unit/);
  assert.match(sql55, /grams_per_portion/);
  assert.match(sql55, /else null\s+end as grams/i);
});

test('weekly plan snapshots are enriched only through exact linked IDs and same-account foods', () => {
  assert.match(sql55, /public\.nutrition_weekly_plan_items/);
  assert.match(sql55, /fc\.id::text = coalesce\(x\.item->>'catalog_id', x\.item->>'catalogId'\)/);
  assert.match(sql55, /uf\.id::text = coalesce\(x\.item->>'user_food_id', x\.item->>'userFoodId'\)\s+and uf\.user_id = p\.user_id/);
});

test('SQL56 is a read-only, single-account export of existing meal and recipe foods', () => {
  assert.match(sql56, /select '00000000-0000-0000-0000-000000000000'::uuid as user_id/);
  assert.match(sql56, /mi\.user_id = su\.user_id/);
  assert.match(sql56, /uf\.user_id = su\.user_id/);
  assert.match(sql56, /p\.user_id = su\.user_id/);
  assert.match(sql56, /r\.user_id = su\.user_id/);
  assert.match(sql56, /nutrition_weekly_plan_items/);
  assert.match(sql56, /recipe_ingredient/);
  assert.match(sql56, /consumption_history_snapshot/);
  assert.match(sql56, /join public\.nutrition_consumption_history h on h\.user_id = su\.user_id/);
  assert.match(sql56, /array_remove\(array\[/);
  assert.doesNotMatch(sql56, /^\s*(insert|update|delete|alter|drop|truncate)\b/im);
});

test('SQL55 actualiza updated_at en recetas y plan semanal enriquecidos', () => {
  assert.match(sql55, /set ingredients = rw\.ingredients,\s*updated_at = now\(\)/i);
  assert.match(sql55, /set extended_nutrients_per_100g = m\.nutrients,\s*updated_at = now\(\)/i);
  assert.match(sql55, /set ingredients_snapshot = rw\.ingredients_snapshot,\s*updated_at = now\(\)/i);
});

test('recipe weight text is cast only inside guarded numeric CASE branches', () => {
  assert.match(sql55, /case when raw\.quantity_grams_text ~ '\^\[0-9\]\+\(\[\.\]\[0-9\]\+\)\?\$' then raw\.quantity_grams_text::numeric else null end/);
  assert.match(sql55, /case when raw\.density_text ~ '\^\[0-9\]\+\(\[\.\]\[0-9\]\+\)\?\$' then raw\.density_text::numeric else null end/);
  assert.doesNotMatch(sql55, /quantity_grams_text ~ '[^']+'\s+and\s+raw\.quantity_grams_text::numeric/i);
});
