-- Trazabilidad de la importación masiva de stock.
--
-- Hasta ahora la importación solo dejaba "Importación masiva de stock" en cada
-- movimiento: no se sabía qué archivo se subió, qué cantidad traía cada fila ni si
-- hubo ventas entre que se sacó el archivo y se cargó (caso AANMSF, 18-dic-2026,
-- 0 -> 17 sin rastro). Además, los productos que no venían en el archivo se dejaban
-- en 0 sin registrar ningún movimiento.
--
-- Este cambio:
--   1. Guarda cada importación como un lote (inventory_stock_import_batches) con el
--      archivo original en Storage (bucket inventory-imports) y el detalle de cada
--      fila (inventory_stock_import_rows). Los movimientos quedan enlazados al lote
--      por source_id.
--   2. Registra también como movimiento los productos que se dejan en 0 por no
--      venir en el archivo.
--   3. Agrega preview_inventory_stock_import: antes de confirmar, muestra qué
--      productos del archivo tuvieron ventas (o anulaciones) después de la hora de
--      corte del archivo, para no descontar dos veces lo ya vendido. Opcionalmente
--      la importación descuenta esas ventas de la cantidad del archivo.
--
-- La importación sigue reemplazando el stock (no suma), igual que antes.

-- ---------------------------------------------------------------------------
-- Tablas
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.inventory_stock_import_batches (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    created_at timestamptz NOT NULL DEFAULT now(),
    performed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
    file_name text,
    file_path text,
    -- Hora en que se sacó el stock del archivo (corte). Las ventas posteriores no
    -- están reflejadas en el archivo.
    snapshot_at timestamptz,
    deducted_sales_after_snapshot boolean NOT NULL DEFAULT false,
    processed_count integer NOT NULL DEFAULT 0,
    changed_count integer NOT NULL DEFAULT 0,
    zeroed_unlisted_count integer NOT NULL DEFAULT 0,
    items_with_sales_after_snapshot integer NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_inventory_stock_import_batches_created_at
    ON public.inventory_stock_import_batches (created_at DESC);

CREATE TABLE IF NOT EXISTS public.inventory_stock_import_rows (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    batch_id uuid NOT NULL REFERENCES public.inventory_stock_import_batches(id) ON DELETE CASCADE,
    inventory_id uuid REFERENCES public.inventory(id) ON DELETE SET NULL,
    sku text NOT NULL,
    name text,
    -- false: el producto no venía en el archivo y se dejó en 0.
    in_file boolean NOT NULL,
    -- Cantidad tal como venía en el archivo (null si no venía).
    file_qty integer,
    -- Ventas netas (ventas - anulaciones) registradas después del corte.
    net_sold_after_snapshot integer NOT NULL DEFAULT 0,
    stock_before integer,
    stock_after integer NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_inventory_stock_import_rows_batch
    ON public.inventory_stock_import_rows (batch_id);
CREATE INDEX IF NOT EXISTS idx_inventory_stock_import_rows_inventory
    ON public.inventory_stock_import_rows (inventory_id);

ALTER TABLE public.inventory_stock_import_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_stock_import_rows ENABLE ROW LEVEL SECURITY;

-- Solo lectura desde la app; la escritura la hace replace_inventory_stock_import.
DROP POLICY IF EXISTS "Stock import batches read" ON public.inventory_stock_import_batches;
CREATE POLICY "Stock import batches read"
ON public.inventory_stock_import_batches
FOR SELECT
TO authenticated
USING (
    (SELECT public.auth_user_has_permission('VIEW_INVENTORY_ANALYTICS'))
    OR (SELECT public.auth_user_has_permission('UPLOAD_EXCEL'))
);

DROP POLICY IF EXISTS "Stock import rows read" ON public.inventory_stock_import_rows;
CREATE POLICY "Stock import rows read"
ON public.inventory_stock_import_rows
FOR SELECT
TO authenticated
USING (
    (SELECT public.auth_user_has_permission('VIEW_INVENTORY_ANALYTICS'))
    OR (SELECT public.auth_user_has_permission('UPLOAD_EXCEL'))
);

GRANT SELECT ON public.inventory_stock_import_batches TO authenticated;
GRANT SELECT ON public.inventory_stock_import_rows TO authenticated;

-- ---------------------------------------------------------------------------
-- Storage: archivo original de cada importación
-- ---------------------------------------------------------------------------

INSERT INTO storage.buckets (id, name, public)
VALUES ('inventory-imports', 'inventory-imports', false)
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "Inventory imports upload" ON storage.objects;
CREATE POLICY "Inventory imports upload"
ON storage.objects
FOR INSERT
TO authenticated
WITH CHECK (
    bucket_id = 'inventory-imports'
    AND (SELECT public.auth_user_has_permission('UPLOAD_EXCEL'))
);

DROP POLICY IF EXISTS "Inventory imports read" ON storage.objects;
CREATE POLICY "Inventory imports read"
ON storage.objects
FOR SELECT
TO authenticated
USING (
    bucket_id = 'inventory-imports'
    AND (
        (SELECT public.auth_user_has_permission('VIEW_INVENTORY_ANALYTICS'))
        OR (SELECT public.auth_user_has_permission('UPLOAD_EXCEL'))
    )
);

-- Permite borrar el archivo propio si la importación falla justo después de subirlo.
DROP POLICY IF EXISTS "Inventory imports delete own" ON storage.objects;
CREATE POLICY "Inventory imports delete own"
ON storage.objects
FOR DELETE
TO authenticated
USING (
    bucket_id = 'inventory-imports'
    AND owner = auth.uid()
);

-- ---------------------------------------------------------------------------
-- Helpers compartidos por la vista previa y la importación
-- ---------------------------------------------------------------------------

-- Normaliza las filas del archivo: una por SKU, cantidad entera >= 0.
CREATE OR REPLACE FUNCTION public.parse_inventory_stock_import_items(p_items jsonb)
RETURNS TABLE (sku text, name text, stock_qty integer)
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $function$
    SELECT DISTINCT ON (src.sku)
        src.sku,
        src.name,
        src.stock_qty
    FROM (
        SELECT
            public.normalize_inventory_sku(value->>'sku') AS sku,
            trim(coalesce(value->>'name', '')) AS name,
            CASE
                WHEN jsonb_typeof(value->'stock_qty') = 'number' THEN greatest(floor((value->>'stock_qty')::numeric)::integer, 0)
                WHEN regexp_replace(trim(coalesce(value->>'stock_qty', '')), '[^0-9-]', '', 'g') ~ '^-?[0-9]+$'
                    THEN greatest((regexp_replace(trim(coalesce(value->>'stock_qty', '')), '[^0-9-]', '', 'g'))::integer, 0)
                ELSE 0
            END AS stock_qty
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_items) = 'array' THEN p_items ELSE '[]'::jsonb END) AS value
    ) src
    WHERE src.sku <> ''
      AND src.name <> ''
    ORDER BY src.sku;
