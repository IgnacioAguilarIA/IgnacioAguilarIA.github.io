-- AgendaFICH E95.2 — auditoría final posterior a SQL57 y SQL58.
-- SOLO LECTURA: no modifica ninguna tabla ni dato.
-- Ejecutar en Supabase SQL Editor. La salida final es una tabla PASS/REVIEW.

with checks as (
  select
    'catalogo_generico_enriquecido'::text as check_name,
    (select count(*)::bigint from public.food_catalog
      where id in (289,4,360,593,419,13,326,255,626,803,1,38,30,75,335,40,2)
        and nutrition_quality_status='manual_unverified'
        and data_source_label like 'Referencia genérica aproximada E95.2%') as actual,
    17::bigint as expected,
    'Las 17 fichas genéricas deben conservar la etiqueta de referencia aproximada.'::text as detail
  union all
  select
    'queso_cremoso_sigue_pendiente',
    (select count(*)::bigint from public.food_catalog
      where id=271 and lower(trim(name))='queso cremoso'
        and not (coalesce(extended_nutrients,'{}'::jsonb) ?| array[
          'sugars_g','saturated_fat_g','sodium_mg','calcium_mg','iron_mg','potassium_mg'
        ])),
    1::bigint,
    'Debe seguir sin valores ampliados inventados.'
  union all
  select
    'alimentos_personales_cuenta_exportada',
    (select count(*)::bigint from public.user_foods
      where user_id='ee4e06a2-a607-410c-aedc-820d75d364b7'::uuid
        and id in (
          '7dabaf12-6b66-468a-a79d-d556267b2c66'::uuid,
          'c685a9a5-c60e-467a-9d1e-c30be01e2560'::uuid,
          'f78daf7a-3280-468a-9e85-e2a86529847c'::uuid,
          '58972b5a-6c29-421d-8b68-e38b50519c59'::uuid
        )
        and nutrition_quality_status='manual_unverified'
        and data_source_label like 'Referencia genérica aproximada E95.2%'),
    4::bigint,
    'Las cuatro fichas deben permanecer acotadas a la cuenta exportada.'
  union all
  select
    'champiñones_cocidos_disponibles',
    (select case when exists (
       select 1 from public.food_catalog f
       where lower(trim(f.name))='champiñones cocidos'
          or exists (select 1 from unnest(coalesce(f.aliases,'{}'::text[])) a
                     where lower(trim(a))='champiñones cocidos')
     ) then 1 else 0 end::bigint),
    1::bigint,
    'SQL57 informó 0 inserciones; esto es correcto si el alimento o su alias ya existían.'
  union all
  select
    'alias_linaza_disponible',
    (select case when exists (
       select 1 from public.food_catalog f
       where lower(trim(f.name))='semillas de lino'
         and exists (select 1 from unnest(coalesce(f.aliases,'{}'::text[])) a
                     where lower(trim(a))='linaza')
     ) then 1 else 0 end::bigint),
    1::bigint,
    'SQL57 informó 0 actualizaciones; si este control da REVIEW, el alias no quedó incorporado.'
  union all
  select
    'alias_fideos_integrales_disponible',
    (select case when exists (
       select 1 from public.food_catalog f
       where lower(trim(f.name))='pasta integral cocida'
         and exists (select 1 from unnest(coalesce(f.aliases,'{}'::text[])) a
                     where lower(trim(a)) in ('fideos integrales cocidos','fideos integrales'))
     ) then 1 else 0 end::bigint),
    1::bigint,
    'SQL57 informó 0 actualizaciones; si este control da REVIEW, el alias no quedó incorporado.'
  union all
  select
    'historial_historico_preservado',
    (select count(*)::bigint from public.nutrition_consumption_history
      where user_id='ee4e06a2-a607-410c-aedc-820d75d364b7'::uuid
        and id in (
          '6dc6ae99-3a46-4547-a6fc-0542f185cb7b'::uuid,
          '7e138514-8b6e-44d7-8632-b9d65631eb33'::uuid,
          'e88c0fb9-f361-4715-9b48-9e374b7dbc05'::uuid,
          'ccdd3bd1-50bd-4620-9fd2-afce5e360f66'::uuid
        )),
    4::bigint,
    'Los cuatro registros históricos deben seguir presentes.'
  union all
  select
    'instantaneas_lucchetti_pendientes_de_nutrientes_ampliados',
    (select count(*)::bigint from public.nutrition_meal_items mi
      where mi.user_id='ee4e06a2-a607-410c-aedc-820d75d364b7'::uuid
        and mi.external_id='7790070336118'
        and not (coalesce(mi.extended_nutrients,'{}'::jsonb) ?& array[
          'sugars_g','saturated_fat_g','sodium_mg','calcium_mg','iron_mg','potassium_mg'
        ])),
    3::bigint,
    'Se espera que las tres apariciones sigan pendientes hasta disponer de una etiqueta fiable.'
)
select check_name, actual, expected,
       case when actual=expected then 'PASS' else 'REVIEW' end as status,
       detail
from checks
order by check_name;
