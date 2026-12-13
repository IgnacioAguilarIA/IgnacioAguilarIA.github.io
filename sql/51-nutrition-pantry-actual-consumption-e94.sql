-- Agenda FICH E94 — Sincronización transaccional de consumos reales con la despensa.
-- Requiere sql/07-nutrition-advanced.sql y sql/23-nutrition-pantry.sql ejecutados.
-- No modifica planificación, recetas ni tablas de Entrenamiento.
-- IMPORTANTE: no se realiza backfill de consumos históricos; solo sincroniza registros
-- creados o modificados después de instalar esta migración.

begin;

do $$
begin
  if to_regclass('public.nutrition_consumption_history') is null then
    raise exception 'Falta public.nutrition_consumption_history. Ejecutá primero sql/07-nutrition-advanced.sql.';
  end if;
  if to_regclass('public.nutrition_pantry_items') is null
     or to_regclass('public.nutrition_pantry_movements') is null then
    raise exception 'Falta la estructura de despensa. Ejecutá primero sql/23-nutrition-pantry.sql.';
  end if;
  if to_regprocedure('public.nutrition_pantry_normalize_text(text)') is null
     or to_regprocedure('public.nutrition_pantry_normalize_unit(text)') is null
     or to_regprocedure('public.nutrition_pantry_unit_dimension(text)') is null
     or to_regprocedure('public.nutrition_pantry_unit_factor(text)') is null then
    raise exception 'Faltan funciones de normalización de despensa. Revisá sql/23-nutrition-pantry.sql.';
  end if;
end $$;

create table if not exists public.nutrition_pantry_actual_consumption_links (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  history_id uuid not null references public.nutrition_consumption_history(id) on delete cascade,
  source_signature text not null default '',
  food_name text not null default '',
  brand text not null default '',
  preparation_state text not null default 'unspecified'
    check (preparation_state in ('raw','cooked','prepared','unspecified')),
  requested_g numeric(14,3) not null default 0 check (requested_g >= 0),
  deducted_g numeric(14,3) not null default 0 check (deducted_g >= 0),
  remaining_g numeric(14,3) not null default 0 check (remaining_g >= 0),
  status text not null default 'unmatched'
    check (status in ('complete','partial','unmatched','not_applicable')),
  allocations jsonb not null default '[]'::jsonb check (jsonb_typeof(allocations) = 'array'),
  result jsonb not null default '{}'::jsonb check (jsonb_typeof(result) = 'object'),
  synced_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint nutrition_pantry_actual_consumption_user_history_unique unique(user_id, history_id)
);

create index if not exists nutrition_pantry_actual_consumption_user_status_idx
  on public.nutrition_pantry_actual_consumption_links(user_id, status, updated_at desc);

alter table public.nutrition_pantry_actual_consumption_links enable row level security;
revoke all privileges on table public.nutrition_pantry_actual_consumption_links from public, anon, authenticated;
grant select on table public.nutrition_pantry_actual_consumption_links to authenticated;
grant all privileges on table public.nutrition_pantry_actual_consumption_links to service_role;
drop policy if exists nutrition_pantry_actual_consumption_account_scope
  on public.nutrition_pantry_actual_consumption_links;
create policy nutrition_pantry_actual_consumption_account_scope
  on public.nutrition_pantry_actual_consumption_links
  for select to authenticated using (auth.uid() = user_id);

-- Registra o consumo real con coincidencia conservadora (nombre, marca y preparación
-- exactos tras normalización; solo masa g/kg). FEFO: primero los lotes más próximos
-- a vencer. Nunca descuenta más stock del disponible ni crea existencias negativas.
create or replace function public.nutrition_pantry_sync_actual_consumption(
  p_history_id uuid,
  p_force boolean default false
) returns jsonb
language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare
  v_uid uuid := auth.uid();
  v_history public.nutrition_consumption_history%rowtype;
  v_link public.nutrition_pantry_actual_consumption_links%rowtype;
  v_stock public.nutrition_pantry_items%rowtype;
  v_snapshot jsonb;
  v_override jsonb;
  v_name text;
  v_brand text;
  v_prep text;
  v_unit text;
  v_qty_g numeric(14,3);
  v_signature text;
  v_attempt uuid := gen_random_uuid();
  v_allocation jsonb;
  v_allocations jsonb := '[]'::jsonb;
  v_existing_allocations jsonb;
  v_stock_id uuid;
  v_restore numeric(14,3);
  v_before numeric(12,3);
  v_after numeric(12,3);
  v_stock_factor numeric;
  v_take_units numeric;
  v_take_g numeric;
  v_remaining numeric(14,3);
  v_deducted numeric(14,3) := 0;
  v_restored integer := 0;
  v_batches integer := 0;
  v_status text;
  v_result jsonb;
  v_today date := (now() at time zone 'America/Argentina/Cordoba')::date;
