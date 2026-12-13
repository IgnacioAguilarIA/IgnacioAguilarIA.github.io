-- AgendaFICH E95.2 — Enriquecimiento conservador de alimentos identificados por SQL56.
-- Ejecutar DESPUÉS de SQL53 (E95) y SQL55/SQL56.
--
-- IMPORTANTE SOBRE LA CALIDAD:
--   Los valores de esta migración son perfiles genéricos aproximados por 100 g.
--   No sustituyen etiquetas de marca ni recetas locales. Se etiquetan como
--   manual_unverified y "Referencia genérica aproximada E95.2".
--   Los campos no defendibles por variabilidad (p. ej. sodio de salsa casera)
--   permanecen ausentes y aparecen como "Sin dato".
--
-- ALCANCE:
--   * Actualiza por ID + nombre exactos los alimentos genéricos enumerados en
--     la exportación SQL56 de la cuenta seleccionada.
--   * Actualiza cuatro user_foods SOLO por UUID + user_id de esa exportación.
--   * Propaga los datos a nutrition_meal_items mediante IDs exactos.
--   * No modifica nutrition_consumption_history (instantáneas históricas).
--   * No modifica kcal, proteínas, carbohidratos, grasas ni cantidades.
--   * No sobrescribe nutrientes existentes, excepto la corrección de fibra
--     en tres user_foods cuya ficha tenía 0 pese a coincidir exactamente con
--     las fichas genéricas de avena instantánea, banana y papa.
--   * Añade champiñones cocidos si no existen y agrega alias de búsqueda.
--   * Es idempotente.
--
-- Revisar este archivo antes de ejecutar. Todo valor agregado queda marcado
-- como referencia aproximada no verificada.

begin;

do $precheck$
declare
  missing text[];
  mismatches text[];
  invalid_objects bigint;
