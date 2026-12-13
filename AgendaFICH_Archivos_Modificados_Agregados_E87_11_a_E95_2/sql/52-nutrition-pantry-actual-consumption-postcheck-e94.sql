-- Agenda FICH E94 — Postcheck de solo lectura para la sincronización de consumo real y despensa.
-- Ejecutar después de sql/51-nutrition-pantry-actual-consumption-e94.sql.

select
  to_regclass('public.nutrition_pantry_actual_consumption_links') is not null as table_exists,
  to_regprocedure('public.nutrition_pantry_sync_actual_consumption(uuid,boolean)') is not null as sync_rpc_exists,
  to_regprocedure('public.nutrition_pantry_remove_actual_consumption(uuid)') is not null as remove_rpc_exists;

select
  c.relname as table_name,
  has_table_privilege('authenticated', c.oid, 'SELECT') as authenticated_can_select,
  has_table_privilege('authenticated', c.oid, 'INSERT') as authenticated_can_insert,
  has_table_privilege('authenticated', c.oid, 'UPDATE') as authenticated_can_update,
  has_table_privilege('authenticated', c.oid, 'DELETE') as authenticated_can_delete,
  c.relrowsecurity as rls_enabled
from pg_class c
join pg_namespace n on n.oid=c.relnamespace
where n.nspname='public'
  and c.relname='nutrition_pantry_actual_consumption_links';

select
  p.proname as function_name,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_can_execute,
  p.prosecdef as security_definer
from pg_proc p
join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public'
  and p.proname in ('nutrition_pantry_sync_actual_consumption','nutrition_pantry_remove_actual_consumption')
order by p.proname;

-- Esta consulta se ejecuta desde SQL Editor con un rol administrativo; auth.uid()
-- normalmente es NULL allí. Devuelve solo agregados, sin datos identificables por usuario.
select
  status,
  count(*) as linked_records,
  sum(requested_g) as requested_grams,
  sum(deducted_g) as deducted_grams,
  sum(remaining_g) as remaining_grams
from public.nutrition_pantry_actual_consumption_links
group by status
order by status;
