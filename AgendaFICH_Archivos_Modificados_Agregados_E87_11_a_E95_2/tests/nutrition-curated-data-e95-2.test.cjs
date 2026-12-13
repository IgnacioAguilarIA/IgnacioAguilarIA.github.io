const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const sql = fs.readFileSync(
  path.join(__dirname, '..', 'sql', '57-curated-food-enrichment-e95-2.sql'),
  'utf8'
);
const checkSql = fs.readFileSync(
  path.join(__dirname, '..', 'sql', '58-curated-food-enrichment-postcheck-e95-2.sql'),
  'utf8'
);
const curationCsv = fs.readFileSync(
  path.join(__dirname, '..', 'data', 'e95_2-food-nutrient-curation.csv'),
  'utf8'
);

test('E95.2 applies the curation to exact catalog IDs and expected names', () => {
  for (const entry of [
    "(289,'Aceite de girasol'",
    "(4,'Arroz blanco crudo'",
    "(360,'Atún en aceite escurrido'",
    "(593,'Carne de pollo desmenuzada'",
    "(419,'Carne picada vacuna 20% grasa'",
    "(13,'Carne vacuna magra cruda'",
    "(326,'Dulce de leche'",
    "(255,'Huevo entero cocido'",
    "(626,'Leche 2% grasa'",
    "(803,'Lenteja verde seca'",
    "(1,'Maní'",
    "(38,'Pan blanco'",
    "(30,'Papa'",
    "(75,'Pechuga de pollo cruda'",
    "(335,'Salsa de tomate casera'",
    "(40,'Yogur natural'",
    "(2,'Zanahoria'"
  ]) assert.ok(sql.includes(entry), `missing target ${entry}`);
});

test('E95.2 confines personal foods to the exact exported account and UUIDs', () => {
  assert.ok(sql.includes("'ee4e06a2-a607-410c-aedc-820d75d364b7'"));
  for (const id of [
    "7dabaf12-6b66-468a-a79d-d556267b2c66",
    "c685a9a5-c60e-467a-9d1e-c30be01e2560",
    "f78daf7a-3280-468a-9e85-e2a86529847c",
    "58972b5a-6c29-421d-8b68-e38b50519c59"
  ]) assert.ok(sql.includes(id), `missing user_food ${id}`);
  assert.match(sql, /uf\.id=v\.id and uf\.user_id=v\.user_id/);
});

test('E95.2 preserves four macros and does not rewrite consumption history', () => {
  assert.doesNotMatch(sql, /update\s+public\.nutrition_consumption_history/i);
  assert.doesNotMatch(sql, /set\s+calories_per_100g\s*=/i);
  assert.doesNotMatch(sql, /set\s+protein_per_100g\s*=/i);
  assert.doesNotMatch(sql, /set\s+carbs_per_100g\s*=/i);
  assert.doesNotMatch(sql, /set\s+fat_per_100g\s*=/i);
  assert.match(sql, /nutrition_quality_status='manual_unverified'/);
});

test('E95.2 leaves uncertain sodium values missing where salt/brand changes them', () => {
  assert.match(sql, /\(360,'Atún en aceite escurrido','\{"sugars_g":0,"saturated_fat_g":1\.3,"calcium_mg":13/s);
  assert.match(sql, /\(335,'Salsa de tomate casera','\{"sugars_g":4\.5,"saturated_fat_g":0\.2,"calcium_mg":15/s);
  assert.match(sql, /existing_cheese_cremoso_left_unmodified/);
  assert.match(sql, /id=271 and name='Queso cremoso'/);
});

test('E95.2 adds a cooked common food only if it is not already present', () => {
  assert.match(sql, /'Champiñones cocidos'/);
  assert.match(sql, /not exists\s*\(\s*select 1 from public\.food_catalog f/is);
  assert.match(sql, /'Referencia genérica aproximada E95\.2/);
});

test('E95.2 adds helpful common search aliases without duplicating foods', () => {
  assert.match(sql, /array\['linaza'\]/);
  assert.match(sql, /array\['fideos integrales cocidos','fideos integrales'\]/);
  assert.match(sql, /where lower\(trim\(f\.name\)\)='semillas de lino'/);
  assert.match(sql, /where lower\(trim\(f\.name\)\)='pasta integral cocida'/);
});

test('E95.2 remains idempotent and transactional', () => {
  assert.match(sql.trimStart(), /^--[\s\S]*?begin;/i);
  assert.match(sql, /where not exists/);
  assert.match(sql.trimEnd(), /commit;\s*$/i);
});

test('E95.2 postcheck reports status and retains explicit pending branded items', () => {
  assert.match(checkSql, /'PASS' else 'REVIEW'/);
  assert.match(checkSql, /7790070336118/);
  assert.match(checkSql, /nutrition_consumption_history/);
  assert.match(curationCsv, /manual_unverified|Referencia genérica/i);
});