begin
  select array_agg(req.table_name || '.' || req.column_name order by req.table_name, req.column_name)
    into missing
  from (values
    ('food_catalog','id'),
    ('food_catalog','name'),
    ('food_catalog','extended_nutrients'),
    ('food_catalog','nutrition_quality_status'),
    ('food_catalog','nutrition_missing_fields'),
    ('food_catalog','data_source_label'),
    ('food_catalog','nutrition_verified_at'),
    ('food_catalog','fiber_per_100g'),
    ('user_foods','id'),
    ('user_foods','user_id'),
    ('user_foods','name'),
    ('user_foods','extended_nutrients'),
    ('user_foods','nutrition_quality_status'),
    ('user_foods','nutrition_missing_fields'),
    ('user_foods','data_source_label'),
    ('user_foods','nutrition_verified_at'),
    ('user_foods','fiber_per_100g'),
    ('nutrition_meal_items','id'),
    ('nutrition_meal_items','user_id'),
    ('nutrition_meal_items','catalog_id'),
    ('nutrition_meal_items','user_food_id'),
    ('nutrition_meal_items','extended_nutrients'),
    ('nutrition_meal_items','nutrition_quality_status'),
    ('nutrition_meal_items','nutrition_missing_fields'),
    ('nutrition_meal_items','data_source_label'),
    ('nutrition_meal_items','nutrition_verified_at'),
    ('nutrition_meal_items','fiber_per_100g')
  ) req(table_name,column_name)
  where to_regclass(format('public.%I', req.table_name)) is null
     or not exists (
       select 1 from information_schema.columns c
       where c.table_schema='public'
         and c.table_name=req.table_name
         and c.column_name=req.column_name
     );

  if coalesce(array_length(missing,1),0)>0 then
    raise exception 'E95.2 se detuvo sin cambios. Faltan requisitos: %', array_to_string(missing, ', ');
  end if;

  select array_agg(v.id::text || ':' || v.expected_name order by v.id)
    into mismatches
  from (values
    (289::bigint,'Aceite de girasol'),
    (4::bigint,'Arroz blanco crudo'),
    (360::bigint,'Atún en aceite escurrido'),
    (593::bigint,'Carne de pollo desmenuzada'),
    (419::bigint,'Carne picada vacuna 20% grasa'),
    (13::bigint,'Carne vacuna magra cruda'),
    (326::bigint,'Dulce de leche'),
    (255::bigint,'Huevo entero cocido'),
    (626::bigint,'Leche 2% grasa'),
    (803::bigint,'Lenteja verde seca'),
    (1::bigint,'Maní'),
    (38::bigint,'Pan blanco'),
    (30::bigint,'Papa'),
    (75::bigint,'Pechuga de pollo cruda'),
    (335::bigint,'Salsa de tomate casera'),
    (40::bigint,'Yogur natural'),
    (2::bigint,'Zanahoria'),
    (271::bigint,'Queso cremoso')
  ) v(id,expected_name)
  where not exists (
    select 1 from public.food_catalog f
    where f.id=v.id and lower(trim(f.name))=lower(trim(v.expected_name))
  );

  if coalesce(array_length(mismatches,1),0)>0 then
    raise exception 'E95.2 se detuvo sin cambios: los IDs/nombres del CSV SQL56 no coinciden: %', array_to_string(mismatches, ', ');
  end if;

  select array_agg(v.id::text || ':' || v.expected_name order by v.id)
    into mismatches
  from (values
    ('7dabaf12-6b66-468a-a79d-d556267b2c66'::uuid,'Avena instantánea'),
    ('c685a9a5-c60e-467a-9d1e-c30be01e2560'::uuid,'Banana'),
    ('f78daf7a-3280-468a-9e85-e2a86529847c'::uuid,'Banana'),
    ('58972b5a-6c29-421d-8b68-e38b50519c59'::uuid,'Papa')
  ) v(id,expected_name)
  where not exists (
    select 1 from public.user_foods uf
    where uf.id=v.id
      and uf.user_id='ee4e06a2-a607-410c-aedc-820d75d364b7'::uuid
      and lower(trim(uf.name))=lower(trim(v.expected_name))
  );

  if coalesce(array_length(mismatches,1),0)>0 then
    raise exception 'E95.2 se detuvo sin cambios: los UUID/nombres de user_foods no coinciden con la cuenta exportada: %', array_to_string(mismatches, ', ');
  end if;

  select count(*) into invalid_objects
  from (
    select extended_nutrients as n from public.food_catalog
    union all
    select extended_nutrients from public.user_foods
    union all
    select extended_nutrients from public.nutrition_meal_items
  ) q
  where q.n is not null and jsonb_typeof(q.n)<>'object';

  if invalid_objects>0 then
    raise exception 'E95.2 se detuvo sin cambios: hay % objetos extended_nutrients que no son JSON object.', invalid_objects;
  end if;
end
$precheck$;

create temporary table e95_2_catalog_updates (
  id bigint primary key,
  expected_name text not null,
  nutrients jsonb not null
) on commit drop;