begin
  if v_uid is null then
    raise exception 'Iniciá sesión para sincronizar el consumo con la despensa.' using errcode = '28000';
  end if;
  if p_history_id is null then
    raise exception 'Falta identificar el registro de consumo.' using errcode = '22023';
  end if;

  select * into v_history
  from public.nutrition_consumption_history h
  where h.id = p_history_id and h.user_id = v_uid
  for update;
  if not found then
    raise exception 'El registro de consumo no existe en la cuenta activa.' using errcode = 'P0002';
  end if;

  v_snapshot := coalesce(v_history.item_snapshot, '{}'::jsonb);
  v_override := case when jsonb_typeof(v_snapshot->'actual_food_override') = 'object'
    then v_snapshot->'actual_food_override' else '{}'::jsonb end;
  v_name := btrim(coalesce(nullif(v_override->>'name',''), nullif(v_snapshot->>'name',''), v_history.food_name, ''));
  v_brand := btrim(coalesce(nullif(v_override->>'brand',''), v_history.brand, ''));
  v_prep := coalesce(nullif(v_override->>'preparation_state',''), nullif(v_snapshot->>'preparation_state',''), 'unspecified');
  if v_prep not in ('raw','cooked','prepared','unspecified') then v_prep := 'unspecified'; end if;
  v_unit := public.nutrition_pantry_normalize_unit(v_history.unit);
  if v_unit = 'g' then
    v_qty_g := round(v_history.quantity,3);
  elsif v_unit = 'kg' then
    v_qty_g := round(v_history.quantity * 1000,3);
  else
    v_qty_g := null;
  end if;

  v_signature := md5(jsonb_build_object(
    'history_id',v_history.id,
    'food_name',v_name,
    'brand',v_brand,
    'preparation_state',v_prep,
    'unit',v_unit,
    'quantity_g',v_qty_g,
    'consumed_date',v_history.consumed_date,
    'snapshot',v_snapshot
  )::text);

  select * into v_link
  from public.nutrition_pantry_actual_consumption_links l
  where l.user_id = v_uid and l.history_id = v_history.id
  for update;

  if found and v_link.source_signature = v_signature and not coalesce(p_force,false) then
    return coalesce(v_link.result,'{}'::jsonb) || jsonb_build_object('ok',true,'already_synced',true,'link_id',v_link.id);
  end if;

  if found then
    v_existing_allocations := coalesce(v_link.allocations,'[]'::jsonb);
    for v_allocation in select value from jsonb_array_elements(v_existing_allocations)
    loop
      begin
        v_stock_id := (v_allocation->>'pantry_item_id')::uuid;
        v_restore := (v_allocation->>'quantity')::numeric;
      exception when others then
        continue;
      end;
      if v_restore <= 0 then continue; end if;
      select * into v_stock from public.nutrition_pantry_items i
      where i.id = v_stock_id and i.user_id = v_uid
      for update;
      if not found then continue; end if;
      v_before := v_stock.quantity;
      v_after := round(v_before + v_restore,3);
      if v_after > 999999999.999 then
        raise exception 'No se pudo revertir el descuento anterior porque el lote superaría el límite de inventario.' using errcode = '22003';
      end if;
      update public.nutrition_pantry_items
      set quantity = v_after, updated_at = now()
      where id = v_stock.id and user_id = v_uid;
      insert into public.nutrition_pantry_movements(
        user_id,pantry_item_id,movement_type,quantity_delta,quantity_before,quantity_after,unit,reason,operation_key
      ) values (
        v_uid,v_stock.id,'correction',v_restore,v_before,v_after,v_stock.unit,
        'Reversión de asignación anterior de consumo real',
        'actual-restore:' || v_link.id::text || ':' || v_attempt::text || ':' || v_stock.id::text
      );
      v_restored := v_restored + 1;
    end loop;
    update public.nutrition_pantry_actual_consumption_links
    set source_signature = v_signature, food_name = left(v_name,240), brand = left(v_brand,160),
        preparation_state = v_prep, requested_g = coalesce(v_qty_g,0), deducted_g = 0,
        remaining_g = coalesce(v_qty_g,0), status = 'unmatched', allocations = '[]'::jsonb,
        result = '{}'::jsonb, synced_at = now(), updated_at = now()
    where id = v_link.id and user_id = v_uid
    returning * into v_link;
  else
    insert into public.nutrition_pantry_actual_consumption_links(
      user_id,history_id,source_signature,food_name,brand,preparation_state,requested_g,deducted_g,remaining_g,status,allocations,result
    ) values (
      v_uid,v_history.id,v_signature,left(v_name,240),left(v_brand,160),v_prep,
      coalesce(v_qty_g,0),0,coalesce(v_qty_g,0),'unmatched','[]'::jsonb,'{}'::jsonb
    ) returning * into v_link;
  end if;

  if v_qty_g is null or v_qty_g <= 0 or v_name = '' then
    v_status := 'not_applicable';
    v_result := jsonb_build_object(
      'ok',true,'status',v_status,'requested_g',coalesce(v_qty_g,0),'deducted_g',0,'remaining_g',coalesce(v_qty_g,0),
      'batches_deducted',0,'message','No se descontó inventario: el registro no tiene una cantidad válida en gramos.'
    );
  else
    v_remaining := v_qty_g;
    for v_stock in
      select i.*
      from public.nutrition_pantry_items i
      where i.user_id = v_uid
        and i.is_archived = false
        and i.quantity > 0
        and (i.expires_on is null or i.expires_on >= v_today)
        and public.nutrition_pantry_normalize_text(i.name) = public.nutrition_pantry_normalize_text(v_name)
        and public.nutrition_pantry_normalize_text(i.brand) = public.nutrition_pantry_normalize_text(v_brand)
        and coalesce(i.preparation_state,'unspecified') = v_prep
        and public.nutrition_pantry_unit_dimension(i.unit) = 'mass'
      order by i.expires_on asc nulls last, i.created_at asc, i.id asc
      for update
    loop
      exit when v_remaining <= 0;
      v_stock_factor := public.nutrition_pantry_unit_factor(v_stock.unit);
      if v_stock_factor <= 0 then continue; end if;
      -- Floor a milésimas de unidad para no descontar más masa que la disponible/solicitada.
      v_take_units := floor(least(v_stock.quantity, v_remaining / v_stock_factor) * 1000) / 1000;
      if v_take_units <= 0 then continue; end if;
      v_take_g := round(v_take_units * v_stock_factor,3);
      v_before := v_stock.quantity;
      v_after := round(v_before - v_take_units,3);
      if v_after < 0 then raise exception 'El descuento dejaría existencias negativas.' using errcode = '23514'; end if;
      update public.nutrition_pantry_items
      set quantity = v_after, updated_at = now()
      where id = v_stock.id and user_id = v_uid;
      insert into public.nutrition_pantry_movements(
        user_id,pantry_item_id,movement_type,quantity_delta,quantity_before,quantity_after,unit,reason,operation_key
      ) values (
        v_uid,v_stock.id,'consumption',-v_take_units,v_before,v_after,v_stock.unit,
        'Consumo real: ' || left(v_name,180),
        'actual-consume:' || v_link.id::text || ':' || v_attempt::text || ':' || v_stock.id::text
      );
      v_allocations := v_allocations || jsonb_build_array(jsonb_build_object(
        'pantry_item_id',v_stock.id,'quantity',v_take_units,'unit',v_stock.unit,'quantity_g',v_take_g
      ));
      v_remaining := greatest(0,round(v_remaining - v_take_g,3));
      v_deducted := v_deducted + v_take_g;
      v_batches := v_batches + 1;
    end loop;

    if v_remaining <= 0 then v_status := 'complete';
    elsif v_deducted > 0 then v_status := 'partial';
    else v_status := 'unmatched'; end if;

    v_result := jsonb_build_object(
      'ok',true,'status',v_status,'requested_g',v_qty_g,'deducted_g',round(v_deducted,3),
      'remaining_g',round(v_remaining,3),'batches_deducted',v_batches,
      'message',case v_status
        when 'complete' then 'La despensa cubrió el consumo real registrado.'
        when 'partial' then 'Se descontó el stock disponible; quedó una cantidad sin cubrir.'
        else 'No se encontró stock compatible para este alimento.' end
    );
  end if;

  update public.nutrition_pantry_actual_consumption_links
  set food_name = left(v_name,240), brand = left(v_brand,160), preparation_state = v_prep,
      requested_g = coalesce(v_qty_g,0), deducted_g = round(v_deducted,3),
      remaining_g = case when v_qty_g is null then 0 else greatest(0,round(v_qty_g-v_deducted,3)) end,
      status = v_status, allocations = v_allocations, result = v_result,
      synced_at = now(), updated_at = now()
  where id = v_link.id and user_id = v_uid;

  return v_result || jsonb_build_object('link_id',v_link.id,'restored_previous_batches',v_restored);
