-- AgendaFICH E95 — campos nutricionales ampliados y preferencia opcional por cuenta.
-- Ejecutar en Supabase SQL Editor después de SQL01, SQL06 y SQL07.
-- Es una migración aditiva: no modifica datos existentes ni tablas de Entrenamiento.
-- La opción show_extended_nutrition queda apagada por defecto para cada cuenta.

begin;

do $precheck$
declare
  missing text[];
begin
  select array_agg(required.table_name order by required.table_name)
    into missing
  from (values
    ('nutrition_preferences'),
    ('food_catalog'),
    ('user_foods'),
    ('nutrition_meal_items'),
    ('nutrition_recipes')
  ) as required(table_name)
  where to_regclass(format('public.%I', required.table_name)) is null;

  if coalesce(array_length(missing, 1), 0) > 0 then
    raise exception 'E95 requiere las tablas previas: %. Ejecutá primero las migraciones 01, 06 y 07 de Alimentación.', array_to_string(missing, ', ');
  end if;
end
$precheck$;

-- Preferencia aislada por user_id. El valor predeterminado mantiene oculta la herramienta.
alter table public.nutrition_preferences
  add column if not exists show_extended_nutrition boolean not null default false;
update public.nutrition_preferences
  set show_extended_nutrition = false
  where show_extended_nutrition is null;
alter table public.nutrition_preferences
  alter column show_extended_nutrition set default false,
  alter column show_extended_nutrition set not null;

-- Datos normalizados por 100 g. JSONB evita convertir nutrientes desconocidos en cero.
-- Cada objeto admite: fiber_g, sugars_g, saturated_fat_g, sodium_mg,
-- calcium_mg, iron_mg y potassium_mg. Las claves ausentes o null significan "sin dato".
alter table public.food_catalog
  add column if not exists extended_nutrients jsonb not null default '{}'::jsonb;
update public.food_catalog set extended_nutrients = '{}'::jsonb where extended_nutrients is null;
alter table public.food_catalog
  alter column extended_nutrients set default '{}'::jsonb,
  alter column extended_nutrients set not null;

alter table public.user_foods
  add column if not exists extended_nutrients jsonb not null default '{}'::jsonb;
update public.user_foods set extended_nutrients = '{}'::jsonb where extended_nutrients is null;
alter table public.user_foods
  alter column extended_nutrients set default '{}'::jsonb,
  alter column extended_nutrients set not null;

alter table public.nutrition_meal_items
  add column if not exists extended_nutrients jsonb not null default '{}'::jsonb;
update public.nutrition_meal_items set extended_nutrients = '{}'::jsonb where extended_nutrients is null;
alter table public.nutrition_meal_items
  alter column extended_nutrients set default '{}'::jsonb,
  alter column extended_nutrients set not null;

alter table public.nutrition_recipes
  add column if not exists extended_nutrients_per_100g jsonb not null default '{}'::jsonb;
update public.nutrition_recipes set extended_nutrients_per_100g = '{}'::jsonb where extended_nutrients_per_100g is null;
alter table public.nutrition_recipes
  alter column extended_nutrients_per_100g set default '{}'::jsonb,
  alter column extended_nutrients_per_100g set not null;

comment on column public.nutrition_preferences.show_extended_nutrition is
  'E95: preferencia individual; false oculta el panel de nutrientes adicionales.';
comment on column public.food_catalog.extended_nutrients is
  'E95: nutrientes adicionales por 100 g; los null/ausentes son datos no informados, no cero.';
comment on column public.user_foods.extended_nutrients is
  'E95: nutrientes adicionales por 100 g; los null/ausentes son datos no informados, no cero.';
comment on column public.nutrition_meal_items.extended_nutrients is
  'E95: instantánea de nutrientes adicionales por 100 g para preservar la planificación.';
comment on column public.nutrition_recipes.extended_nutrients_per_100g is
  'E95: nutrientes adicionales calculados por 100 g de receta.';

-- RLS y permisos preexistentes permanecen sin cambios; show_extended_nutrition
-- usa la misma fila y política por usuario de nutrition_preferences.
commit;