insert into pg_temp.e95_2_catalog_updates(id,expected_name,nutrients) values
(289,'Aceite de girasol','{"sugars_g":0,"saturated_fat_g":10.3,"sodium_mg":0,"calcium_mg":0,"iron_mg":0,"potassium_mg":0}'::jsonb),
(4,'Arroz blanco crudo','{"sugars_g":0.12,"saturated_fat_g":0.18,"sodium_mg":5,"calcium_mg":28,"iron_mg":0.8,"potassium_mg":115}'::jsonb),
(360,'Atún en aceite escurrido','{"sugars_g":0,"saturated_fat_g":1.3,"calcium_mg":13,"iron_mg":1.3,"potassium_mg":207}'::jsonb),
(593,'Carne de pollo desmenuzada','{"sugars_g":0,"saturated_fat_g":1.0,"calcium_mg":15,"iron_mg":0.9,"potassium_mg":256}'::jsonb),
(419,'Carne picada vacuna 20% grasa','{"sugars_g":0,"saturated_fat_g":7.7,"sodium_mg":66,"calcium_mg":18,"iron_mg":1.9,"potassium_mg":270}'::jsonb),
(13,'Carne vacuna magra cruda','{"sugars_g":0,"saturated_fat_g":2.0,"sodium_mg":55,"calcium_mg":12,"iron_mg":2.4,"potassium_mg":330}'::jsonb),
(326,'Dulce de leche','{"sugars_g":55.6,"saturated_fat_g":4.5,"calcium_mg":190,"iron_mg":0.1,"potassium_mg":280}'::jsonb),
(255,'Huevo entero cocido','{"sugars_g":1.1,"saturated_fat_g":3.3,"sodium_mg":124,"calcium_mg":50,"iron_mg":1.2,"potassium_mg":126}'::jsonb),
(626,'Leche 2% grasa','{"sugars_g":5.1,"saturated_fat_g":1.2,"sodium_mg":47,"calcium_mg":120,"iron_mg":0.03,"potassium_mg":150}'::jsonb),
(803,'Lenteja verde seca','{"sugars_g":2.0,"saturated_fat_g":0.15,"sodium_mg":6,"calcium_mg":35,"iron_mg":6.5,"potassium_mg":677}'::jsonb),
(1,'Maní','{"sugars_g":4.7,"saturated_fat_g":6.8,"sodium_mg":18,"calcium_mg":92,"iron_mg":4.6,"potassium_mg":705}'::jsonb),
(38,'Pan blanco','{"sugars_g":5.0,"saturated_fat_g":0.7,"sodium_mg":490,"calcium_mg":144,"iron_mg":3.6,"potassium_mg":126}'::jsonb),
(30,'Papa','{"sugars_g":0.82,"saturated_fat_g":0.03,"sodium_mg":6,"calcium_mg":12,"iron_mg":0.81,"potassium_mg":425}'::jsonb),
(75,'Pechuga de pollo cruda','{"sugars_g":0,"saturated_fat_g":0.6,"sodium_mg":45,"calcium_mg":5,"iron_mg":0.37,"potassium_mg":334}'::jsonb),
(335,'Salsa de tomate casera','{"sugars_g":4.5,"saturated_fat_g":0.2,"calcium_mg":15,"iron_mg":0.5,"potassium_mg":331}'::jsonb),
(40,'Yogur natural','{"sugars_g":4.7,"saturated_fat_g":2.1,"sodium_mg":46,"calcium_mg":121,"iron_mg":0.05,"potassium_mg":155}'::jsonb),
(2,'Zanahoria','{"sugars_g":4.7,"saturated_fat_g":0.03,"sodium_mg":69,"calcium_mg":33,"iron_mg":0.3,"potassium_mg":320}'::jsonb);

create temporary table e95_2_summary (
  component text primary key,
  rows_affected bigint not null
) on commit drop;

-- 1. Catálogo genérico. Los valores existentes prevalecen; solo se agregan claves ausentes.
with merged as (
  select
    f.id,
    v.nutrients || jsonb_strip_nulls(coalesce(f.extended_nutrients,'{}'::jsonb)) as nutrients
  from public.food_catalog f
  join pg_temp.e95_2_catalog_updates v on v.id=f.id
  where lower(trim(f.name))=lower(trim(v.expected_name))
), updated as (
  update public.food_catalog f
  set extended_nutrients=m.nutrients,
      data_source_label='Referencia genérica aproximada E95.2; no verificada contra etiqueta de marca',
      nutrition_quality_status='manual_unverified',
      nutrition_verified_at=null,
      nutrition_missing_fields=array(
        select k
        from unnest(array['fiber_g','sugars_g','saturated_fat_g','sodium_mg','calcium_mg','iron_mg','potassium_mg']::text[]) k
        where not (m.nutrients ? k) or m.nutrients->k='null'::jsonb
      )
  from merged m
  where f.id=m.id
  returning f.id
)
insert into pg_temp.e95_2_summary
select 'catalog_generic_foods_enriched',count(*) from updated;

