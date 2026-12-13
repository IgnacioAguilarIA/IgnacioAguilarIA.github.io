-- AgendaFICH E95 — postcheck de solo lectura. No modifica la base.
with expected(table_name, column_name) as (
  values
    ('nutrition_preferences','show_extended_nutrition'),
    ('food_catalog','extended_nutrients'),
    ('user_foods','extended_nutrients'),
    ('nutrition_meal_items','extended_nutrients'),
    ('nutrition_recipes','extended_nutrients_per_100g')
), columns_check as (
  select e.table_name, e.column_name,
         exists (
           select 1 from information_schema.columns c
           where c.table_schema='public' and c.table_name=e.table_name and c.column_name=e.column_name
         ) as exists_column,
         (select c.is_nullable='NO' from information_schema.columns c
           where c.table_schema='public' and c.table_name=e.table_name and c.column_name=e.column_name) as not_null
  from expected e
), rls_check as (
  select t.table_name, coalesce(c.relrowsecurity,false) as rls_enabled
  from (values
    ('nutrition_preferences'),
    ('food_catalog'),
    ('user_foods'),
    ('nutrition_meal_items'),
    ('nutrition_recipes')
  ) t(table_name)
  left join pg_namespace n on n.nspname='public'
  left join pg_class c on c.relnamespace=n.oid and c.relname=t.table_name and c.relkind in ('r','p')
)
select 'COLUMN' as check_type, table_name||'.'||column_name as component,
       case when exists_column and not_null then 'PASS' else 'FAIL' end as result,
       case when exists_column and not_null then 'Columna presente y NOT NULL' else 'Falta columna o permite NULL' end as detail
from columns_check
union all
select 'RLS', table_name,
       case when rls_enabled then 'PASS' else 'FAIL' end,
       case when rls_enabled then 'RLS habilitado' else 'RLS no habilitado o tabla inexistente' end
from rls_check
union all
select 'DEFAULT', 'nutrition_preferences.show_extended_nutrition',
       case when column_default like '%false%' then 'PASS' else 'FAIL' end,
       coalesce(column_default,'Sin valor predeterminado')
from information_schema.columns
where table_schema='public' and table_name='nutrition_preferences' and column_name='show_extended_nutrition'
order by check_type, component;
