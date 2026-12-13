-- AgendaFICH E95.1 — informe de alimentos reales que todavía carecen de datos ampliados.
-- SOLO LECTURA: no modifica ninguna tabla.
--
-- Ejecutar DESPUÉS de SQL55.
-- Reemplazá el UUID de ejemplo por el User UID de UNA cuenta:
-- Supabase Dashboard -> Authentication -> Users -> User UID.
-- La consulta queda limitada a esa cuenta; repetila por separado para otra cuenta.
-- Incluye comidas guardadas, consumo histórico (solo lectura), plan semanal y recetas.

with selected_user as (
  select '00000000-0000-0000-0000-000000000000'::uuid as user_id
), food_rows as (
  -- 1. Fichas del catálogo compartido que están utilizadas en comidas de esta cuenta.
  select
    'food_catalog'::text as record_type,
    fc.id::text as record_id,
    su.user_id as account_id,
    'Comidas guardadas'::text as context,
    fc.name,
    fc.brand,
    ''::text as external_id,
    fc.data_source_label as source_label,
    fc.source_url as source_url,
    fc.preparation_state,
    fc.calories_per_100g,
    fc.protein_per_100g,
    fc.carbs_per_100g,
    fc.fat_per_100g,
    fc.fiber_per_100g,
    fc.extended_nutrients,
    count(mi.id)::bigint as meal_occurrences
  from selected_user su
  join public.nutrition_meal_items mi
    on mi.user_id = su.user_id and mi.catalog_id is not null
  join public.food_catalog fc on fc.id = mi.catalog_id
  group by su.user_id, fc.id, fc.name, fc.brand, fc.data_source_label, fc.source_url,
           fc.preparation_state, fc.calories_per_100g, fc.protein_per_100g,
           fc.carbs_per_100g, fc.fat_per_100g, fc.fiber_per_100g, fc.extended_nutrients

  union all

  -- 2. Alimentos propios guardados por la cuenta y usados en sus comidas.
  select
    'user_foods', uf.id::text, su.user_id, 'Comidas guardadas',
    uf.name, uf.brand, coalesce(uf.external_id, ''), uf.data_source_label,
    uf.data_source_url, uf.preparation_state, uf.calories_per_100g,
    uf.protein_per_100g, uf.carbs_per_100g, uf.fat_per_100g,
    uf.fiber_per_100g, uf.extended_nutrients, count(mi.id)::bigint
  from selected_user su
  join public.nutrition_meal_items mi
    on mi.user_id = su.user_id and mi.user_food_id is not null
  join public.user_foods uf
    on uf.id = mi.user_food_id and uf.user_id = su.user_id
  group by su.user_id, uf.id, uf.name, uf.brand, uf.external_id, uf.data_source_label,
           uf.data_source_url, uf.preparation_state, uf.calories_per_100g,
           uf.protein_per_100g, uf.carbs_per_100g, uf.fat_per_100g,
           uf.fiber_per_100g, uf.extended_nutrients

  union all

  -- 3. Instantáneas de comida sin una relación a catálogo/alimento propio.
  select
    'meal_item_snapshot', mi.id::text, mi.user_id, 'Comidas guardadas',
    mi.name, mi.brand, coalesce(mi.external_id, ''), mi.data_source_label,
    mi.data_source_url, mi.preparation_state, mi.calories_per_100g,
    mi.protein_per_100g, mi.carbs_per_100g, mi.fat_per_100g,
    mi.fiber_per_100g, mi.extended_nutrients, 1::bigint
  from selected_user su
  join public.nutrition_meal_items mi on mi.user_id = su.user_id
  where mi.catalog_id is null and mi.user_food_id is null

  union all

  -- 4. Historial de consumo: solo se exporta para revisión; SQL55 no reescribe
  -- snapshots históricos. Así se identifican también alimentos ya consumidos.
  select
    'consumption_history_snapshot',
    h.id::text,
    h.user_id,
    concat('Consumo histórico · ', h.consumed_date::text, ' · ', h.meal_title),
    coalesce(h.item_snapshot->>'name', h.food_name, 'Alimento'),
    coalesce(h.item_snapshot->>'brand', h.brand, ''),
    coalesce(h.item_snapshot->>'external_id', h.item_snapshot->>'externalId', ''),
    coalesce(h.item_snapshot->>'sourceLabel', h.item_snapshot->>'data_source_label', h.item_snapshot->>'source', 'Origen no registrado'),
    coalesce(h.item_snapshot->>'sourceUrl', h.item_snapshot->>'data_source_url', h.item_snapshot->>'source_url'),
    coalesce(h.item_snapshot->>'preparation_state', h.item_snapshot->>'preparationState', 'unspecified'),
    case when coalesce(h.item_snapshot->>'calories_per_100g', h.item_snapshot->>'calories', '') ~ '^[0-9]+([.][0-9]+)?$' then coalesce(h.item_snapshot->>'calories_per_100g', h.item_snapshot->>'calories', '')::numeric else null end,
    case when coalesce(h.item_snapshot->>'protein_per_100g', h.item_snapshot->>'protein', '') ~ '^[0-9]+([.][0-9]+)?$' then coalesce(h.item_snapshot->>'protein_per_100g', h.item_snapshot->>'protein', '')::numeric else null end,
    case when coalesce(h.item_snapshot->>'carbs_per_100g', h.item_snapshot->>'carbs', '') ~ '^[0-9]+([.][0-9]+)?$' then coalesce(h.item_snapshot->>'carbs_per_100g', h.item_snapshot->>'carbs', '')::numeric else null end,
    case when coalesce(h.item_snapshot->>'fat_per_100g', h.item_snapshot->>'fat', '') ~ '^[0-9]+([.][0-9]+)?$' then coalesce(h.item_snapshot->>'fat_per_100g', h.item_snapshot->>'fat', '')::numeric else null end,
    case when coalesce(h.item_snapshot->>'fiber_per_100g', h.item_snapshot->>'fiber', '') ~ '^[0-9]+([.][0-9]+)?$' then coalesce(h.item_snapshot->>'fiber_per_100g', h.item_snapshot->>'fiber', '')::numeric else null end,
    case when jsonb_typeof(h.item_snapshot->'extended_nutrients') = 'object'
      then h.item_snapshot->'extended_nutrients' else '{}'::jsonb end,
    1::bigint
  from selected_user su
  join public.nutrition_consumption_history h on h.user_id = su.user_id

  union all

  -- 5. Ingredientes de la planificación semanal. Cada fila representa una
  -- aparición concreta dentro de una comida y conserva su contexto.
  select
    'weekly_plan_ingredient',
    p.id::text || ':' || x.ordinality::text,
    p.user_id,
    concat(p.title, ' · semana ', p.week_start::text, ' · día ', (p.day_offset + 1)::text),
    coalesce(x.item->>'name', x.item->>'food_name', 'Ingrediente'),
    coalesce(x.item->>'brand', ''),
    coalesce(x.item->>'external_id', x.item->>'externalId', ''),
    coalesce(x.item->>'sourceLabel', x.item->>'data_source_label', x.item->>'source', 'Origen no registrado'),
    coalesce(x.item->>'sourceUrl', x.item->>'data_source_url', x.item->>'source_url'),
    coalesce(x.item->>'preparation_state', x.item->>'preparationState', 'unspecified'),
    case when coalesce(x.item->>'calories_per_100g', x.item->>'calories', '') ~ '^[0-9]+([.][0-9]+)?$' then coalesce(x.item->>'calories_per_100g', x.item->>'calories', '')::numeric else null end,
    case when coalesce(x.item->>'protein_per_100g', x.item->>'protein', '') ~ '^[0-9]+([.][0-9]+)?$' then coalesce(x.item->>'protein_per_100g', x.item->>'protein', '')::numeric else null end,
    case when coalesce(x.item->>'carbs_per_100g', x.item->>'carbs', '') ~ '^[0-9]+([.][0-9]+)?$' then coalesce(x.item->>'carbs_per_100g', x.item->>'carbs', '')::numeric else null end,
    case when coalesce(x.item->>'fat_per_100g', x.item->>'fat', '') ~ '^[0-9]+([.][0-9]+)?$' then coalesce(x.item->>'fat_per_100g', x.item->>'fat', '')::numeric else null end,
    case when coalesce(x.item->>'fiber_per_100g', x.item->>'fiber', '') ~ '^[0-9]+([.][0-9]+)?$' then coalesce(x.item->>'fiber_per_100g', x.item->>'fiber', '')::numeric else null end,
    case when jsonb_typeof(x.item->'extended_nutrients') = 'object'
      then x.item->'extended_nutrients' else '{}'::jsonb end,
    1::bigint
  from selected_user su
  join public.nutrition_weekly_plan_items p on p.user_id = su.user_id
  cross join lateral jsonb_array_elements(
    case when jsonb_typeof(p.ingredients_snapshot) = 'array' then p.ingredients_snapshot else '[]'::jsonb end
  ) with ordinality as x(item, ordinality)
  where jsonb_typeof(x.item) = 'object'

  union all

  -- 6. Ingredientes individuales de recetas, separados para facilitar su revisión.
  select
    'recipe_ingredient',
    r.id::text || ':' || x.ordinality::text,
    r.user_id,
    'Receta: ' || r.name,
    coalesce(x.item->>'name', x.item->>'food_name', 'Ingrediente'),
    coalesce(x.item->>'brand', ''),
    coalesce(x.item->>'external_id', x.item->>'externalId', ''),
    coalesce(x.item->>'sourceLabel', x.item->>'data_source_label', x.item->>'source', 'Origen no registrado'),
    coalesce(x.item->>'sourceUrl', x.item->>'data_source_url', x.item->>'source_url'),
    coalesce(x.item->>'preparation_state', x.item->>'preparationState', 'unspecified'),
    case when coalesce(x.item->>'calories_per_100g', x.item->>'calories', '') ~ '^[0-9]+([.][0-9]+)?$' then coalesce(x.item->>'calories_per_100g', x.item->>'calories', '')::numeric else null end,
    case when coalesce(x.item->>'protein_per_100g', x.item->>'protein', '') ~ '^[0-9]+([.][0-9]+)?$' then coalesce(x.item->>'protein_per_100g', x.item->>'protein', '')::numeric else null end,
    case when coalesce(x.item->>'carbs_per_100g', x.item->>'carbs', '') ~ '^[0-9]+([.][0-9]+)?$' then coalesce(x.item->>'carbs_per_100g', x.item->>'carbs', '')::numeric else null end,
    case when coalesce(x.item->>'fat_per_100g', x.item->>'fat', '') ~ '^[0-9]+([.][0-9]+)?$' then coalesce(x.item->>'fat_per_100g', x.item->>'fat', '')::numeric else null end,
    case when coalesce(x.item->>'fiber_per_100g', x.item->>'fiber', '') ~ '^[0-9]+([.][0-9]+)?$' then coalesce(x.item->>'fiber_per_100g', x.item->>'fiber', '')::numeric else null end,
    case when jsonb_typeof(x.item->'extended_nutrients') = 'object'
      then x.item->'extended_nutrients' else '{}'::jsonb end,
    0::bigint
  from selected_user su
  join public.nutrition_recipes r on r.user_id = su.user_id
  cross join lateral jsonb_array_elements(
    case when jsonb_typeof(r.ingredients) = 'array' then r.ingredients else '[]'::jsonb end
  ) with ordinality as x(item, ordinality)
  where jsonb_typeof(x.item) = 'object'

  union all

  -- 7. Resumen nutricional guardado por 100 g para cada receta.
  select
    'recipe', r.id::text, r.user_id, 'Receta completa por 100 g', r.name,
    ''::text, ''::text, 'Receta propia'::text, null::text, 'prepared'::text,
    r.calories_per_100g, r.protein_per_100g, r.carbs_per_100g, r.fat_per_100g,
    null::numeric, r.extended_nutrients_per_100g, 0::bigint
  from selected_user su
  join public.nutrition_recipes r on r.user_id = su.user_id
), normalized as (
  select
    f.*,
    case
      when f.record_type in ('food_catalog','user_foods','meal_item_snapshot')
       and f.fiber_per_100g is not null
       and (not (coalesce(f.extended_nutrients, '{}'::jsonb) ? 'fiber_g')
         or f.extended_nutrients->'fiber_g' = 'null'::jsonb)
        then coalesce(f.extended_nutrients, '{}'::jsonb) || jsonb_build_object('fiber_g', f.fiber_per_100g)
      else coalesce(f.extended_nutrients, '{}'::jsonb)
    end as resolved_nutrients
  from food_rows f
), with_missing as (
  select
    n.*,
    array_remove(array[
      case when nullif(n.resolved_nutrients->>'fiber_g', '') is null then 'fiber_g' end,
      case when nullif(n.resolved_nutrients->>'sugars_g', '') is null then 'sugars_g' end,
      case when nullif(n.resolved_nutrients->>'saturated_fat_g', '') is null then 'saturated_fat_g' end,
      case when nullif(n.resolved_nutrients->>'sodium_mg', '') is null then 'sodium_mg' end,
      case when nullif(n.resolved_nutrients->>'calcium_mg', '') is null then 'calcium_mg' end,
      case when nullif(n.resolved_nutrients->>'iron_mg', '') is null then 'iron_mg' end,
      case when nullif(n.resolved_nutrients->>'potassium_mg', '') is null then 'potassium_mg' end
    ], null) as missing_nutrients
  from normalized n
)
select
  record_type, record_id, account_id, context, name, brand, external_id,
  source_label, source_url, preparation_state,
  calories_per_100g, protein_per_100g, carbs_per_100g, fat_per_100g,
  fiber_per_100g, resolved_nutrients as extended_nutrients,
  missing_nutrients, meal_occurrences
from with_missing
where cardinality(missing_nutrients) > 0
order by record_type, name, brand, record_id;
