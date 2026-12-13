-- AgendaFICH E95.1 — completar nutrientes ampliados en alimentos y comidas ya guardadas.
-- Ejecutar DESPUÉS de SQL53 (E95) y de confirmar SQL54 = PASS.
--
-- Seguridad y alcance:
--   * No inventa valores ni usa coincidencias aproximadas por nombre.
--   * Solo copia datos por catalog_id/user_food_id exactos y dentro de la misma cuenta.
--   * Aprovecha fiber_per_100g existente para completar fiber_g cuando está disponible.
--   * Enriquece comidas planificadas, recetas y snapshots del plan semanal.
--   * No modifica nutrition_consumption_history: conserva las instantáneas históricas.
--   * No modifica cantidades, calorías, proteínas, carbohidratos ni grasas.
--   * Es idempotente: puede volver a ejecutarse sin duplicar ni sobrescribir valores conocidos.

begin;

do $precheck$
declare
  missing text[];
  invalid_objects bigint;
begin
  select array_agg(required.table_name || '.' || required.column_name order by required.table_name, required.column_name)
    into missing
  from (values
    ('food_catalog','fiber_per_100g'),
    ('food_catalog','extended_nutrients'),
    ('user_foods','user_id'),
    ('user_foods','catalog_id'),
    ('user_foods','fiber_per_100g'),
    ('user_foods','extended_nutrients'),
    ('nutrition_meal_items','user_id'),
    ('nutrition_meal_items','catalog_id'),
    ('nutrition_meal_items','user_food_id'),
    ('nutrition_meal_items','fiber_per_100g'),
    ('nutrition_meal_items','extended_nutrients'),
    ('nutrition_recipes','user_id'),
    ('nutrition_recipes','ingredients'),
    ('nutrition_recipes','total_weight_g'),
    ('nutrition_recipes','finished_weight_g'),
    ('nutrition_recipes','extended_nutrients_per_100g'),
    ('nutrition_recipes','updated_at')
  ) as required(table_name,column_name)
  where to_regclass(format('public.%I',required.table_name)) is null
     or not exists (
       select 1 from information_schema.columns c
       where c.table_schema='public'
         and c.table_name=required.table_name
         and c.column_name=required.column_name
     );

  if coalesce(array_length(missing,1),0)>0 then
    raise exception 'E95.1 no puede continuar. Faltan requisitos de E95: %', array_to_string(missing,', ');
  end if;

  -- JSONB debe ser un objeto. Si una fila está corrupta, detener antes de modificarla.
  select count(*) into invalid_objects
  from (
    select extended_nutrients as value from public.food_catalog
    union all
    select extended_nutrients from public.user_foods
    union all
    select extended_nutrients from public.nutrition_meal_items
    union all
    select extended_nutrients_per_100g from public.nutrition_recipes
  ) q
  where jsonb_typeof(q.value) <> 'object';

  if invalid_objects > 0 then
    raise exception 'E95.1 se detuvo sin cambios: hay % objetos extended_nutrients que no son JSON object.', invalid_objects;
  end if;

  if to_regclass('public.nutrition_weekly_plan_items') is not null then
    select array_agg(required.column_name order by required.column_name)
      into missing
    from (values ('id'),('user_id'),('ingredients_snapshot'),('updated_at')) as required(column_name)
    where not exists (
      select 1 from information_schema.columns c
      where c.table_schema='public'
        and c.table_name='nutrition_weekly_plan_items'
        and c.column_name=required.column_name
    );
    if coalesce(array_length(missing,1),0)>0 then
      raise exception 'E95.1 encontró nutrition_weekly_plan_items, pero faltan columnas: %', array_to_string(missing,', ');
    end if;
  end if;
end
$precheck$;

create temporary table e95_1_backfill_summary (
  component text primary key,
  rows_updated bigint not null
) on commit drop;

do $backfill$
declare
  changed bigint;
