-- AgendaFICH E95.2 — postcheck de enriquecimiento de alimentos.
-- SOLO LECTURA. Ejecutar después de SQL57.
-- Permite confirmar los alimentos completados y revisar los que permanecen sin datos fiables.

with catalog_targets as (
  select *
  from public.food_catalog
  where id in (289,4,360,593,419,13,326,255,626,803,1,38,30,75,335,40,2,271)
), user_targets as (
  select *
  from public.user_foods
  where id in (
    '7dabaf12-6b66-468a-a79d-d556267b2c66'::uuid,
    'c685a9a5-c60e-467a-9d1e-c30be01e2560'::uuid,
    'f78daf7a-3280-468a-9e85-e2a86529847c'::uuid,
    '58972b5a-6c29-421d-8b68-e38b50519c59'::uuid
  )
    and user_id='ee4e06a2-a607-410c-aedc-820d75d364b7'::uuid
), summary as (
  select
    'food_catalog_target_rows_found'::text as check_name,
    count(*)::bigint as actual,
    18::bigint as expected
  from catalog_targets
  union all
  select
    'food_catalog_rows_with_estimated_values',
    count(*)::bigint,
    17::bigint
  from catalog_targets
  where nutrition_quality_status='manual_unverified'
    and data_source_label like 'Referencia genérica aproximada E95.2%'
  union all
  select
    'queso_cremoso_left_pending',
    count(*)::bigint,
    1::bigint
  from catalog_targets
  where id=271 and name='Queso cremoso'
    and not (
      coalesce(extended_nutrients,'{}'::jsonb) ?| array[
        'sugars_g','saturated_fat_g','sodium_mg','calcium_mg','iron_mg','potassium_mg'
      ]
    )
  union all
  select
    'user_food_rows_for_exported_account',
    count(*)::bigint,
    4::bigint
  from user_targets
  union all
  select
    'champiñones_cocidos_available',
    count(*)::bigint,
    1::bigint
  from public.food_catalog
  where lower(trim(name))='champiñones cocidos'
  union all
  select
    'history_snapshots_preserved',
    count(*)::bigint,
    4::bigint
  from public.nutrition_consumption_history
  where user_id='ee4e06a2-a607-410c-aedc-820d75d364b7'::uuid
    and id in (
      '6dc6ae99-3a46-4547-a6fc-0542f185cb7b'::uuid,
      '7e138514-8b6e-44d7-8632-b9d65631eb33'::uuid,
      'e88c0fb9-f361-4715-9b48-9e374b7dbc05'::uuid,
      'ccdd3bd1-50bd-4620-9fd2-afce5e360f66'::uuid
    )
)
select check_name, actual, expected,
       case when actual=expected then 'PASS' else 'REVIEW' end as status
from summary
order by check_name;

-- Detalle del catálogo: extended_nutrients está expresado por 100 g.
select
  id,
  name,
  extended_nutrients,
  nutrition_missing_fields,
  nutrition_quality_status,
  data_source_label
from public.food_catalog
where id in (289,4,360,593,419,13,326,255,626,803,1,38,30,75,271,335,40,2)
order by id;

-- Alimentos personales: la consulta está acotada al mismo usuario de la exportación SQL56.
select
  id,
  name,
  fiber_per_100g,
  extended_nutrients,
  nutrition_missing_fields,
  nutrition_quality_status,
  data_source_label
from public.user_foods
where id in (
  '7dabaf12-6b66-468a-a79d-d556267b2c66'::uuid,
  'c685a9a5-c60e-467a-9d1e-c30be01e2560'::uuid,
  'f78daf7a-3280-468a-9e85-e2a86529847c'::uuid,
  '58972b5a-6c29-421d-8b68-e38b50519c59'::uuid
)
  and user_id='ee4e06a2-a607-410c-aedc-820d75d364b7'::uuid
order by name,id;

-- Productos de marca que SQL56 identificó y que se dejan pendientes sin etiqueta verificable.
select
  id,
  name,
  brand,
  external_id,
  extended_nutrients,
  nutrition_missing_fields,
  nutrition_quality_status,
  data_source_label
from public.nutrition_meal_items
where user_id='ee4e06a2-a607-410c-aedc-820d75d364b7'::uuid
  and external_id='7790070336118'
order by id;
