-- Separa el envio por encomienda del despacho local y corrige la cancelacion de pedidos.
--
-- 1. cancel_order_and_reopen_quotation ya no cancela pedidos enviados por encomienda (antes
--    devolvia al inventario mercaderia que ya habia salido y reabria la cotizacion), y bloquea
--    el inventario antes de leer el stock para no perder una venta simultanea.
-- 2. Marcar encomienda pasa por mark_order_courier_shipment, que retira el pedido de la cola
--    de despacho local si estaba esperando ruta y rechaza pedidos cancelados o ya en ruta.
-- 3. import_dispatch_invoice_batch rechaza pedidos enviados por encomienda, y
--    create_dispatch_routes_from_queue no los enruta (tampoco a los cancelados).
-- 4. Un trigger impide que un pedido por encomienda quede asignado a despacho local por
--    cualquier otro camino.
--
-- Las funciones reemplazadas son identicas a sus versiones de 20260925000028 y
-- 20260925000030 salvo por esos cambios.

CREATE OR REPLACE FUNCTION public.mark_order_courier_shipment(
    p_order_id uuid,
    p_courier_name text,
    p_tracking_number text
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
    v_actor_id uuid := auth.uid();
    v_order public.orders%rowtype;
    v_courier text := lower(btrim(coalesce(p_courier_name, '')));
    v_tracking text := btrim(coalesce(p_tracking_number, ''));
    v_removed_queue_items integer := 0;
begin
    if v_actor_id is null then
        raise exception 'Usuario no autenticado';
    end if;

    if not public.auth_user_has_permission('MANAGE_COURIER_SHIPMENTS') then
        raise exception 'No tienes permisos para marcar encomiendas';
    end if;

    if v_courier not in ('chileexpress', 'fedex') then
        raise exception 'Courier no valido';
    end if;

    if v_tracking = '' then
        raise exception 'Debes ingresar el numero de seguimiento';
    end if;

    select * into v_order
    from public.orders
    where id = p_order_id
    for update;

    if not found then
        raise exception 'Pedido no encontrado';
    end if;

    if lower(coalesce(v_order.status, '')) = 'cancelled' then
        raise exception 'No se puede marcar encomienda en un pedido cancelado';
    end if;

    if lower(coalesce(v_order.shipment_method, '')) <> 'courier'
       and (
           lower(coalesce(v_order.delivery_status, '')) in ('assigned', 'out_for_delivery', 'delivered')
           or exists (
               select 1
               from public.dispatch_queue_items q
               where q.order_id = v_order.id
                 and lower(coalesce(q.status, '')) in ('routed', 'delivered')
           )
       ) then
        raise exception 'El pedido ya fue tomado por despacho local y no puede marcarse como encomienda';
    end if;

    -- Si esperaba ruta en despacho local, sale de la cola para que no se envie dos veces.
    update public.dispatch_queue_items
    set status = 'cancelled',
        cancelled_at = coalesce(cancelled_at, now()),
        notes = trim(concat_ws(E'\n', nullif(notes, ''), 'Retirado de despacho: el pedido se envio por encomienda'))
    where order_id = v_order.id
      and lower(coalesce(status, '')) = 'queued';

    get diagnostics v_removed_queue_items = row_count;

    update public.orders
    set shipment_method = 'courier',
        courier_name = v_courier,
        tracking_number = v_tracking,
        courier_marked_at = now(),
        courier_marked_by = v_actor_id,
        delivery_status = case
            when lower(coalesce(delivery_status, '')) = 'delivered' then 'delivered'
            else 'courier_shipped'
        end
    where id = v_order.id;

    return jsonb_build_object(
        'ok', true,
        'order_id', v_order.id,
        'order_folio', v_order.folio,
        'removed_queue_items', v_removed_queue_items
    );
end;
$function$;

REVOKE ALL ON FUNCTION public.mark_order_courier_shipment(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_order_courier_shipment(uuid, text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.prevent_local_dispatch_of_courier_orders()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
begin
    if lower(coalesce(new.shipment_method, '')) = 'courier'
       and lower(coalesce(new.delivery_status, '')) in ('assigned', 'out_for_delivery') then
        raise exception 'El pedido #% se envio por encomienda y no puede asignarse a despacho local',
            coalesce(new.folio::text, new.id::text);
    end if;
    return new;
end;
$function$;

DROP TRIGGER IF EXISTS trg_prevent_local_dispatch_of_courier_orders ON public.orders;
CREATE TRIGGER trg_prevent_local_dispatch_of_courier_orders
    BEFORE UPDATE OF shipment_method, delivery_status ON public.orders
    FOR EACH ROW
    EXECUTE FUNCTION public.prevent_local_dispatch_of_courier_orders();

CREATE OR REPLACE FUNCTION public.cancel_order_and_reopen_quotation(p_order_id uuid, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
    v_actor_id uuid := auth.uid();
    v_actor_role text;
    v_order public.orders%rowtype;
    v_quote public.quotations%rowtype;
    v_reason text := nullif(trim(coalesce(p_reason, '')), '');
    v_has_stage boolean := false;
    v_reopen_status text := 'draft';
    v_reopen_stage text := null;
    v_cancelled_queue_items integer := 0;
    v_restock_lines integer := 0;
begin
    if p_order_id is null then
        raise exception 'p_order_id es obligatorio';
    end if;

    if v_actor_id is null then
        raise exception 'Usuario no autenticado';
    end if;

    select lower(coalesce(p.role, ''))
    into v_actor_role
    from public.profiles p
    where p.id = v_actor_id;

    select *
    into v_order
    from public.orders
    where id = p_order_id
    for update;

    if not found then
        raise exception 'Pedido no encontrado';
    end if;

    if v_order.user_id is distinct from v_actor_id
       and not public.auth_user_has_permission('CANCEL_ORDERS') then
        raise exception 'No tienes permisos para cancelar este pedido';
    end if;

    if lower(coalesce(v_order.status, '')) = 'cancelled' then
        return jsonb_build_object(
            'ok', true,
            'already_cancelled', true,
            'order_id', v_order.id,
            'order_folio', v_order.folio,
            'quotation_id', v_order.quotation_id
        );
    end if;

    if lower(coalesce(v_order.delivery_status, '')) in ('assigned', 'out_for_delivery', 'delivered') then
        raise exception 'El pedido ya esta asignado a despacho o entregado y no puede cancelarse desde Pedidos';
    end if;

    -- Un pedido enviado por encomienda ya salio de bodega: cancelarlo devolveria stock que no esta.
    if lower(coalesce(v_order.shipment_method, '')) = 'courier'
       or lower(coalesce(v_order.delivery_status, '')) = 'courier_shipped' then
        raise exception 'El pedido ya se envio por encomienda y no puede cancelarse desde Pedidos';
    end if;

    if exists (
        select 1
        from public.dispatch_queue_items q
        where q.order_id = v_order.id
          and lower(coalesce(q.status, '')) in ('routed', 'delivered')
    ) then
        raise exception 'El pedido ya entro a ruta de despacho y no puede reabrirse desde Pedidos';
    end if;

    if v_order.quotation_id is not null then
        select *
        into v_quote
        from public.quotations
        where id = v_order.quotation_id
        for update;
    end if;

    -- Bloquea el inventario antes de leer el stock, para que una venta simultanea del mismo
    -- producto no se pierda al escribir stock_before + cantidad.
    perform 1
    from public.inventory i
    where i.id in (
        select oi.product_id
        from public.order_items oi
        where oi.order_id = v_order.id
    )
    order by i.id
    for update;

    drop table if exists tmp_order_restock_base;
    create temp table tmp_order_restock_base on commit drop as
    select
        oi.id as order_item_id,
        oi.product_id as inventory_id,
        oi.quantity::integer as qty,
        coalesce(i.stock_qty, 0)::integer as stock_before,
        coalesce(oi.unit_price, i.price, 0) as unit_price_snapshot
    from public.order_items oi
    join public.inventory i
      on i.id = oi.product_id
    where oi.order_id = v_order.id
      and coalesce(i.is_service_item, false) = false
    order by oi.id;

    select count(*)
    into v_restock_lines
    from tmp_order_restock_base;

    if v_restock_lines > 0 then
        update public.inventory i
        set stock_qty = base.stock_before + movement.total_qty,
            last_stock_reviewed_at = now(),
            last_stock_reviewed_by = v_actor_id
        from (
            select inventory_id, sum(qty)::integer as total_qty
            from tmp_order_restock_base
            group by inventory_id
        ) movement
        join (
            select distinct inventory_id, stock_before
            from tmp_order_restock_base
        ) base
          on base.inventory_id = movement.inventory_id
        where i.id = movement.inventory_id;

        insert into public.inventory_movements (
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
            order_id,
            order_item_id,
            performed_by
        )
        select
            t.inventory_id,
            'sale_cancellation_inbound',
            'in',
            t.qty,
            t.stock_before + coalesce(sum(t.qty) over (
                partition by t.inventory_id
                order by t.order_item_id
                rows between unbounded preceding and 1 preceding
            ), 0),
            t.stock_before + sum(t.qty) over (
                partition by t.inventory_id
                order by t.order_item_id
                rows between unbounded preceding and current row
            ),
            t.unit_price_snapshot,
            'sale_cancellation',
            case
                when v_reason is not null then format('Cancelacion de pedido #%s. Motivo: %s', coalesce(v_order.folio::text, v_order.id::text), v_reason)
                else format('Cancelacion de pedido #%s', coalesce(v_order.folio::text, v_order.id::text))
            end,
            'orders',
            v_order.id,
            v_order.id,
            t.order_item_id,
            v_actor_id
        from tmp_order_restock_base t
        order by t.inventory_id, t.order_item_id;
    end if;

    update public.dispatch_queue_items
    set status = 'cancelled',
        cancelled_at = coalesce(cancelled_at, now()),
        notes = case
            when v_reason is null then notes
            else trim(concat_ws(E'\n', nullif(notes, ''), format('Cancelado desde Pedidos: %s', v_reason)))
        end
    where order_id = v_order.id
      and lower(coalesce(status, '')) = 'queued';

    get diagnostics v_cancelled_queue_items = row_count;

    update public.orders
    set status = 'cancelled',
        delivery_status = 'cancelled',
        cancelled_at = coalesce(cancelled_at, now()),
        cancelled_by = v_actor_id,
        cancellation_reason = coalesce(v_reason, cancellation_reason),
        notes = case
            when v_reason is null then notes
            else trim(concat_ws(E'\n', nullif(notes, ''), format('Pedido cancelado: %s', v_reason)))
        end
    where id = v_order.id;

    if found and v_quote.id is not null then
        select exists (
            select 1
            from information_schema.columns
            where table_schema = 'public'
              and table_name = 'quotations'
              and column_name = 'stage'
        ) into v_has_stage;

        v_reopen_status := case
            when v_quote.sent_at is not null then 'sent'
            else 'draft'
        end;

        v_reopen_stage := case
            when v_quote.sent_at is not null then 'sent'
            else null
        end;

        if v_has_stage then
            execute 'update public.quotations set status = $2, stage = $3 where id = $1'
            using v_quote.id, v_reopen_status, v_reopen_stage;
        else
            update public.quotations
            set status = v_reopen_status
            where id = v_quote.id;
        end if;
    end if;

    return jsonb_build_object(
        'ok', true,
        'already_cancelled', false,
        'order_id', v_order.id,
        'order_folio', v_order.folio,
        'quotation_id', v_order.quotation_id,
        'quotation_reopened', v_quote.id is not null,
        'quotation_status', case when v_quote.id is not null then v_reopen_status else null end,
        'restocked_lines', v_restock_lines,
        'cancelled_queue_items', v_cancelled_queue_items
    );
end;
$function$
;

CREATE OR REPLACE FUNCTION public.create_dispatch_routes_from_queue(p_items jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_actor_role text;
    v_group record;
    v_route_id uuid;
    v_created_routes integer := 0;
    v_route_ids uuid[] := ARRAY[]::uuid[];
    v_blocked_orders text;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Usuario no autenticado';
    END IF;

    SELECT lower(coalesce(role, ''))
    INTO v_actor_role
    FROM public.profiles
    WHERE id = auth.uid();

    IF NOT public.auth_user_has_permission('MANAGE_DISPATCH') THEN
        RAISE EXCEPTION 'No tienes permisos para crear rutas de despacho';
    END IF;

    IF jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
        RAISE EXCEPTION 'Debes enviar al menos un item para crear rutas';
    END IF;

    CREATE TEMP TABLE tmp_route_payload (
        queue_item_id uuid PRIMARY KEY,
        driver_id uuid NOT NULL
    ) ON COMMIT DROP;

    INSERT INTO tmp_route_payload (queue_item_id, driver_id)
    SELECT
        nullif(trim(value->>'queue_item_id'), '')::uuid,
        nullif(trim(value->>'driver_id'), '')::uuid
    FROM jsonb_array_elements(p_items) AS rows(value)
    WHERE nullif(trim(value->>'queue_item_id'), '') IS NOT NULL
      AND nullif(trim(value->>'driver_id'), '') IS NOT NULL
    ON CONFLICT (queue_item_id) DO UPDATE
    SET driver_id = EXCLUDED.driver_id;

    IF NOT EXISTS (SELECT 1 FROM tmp_route_payload) THEN
        RAISE EXCEPTION 'No se encontraron asignaciones válidas';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM jsonb_array_elements(p_items) AS rows(value)
        WHERE nullif(trim(value->>'queue_item_id'), '') IS NULL
           OR nullif(trim(value->>'driver_id'), '') IS NULL
    ) THEN
        RAISE EXCEPTION 'Todas las filas requieren queue_item_id y driver_id';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM tmp_route_payload p
        LEFT JOIN public.dispatch_queue_items q ON q.id = p.queue_item_id
        WHERE q.id IS NULL
    ) THEN
        RAISE EXCEPTION 'Uno o más items de cola no existen';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM tmp_route_payload p
        JOIN public.dispatch_queue_items q ON q.id = p.queue_item_id
        WHERE q.status <> 'queued'
    ) THEN
        RAISE EXCEPTION 'Solo se pueden enrutar items en estado queued';
    END IF;

    SELECT string_agg('#' || coalesce(o.folio::text, o.id::text), ', ' ORDER BY o.folio)
    INTO v_blocked_orders
    FROM tmp_route_payload p
    JOIN public.dispatch_queue_items q ON q.id = p.queue_item_id
    JOIN public.orders o ON o.id = q.order_id
    WHERE lower(coalesce(o.shipment_method, '')) = 'courier'
       OR lower(coalesce(o.status, '')) = 'cancelled';

    IF v_blocked_orders IS NOT NULL THEN
        RAISE EXCEPTION 'Estos pedidos se enviaron por encomienda o estan cancelados y no pueden ir en una ruta: %', v_blocked_orders;
    END IF;

    IF EXISTS (
        SELECT 1
        FROM tmp_route_payload p
        LEFT JOIN public.profiles d ON d.id = p.driver_id
        WHERE d.id IS NULL OR lower(coalesce(d.role, '')) <> 'driver'
    ) THEN
        RAISE EXCEPTION 'Todos los drivers asignados deben existir y tener rol driver';
    END IF;

    FOR v_group IN
        SELECT
            p.driver_id,
            coalesce(pr.full_name, split_part(coalesce(pr.email, ''), '@', 1), 'Repartidor') AS driver_name
        FROM tmp_route_payload p
        JOIN public.profiles pr ON pr.id = p.driver_id
        GROUP BY p.driver_id, coalesce(pr.full_name, split_part(coalesce(pr.email, ''), '@', 1), 'Repartidor')
    LOOP
        INSERT INTO public.delivery_routes (name, driver_id, status, created_at)
        VALUES (
            'Ruta ' || v_group.driver_name || ' - ' || to_char(now(), 'DD/MM/YYYY'),
            v_group.driver_id,
            'draft',
            now()
        )
        RETURNING id INTO v_route_id;

        INSERT INTO public.route_items (route_id, order_id, sequence_order, status, created_at)
        SELECT
            v_route_id,
            q.order_id,
            row_number() OVER (ORDER BY q.imported_at, q.id),
            'pending',
            now()
        FROM public.dispatch_queue_items q
        JOIN tmp_route_payload p ON p.queue_item_id = q.id
        WHERE p.driver_id = v_group.driver_id;

        UPDATE public.orders o
        SET route_id = v_route_id,
            delivery_status = 'assigned'
        FROM public.dispatch_queue_items q
        JOIN tmp_route_payload p ON p.queue_item_id = q.id
        WHERE p.driver_id = v_group.driver_id
          AND o.id = q.order_id;

        UPDATE public.dispatch_queue_items q
        SET route_id = v_route_id,
            assigned_driver_id = v_group.driver_id,
            status = 'routed',
            routed_at = now()
        FROM tmp_route_payload p
        WHERE p.queue_item_id = q.id
          AND p.driver_id = v_group.driver_id;

        v_created_routes := v_created_routes + 1;
        v_route_ids := array_append(v_route_ids, v_route_id);
    END LOOP;

    RETURN jsonb_build_object(
        'created_routes', v_created_routes,
        'route_ids', to_jsonb(v_route_ids)
    );
END;
$function$
;

CREATE OR REPLACE FUNCTION public.import_dispatch_invoice_batch(p_rows jsonb, p_file_name text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_actor_role text;
    v_batch_id uuid;
    v_error_payload jsonb;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Usuario no autenticado';
    END IF;

    SELECT lower(coalesce(role, ''))
    INTO v_actor_role
    FROM public.profiles
    WHERE id = auth.uid();

    IF NOT public.auth_user_has_permission('MANAGE_DISPATCH') THEN
        RAISE EXCEPTION 'No tienes permisos para importar despachos';
    END IF;

    IF jsonb_typeof(p_rows) <> 'array' THEN
        RAISE EXCEPTION 'p_rows debe ser un arreglo JSON';
    END IF;

    CREATE TEMP TABLE tmp_dispatch_rows (
        row_number integer NOT NULL,
        invoice_number text NOT NULL,
        invoice_number_normalized text NOT NULL,
        client_rut_input text NOT NULL,
        client_rut_normalized text NOT NULL,
        order_folio_input text NOT NULL,
        order_folio_normalized text NOT NULL,
        delivery_address_input text NOT NULL
    ) ON COMMIT DROP;

    INSERT INTO tmp_dispatch_rows (
        row_number,
        invoice_number,
        invoice_number_normalized,
        client_rut_input,
        client_rut_normalized,
        order_folio_input,
        order_folio_normalized,
        delivery_address_input
    )
    SELECT
        COALESCE(NULLIF(trim(value->>'row_number'), '')::integer, ordinality::integer + 1) AS row_number,
        btrim(coalesce(value->>'invoice_number', '')) AS invoice_number,
        lower(btrim(coalesce(value->>'invoice_number', ''))) AS invoice_number_normalized,
        btrim(coalesce(value->>'client_rut', '')) AS client_rut_input,
        public.normalize_dispatch_rut(value->>'client_rut') AS client_rut_normalized,
        btrim(coalesce(value->>'crm_order_number', '')) AS order_folio_input,
        public.normalize_dispatch_order_number(value->>'crm_order_number') AS order_folio_normalized,
        btrim(coalesce(value->>'delivery_address', '')) AS delivery_address_input
    FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS rows(value, ordinality);

    IF NOT EXISTS (SELECT 1 FROM tmp_dispatch_rows) THEN
        RAISE EXCEPTION 'El archivo no contiene filas válidas';
    END IF;

    CREATE TEMP TABLE tmp_dispatch_errors (
        row_number integer NOT NULL,
        invoice_number text,
        crm_order_number text,
        delivery_address text,
        reason text NOT NULL
    ) ON COMMIT DROP;

    INSERT INTO tmp_dispatch_errors (row_number, invoice_number, crm_order_number, delivery_address, reason)
    SELECT row_number, invoice_number, order_folio_input, delivery_address_input, reason
    FROM (
        SELECT row_number, invoice_number, order_folio_input, delivery_address_input,
            CASE
                WHEN invoice_number = '' THEN 'Falta numero_factura'
                WHEN order_folio_normalized = '' THEN 'Falta numero_pedido_crm'
                ELSE NULL
            END AS reason
        FROM tmp_dispatch_rows
    ) src
    WHERE reason IS NOT NULL;

    INSERT INTO tmp_dispatch_errors (row_number, invoice_number, crm_order_number, delivery_address, reason)
    SELECT r.row_number, r.invoice_number, r.order_folio_input, r.delivery_address_input,
           'Factura duplicada dentro del archivo'
    FROM tmp_dispatch_rows r
    JOIN (
        SELECT invoice_number_normalized
        FROM tmp_dispatch_rows
        WHERE invoice_number_normalized <> ''
        GROUP BY invoice_number_normalized
        HAVING COUNT(*) > 1
    ) dup ON dup.invoice_number_normalized = r.invoice_number_normalized;

    INSERT INTO tmp_dispatch_errors (row_number, invoice_number, crm_order_number, delivery_address, reason)
    SELECT r.row_number, r.invoice_number, r.order_folio_input, r.delivery_address_input,
           'Pedido CRM duplicado dentro del archivo'
    FROM tmp_dispatch_rows r
    JOIN (
        SELECT order_folio_normalized
        FROM tmp_dispatch_rows
        WHERE order_folio_normalized <> ''
        GROUP BY order_folio_normalized
        HAVING COUNT(*) > 1
    ) dup ON dup.order_folio_normalized = r.order_folio_normalized;

    CREATE TEMP TABLE tmp_dispatch_match ON COMMIT DROP AS
    SELECT
        r.*,
        o.id AS order_id,
        o.client_id,
        o.user_id AS seller_id,
        lower(coalesce(o.status, '')) AS order_status,
        lower(coalesce(o.delivery_status, '')) AS delivery_status,
        lower(coalesce(o.shipment_method, '')) AS shipment_method,
        o.total_amount,
        c.name AS client_name,
        c.address AS client_address,
        c.comuna AS client_comuna,
        c.office AS client_office,
        c.phone AS client_phone,
        c.lat AS client_lat,
        c.lng AS client_lng,
        coalesce(c.rut, '') AS client_rut_db,
        public.normalize_dispatch_rut(c.rut) AS client_rut_db_normalized,
        p.full_name AS seller_name,
        p.email AS seller_email,
        coalesce(nullif(btrim(r.delivery_address_input), ''), nullif(btrim(coalesce(c.address, '')), '')) AS effective_delivery_address
    FROM tmp_dispatch_rows r
    LEFT JOIN public.orders o
      ON o.folio::text = r.order_folio_normalized
    LEFT JOIN public.clients c
      ON c.id = o.client_id
    LEFT JOIN public.profiles p
      ON p.id = o.user_id;

    INSERT INTO tmp_dispatch_errors (row_number, invoice_number, crm_order_number, delivery_address, reason)
    SELECT row_number, invoice_number, order_folio_input, delivery_address_input,
           CASE
               WHEN order_id IS NULL THEN 'Pedido CRM no existe'
               WHEN client_id IS NULL THEN 'El pedido no tiene cliente asociado'
               WHEN client_name IS NULL THEN 'Cliente del pedido no existe'
               WHEN effective_delivery_address IS NULL THEN 'El pedido no tiene direccion y la fila no trae direccion'
               WHEN client_rut_normalized <> '' AND client_rut_db_normalized = '' THEN 'El cliente del pedido no tiene RUT registrado'
               WHEN client_rut_normalized <> '' AND client_rut_db_normalized <> client_rut_normalized THEN 'El RUT no coincide con el cliente del pedido'
               WHEN order_status <> 'completed' THEN 'El pedido no esta en estado completed'
               WHEN delivery_status IN ('out_for_delivery', 'delivered') THEN 'El pedido ya esta en despacho o entregado'
               WHEN shipment_method = 'courier' OR delivery_status = 'courier_shipped' THEN 'El pedido se envio por encomienda'
               ELSE NULL
           END AS reason
    FROM tmp_dispatch_match
    WHERE order_id IS NULL
       OR client_id IS NULL
       OR client_name IS NULL
       OR effective_delivery_address IS NULL
       OR (client_rut_normalized <> '' AND client_rut_db_normalized = '')
       OR (client_rut_normalized <> '' AND client_rut_db_normalized <> client_rut_normalized)
       OR order_status <> 'completed'
       OR delivery_status IN ('out_for_delivery', 'delivered')
       OR shipment_method = 'courier'
       OR delivery_status = 'courier_shipped';

    INSERT INTO tmp_dispatch_errors (row_number, invoice_number, crm_order_number, delivery_address, reason)
    SELECT m.row_number, m.invoice_number, m.order_folio_input, m.delivery_address_input,
           'La factura ya existe en despachos'
    FROM tmp_dispatch_match m
    JOIN public.dispatch_queue_items q
      ON lower(btrim(q.invoice_number)) = m.invoice_number_normalized;

    INSERT INTO tmp_dispatch_errors (row_number, invoice_number, crm_order_number, delivery_address, reason)
    SELECT m.row_number, m.invoice_number, m.order_folio_input, m.delivery_address_input,
           'El pedido ya fue cargado antes en despachos'
    FROM tmp_dispatch_match m
    JOIN public.dispatch_queue_items q
      ON q.order_id = m.order_id;

    IF EXISTS (SELECT 1 FROM tmp_dispatch_errors) THEN
        SELECT jsonb_build_object(
            'type', 'validation',
            'errors', (
                SELECT jsonb_agg(
                    jsonb_build_object(
                        'row_number', e.row_number,
                        'invoice_number', e.invoice_number,
                        'crm_order_number', e.crm_order_number,
                        'delivery_address', e.delivery_address,
                        'reason', e.reason
                    )
                    ORDER BY e.row_number, e.reason
                )
                FROM tmp_dispatch_errors e
            )
        ) INTO v_error_payload;

        RAISE EXCEPTION USING MESSAGE = v_error_payload::text;
    END IF;

    INSERT INTO public.dispatch_import_batches (file_name, uploaded_by, row_count)
    VALUES (coalesce(nullif(btrim(p_file_name), ''), 'despacho_importado.xlsx'), auth.uid(), (SELECT COUNT(*) FROM tmp_dispatch_rows))
    RETURNING id INTO v_batch_id;

    INSERT INTO public.dispatch_queue_items (
        batch_id,
        order_id,
        client_id,
        seller_id,
        invoice_number,
        client_rut_input,
        client_rut_normalized,
        order_folio_input,
        client_name_snapshot,
        client_address_snapshot,
        client_comuna_snapshot,
        client_office_snapshot,
        client_phone_snapshot,
        client_lat_snapshot,
        client_lng_snapshot,
        imported_address_input,
        address_source,
        seller_name_snapshot,
        seller_email_snapshot,
        order_total_snapshot,
        status,
        imported_at
    )
    SELECT
        v_batch_id,
        order_id,
        client_id,
        seller_id,
        invoice_number,
        coalesce(nullif(client_rut_input, ''), nullif(client_rut_db, ''), ''),
        coalesce(nullif(client_rut_normalized, ''), nullif(client_rut_db_normalized, ''), ''),
        order_folio_input,
        client_name,
        effective_delivery_address,
        nullif(client_comuna, ''),
        nullif(client_office, ''),
        nullif(client_phone, ''),
        client_lat,
        client_lng,
        nullif(delivery_address_input, ''),
        CASE WHEN nullif(delivery_address_input, '') IS NOT NULL THEN 'excel' ELSE 'client' END,
        nullif(seller_name, ''),
        nullif(seller_email, ''),
        total_amount,
        'queued',
        now()
    FROM tmp_dispatch_match;

    RETURN jsonb_build_object(
        'batch_id', v_batch_id,
        'imported_count', (SELECT COUNT(*) FROM tmp_dispatch_rows),
        'invoice_numbers', (SELECT jsonb_agg(invoice_number ORDER BY row_number) FROM tmp_dispatch_rows),
        'order_ids', (SELECT jsonb_agg(order_id) FROM tmp_dispatch_match)
    );
END;
$function$
;