begin
  -- 1. Catálogo compartido: fiber_g se completa solo desde su propio campo
  -- fiber_per_100g. Los demás nutrientes no se estiman.
  update public.food_catalog f
  set extended_nutrients = f.extended_nutrients || jsonb_build_object('fiber_g', f.fiber_per_100g)
  where f.fiber_per_100g is not null
    and (
      not (f.extended_nutrients ? 'fiber_g')
      or f.extended_nutrients->'fiber_g' = 'null'::jsonb
    )
    and f.extended_nutrients->'fiber_g' is distinct from to_jsonb(f.fiber_per_100g);
  get diagnostics changed = row_count;
  insert into pg_temp.e95_1_backfill_summary values ('food_catalog_fiber_from_existing_field', changed);

  -- 2. Alimentos personales: catálogo enlazado por catalog_id exacto, más la
  -- fibra propia si existe. Los valores no nulos del alimento personal prevalecen.
  with source_rows as (
    select
      uf.id,
      coalesce(fc.extended_nutrients, '{}'::jsonb)
      || case
           when uf.fiber_per_100g is not null
             then jsonb_build_object('fiber_g', uf.fiber_per_100g)
           else '{}'::jsonb
         end as source_values,
      jsonb_strip_nulls(uf.extended_nutrients) as existing_values
    from public.user_foods uf
    left join public.food_catalog fc on fc.id = uf.catalog_id
    where uf.catalog_id is not null or uf.fiber_per_100g is not null
  ), merged as (
    select id, source_values || existing_values as nutrients
    from source_rows
  )
  update public.user_foods uf
  set extended_nutrients = m.nutrients
  from merged m
  where uf.id = m.id
    and uf.extended_nutrients is distinct from m.nutrients;
  get diagnostics changed = row_count;
  insert into pg_temp.e95_1_backfill_summary values ('user_foods_from_exact_catalog_or_own_fiber', changed);

  -- 3. Comidas estructuradas: solo relaciones exactas; user_foods se limita
  -- estrictamente al mismo user_id de la comida.
  with source_rows as (
    select
      mi.id,
      jsonb_strip_nulls(coalesce(fc.extended_nutrients, '{}'::jsonb))
      || jsonb_strip_nulls(coalesce(uf.extended_nutrients, '{}'::jsonb))
      || case
           when mi.fiber_per_100g is not null
             then jsonb_build_object('fiber_g', mi.fiber_per_100g)
           else '{}'::jsonb
         end as source_values,
      jsonb_strip_nulls(mi.extended_nutrients) as existing_values
    from public.nutrition_meal_items mi
    left join public.food_catalog fc on fc.id = mi.catalog_id
    left join public.user_foods uf
      on uf.id = mi.user_food_id
     and uf.user_id = mi.user_id
    where mi.catalog_id is not null
       or (mi.user_food_id is not null and uf.id is not null)
       or mi.fiber_per_100g is not null
  ), merged as (
    select id, source_values || existing_values as nutrients
    from source_rows
  )
  update public.nutrition_meal_items mi
  set extended_nutrients = m.nutrients
  from merged m
  where mi.id = m.id
    and mi.extended_nutrients is distinct from m.nutrients;
  get diagnostics changed = row_count;
  insert into pg_temp.e95_1_backfill_summary values ('nutrition_meal_items_from_exact_food_links', changed);

  -- 4. Recetas: enriquecer cada ingrediente usando sus IDs exactos y su propio
  -- snapshot. Los valores ya conocidos del snapshot tienen prioridad.
  with rewritten as (
    select
      r.id,
      coalesce(
        jsonb_agg(
          case
            when jsonb_typeof(x.item) = 'object' and s.available_values <> '{}'::jsonb
              then x.item || jsonb_build_object(
                'extended_nutrients',
                s.available_values || jsonb_strip_nulls(
                  case when jsonb_typeof(x.item->'extended_nutrients') = 'object'
                    then x.item->'extended_nutrients' else '{}'::jsonb end
                )
              )
            else x.item
          end order by x.ordinality
        ),
        '[]'::jsonb
      ) as ingredients
    from public.nutrition_recipes r
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(r.ingredients) = 'array' then r.ingredients else '[]'::jsonb end
    ) with ordinality as x(item, ordinality)
    left join public.food_catalog fc
      on fc.id::text = coalesce(x.item->>'catalog_id', x.item->>'catalogId')
    left join public.user_foods uf
      on uf.id::text = coalesce(x.item->>'user_food_id', x.item->>'userFoodId')
     and uf.user_id = r.user_id
    cross join lateral (
      select
        jsonb_strip_nulls(coalesce(fc.extended_nutrients, '{}'::jsonb))
        || jsonb_strip_nulls(coalesce(uf.extended_nutrients, '{}'::jsonb))
        || case
             when lower(coalesce(x.item->>'nutrition_quality_status', x.item->>'nutritionQualityStatus', '')) in ('source_complete', 'user_verified')
              and coalesce(x.item->>'fiber_per_100g', x.item->>'fiber') ~ '^[0-9]+([.][0-9]+)?$'
               then jsonb_build_object('fiber_g', (coalesce(x.item->>'fiber_per_100g', x.item->>'fiber'))::numeric)
             else '{}'::jsonb
           end as available_values
    ) s
    group by r.id
  ), updated as (
    update public.nutrition_recipes r
    set ingredients = rw.ingredients,
        updated_at = now()
    from rewritten rw
    where r.id = rw.id
      and r.ingredients is distinct from rw.ingredients
    returning r.id
  )
  insert into pg_temp.e95_1_backfill_summary
  select 'nutrition_recipes_ingredient_snapshots', count(*) from updated;

  -- 5. Calcular nutrientes por 100 g de receta solo cuando TODOS los ingredientes
  -- incluidos tienen un peso en gramos conocido y el nutriente está presente.
  -- Si existe un peso final medido, se usa antes que el peso estimado de ingredientes.
  -- No se usa fiber_per_100g de la receta como sustituto: históricamente puede ser
  -- un cero técnico cuando faltaban datos.
  with recipe_ingredient_raw as (
    select
      r.id as recipe_id,
      r.total_weight_g,
      r.finished_weight_g,
      ing.value as ingredient,
      coalesce(ing.value->>'quantity_in_grams', ing.value->>'quantityInGrams', '') as quantity_grams_text,
      coalesce(ing.value->>'quantity', '') as quantity_text,
      lower(coalesce(ing.value->>'unit', 'g')) as unit,
      coalesce(ing.value->>'density_g_per_ml', ing.value->>'densityGPerMl', '') as density_text,
      coalesce(ing.value->>'grams_per_unit', ing.value->>'gramsPerUnit', '') as grams_unit_text,
      coalesce(ing.value->>'grams_per_portion', ing.value->>'gramsPerPortion', '') as grams_portion_text,
      case when jsonb_typeof(ing.value->'extended_nutrients') = 'object'
        then ing.value->'extended_nutrients' else '{}'::jsonb end as nutrients
    from public.nutrition_recipes r
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(r.ingredients) = 'array' then r.ingredients else '[]'::jsonb end
    ) as ing(value)
    where jsonb_typeof(ing.value) = 'object'
  ), recipe_ingredients as (
    select
      raw.recipe_id,
      raw.total_weight_g,
      raw.finished_weight_g,
      raw.ingredient,
      raw.nutrients,
      case
        when safe.quantity_grams > 0 then safe.quantity_grams
        when raw.unit in ('g','gram','grams','gramo','gramos') and safe.quantity > 0
          then safe.quantity
        when raw.unit in ('ml','milliliter','milliliters','mililitro','mililitros')
          and safe.quantity > 0 and safe.density > 0
          then safe.quantity * safe.density
        when raw.unit in ('unit','units','unidad','unidades','piece','pieces','pieza','piezas')
          and safe.quantity > 0 and safe.grams_per_unit > 0
          then safe.quantity * safe.grams_per_unit
        when raw.unit in ('portion','portions','porcion','porciones','porción','racion','raciones')
          and safe.quantity > 0 and safe.grams_per_portion > 0
          then safe.quantity * safe.grams_per_portion
        else null
      end as grams
    from recipe_ingredient_raw raw
    cross join lateral (
      select
        case when raw.quantity_grams_text ~ '^[0-9]+([.][0-9]+)?$' then raw.quantity_grams_text::numeric else null end as quantity_grams,
        case when raw.quantity_text ~ '^[0-9]+([.][0-9]+)?$' then raw.quantity_text::numeric else null end as quantity,
        case when raw.density_text ~ '^[0-9]+([.][0-9]+)?$' then raw.density_text::numeric else null end as density,
        case when raw.grams_unit_text ~ '^[0-9]+([.][0-9]+)?$' then raw.grams_unit_text::numeric else null end as grams_per_unit,
        case when raw.grams_portion_text ~ '^[0-9]+([.][0-9]+)?$' then raw.grams_portion_text::numeric else null end as grams_per_portion
    ) safe
  ), recipe_metric_values as (
    select
      ri.recipe_id,
      metric.key as nutrient_key,
      count(*) as ingredient_count,
      count(value.metric_value) as known_count,
      count(ri.grams) as known_weight_count,
      sum(ri.grams * value.metric_value / 100.0) as nutrient_total,
      sum(ri.grams) as ingredient_weight,
      coalesce(max(nullif(ri.finished_weight_g, 0)), max(nullif(ri.total_weight_g, 0))) as recipe_weight
    from recipe_ingredients ri
    cross join (values
      ('fiber_g'), ('sugars_g'), ('saturated_fat_g'), ('sodium_mg'),
      ('calcium_mg'), ('iron_mg'), ('potassium_mg')
    ) as metric(key)
    left join lateral (
      select case
        when coalesce(ri.nutrients->>metric.key, '') ~ '^[0-9]+([.][0-9]+)?$'
          then (ri.nutrients->>metric.key)::numeric
        else null
      end as metric_value
    ) value on true
    group by ri.recipe_id, metric.key
  ), complete_recipe_values as (
    select
      recipe_id,
      jsonb_object_agg(
        nutrient_key,
        to_jsonb(round(
          nutrient_total / coalesce(nullif(recipe_weight, 0), nullif(ingredient_weight, 0)) * 100.0,
          4
        ))
      ) as nutrients
    from recipe_metric_values
    where ingredient_count = known_count
      and ingredient_count = known_weight_count
      and coalesce(nullif(recipe_weight, 0), nullif(ingredient_weight, 0)) > 0
    group by recipe_id
  ), merged as (
    select
      r.id,
      v.nutrients || jsonb_strip_nulls(r.extended_nutrients_per_100g) as nutrients
    from public.nutrition_recipes r
    join complete_recipe_values v on v.recipe_id = r.id
  ), updated as (
    update public.nutrition_recipes r
    set extended_nutrients_per_100g = m.nutrients,
        updated_at = now()
    from merged m
    where r.id = m.id
      and r.extended_nutrients_per_100g is distinct from m.nutrients
    returning r.id
  )
  insert into pg_temp.e95_1_backfill_summary
  select 'nutrition_recipes_complete_ingredient_calculation', count(*) from updated;

  -- 6. Planificador semanal: enriquecer snapshots por ID exacto; no cambiar
  -- cantidades, porciones, macros ni datos de otras cuentas.
  if to_regclass('public.nutrition_weekly_plan_items') is not null then
    with rewritten as (
      select
        p.id,
        coalesce(
          jsonb_agg(
            case
              when jsonb_typeof(x.item) = 'object' and s.available_values <> '{}'::jsonb
                then x.item || jsonb_build_object(
                  'extended_nutrients',
                  s.available_values || jsonb_strip_nulls(
                    case when jsonb_typeof(x.item->'extended_nutrients') = 'object'
                      then x.item->'extended_nutrients' else '{}'::jsonb end
                  )
                )
              else x.item
            end order by x.ordinality
          ),
          '[]'::jsonb
        ) as ingredients_snapshot
      from public.nutrition_weekly_plan_items p
      cross join lateral jsonb_array_elements(
        case when jsonb_typeof(p.ingredients_snapshot) = 'array' then p.ingredients_snapshot else '[]'::jsonb end
      ) with ordinality as x(item, ordinality)
      left join public.food_catalog fc
        on fc.id::text = coalesce(x.item->>'catalog_id', x.item->>'catalogId')
      left join public.user_foods uf
        on uf.id::text = coalesce(x.item->>'user_food_id', x.item->>'userFoodId')
       and uf.user_id = p.user_id
      cross join lateral (
        select
          jsonb_strip_nulls(coalesce(fc.extended_nutrients, '{}'::jsonb))
          || jsonb_strip_nulls(coalesce(uf.extended_nutrients, '{}'::jsonb))
          || case
               when lower(coalesce(x.item->>'nutrition_quality_status', x.item->>'nutritionQualityStatus', '')) in ('source_complete', 'user_verified')
                and coalesce(x.item->>'fiber_per_100g', x.item->>'fiber') ~ '^[0-9]+([.][0-9]+)?$'
                 then jsonb_build_object('fiber_g', (coalesce(x.item->>'fiber_per_100g', x.item->>'fiber'))::numeric)
               else '{}'::jsonb
             end as available_values
      ) s
      group by p.id
    ), updated as (
      update public.nutrition_weekly_plan_items p
      set ingredients_snapshot = rw.ingredients_snapshot,
          updated_at = now()
      from rewritten rw
      where p.id = rw.id
        and p.ingredients_snapshot is distinct from rw.ingredients_snapshot
      returning p.id
    )
    insert into pg_temp.e95_1_backfill_summary
    select 'weekly_plan_ingredient_snapshots', count(*) from updated;
  else
    insert into pg_temp.e95_1_backfill_summary values ('weekly_plan_ingredient_snapshots', 0);
  end if;
end
$backfill$;

select component, rows_updated
from pg_temp.e95_1_backfill_summary
order by component;

commit;
