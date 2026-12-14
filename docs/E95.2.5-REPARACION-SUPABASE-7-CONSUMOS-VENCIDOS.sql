-- AgendaFICH E95.2.5 — Reparación puntual de los 7 estados vencidos detectados
-- en el diagnóstico de Supabase del 14/12/2026.
--
-- IMPORTANTE:
-- 1) Reemplazá el valor de UID de ejemplo por el UID de tu cuenta.
-- 2) Ejecutá el archivo completo en Supabase > SQL Editor.
-- 3) Si no encuentra exactamente los 7 registros esperados, aborta sin actualizar.
--
-- Modifica exclusivamente nutrition_meal_items para esos 7 IDs y ese user_id.
-- NO elimina ni actualiza nutrition_consumption_history, comidas, recetas,
-- objetivos, preferencias, inventario ni datos de otras cuentas.
-- La fecha de comparación usa America/Argentina/Cordoba.

DO $$
DECLARE
  v_user_id uuid := 'UUID_DE_TU_CUENTA';
  v_item_ids uuid[] := ARRAY[
    '8d92412b-8d93-4784-b62a-dc792a38e752'::uuid,
    '8a0aea75-07ea-40ff-8f4f-fa3b031863f9'::uuid,
    '6c95a73d-fdcd-4f2d-976c-a91cbcd4762e'::uuid,
    '9f5320d0-2e90-4ae8-ac65-7fe5725cd35e'::uuid,
    '6bfa4dfa-b0d2-4bc4-aa3b-ccbc9ce91490'::uuid,
    '454da3a0-9853-4eca-9359-e96114976baa'::uuid,
    'a39f48c3-ffa4-49aa-98b0-fa6565b08a99'::uuid
  ];
  v_today date := (timezone('America/Argentina/Cordoba', now()))::date;
  v_found integer := 0;
  v_updated integer := 0;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UID de cuenta obligatorio. No se modificó ningún registro.';
  END IF;

  SELECT count(*)
    INTO v_found
  FROM public.nutrition_meal_items mi
  WHERE mi.id = ANY(v_item_ids)
    AND mi.user_id = v_user_id
    AND mi.consumed IS TRUE
    AND mi.consumed_at IS NOT NULL
    AND (mi.consumed_at AT TIME ZONE 'America/Argentina/Cordoba')::date < v_today;

  IF v_found <> cardinality(v_item_ids) THEN
    RAISE EXCEPTION
      'Reparación cancelada por seguridad: se esperaban 7 filas vencidas de esta cuenta y se encontraron %. No se modificó ningún registro.',
      v_found;
  END IF;

  UPDATE public.nutrition_meal_items mi
  SET consumed = false,
      consumed_at = NULL
  WHERE mi.id = ANY(v_item_ids)
    AND mi.user_id = v_user_id
    AND mi.consumed IS TRUE
    AND mi.consumed_at IS NOT NULL
    AND (mi.consumed_at AT TIME ZONE 'America/Argentina/Cordoba')::date < v_today;

  GET DIAGNOSTICS v_updated = ROW_COUNT;

  IF v_updated <> cardinality(v_item_ids) THEN
    RAISE EXCEPTION
      'Reparación cancelada: se actualizaron % filas en lugar de 7. La transacción se revierte.',
      v_updated;
  END IF;

  RAISE NOTICE 'Reparación completada: % estados de consumo vencidos restablecidos para la cuenta indicada. El historial permanece intacto.', v_updated;
END;
$$;

-- Verificación posterior: los siete registros deben quedar con consumed=false
-- y consumed_at=NULL. El ID es único y corresponde a las filas del diagnóstico.
SELECT
  id AS meal_item_id,
  meal_id,
  name AS food_name,
  consumed,
  consumed_at
FROM public.nutrition_meal_items
WHERE id = ANY(ARRAY[
  '8d92412b-8d93-4784-b62a-dc792a38e752'::uuid,
  '8a0aea75-07ea-40ff-8f4f-fa3b031863f9'::uuid,
  '6c95a73d-fdcd-4f2d-976c-a91cbcd4762e'::uuid,
  '9f5320d0-2e90-4ae8-ac65-7fe5725cd35e'::uuid,
  '6bfa4dfa-b0d2-4bc4-aa3b-ccbc9ce91490'::uuid,
  '454da3a0-9853-4eca-9359-e96114976baa'::uuid,
  'a39f48c3-ffa4-49aa-98b0-fa6565b08a99'::uuid
])
ORDER BY meal_id, food_name;