end;
$$;

-- Al retirar/corregir una ingesta, revierte primero los lotes que este registro había
-- descontado y elimina el historial en la misma transacción.
create or replace function public.nutrition_pantry_remove_actual_consumption(
  p_history_id uuid
) returns jsonb
language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare
  v_uid uuid := auth.uid();
  v_link public.nutrition_pantry_actual_consumption_links%rowtype;
  v_stock public.nutrition_pantry_items%rowtype;
  v_allocation jsonb;
  v_stock_id uuid;
  v_restore numeric(14,3);
  v_before numeric(12,3);
  v_after numeric(12,3);
  v_restored integer := 0;
  v_attempt uuid := gen_random_uuid();
  v_deleted integer := 0;
begin
  if v_uid is null then raise exception 'Iniciá sesión para actualizar la despensa.' using errcode = '28000'; end if;
  if p_history_id is null then raise exception 'Falta identificar el registro de consumo.' using errcode = '22023'; end if;
  perform 1 from public.nutrition_consumption_history h
  where h.id = p_history_id and h.user_id = v_uid
  for update;
  if not found then return jsonb_build_object('ok',true,'already_removed',true,'restored_batches',0); end if;

  select * into v_link
  from public.nutrition_pantry_actual_consumption_links l
  where l.user_id = v_uid and l.history_id = p_history_id
  for update;
  if found then
    for v_allocation in select value from jsonb_array_elements(coalesce(v_link.allocations,'[]'::jsonb))
    loop
      begin
        v_stock_id := (v_allocation->>'pantry_item_id')::uuid;
        v_restore := (v_allocation->>'quantity')::numeric;
      exception when others then
        continue;
      end;
      if v_restore <= 0 then continue; end if;
      select * into v_stock from public.nutrition_pantry_items i
      where i.id = v_stock_id and i.user_id = v_uid
      for update;
      if not found then continue; end if;
      v_before := v_stock.quantity;
      v_after := round(v_before + v_restore,3);
      if v_after > 999999999.999 then
        raise exception 'No se pudo restaurar la despensa: el lote superaría el límite de inventario.' using errcode = '22003';
      end if;
      update public.nutrition_pantry_items set quantity = v_after, updated_at = now()
      where id = v_stock.id and user_id = v_uid;
      insert into public.nutrition_pantry_movements(
        user_id,pantry_item_id,movement_type,quantity_delta,quantity_before,quantity_after,unit,reason,operation_key
      ) values (
        v_uid,v_stock.id,'correction',v_restore,v_before,v_after,v_stock.unit,
        'Reversión de consumo real eliminado',
        'actual-remove:' || v_link.id::text || ':' || v_attempt::text || ':' || v_stock.id::text
      );
      v_restored := v_restored + 1;
    end loop;
    delete from public.nutrition_pantry_actual_consumption_links
    where id = v_link.id and user_id = v_uid;
  end if;

  delete from public.nutrition_consumption_history
  where id = p_history_id and user_id = v_uid;
  get diagnostics v_deleted = row_count;
  return jsonb_build_object('ok',true,'already_removed',v_deleted=0,'restored_batches',v_restored,'deleted_rows',v_deleted);
end;
$$;

revoke all on function public.nutrition_pantry_sync_actual_consumption(uuid,boolean) from public, anon, authenticated;
revoke all on function public.nutrition_pantry_remove_actual_consumption(uuid) from public, anon, authenticated;
grant execute on function public.nutrition_pantry_sync_actual_consumption(uuid,boolean) to authenticated;
grant execute on function public.nutrition_pantry_remove_actual_consumption(uuid) to authenticated;

commit;