-- 2. Avena cocida histórica: se enriquece la ficha genérica del catálogo si coincide
-- exactamente con el perfil/macro de la instantánea; la instantánea histórica no cambia.
with changed as (
  update public.food_catalog f
  set extended_nutrients =
        '{"sugars_g":0.3,"saturated_fat_g":0.2,"sodium_mg":4,"calcium_mg":9,"iron_mg":0.9,"potassium_mg":70}'::jsonb
        || jsonb_strip_nulls(coalesce(f.extended_nutrients,'{}'::jsonb)),
      data_source_label='Referencia genérica aproximada E95.2; avena cocida con agua',
      nutrition_quality_status='manual_unverified',
      nutrition_verified_at=null,
      nutrition_missing_fields=array(
        select k from unnest(array['fiber_g','sugars_g','saturated_fat_g','sodium_mg','calcium_mg','iron_mg','potassium_mg']::text[]) k
        where not (
          ('{"sugars_g":0.3,"saturated_fat_g":0.2,"sodium_mg":4,"calcium_mg":9,"iron_mg":0.9,"potassium_mg":70}'::jsonb
            || jsonb_strip_nulls(coalesce(f.extended_nutrients,'{}'::jsonb))) ? k
        )
      )
  where lower(trim(f.name))='avena cocida con agua'
    and f.calories_per_100g=71
    and f.protein_per_100g=2.5
    and f.carbs_per_100g=12
    and f.fat_per_100g=1.5
    and f.fiber_per_100g=1.7
  returning f.id
)
insert into pg_temp.e95_2_summary
select 'catalog_oatmeal_exact_snapshot_match',count(*) from changed;

-- 3. Alimentos personales exactos de la cuenta exportada.
create temporary table e95_2_user_updates (
  id uuid primary key,
  user_id uuid not null,
  expected_name text not null,
  fiber_per_100g numeric not null,
  nutrients jsonb not null
) on commit drop;

insert into pg_temp.e95_2_user_updates values
('7dabaf12-6b66-468a-a79d-d556267b2c66','ee4e06a2-a607-410c-aedc-820d75d364b7','Avena instantánea',9.7,
 '{"fiber_g":9.7,"sugars_g":1.0,"saturated_fat_g":1.2,"sodium_mg":6,"calcium_mg":52,"iron_mg":4.2,"potassium_mg":362}'::jsonb),
('c685a9a5-c60e-467a-9d1e-c30be01e2560','ee4e06a2-a607-410c-aedc-820d75d364b7','Banana',2.6,
 '{"fiber_g":2.6,"sugars_g":12.2,"saturated_fat_g":0.11,"sodium_mg":1,"calcium_mg":5,"iron_mg":0.26,"potassium_mg":358}'::jsonb),
('f78daf7a-3280-468a-9e85-e2a86529847c','ee4e06a2-a607-410c-aedc-820d75d364b7','Banana',2.6,
 '{"fiber_g":2.6,"sugars_g":12.2,"saturated_fat_g":0.11,"sodium_mg":1,"calcium_mg":5,"iron_mg":0.26,"potassium_mg":358}'::jsonb),
('58972b5a-6c29-421d-8b68-e38b50519c59','ee4e06a2-a607-410c-aedc-820d75d364b7','Papa',2.2,
 '{"fiber_g":2.2,"sugars_g":0.82,"saturated_fat_g":0.03,"sodium_mg":6,"calcium_mg":12,"iron_mg":0.81,"potassium_mg":425}'::jsonb);