$function$;

-- Producto canónico por SKU normalizado (misma regla que usaba la importación).
CREATE OR REPLACE FUNCTION public.inventory_stock_import_canonical_items()
RETURNS TABLE (
    normalized_sku text,
    id uuid,
    sku text,
    name text,
    stock_qty integer,
    price numeric,
    category text,
    min_stock_alert integer,
    target_coverage_days integer
)
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $function$
    SELECT
        ranked.normalized_sku,
        ranked.id,
        ranked.sku,
        ranked.name,
        ranked.stock_qty,
        ranked.price,
        ranked.category,
        ranked.min_stock_alert,
        ranked.target_coverage_days
    FROM (
        SELECT
            public.normalize_inventory_sku(i.sku) AS normalized_sku,
            i.id,
            i.sku,
            i.name,
            i.stock_qty,
            i.price,
            i.category,
            i.min_stock_alert,
            i.target_coverage_days,
            row_number() OVER (
                PARTITION BY public.normalize_inventory_sku(i.sku)
                ORDER BY
                    CASE WHEN i.sku LIKE '''%' THEN 0 ELSE 1 END,
                    CASE WHEN i.supplier_id IS NOT NULL THEN 0 ELSE 1 END,
                    CASE WHEN coalesce(i.price, 0) > 0 THEN 0 ELSE 1 END,
                    i.created_at ASC,
                    i.id ASC
            ) AS rn
        FROM public.inventory i
        WHERE public.normalize_inventory_sku(i.sku) <> ''
    ) ranked
    WHERE ranked.rn = 1;
$function$;

-- Ventas netas por producto registradas después de p_since (ventas - anulaciones).
CREATE OR REPLACE FUNCTION public.inventory_net_sales_since(p_since timestamptz)
RETURNS TABLE (inventory_id uuid, sold_qty integer, returned_qty integer, net_qty integer, folios text[])
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $function$
    SELECT
        m.inventory_id,
        coalesce(sum(m.qty) FILTER (WHERE m.movement_type = 'sale_outbound'), 0)::integer AS sold_qty,
        coalesce(sum(m.qty) FILTER (WHERE m.movement_type = 'sale_cancellation_inbound'), 0)::integer AS returned_qty,
        (
            coalesce(sum(m.qty) FILTER (WHERE m.movement_type = 'sale_outbound'), 0)
            - coalesce(sum(m.qty) FILTER (WHERE m.movement_type = 'sale_cancellation_inbound'), 0)
        )::integer AS net_qty,
        array_remove(array_agg(DISTINCT o.folio::text), NULL) AS folios
    FROM public.inventory_movements m
    LEFT JOIN public.orders o ON o.id = m.order_id
    WHERE p_since IS NOT NULL
      AND m.created_at > p_since
      AND m.movement_type IN ('sale_outbound', 'sale_cancellation_inbound')
    GROUP BY m.inventory_id;
$function$;

REVOKE ALL ON FUNCTION public.parse_inventory_stock_import_items(jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.inventory_stock_import_canonical_items() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.inventory_net_sales_since(timestamptz) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Vista previa (no modifica nada)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.preview_inventory_stock_import(
    p_items jsonb,
    p_snapshot_at timestamptz DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    v_result jsonb;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Usuario no autenticado';
    END IF;

    IF NOT public.auth_user_has_permission('UPLOAD_EXCEL') THEN
        RAISE EXCEPTION 'No tienes permisos para importar inventario';
    END IF;

    IF jsonb_typeof(p_items) <> 'array' THEN
        RAISE EXCEPTION 'p_items debe ser un arreglo JSON';
    END IF;

    WITH file_items AS (
        SELECT * FROM public.parse_inventory_stock_import_items(p_items)
    ),
    canonical AS (
        SELECT * FROM public.inventory_stock_import_canonical_items()
    ),
    matched AS (
        SELECT
            f.sku,
            f.name,
            f.stock_qty AS file_qty,
            c.id AS inventory_id,
            coalesce(c.stock_qty, 0) AS current_stock
        FROM file_items f
        LEFT JOIN canonical c ON c.normalized_sku = f.sku
    ),
    sales AS (
        SELECT * FROM public.inventory_net_sales_since(p_snapshot_at)
    ),
    unlisted AS (
        SELECT i.id
        FROM public.inventory i
        LEFT JOIN file_items f ON f.sku = public.normalize_inventory_sku(i.sku)
        WHERE f.sku IS NULL
          AND coalesce(i.stock_qty, 0) <> 0
          AND coalesce(i.is_service_item, false) = false
    )
    SELECT jsonb_build_object(
        'processed_count', (SELECT count(*) FROM matched),
        'new_count', (SELECT count(*) FROM matched WHERE inventory_id IS NULL),
        'increase_count', (SELECT count(*) FROM matched WHERE inventory_id IS NOT NULL AND file_qty > current_stock),
        'decrease_count', (SELECT count(*) FROM matched WHERE inventory_id IS NOT NULL AND file_qty < current_stock),
        'unchanged_count', (SELECT count(*) FROM matched WHERE inventory_id IS NOT NULL AND file_qty = current_stock),
        'unlisted_zeroed_count', (SELECT count(*) FROM unlisted),
        'sales_after_snapshot', coalesce((
            SELECT jsonb_agg(jsonb_build_object(
                'sku', m.sku,
                'name', m.name,
                'file_qty', m.file_qty,
                'current_stock', m.current_stock,
                'sold_qty', s.sold_qty,
                'returned_qty', s.returned_qty,
                'net_qty', s.net_qty,
                'folios', to_jsonb(s.folios)
            ) ORDER BY m.sku)
            FROM matched m
            JOIN sales s ON s.inventory_id = m.inventory_id
            WHERE s.net_qty <> 0 OR s.sold_qty <> 0
        ), '[]'::jsonb)
    )
    INTO v_result;

    RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.preview_inventory_stock_import(jsonb, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.preview_inventory_stock_import(jsonb, timestamptz) TO authenticated;

-- ---------------------------------------------------------------------------
-- Importación con lote
-- ---------------------------------------------------------------------------

DROP FUNCTION IF EXISTS public.replace_inventory_stock_import(jsonb);

CREATE OR REPLACE FUNCTION public.replace_inventory_stock_import(
    p_items jsonb,
    p_file_name text DEFAULT NULL,
    p_file_path text DEFAULT NULL,
    p_snapshot_at timestamptz DEFAULT NULL,
    p_deduct_sales_after_snapshot boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    v_processed_count integer := 0;
    v_deleted_count integer := 0;
    v_preserved_count integer := 0;
    v_changed_count integer := 0;
    v_unlisted_movement_count integer := 0;
    v_sales_after_count integer := 0;
    v_batch_id uuid;
    v_file_name text := nullif(trim(coalesce(p_file_name, '')), '');
    v_file_path text := nullif(trim(coalesce(p_file_path, '')), '');
    v_deduct boolean := coalesce(p_deduct_sales_after_snapshot, false);
    v_note text;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Usuario no autenticado';
    END IF;

    IF NOT public.auth_user_has_permission('UPLOAD_EXCEL') THEN
        RAISE EXCEPTION 'No tienes permisos para importar inventario';
    END IF;

    IF jsonb_typeof(p_items) <> 'array' THEN
        RAISE EXCEPTION 'p_items debe ser un arreglo JSON';
    END IF;

    IF v_deduct AND p_snapshot_at IS NULL THEN
        RAISE EXCEPTION 'Para descontar las ventas posteriores indica la hora de corte del archivo';
    END IF;

    IF p_snapshot_at IS NOT NULL AND p_snapshot_at > now() + interval '5 minutes' THEN
        RAISE EXCEPTION 'La hora de corte del archivo no puede estar en el futuro';
    END IF;

    CREATE TEMP TABLE tmp_stock_import ON COMMIT DROP AS
    SELECT * FROM public.parse_inventory_stock_import_items(p_items);

    SELECT count(*) INTO v_processed_count FROM tmp_stock_import;

    IF v_processed_count = 0 THEN
        RAISE EXCEPTION 'No se encontraron datos válidos para importar stock';
    END IF;

    CREATE TEMP TABLE tmp_inventory_match ON COMMIT DROP AS
    SELECT * FROM public.inventory_stock_import_canonical_items();

    CREATE INDEX ON tmp_inventory_match (normalized_sku);

    CREATE TEMP TABLE tmp_catalog_match ON COMMIT DROP AS
    SELECT
        ranked.normalized_sku,
        ranked.price
    FROM (
        SELECT
            public.normalize_inventory_sku(pc.sku) AS normalized_sku,
            pc.price,
            row_number() OVER (
                PARTITION BY public.normalize_inventory_sku(pc.sku)
                ORDER BY
                    CASE WHEN pc.sku LIKE '''%' THEN 0 ELSE 1 END,
                    CASE WHEN coalesce(pc.price, 0) > 0 THEN 0 ELSE 1 END,
                    pc.updated_at DESC,
                    pc.created_at ASC,
                    pc.sku ASC
            ) AS rn
        FROM public.inventory_price_catalog pc
        WHERE public.normalize_inventory_sku(pc.sku) <> ''
    ) ranked
    WHERE ranked.rn = 1;

    CREATE INDEX ON tmp_catalog_match (normalized_sku);

    CREATE TEMP TABLE tmp_sales_after ON COMMIT DROP AS
    SELECT * FROM public.inventory_net_sales_since(p_snapshot_at);

    CREATE TEMP TABLE tmp_stock_existing ON COMMIT DROP AS
    SELECT
        t.sku,
        t.name,
        t.stock_qty AS file_qty,
        coalesce(s.net_qty, 0) AS net_sold_after_snapshot,
        CASE
            WHEN v_deduct AND i.id IS NOT NULL THEN greatest(t.stock_qty - coalesce(s.net_qty, 0), 0)
            ELSE t.stock_qty
        END AS stock_qty,
        coalesce(i.id, gen_random_uuid()) AS inventory_id,
        i.id AS existing_id,
        coalesce(i.stock_qty, 0)::integer AS stock_before,
        coalesce(pc.price, i.price, 0) AS price,
        coalesce(i.category, 'General') AS category,
        coalesce(i.min_stock_alert, 5)::integer AS min_stock_alert,
        coalesce(i.target_coverage_days, 30)::integer AS target_coverage_days,
        coalesce(nullif(trim(coalesce(i.sku, '')), ''), t.sku) AS target_sku,
        t.name AS target_name
    FROM tmp_stock_import t
    LEFT JOIN tmp_inventory_match i
      ON i.normalized_sku = t.sku
    LEFT JOIN tmp_catalog_match pc
      ON pc.normalized_sku = t.sku
    LEFT JOIN tmp_sales_after s
      ON s.inventory_id = i.id;

    SELECT count(*) INTO v_sales_after_count
    FROM tmp_stock_existing
    WHERE existing_id IS NOT NULL
      AND net_sold_after_snapshot <> 0;

    INSERT INTO public.inventory_stock_import_batches (
        performed_by,
        file_name,
        file_path,
        snapshot_at,
        deducted_sales_after_snapshot,
        processed_count,
        items_with_sales_after_snapshot
    )
    VALUES (
        auth.uid(),
        v_file_name,
        v_file_path,
        p_snapshot_at,
        v_deduct,
        v_processed_count,
        v_sales_after_count
    )
    RETURNING id INTO v_batch_id;

    v_note := 'Importación masiva de stock' || coalesce(' · ' || v_file_name, '');

    INSERT INTO public.inventory (
        id,
        sku,
        name,
        stock_qty,
        price,
        category,
        is_service_item,
        min_stock_alert,
        target_coverage_days,
        last_stock_reviewed_at,
        last_stock_reviewed_by
    )
    SELECT
        inventory_id,
        target_sku,
        target_name,
        stock_qty,
        price,
        category,
        false,
        min_stock_alert,
        target_coverage_days,
        now(),
        auth.uid()
    FROM tmp_stock_existing
    ON CONFLICT (id) DO UPDATE
    SET sku = excluded.sku,
        name = excluded.name,
        stock_qty = excluded.stock_qty,
        price = excluded.price,
        category = excluded.category,
        min_stock_alert = excluded.min_stock_alert,
        target_coverage_days = excluded.target_coverage_days,
        last_stock_reviewed_at = now(),
        last_stock_reviewed_by = auth.uid();

    INSERT INTO public.inventory_movements (
        inventory_id,
        movement_type,
        direction,
        qty,
        stock_before,
        stock_after,
        unit_price_snapshot,
        reason_code,
        reason_note,
        source_table,
        source_id,
        performed_by
    )
    SELECT
        tse.inventory_id,
        'manual_correction',
        'adjust',
        abs(tse.stock_qty - tse.stock_before),
        tse.stock_before,
        tse.stock_qty,
        tse.price,
        'stock_count',
        v_note
            || CASE
                WHEN v_deduct AND tse.net_sold_after_snapshot <> 0
                    THEN ' · archivo ' || tse.file_qty || ', descontadas ' || tse.net_sold_after_snapshot || ' vendidas después del corte'
                ELSE ''
            END,
        'inventory_stock_import',
        v_batch_id,
        auth.uid()
    FROM tmp_stock_existing tse
    WHERE tse.existing_id IS NOT NULL
      AND tse.stock_before <> tse.stock_qty;

    GET DIAGNOSTICS v_changed_count = ROW_COUNT;

    INSERT INTO public.inventory_stock_import_rows (
        batch_id,
        inventory_id,
        sku,
        name,
        in_file,
        file_qty,
        net_sold_after_snapshot,
        stock_before,
        stock_after
    )
    SELECT
        v_batch_id,
        tse.inventory_id,
        tse.target_sku,
        tse.target_name,
        true,
        tse.file_qty,
        tse.net_sold_after_snapshot,
        CASE WHEN tse.existing_id IS NULL THEN NULL ELSE tse.stock_before END,
        tse.stock_qty
    FROM tmp_stock_existing tse;

    CREATE TEMP TABLE tmp_order_outbound_inventory (
        inventory_id uuid PRIMARY KEY
    ) ON COMMIT DROP;

    INSERT INTO tmp_order_outbound_inventory (inventory_id)
    SELECT DISTINCT im.inventory_id
    FROM public.inventory_movements im
    WHERE im.inventory_id IS NOT NULL
      AND im.direction = 'out'
      AND im.source_table = 'order_items';

    CREATE TEMP TABLE tmp_unlisted_inventory ON COMMIT DROP AS
    SELECT
        i.id,
        i.sku,
        i.name,
        coalesce(i.stock_qty, 0)::integer AS stock_before,
        i.price,
        (order_outbound.inventory_id IS NOT NULL) AS has_order_outbound
    FROM public.inventory i
    LEFT JOIN tmp_stock_import t
      ON t.sku = public.normalize_inventory_sku(i.sku)
    LEFT JOIN tmp_order_outbound_inventory order_outbound
      ON order_outbound.inventory_id = i.id
    WHERE t.sku IS NULL
      AND coalesce(i.stock_qty, 0) <> 0
      AND coalesce(i.is_service_item, false) = false;

    UPDATE public.inventory i
    SET stock_qty = 0,
        last_stock_reviewed_at = now(),
        last_stock_reviewed_by = auth.uid()
    FROM tmp_unlisted_inventory u
    WHERE i.id = u.id
      AND u.has_order_outbound;

    GET DIAGNOSTICS v_deleted_count = ROW_COUNT;

    UPDATE public.inventory i
    SET stock_qty = 0,
        last_stock_reviewed_at = now(),
        last_stock_reviewed_by = auth.uid()
    FROM tmp_unlisted_inventory u
    WHERE i.id = u.id
      AND NOT u.has_order_outbound;

    GET DIAGNOSTICS v_preserved_count = ROW_COUNT;

    -- Antes estos productos quedaban en 0 sin ningún movimiento.
    INSERT INTO public.inventory_movements (
        inventory_id,
        movement_type,
        direction,
        qty,
        stock_before,
        stock_after,
        unit_price_snapshot,
        reason_code,
        reason_note,
        source_table,
        source_id,
        performed_by
    )
    SELECT
        u.id,
        'manual_correction',
        'adjust',
        abs(u.stock_before),
        u.stock_before,
        0,
        u.price,
        'stock_count',
        v_note || ' · no venía en el archivo, stock en 0',
        'inventory_stock_import',
        v_batch_id,
        auth.uid()
    FROM tmp_unlisted_inventory u;

    GET DIAGNOSTICS v_unlisted_movement_count = ROW_COUNT;

    INSERT INTO public.inventory_stock_import_rows (
        batch_id,
        inventory_id,
        sku,
        name,
        in_file,
        file_qty,
        net_sold_after_snapshot,
        stock_before,
        stock_after
    )
    SELECT
        v_batch_id,
        u.id,
        coalesce(u.sku, ''),
        u.name,
        false,
        NULL,
        0,
        u.stock_before,
        0
    FROM tmp_unlisted_inventory u;

    UPDATE public.inventory_stock_import_batches
    SET changed_count = v_changed_count,
        zeroed_unlisted_count = v_unlisted_movement_count
    WHERE id = v_batch_id;

    RETURN jsonb_build_object(
        'batch_id', v_batch_id,
        'processed_count', v_processed_count,
        'deleted_count', v_deleted_count,
        'preserved_historical_count', v_preserved_count,
        'changed_count', v_changed_count,
        'zeroed_unlisted_count', v_unlisted_movement_count,
        'items_with_sales_after_snapshot', v_sales_after_count
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.replace_inventory_stock_import(jsonb, text, text, timestamptz, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.replace_inventory_stock_import(jsonb, text, text, timestamptz, boolean) TO authenticated;

NOTIFY pgrst, 'reload schema';