with updated as (
  update public.user_foods uf
  set fiber_per_100g=v.fiber_per_100g,
      extended_nutrients=(v.nutrients || jsonb_strip_nulls(coalesce(uf.extended_nutrients,'{}'::jsonb))) || jsonb_build_object('fiber_g',v.fiber_per_100g),
      data_source_label='Referencia genérica aproximada E95.2; revisar etiqueta si es producto de marca',
      nutrition_quality_status='manual_unverified',
      nutrition_verified_at=null,
      nutrition_missing_fields=array(
        select k from unnest(array['fiber_g','sugars_g','saturated_fat_g','sodium_mg','calcium_mg','iron_mg','potassium_mg']::text[]) k
        where not (v.nutrients ? k) or v.nutrients->k='null'::jsonb
      )
  from pg_temp.e95_2_user_updates v
  where uf.id=v.id and uf.user_id=v.user_id
    and lower(trim(uf.name))=lower(trim(v.expected_name))
  returning uf.id
)
insert into pg_temp.e95_2_summary
select 'user_foods_exact_account_rows_enriched',count(*) from updated;

-- 4. Propagar al detalle de comidas que usa exactamente un food_catalog_id.
with merged as (
  select
    mi.id,
    case
      when coalesce(mi.fiber_per_100g,0)=0 and coalesce(fc.fiber_per_100g,0)>0
        then (jsonb_strip_nulls(coalesce(fc.extended_nutrients,'{}'::jsonb))
              || jsonb_strip_nulls(coalesce(mi.extended_nutrients,'{}'::jsonb))
              || jsonb_build_object('fiber_g',fc.fiber_per_100g))
      else jsonb_strip_nulls(coalesce(fc.extended_nutrients,'{}'::jsonb))
              || jsonb_strip_nulls(coalesce(mi.extended_nutrients,'{}'::jsonb))
    end as nutrients,
    case when coalesce(mi.fiber_per_100g,0)=0 and coalesce(fc.fiber_per_100g,0)>0
      then fc.fiber_per_100g else coalesce(mi.fiber_per_100g,fc.fiber_per_100g) end as fiber_per_100g,
    fc.data_source_label
  from public.nutrition_meal_items mi
  join public.food_catalog fc on fc.id=mi.catalog_id
  join pg_temp.e95_2_catalog_updates v on v.id=fc.id
  where mi.user_food_id is null
), updated as (
  update public.nutrition_meal_items mi
  set extended_nutrients=m.nutrients,
      fiber_per_100g=m.fiber_per_100g,
      data_source_label=m.data_source_label,
      nutrition_quality_status='manual_unverified',
      nutrition_verified_at=null,
      nutrition_missing_fields=array(
        select k from unnest(array['fiber_g','sugars_g','saturated_fat_g','sodium_mg','calcium_mg','iron_mg','potassium_mg']::text[]) k
        where not (m.nutrients ? k) or m.nutrients->k='null'::jsonb
      )
  from merged m
  where mi.id=m.id
  returning mi.id
)
insert into pg_temp.e95_2_summary
select 'meal_items_from_exact_catalog_ids',count(*) from updated;

-- 5. Propagar a comidas que usan exactamente esos user_food_id y el mismo user_id.
with merged as (
  select
    mi.id,
    uf.fiber_per_100g,
    case
      when coalesce(mi.fiber_per_100g,0)=0 and uf.fiber_per_100g>0
        then (jsonb_strip_nulls(coalesce(uf.extended_nutrients,'{}'::jsonb))
              || jsonb_strip_nulls(coalesce(mi.extended_nutrients,'{}'::jsonb))
              || jsonb_build_object('fiber_g',uf.fiber_per_100g))
      else jsonb_strip_nulls(coalesce(uf.extended_nutrients,'{}'::jsonb))
              || jsonb_strip_nulls(coalesce(mi.extended_nutrients,'{}'::jsonb))
    end as nutrients,
    uf.data_source_label,
    case when coalesce(mi.fiber_per_100g,0)=0 and uf.fiber_per_100g>0
      then uf.fiber_per_100g else coalesce(mi.fiber_per_100g,uf.fiber_per_100g) end as corrected_fiber
  from public.nutrition_meal_items mi
  join pg_temp.e95_2_user_updates v on v.id=mi.user_food_id and v.user_id=mi.user_id
  join public.user_foods uf on uf.id=mi.user_food_id and uf.user_id=mi.user_id
), updated as (
  update public.nutrition_meal_items mi
  set extended_nutrients=m.nutrients,
      fiber_per_100g=m.corrected_fiber,
      data_source_label=m.data_source_label,
      nutrition_quality_status='manual_unverified',
      nutrition_verified_at=null,
      nutrition_missing_fields=array(
        select k from unnest(array['fiber_g','sugars_g','saturated_fat_g','sodium_mg','calcium_mg','iron_mg','potassium_mg']::text[]) k
        where not (m.nutrients ? k) or m.nutrients->k='null'::jsonb
      )
  from merged m
  where mi.id=m.id
  returning mi.id
)
insert into pg_temp.e95_2_summary
select 'meal_items_from_exact_user_food_ids_same_account',count(*) from updated;

-- 6. Alias comunes para encontrar alimentos ya existentes sin duplicarlos.
with changed as (
  update public.food_catalog f
  set aliases = (
    select array_agg(distinct a order by a)
    from unnest(coalesce(f.aliases,'{}'::text[]) || array['linaza']::text[]) a
  )
  where lower(trim(f.name))='semillas de lino'
    and not exists (
      select 1 from unnest(coalesce(f.aliases,'{}'::text[])) a
      where lower(trim(a))='linaza'
    )
  returning f.id
)
insert into pg_temp.e95_2_summary
select 'alias_linaza_added',count(*) from changed;

with changed as (
  update public.food_catalog f
  set aliases = (
    select array_agg(distinct a order by a)
    from unnest(coalesce(f.aliases,'{}'::text[]) || array['fideos integrales cocidos','fideos integrales']::text[]) a
  )
  where lower(trim(f.name))='pasta integral cocida'
    and not exists (
      select 1 from unnest(coalesce(f.aliases,'{}'::text[])) a
      where lower(trim(a))='fideos integrales cocidos'
    )
  returning f.id
)
insert into pg_temp.e95_2_summary
select 'alias_fideos_integrales_added',count(*) from changed;

-- 7. Incorporar una preparación común que no estaba diferenciada: champiñones cocidos.
-- Valores genéricos aproximados, por 100 g; quedan marcados manual_unverified.
with inserted as (
  insert into public.food_catalog
    (name,brand,category,aliases,calories_per_100g,protein_per_100g,carbs_per_100g,
     fat_per_100g,fiber_per_100g,source,locale,is_generic,active,extended_nutrients,
     data_source_label,nutrition_quality_status,nutrition_missing_fields)
  select
    'Champiñones cocidos','', 'Verduras',
    array['hongos cocidos','setas cocidas','mushrooms cooked'],
    28,2.2,5.3,0.5,2.2,
    'curated-reference-e95.2','es-AR',true,true,
    '{"fiber_g":2.2,"sugars_g":2.5,"saturated_fat_g":0.1,"sodium_mg":5,"calcium_mg":3,"iron_mg":0.5,"potassium_mg":356}'::jsonb,
    'Referencia genérica aproximada E95.2; no verificada contra etiqueta',
    'manual_unverified','{}'::text[]
  where not exists (
    select 1 from public.food_catalog f
    where lower(trim(f.name))='champiñones cocidos'
       or exists (
         select 1 from unnest(coalesce(f.aliases,'{}'::text[])) a
         where lower(trim(a))='champiñones cocidos'
       )
  )
  returning id
)
insert into pg_temp.e95_2_summary
select 'new_common_cooked_mushroom_food',count(*) from inserted;

-- Si el alimento ya existía, no se duplica ni se le sustituyen sus valores.
insert into pg_temp.e95_2_summary
select 'existing_cheese_cremoso_left_unmodified', count(*)
from public.food_catalog
where id=271 and name='Queso cremoso';

select component, rows_affected
from pg_temp.e95_2_summary
order by component;

commit;
