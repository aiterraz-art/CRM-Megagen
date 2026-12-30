-- Despacho de ultima milla.
--
-- 1. La entrega y el intento fallido pasan por funciones (complete_delivery,
--    record_failed_delivery) que actualizan pedido, ruta y cola en una sola operacion y se
--    pueden repetir sin duplicar nada (la app reintenta cuando el telefono recupera senal).
-- 2. Un intento fallido devuelve el pedido a la cola y deja de trabar la ruta. Antes, una ruta
--    con un pedido imposible de entregar no se podia terminar y el repartidor no podia
--    iniciar la siguiente.
-- 3. El repartidor obtiene su ruta con get_driver_route, que incluye factura, direccion del
--    Excel y productos. Antes la app leia dispatch_queue_items, que el no puede ver.
-- 4. Gestion de rutas: fecha de despacho, agregar, quitar y ordenar pedidos, y cerrar la ruta
--    devolviendo los pendientes a la cola.
-- 5. La importacion ya no guarda como destino la coordenada generica del centro de Santiago
--    ni la de la ficha cuando la direccion viene del Excel.
--
-- Los permisos de escritura directa del repartidor se retiran en una migracion posterior
-- (20261230000003), que se aplica cuando la app nueva ya esta en uso.

-- ---------------------------------------------------------------------------
-- Columnas
-- ---------------------------------------------------------------------------

ALTER TABLE public.route_items
    ADD COLUMN IF NOT EXISTS received_by_name text,
    ADD COLUMN IF NOT EXISTS received_by_rut text,
    ADD COLUMN IF NOT EXISTS failure_reason text,
    ADD COLUMN IF NOT EXISTS failure_detail text,
    ADD COLUMN IF NOT EXISTS gps_accuracy_m numeric,
    ADD COLUMN IF NOT EXISTS distance_m numeric,
    ADD COLUMN IF NOT EXISTS location_status text,
    ADD COLUMN IF NOT EXISTS location_note text,
    ADD COLUMN IF NOT EXISTS recorded_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS recorded_at timestamptz;

ALTER TABLE public.route_items DROP CONSTRAINT IF EXISTS route_items_location_status_ck;
ALTER TABLE public.route_items ADD CONSTRAINT route_items_location_status_ck
    CHECK (location_status IS NULL OR location_status IN ('on_site', 'out_of_zone', 'no_gps', 'unverified', 'office'));

ALTER TABLE public.route_items DROP CONSTRAINT IF EXISTS route_items_failure_reason_ck;
ALTER TABLE public.route_items ADD CONSTRAINT route_items_failure_reason_ck
    CHECK (failure_reason IS NULL OR failure_reason IN ('client_closed', 'rejected', 'wrong_address', 'no_authorized_person', 'other'));

COMMENT ON COLUMN public.route_items.delivered_at IS
    'Hora del resultado: entrega o intento fallido. recorded_at guarda cuando llego al servidor.';

ALTER TABLE public.delivery_routes
    ADD COLUMN IF NOT EXISTS started_at timestamptz,
    ADD COLUMN IF NOT EXISTS completed_at timestamptz;

ALTER TABLE public.dispatch_queue_items
    ADD COLUMN IF NOT EXISTS attempt_count integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS last_failure_reason text,
    ADD COLUMN IF NOT EXISTS last_failure_at timestamptz;

ALTER TABLE public.orders
    ADD COLUMN IF NOT EXISTS delivery_email_status text,
    ADD COLUMN IF NOT EXISTS delivery_email_error text,
    ADD COLUMN IF NOT EXISTS delivery_email_at timestamptz;

ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS orders_delivery_email_status_ck;
ALTER TABLE public.orders ADD CONSTRAINT orders_delivery_email_status_ck
    CHECK (delivery_email_status IS NULL OR delivery_email_status IN ('pending', 'sending', 'sent', 'no_email', 'failed'));

-- Un repartidor no puede tener dos rutas en progreso, ni con dos inicios simultaneos.
CREATE UNIQUE INDEX IF NOT EXISTS idx_delivery_routes_one_in_progress_per_driver
    ON public.delivery_routes (driver_id)
    WHERE status = 'in_progress';

CREATE INDEX IF NOT EXISTS idx_route_items_delivered_at ON public.route_items (delivered_at);

-- ---------------------------------------------------------------------------
-- Ayudas internas
-- ---------------------------------------------------------------------------

-- Una coordenada nula, en cero o en el centro generico de Santiago no ubica a nadie.
CREATE OR REPLACE FUNCTION public.dispatch_coord_is_reliable(p_lat numeric, p_lng numeric)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public'
AS $$
    SELECT p_lat IS NOT NULL
       AND p_lng IS NOT NULL
       AND p_lat BETWEEN -90 AND 90
       AND p_lng BETWEEN -180 AND 180
       AND NOT (p_lat = 0 AND p_lng = 0)
       AND NOT (abs(p_lat + 33.4489) < 0.0001 AND abs(p_lng + 70.6693) < 0.0001);
$$;

CREATE OR REPLACE FUNCTION public.dispatch_distance_m(p_lat1 numeric, p_lng1 numeric, p_lat2 numeric, p_lng2 numeric)
RETURNS numeric
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public'
AS $$
    SELECT round((2 * 6371000 * asin(least(1, sqrt(
        power(sin(radians((p_lat2 - p_lat1)::double precision) / 2), 2)
        + cos(radians(p_lat1::double precision)) * cos(radians(p_lat2::double precision))
        * power(sin(radians((p_lng2 - p_lng1)::double precision) / 2), 2)
    ))))::numeric);
$$;

CREATE OR REPLACE FUNCTION public.dispatch_today()
RETURNS date
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
    SELECT (now() AT TIME ZONE 'America/Santiago')::date;
$$;

-- Evalua donde estaba quien registra respecto del destino del pedido.
CREATE OR REPLACE FUNCTION public.dispatch_check_location(
    p_order_id uuid,
    p_is_field boolean,
    p_lat numeric,
    p_lng numeric,
    OUT location_status text,
    OUT distance_m numeric
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_lat numeric;
    v_lng numeric;
BEGIN
    IF NOT p_is_field THEN
        location_status := 'office';
        RETURN;
    END IF;

    IF p_lat IS NULL OR p_lng IS NULL THEN
        location_status := 'no_gps';
        RETURN;
    END IF;

    SELECT q.client_lat_snapshot, q.client_lng_snapshot
    INTO v_lat, v_lng
    FROM public.dispatch_queue_items q
    WHERE q.order_id = p_order_id;

    IF NOT public.dispatch_coord_is_reliable(v_lat, v_lng) THEN
        location_status := 'unverified';
        RETURN;
    END IF;

    distance_m := public.dispatch_distance_m(p_lat, p_lng, v_lat, v_lng);
    location_status := CASE WHEN distance_m > 500 THEN 'out_of_zone' ELSE 'on_site' END;
END;
$$;

REVOKE ALL ON FUNCTION public.dispatch_check_location(uuid, boolean, numeric, numeric) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Entrega e intento fallido
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.complete_delivery(
    p_route_item_id uuid,
    p_photo_url text,
    p_received_by_name text,
    p_received_by_rut text DEFAULT NULL,
    p_lat numeric DEFAULT NULL,
    p_lng numeric DEFAULT NULL,
    p_accuracy_m numeric DEFAULT NULL,
    p_location_note text DEFAULT NULL,
    p_captured_at timestamptz DEFAULT now()
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_actor_id uuid := auth.uid();
    v_item public.route_items%ROWTYPE;
    v_route public.delivery_routes%ROWTYPE;
    v_order public.orders%ROWTYPE;
    v_queue public.dispatch_queue_items%ROWTYPE;
    v_is_manager boolean;
    v_is_field boolean;
    v_photo text := nullif(btrim(coalesce(p_photo_url, '')), '');
    v_name text := nullif(btrim(coalesce(p_received_by_name, '')), '');
    v_note text := nullif(btrim(coalesce(p_location_note, '')), '');
    v_when timestamptz;
    v_location record;
BEGIN
    IF v_actor_id IS NULL THEN
        RAISE EXCEPTION 'Usuario no autenticado';
    END IF;

    SELECT * INTO v_item FROM public.route_items WHERE id = p_route_item_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'El pedido ya no pertenece a esta ruta';
    END IF;

    SELECT * INTO v_route FROM public.delivery_routes WHERE id = v_item.route_id FOR UPDATE;

    v_is_manager := public.auth_user_has_permission('MANAGE_DISPATCH');
    v_is_field := v_route.driver_id IS NOT DISTINCT FROM v_actor_id
        AND public.auth_user_has_permission('EXECUTE_DELIVERY');

    IF NOT (v_is_manager OR v_is_field) THEN
        RAISE EXCEPTION 'No tienes permisos para registrar esta entrega';
    END IF;

    -- Reintento de una entrega que ya habia llegado: se responde igual que la primera vez.
    IF v_item.status = 'delivered' THEN
        RETURN jsonb_build_object('ok', true, 'already_recorded', true, 'order_id', v_item.order_id, 'status', 'delivered');
    END IF;

    IF v_item.status IN ('closed', 'failed') THEN
        RAISE EXCEPTION 'Este pedido ya se registro como no entregado en esta ruta';
    END IF;

    IF v_photo IS NULL THEN
        RAISE EXCEPTION 'La foto de entrega es obligatoria';
    END IF;

    IF v_name IS NULL THEN
        RAISE EXCEPTION 'Debes indicar quien recibe el pedido';
    END IF;

    IF NOT v_is_manager AND v_route.status = 'draft' THEN
        RAISE EXCEPTION 'Debes iniciar la ruta antes de registrar entregas';
    END IF;

    SELECT * INTO v_order FROM public.orders WHERE id = v_item.order_id FOR UPDATE;
    SELECT * INTO v_queue FROM public.dispatch_queue_items WHERE order_id = v_item.order_id FOR UPDATE;

    IF lower(coalesce(v_order.status, '')) = 'cancelled' THEN
        RAISE EXCEPTION 'El pedido fue cancelado: no lo entregues y avisa a la oficina';
    END IF;

    IF lower(coalesce(v_order.shipment_method, '')) = 'courier' THEN
        RAISE EXCEPTION 'El pedido se envio por encomienda';
    END IF;

    -- La oficina pudo devolver el pedido a la cola mientras el telefono estaba sin senal. La
    -- entrega vale igual, salvo que el pedido ya vaya en otra ruta o figure entregado.
    IF v_item.status = 'rescheduled' AND (
        coalesce(v_order.delivery_status, '') = 'delivered'
        OR (v_queue.route_id IS NOT NULL AND v_queue.route_id <> v_item.route_id)
    ) THEN
        RAISE EXCEPTION 'La oficina ya paso este pedido a otra ruta. Avisa que lo entregaste.';
    END IF;

    v_when := least(now(), greatest(coalesce(p_captured_at, now()), v_route.created_at));

    SELECT * INTO v_location
    FROM public.dispatch_check_location(v_item.order_id, v_is_field, p_lat, p_lng);

    IF v_location.location_status IN ('out_of_zone', 'no_gps') AND v_note IS NULL THEN
        RAISE EXCEPTION 'MOTIVO_UBICACION: indica por que registras la entrega % ',
            CASE WHEN v_location.location_status = 'no_gps' THEN 'sin GPS' ELSE 'lejos de la direccion' END;
    END IF;

    UPDATE public.route_items
    SET status = 'delivered',
        delivered_at = v_when,
        recorded_at = now(),
        recorded_by = v_actor_id,
        proof_photo_url = v_photo,
        received_by_name = v_name,
        received_by_rut = nullif(btrim(coalesce(p_received_by_rut, '')), ''),
        delivered_lat = p_lat,
        delivered_lng = p_lng,
        gps_accuracy_m = p_accuracy_m,
        distance_m = v_location.distance_m,
        location_status = v_location.location_status,
        location_note = v_note
    WHERE id = v_item.id;

    UPDATE public.orders
    SET delivery_status = 'delivered',
        route_id = v_item.route_id,
        delivered_at = v_when,
        delivery_photo_url = v_photo,
        delivered_lat = p_lat,
        delivered_lng = p_lng,
        delivery_email_status = 'pending',
        delivery_email_error = NULL
    WHERE id = v_item.order_id;

    UPDATE public.dispatch_queue_items
    SET status = 'delivered',
        delivered_at = v_when,
        route_id = v_item.route_id,
        assigned_driver_id = coalesce(v_route.driver_id, assigned_driver_id),
        cancelled_at = NULL
    WHERE order_id = v_item.order_id;

    RETURN jsonb_build_object(
        'ok', true,
        'already_recorded', false,
        'order_id', v_item.order_id,
        'status', 'delivered',
        'location_status', v_location.location_status,
        'distance_m', v_location.distance_m
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.record_failed_delivery(
    p_route_item_id uuid,
    p_reason text,
    p_photo_url text,
    p_detail text DEFAULT NULL,
    p_lat numeric DEFAULT NULL,
    p_lng numeric DEFAULT NULL,
    p_accuracy_m numeric DEFAULT NULL,
    p_captured_at timestamptz DEFAULT now()
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_actor_id uuid := auth.uid();
    v_item public.route_items%ROWTYPE;
    v_route public.delivery_routes%ROWTYPE;
    v_is_field boolean;
    v_reason text := lower(btrim(coalesce(p_reason, '')));
    v_detail text := nullif(btrim(coalesce(p_detail, '')), '');
    v_photo text := nullif(btrim(coalesce(p_photo_url, '')), '');
    v_when timestamptz;
    v_status public.delivery_item_status;
    v_location record;
BEGIN
    IF v_actor_id IS NULL THEN
        RAISE EXCEPTION 'Usuario no autenticado';
    END IF;

    SELECT * INTO v_item FROM public.route_items WHERE id = p_route_item_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'El pedido ya no pertenece a esta ruta';
    END IF;

    SELECT * INTO v_route FROM public.delivery_routes WHERE id = v_item.route_id FOR UPDATE;

    v_is_field := v_route.driver_id IS NOT DISTINCT FROM v_actor_id
        AND public.auth_user_has_permission('EXECUTE_DELIVERY');

    IF NOT (v_is_field OR public.auth_user_has_permission('MANAGE_DISPATCH')) THEN
        RAISE EXCEPTION 'No tienes permisos para cerrar esta entrega';
    END IF;

    IF v_item.status IN ('closed', 'failed') THEN
        RETURN jsonb_build_object('ok', true, 'already_recorded', true, 'order_id', v_item.order_id, 'status', v_item.status);
    END IF;

    IF v_item.status = 'delivered' THEN
        RAISE EXCEPTION 'El pedido ya fue marcado como entregado';
    END IF;

    IF v_reason NOT IN ('client_closed', 'rejected', 'wrong_address', 'no_authorized_person', 'other') THEN
        RAISE EXCEPTION 'Debes elegir por que no se pudo entregar';
    END IF;

    IF v_reason = 'other' AND v_detail IS NULL THEN
        RAISE EXCEPTION 'Describe por que no se pudo entregar';
    END IF;

    IF v_photo IS NULL THEN
        RAISE EXCEPTION 'La foto del intento es obligatoria';
    END IF;

    IF v_route.status = 'draft' AND NOT public.auth_user_has_permission('MANAGE_DISPATCH') THEN
        RAISE EXCEPTION 'Debes iniciar la ruta antes de registrar entregas';
    END IF;

    v_when := least(now(), greatest(coalesce(p_captured_at, now()), v_route.created_at));
    v_status := CASE WHEN v_reason = 'client_closed' THEN 'closed' ELSE 'failed' END;

    SELECT * INTO v_location
    FROM public.dispatch_check_location(v_item.order_id, v_is_field, p_lat, p_lng);

    UPDATE public.route_items
    SET status = v_status,
        delivered_at = v_when,
        recorded_at = now(),
        recorded_by = v_actor_id,
        proof_photo_url = v_photo,
        failure_reason = v_reason,
        failure_detail = v_detail,
        delivered_lat = p_lat,
        delivered_lng = p_lng,
        gps_accuracy_m = p_accuracy_m,
        distance_m = v_location.distance_m,
        location_status = v_location.location_status
    WHERE id = v_item.id;

    UPDATE public.dispatch_queue_items
    SET attempt_count = attempt_count + 1,
        last_failure_reason = v_reason,
        last_failure_at = v_when
    WHERE order_id = v_item.order_id;

    -- Solo se libera si el pedido sigue en esta ruta: pudo haberse pasado a otra.
    UPDATE public.dispatch_queue_items
    SET status = 'queued',
        route_id = NULL,
        routed_at = NULL,
        delivered_at = NULL,
        cancelled_at = NULL
    WHERE order_id = v_item.order_id
      AND route_id = v_item.route_id
      AND status = 'routed';

    UPDATE public.orders
    SET route_id = NULL,
        delivery_status = NULL,
        delivered_at = NULL,
        delivery_photo_url = NULL
    WHERE id = v_item.order_id
      AND route_id = v_item.route_id
      AND coalesce(delivery_status, '') <> 'delivered';

    RETURN jsonb_build_object(
        'ok', true,
        'already_recorded', false,
        'order_id', v_item.order_id,
        'route_id', v_item.route_id,
        'status', v_status
    );
END;
$$;

-- Version anterior de la app: mantiene su firma y delega en la nueva.
CREATE OR REPLACE FUNCTION public.mark_delivery_route_item_closed(p_route_item_id uuid, p_proof_photo_url text DEFAULT NULL::text, p_attempted_at timestamp with time zone DEFAULT now(), p_lat double precision DEFAULT NULL::double precision, p_lng double precision DEFAULT NULL::double precision, p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
    SELECT public.record_failed_delivery(
        p_route_item_id, 'client_closed', p_proof_photo_url, p_notes,
        p_lat::numeric, p_lng::numeric, NULL, p_attempted_at
    );
$function$;

CREATE OR REPLACE FUNCTION public.replace_delivery_photo(p_route_item_id uuid, p_photo_url text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_item public.route_items%ROWTYPE;
    v_photo text := nullif(btrim(coalesce(p_photo_url, '')), '');
BEGIN
    IF NOT public.auth_user_has_permission('MANAGE_DISPATCH') THEN
        RAISE EXCEPTION 'No tienes permisos para cambiar la foto';
    END IF;
    IF v_photo IS NULL THEN
        RAISE EXCEPTION 'Debes subir una foto';
    END IF;

    SELECT * INTO v_item FROM public.route_items WHERE id = p_route_item_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'El item de ruta indicado no existe';
    END IF;
    IF v_item.status NOT IN ('delivered', 'closed', 'failed') THEN
        RAISE EXCEPTION 'El pedido aun no tiene un resultado registrado';
    END IF;

    UPDATE public.route_items SET proof_photo_url = v_photo WHERE id = v_item.id;
    IF v_item.status = 'delivered' THEN
        UPDATE public.orders SET delivery_photo_url = v_photo WHERE id = v_item.order_id;
    END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- Lectura de rutas
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.dispatch_route_items_json(p_route_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
    SELECT coalesce(jsonb_agg(jsonb_build_object(
        'id', ri.id,
        'route_id', ri.route_id,
        'order_id', ri.order_id,
        'queue_item_id', q.id,
        'sequence_order', ri.sequence_order,
        'status', ri.status,
        'notes', ri.notes,
        'folio', o.folio,
        'invoice_number', q.invoice_number,
        'client_name', coalesce(q.client_name_snapshot, c.name, 'Cliente'),
        'client_address', coalesce(q.client_address_snapshot, c.address),
        'client_comuna', coalesce(q.client_comuna_snapshot, c.comuna),
        'client_office', coalesce(q.client_office_snapshot, c.office),
        'client_phone', coalesce(q.client_phone_snapshot, c.phone),
        'address_source', q.address_source,
        'lat', CASE WHEN public.dispatch_coord_is_reliable(q.client_lat_snapshot, q.client_lng_snapshot) THEN q.client_lat_snapshot END,
        'lng', CASE WHEN public.dispatch_coord_is_reliable(q.client_lat_snapshot, q.client_lng_snapshot) THEN q.client_lng_snapshot END,
        'seller_name', coalesce(q.seller_name_snapshot, q.seller_email_snapshot),
        'attempt_count', coalesce(q.attempt_count, 0),
        'delivered_at', ri.delivered_at,
        'recorded_at', ri.recorded_at,
        'proof_photo_url', ri.proof_photo_url,
        'received_by_name', ri.received_by_name,
        'received_by_rut', ri.received_by_rut,
        'failure_reason', ri.failure_reason,
        'failure_detail', ri.failure_detail,
        'location_status', ri.location_status,
        'location_note', ri.location_note,
        'distance_m', ri.distance_m,
        'email_status', CASE WHEN ri.status = 'delivered' THEN o.delivery_email_status END,
        'products', coalesce((
            SELECT jsonb_agg(jsonb_build_object('name', coalesce(i.name, 'Producto'), 'sku', i.sku, 'quantity', oi.quantity) ORDER BY i.name)
            FROM public.order_items oi
            LEFT JOIN public.inventory i ON i.id = oi.product_id
            WHERE oi.order_id = o.id
              AND coalesce(i.is_service_item, false) = false
        ), '[]'::jsonb)
    ) ORDER BY ri.sequence_order, ri.created_at, ri.id), '[]'::jsonb)
    FROM public.route_items ri
    JOIN public.orders o ON o.id = ri.order_id
    LEFT JOIN public.dispatch_queue_items q ON q.order_id = ri.order_id
    LEFT JOIN public.clients c ON c.id = o.client_id
    WHERE ri.route_id = p_route_id;
$$;

REVOKE ALL ON FUNCTION public.dispatch_route_items_json(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_driver_route(p_driver_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_driver_id uuid := coalesce(p_driver_id, auth.uid());
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Usuario no autenticado';
    END IF;

    IF NOT (
        public.auth_user_has_permission('MANAGE_DISPATCH')
        OR (v_driver_id = auth.uid() AND public.auth_user_has_permission('EXECUTE_DELIVERY'))
    ) THEN
        RAISE EXCEPTION 'No tienes permisos para ver esta ruta';
    END IF;

    RETURN coalesce((
        SELECT jsonb_agg(jsonb_build_object(
            'id', r.id,
            'name', r.name,
            'status', r.status,
            'dispatch_date', r.dispatch_date,
            'created_at', r.created_at,
            'items', public.dispatch_route_items_json(r.id)
        ) ORDER BY (r.status = 'in_progress') DESC, r.dispatch_date DESC, r.created_at DESC)
        FROM public.delivery_routes r
        WHERE r.driver_id = v_driver_id
          AND r.status IN ('draft', 'in_progress')
    ), '[]'::jsonb);
END;
$$;

CREATE OR REPLACE FUNCTION public.get_dispatch_route(p_route_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
    IF NOT public.auth_user_has_permission('MANAGE_DISPATCH') THEN
        RAISE EXCEPTION 'No tienes permisos para ver esta ruta';
    END IF;
    RETURN public.dispatch_route_items_json(p_route_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.get_dispatch_summary()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_today date := public.dispatch_today();
    v_from timestamptz := v_today::timestamp AT TIME ZONE 'America/Santiago';
BEGIN
    IF NOT public.auth_user_has_permission('MANAGE_DISPATCH') THEN
        RAISE EXCEPTION 'No tienes permisos para ver despachos';
    END IF;

    RETURN jsonb_build_object(
        'queued', (SELECT count(*) FROM public.dispatch_queue_items WHERE status = 'queued'),
        'routed', (SELECT count(*) FROM public.dispatch_queue_items WHERE status = 'routed'),
        'delivered_today', (SELECT count(*) FROM public.route_items WHERE status = 'delivered' AND delivered_at >= v_from),
        'failed_today', (SELECT count(*) FROM public.route_items WHERE status IN ('closed', 'failed') AND delivered_at >= v_from),
        'out_of_zone_today', (SELECT count(*) FROM public.route_items WHERE location_status IN ('out_of_zone', 'no_gps') AND status = 'delivered' AND delivered_at >= v_from),
        'late_routes', (SELECT count(*) FROM public.delivery_routes WHERE status IN ('draft', 'in_progress') AND dispatch_date < v_today)
    );
END;
$$;

-- Entregas, intentos fallidos y cancelaciones, del mas reciente al mas antiguo.
CREATE OR REPLACE FUNCTION public.get_dispatch_history(
    p_from date DEFAULT NULL,
    p_to date DEFAULT NULL,
    p_driver_id uuid DEFAULT NULL,
    p_status text DEFAULT NULL,
    p_search text DEFAULT NULL,
    p_limit integer DEFAULT 50,
    p_offset integer DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    -- Se busca el texto literal: % y _ son comodines de LIKE.
    v_search text := replace(replace(replace(nullif(btrim(coalesce(p_search, '')), ''), '\', '\\'), '%', '\%'), '_', '\_');
    v_result jsonb;
BEGIN
    IF NOT public.auth_user_has_permission('MANAGE_DISPATCH') THEN
        RAISE EXCEPTION 'No tienes permisos para ver despachos';
    END IF;

    WITH events AS (
        SELECT ri.id, ri.id AS route_item_id, NULL::uuid AS cancelled_queue_id, ri.order_id, ri.route_id,
               CASE WHEN ri.status = 'delivered' THEN 'delivered' ELSE 'failed' END AS status,
               coalesce(ri.delivered_at, ri.recorded_at, ri.created_at) AS happened_at,
               r.driver_id, r.name AS route_name,
               ri.proof_photo_url, ri.received_by_name, ri.received_by_rut, ri.failure_reason, ri.failure_detail,
               ri.location_status, ri.location_note, ri.distance_m, ri.notes
        FROM public.route_items ri
        JOIN public.delivery_routes r ON r.id = ri.route_id
        WHERE ri.status IN ('delivered', 'closed', 'failed')
        UNION ALL
        SELECT q.id, NULL, q.id, q.order_id, NULL, 'cancelled',
               coalesce(q.cancelled_at, q.imported_at), q.assigned_driver_id, NULL,
               NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, q.notes
        FROM public.dispatch_queue_items q
        WHERE q.status = 'cancelled'
    ), filtered AS (
        SELECT e.*, o.folio, q.invoice_number,
               coalesce(q.client_name_snapshot, c.name, 'Cliente') AS client_name,
               coalesce(q.client_address_snapshot, c.address) AS client_address,
               coalesce(q.seller_name_snapshot, q.seller_email_snapshot) AS seller_name,
               coalesce(d.full_name, d.email) AS driver_name,
               CASE WHEN e.status = 'delivered' THEN o.delivery_email_status END AS email_status
        FROM events e
        JOIN public.orders o ON o.id = e.order_id
        LEFT JOIN public.dispatch_queue_items q ON q.order_id = e.order_id
        LEFT JOIN public.clients c ON c.id = o.client_id
        LEFT JOIN public.profiles d ON d.id = e.driver_id
        WHERE (p_from IS NULL OR e.happened_at >= p_from::timestamp AT TIME ZONE 'America/Santiago')
          AND (p_to IS NULL OR e.happened_at < (p_to + 1)::timestamp AT TIME ZONE 'America/Santiago')
          AND (p_driver_id IS NULL OR e.driver_id = p_driver_id)
          AND (
              nullif(p_status, '') IS NULL
              OR e.status = p_status
              OR (p_status = 'out_of_zone' AND e.status = 'delivered' AND e.location_status IN ('out_of_zone', 'no_gps'))
          )
          AND (
              v_search IS NULL
              OR concat_ws(' ', o.folio, q.invoice_number, q.client_name_snapshot, c.name, q.client_rut_input, q.client_address_snapshot, q.seller_name_snapshot, e.received_by_name)
                 ILIKE '%' || v_search || '%'
          )
    )
    SELECT jsonb_build_object(
        'total', (SELECT count(*) FROM filtered),
        'rows', coalesce((
            SELECT jsonb_agg(to_jsonb(page) ORDER BY page.happened_at DESC, page.id)
            FROM (
                SELECT * FROM filtered
                ORDER BY happened_at DESC, id
                LIMIT least(greatest(coalesce(p_limit, 50), 1), 1000)
                OFFSET greatest(coalesce(p_offset, 0), 0)
            ) page
        ), '[]'::jsonb)
    ) INTO v_result;
    RETURN v_result;
END;
$$;

-- Estado de entrega de los pedidos de un vendedor, que no tiene acceso a rutas.
CREATE OR REPLACE FUNCTION public.get_my_delivery_status(p_user_id uuid DEFAULT NULL)
RETURNS TABLE (
    order_id uuid,
    folio integer,
    created_at timestamptz,
    delivery_status text,
    shipment_method text,
    courier_name text,
    tracking_number text,
    client_name text,
    client_address text,
    driver_name text,
    dispatch_date date,
    stops_before integer,
    delivered_at timestamptz,
    received_by_name text,
    delivery_photo_url text,
    in_queue boolean,
    attempt_count integer,
    last_failure_reason text,
    last_failure_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
#variable_conflict use_column
DECLARE
    v_user_id uuid := coalesce(p_user_id, auth.uid());
BEGIN
    IF auth.uid() IS NULL OR NOT public.auth_user_has_permission('VIEW_DELIVERY_STATUS') THEN
        RAISE EXCEPTION 'No tienes permisos para ver entregas';
    END IF;
    IF v_user_id <> auth.uid() AND NOT public.auth_user_has_permission('VIEW_ALL_ORDERS') THEN
        RAISE EXCEPTION 'No tienes permisos para ver las entregas de otro usuario';
    END IF;

    RETURN QUERY
    SELECT
        o.id,
        o.folio::integer,
        o.created_at,
        o.delivery_status::text,
        o.shipment_method::text,
        o.courier_name::text,
        o.tracking_number::text,
        coalesce(q.client_name_snapshot, c.name),
        coalesce(q.client_address_snapshot, c.address),
        CASE WHEN r.id IS NOT NULL THEN coalesce(d.full_name, d.email, 'Sin repartidor') END,
        r.dispatch_date,
        CASE WHEN ri.status = 'pending' THEN (
            SELECT count(*)::integer
            FROM public.route_items prev
            WHERE prev.route_id = ri.route_id
              AND prev.status = 'pending'
              AND prev.sequence_order < ri.sequence_order
        ) END,
        o.delivered_at,
        ri.received_by_name,
        o.delivery_photo_url,
        coalesce(q.status = 'queued', false),
        coalesce(q.attempt_count, 0),
        q.last_failure_reason,
        q.last_failure_at
    FROM public.orders o
    LEFT JOIN public.clients c ON c.id = o.client_id
    LEFT JOIN public.dispatch_queue_items q ON q.order_id = o.id
    LEFT JOIN public.delivery_routes r ON r.id = o.route_id
    LEFT JOIN public.profiles d ON d.id = r.driver_id
    LEFT JOIN public.route_items ri ON ri.route_id = o.route_id AND ri.order_id = o.id
    WHERE o.user_id = v_user_id
      AND coalesce(o.status, '') <> 'cancelled'
    ORDER BY o.created_at DESC
    LIMIT 300;
END;
$$;

-- ---------------------------------------------------------------------------
-- Gestion de rutas
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.start_delivery_routes(p_route_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_actor_id uuid := auth.uid();
    v_started_count integer := 0;
BEGIN
    IF v_actor_id IS NULL THEN
        RAISE EXCEPTION 'Usuario no autenticado';
    END IF;

    IF coalesce(array_length(p_route_ids, 1), 0) = 0 THEN
        RAISE EXCEPTION 'Debes indicar al menos una ruta';
    END IF;

    PERFORM 1 FROM public.delivery_routes WHERE id = ANY (p_route_ids) ORDER BY id FOR UPDATE;

    IF EXISTS (
        SELECT 1
        FROM public.delivery_routes r
        WHERE r.id = ANY (p_route_ids)
          AND NOT (
              public.auth_user_has_permission('MANAGE_DISPATCH')
              OR (public.auth_user_has_permission('EXECUTE_DELIVERY') AND r.driver_id = v_actor_id)
          )
    ) THEN
        RAISE EXCEPTION 'No tienes permisos para iniciar una o más rutas';
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.delivery_routes r
        WHERE r.id = ANY (p_route_ids) AND r.status IS DISTINCT FROM 'draft'
    ) THEN
        RAISE EXCEPTION 'Solo se pueden iniciar rutas en borrador';
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.delivery_routes r
        WHERE r.id = ANY (p_route_ids)
          AND NOT EXISTS (SELECT 1 FROM public.route_items ri WHERE ri.route_id = r.id AND ri.status = 'pending')
    ) THEN
        RAISE EXCEPTION 'La ruta no tiene pedidos pendientes';
    END IF;

    BEGIN
        UPDATE public.delivery_routes
        SET status = 'in_progress',
            started_at = now()
        WHERE id = ANY (p_route_ids);
        GET DIAGNOSTICS v_started_count = ROW_COUNT;
    EXCEPTION WHEN unique_violation THEN
        RAISE EXCEPTION 'El repartidor ya tiene una ruta en progreso. Debe terminarla antes de iniciar otra.';
    END;

    UPDATE public.orders o
    SET delivery_status = 'out_for_delivery'
    FROM public.route_items ri
    WHERE ri.route_id = ANY (p_route_ids)
      AND ri.order_id = o.id
      AND ri.status = 'pending';

    RETURN jsonb_build_object('started_routes', v_started_count, 'route_ids', to_jsonb(p_route_ids));
END;
$function$;

CREATE OR REPLACE FUNCTION public.finish_delivery_route(p_route_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_route public.delivery_routes%ROWTYPE;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Usuario no autenticado';
    END IF;

    SELECT * INTO v_route FROM public.delivery_routes WHERE id = p_route_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'La ruta indicada no existe';
    END IF;

    IF NOT (
        public.auth_user_has_permission('MANAGE_DISPATCH')
        OR (public.auth_user_has_permission('EXECUTE_DELIVERY') AND v_route.driver_id = auth.uid())
    ) THEN
        RAISE EXCEPTION 'No tienes permisos para terminar esta ruta';
    END IF;

    IF v_route.status = 'completed' THEN
        RETURN jsonb_build_object('route_id', v_route.id, 'status', 'completed');
    END IF;

    IF v_route.status IS DISTINCT FROM 'in_progress' THEN
        RAISE EXCEPTION 'Solo se pueden terminar rutas en progreso';
    END IF;

    IF EXISTS (SELECT 1 FROM public.route_items WHERE route_id = p_route_id AND status = 'pending') THEN
        RAISE EXCEPTION 'Aún quedan pedidos pendientes en esta ruta';
    END IF;

    UPDATE public.delivery_routes SET status = 'completed', completed_at = now() WHERE id = p_route_id;

    RETURN jsonb_build_object('route_id', v_route.id, 'status', 'completed');
END;
$function$;

-- Devuelve a la cola los pedidos pendientes de una ruta (todos, o solo uno).
CREATE OR REPLACE FUNCTION public.dispatch_release_items(p_route_id uuid, p_route_item_id uuid DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_order_ids uuid[];
BEGIN
    WITH released AS (
        UPDATE public.route_items
        SET status = 'rescheduled'
        WHERE route_id = p_route_id
          AND status = 'pending'
          AND (p_route_item_id IS NULL OR id = p_route_item_id)
        RETURNING order_id
    )
    SELECT coalesce(array_agg(order_id), '{}') INTO v_order_ids FROM released;

    UPDATE public.dispatch_queue_items
    SET status = 'queued', route_id = NULL, routed_at = NULL
    WHERE order_id = ANY (v_order_ids) AND route_id = p_route_id AND status = 'routed';

    UPDATE public.orders
    SET route_id = NULL, delivery_status = NULL
    WHERE id = ANY (v_order_ids)
      AND route_id = p_route_id
      AND coalesce(delivery_status, '') <> 'delivered';

    RETURN coalesce(array_length(v_order_ids, 1), 0);
END;
$$;

REVOKE ALL ON FUNCTION public.dispatch_release_items(uuid, uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.dispatch_lock_open_route(p_route_id uuid)
RETURNS public.delivery_routes
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_route public.delivery_routes%ROWTYPE;
BEGIN
    IF NOT public.auth_user_has_permission('MANAGE_DISPATCH') THEN
        RAISE EXCEPTION 'No tienes permisos para modificar rutas';
    END IF;
    SELECT * INTO v_route FROM public.delivery_routes WHERE id = p_route_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'La ruta indicada no existe';
    END IF;
    IF v_route.status = 'completed' THEN
        RAISE EXCEPTION 'La ruta ya esta cerrada';
    END IF;
    RETURN v_route;
END;
$$;

REVOKE ALL ON FUNCTION public.dispatch_lock_open_route(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.close_delivery_route(p_route_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_released integer;
BEGIN
    PERFORM public.dispatch_lock_open_route(p_route_id);
    v_released := public.dispatch_release_items(p_route_id);
    UPDATE public.delivery_routes SET status = 'completed', completed_at = now() WHERE id = p_route_id;
    RETURN jsonb_build_object('route_id', p_route_id, 'released_items', v_released);
END;
$$;

CREATE OR REPLACE FUNCTION public.remove_route_item(p_route_item_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_route_id uuid;
    v_route public.delivery_routes%ROWTYPE;
BEGIN
    SELECT route_id INTO v_route_id FROM public.route_items WHERE id = p_route_item_id;
    v_route := public.dispatch_lock_open_route(v_route_id);
    IF public.dispatch_release_items(v_route.id, p_route_item_id) = 0 THEN
        RAISE EXCEPTION 'Solo se pueden quitar pedidos pendientes';
    END IF;
    -- Si la ruta no ha salido, no queda nada que recordar.
    IF v_route.status = 'draft' THEN
        DELETE FROM public.route_items WHERE id = p_route_item_id;
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.add_orders_to_route(p_route_id uuid, p_queue_item_ids uuid[])
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_route public.delivery_routes%ROWTYPE;
    v_blocked text;
    v_last integer;
    v_expected integer := (SELECT count(DISTINCT x) FROM unnest(p_queue_item_ids) x);
    v_added integer;
BEGIN
    v_route := public.dispatch_lock_open_route(p_route_id);

    PERFORM 1 FROM public.dispatch_queue_items WHERE id = ANY (p_queue_item_ids) ORDER BY id FOR UPDATE;

    IF v_expected = 0 OR (
        SELECT count(*) FROM public.dispatch_queue_items WHERE id = ANY (p_queue_item_ids) AND status = 'queued'
    ) <> v_expected THEN
        RAISE EXCEPTION 'Solo se pueden agregar pedidos que esten en la cola';
    END IF;

    SELECT string_agg('#' || o.folio, ', ') INTO v_blocked
    FROM public.dispatch_queue_items q
    JOIN public.orders o ON o.id = q.order_id
    WHERE q.id = ANY (p_queue_item_ids)
      AND (o.status = 'cancelled' OR o.shipment_method = 'courier' OR o.delivery_status = 'delivered');
    IF v_blocked IS NOT NULL THEN
        RAISE EXCEPTION 'Estos pedidos estan cancelados, entregados o enviados por encomienda: %', v_blocked;
    END IF;

    SELECT string_agg('#' || o.folio, ', ') INTO v_blocked
    FROM public.dispatch_queue_items q
    JOIN public.orders o ON o.id = q.order_id
    JOIN public.route_items ri ON ri.order_id = q.order_id AND ri.route_id = p_route_id
    WHERE q.id = ANY (p_queue_item_ids) AND ri.status <> 'rescheduled';
    IF v_blocked IS NOT NULL THEN
        RAISE EXCEPTION 'Estos pedidos ya tuvieron un intento en esta ruta; usa otra ruta: %', v_blocked;
    END IF;

    SELECT coalesce(max(sequence_order), 0) INTO v_last FROM public.route_items WHERE route_id = p_route_id;

    INSERT INTO public.route_items (route_id, order_id, sequence_order, status, created_at)
    SELECT p_route_id, q.order_id, v_last + array_position(p_queue_item_ids, q.id), 'pending', now()
    FROM public.dispatch_queue_items q
    WHERE q.id = ANY (p_queue_item_ids)
    ON CONFLICT (route_id, order_id) DO UPDATE
    SET status = 'pending', sequence_order = EXCLUDED.sequence_order;
    GET DIAGNOSTICS v_added = ROW_COUNT;

    UPDATE public.orders o
    SET route_id = p_route_id,
        delivery_status = CASE WHEN v_route.status = 'in_progress' THEN 'out_for_delivery' ELSE 'assigned' END
    FROM public.dispatch_queue_items q
    WHERE q.id = ANY (p_queue_item_ids) AND o.id = q.order_id;

    UPDATE public.dispatch_queue_items
    SET route_id = p_route_id, assigned_driver_id = v_route.driver_id, status = 'routed', routed_at = now()
    WHERE id = ANY (p_queue_item_ids);

    RETURN v_added;
END;
$$;

CREATE OR REPLACE FUNCTION public.reorder_route_items(p_route_id uuid, p_item_ids uuid[])
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
    PERFORM public.dispatch_lock_open_route(p_route_id);

    -- La lista debe traer todos los pedidos: si alguien agrego uno, hay que recargar.
    IF EXISTS (SELECT 1 FROM public.route_items WHERE route_id = p_route_id AND NOT (id = ANY (p_item_ids)))
       OR (SELECT count(*) FROM public.route_items WHERE route_id = p_route_id) <> coalesce(array_length(p_item_ids, 1), 0) THEN
        RAISE EXCEPTION 'La ruta cambio mientras la ordenabas. Actualiza e intenta de nuevo.';
    END IF;

    UPDATE public.route_items ri
    SET sequence_order = position.n
    FROM unnest(p_item_ids) WITH ORDINALITY AS position(id, n)
    WHERE ri.id = position.id AND ri.route_id = p_route_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.update_delivery_route(p_route_id uuid, p_name text, p_driver_id uuid, p_dispatch_date date)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
    PERFORM public.dispatch_lock_open_route(p_route_id);

    IF nullif(btrim(coalesce(p_name, '')), '') IS NULL THEN
        RAISE EXCEPTION 'Debes ingresar un nombre para la ruta';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_driver_id AND lower(coalesce(role, '')) = 'driver') THEN
        RAISE EXCEPTION 'Debes seleccionar un repartidor';
    END IF;

    BEGIN
        UPDATE public.delivery_routes
        SET name = btrim(p_name),
            driver_id = p_driver_id,
            dispatch_date = coalesce(p_dispatch_date, dispatch_date)
        WHERE id = p_route_id;
    EXCEPTION WHEN unique_violation THEN
        RAISE EXCEPTION 'Ese repartidor ya tiene otra ruta en progreso';
    END;

    UPDATE public.dispatch_queue_items
    SET assigned_driver_id = p_driver_id
    WHERE route_id = p_route_id AND status = 'routed';
END;
$$;

CREATE OR REPLACE FUNCTION public.delete_delivery_route(p_route_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_released integer;
BEGIN
    PERFORM public.dispatch_lock_open_route(p_route_id);

    IF EXISTS (
        SELECT 1 FROM public.route_items
        WHERE route_id = p_route_id AND status IN ('delivered', 'closed', 'failed')
    ) THEN
        RAISE EXCEPTION 'La ruta ya tiene entregas o intentos registrados. Usa "Cerrar y devolver pendientes".';
    END IF;

    v_released := public.dispatch_release_items(p_route_id);
    DELETE FROM public.delivery_routes WHERE id = p_route_id;

    RETURN jsonb_build_object('route_id', p_route_id, 'released_queue_items', v_released, 'deleted', true);
END;
$function$;

CREATE OR REPLACE FUNCTION public.cancel_dispatch_item(p_queue_item_id uuid, p_reason text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
    IF NOT public.auth_user_has_permission('MANAGE_DISPATCH') THEN
        RAISE EXCEPTION 'No tienes permisos para cancelar despachos';
    END IF;

    UPDATE public.dispatch_queue_items
    SET status = 'cancelled',
        cancelled_at = now(),
        notes = nullif(concat_ws(E'\n', nullif(notes, ''), nullif(btrim(coalesce(p_reason, '')), '')), '')
    WHERE id = p_queue_item_id AND status = 'queued';

    IF NOT FOUND THEN
        RAISE EXCEPTION 'El pedido ya no esta en la cola';
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.requeue_dispatch_item(p_queue_item_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_queue public.dispatch_queue_items%ROWTYPE;
    v_order public.orders%ROWTYPE;
BEGIN
    IF NOT public.auth_user_has_permission('MANAGE_DISPATCH') THEN
        RAISE EXCEPTION 'No tienes permisos para reactivar despachos';
    END IF;

    SELECT * INTO v_queue FROM public.dispatch_queue_items WHERE id = p_queue_item_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'El despacho indicado no existe';
    END IF;

    -- Mismo orden de bloqueo que la cancelacion de pedidos: primero el pedido, luego la cola.
    SELECT * INTO v_order FROM public.orders WHERE id = v_queue.order_id FOR UPDATE;

    IF v_order.status <> 'completed' THEN
        RAISE EXCEPTION 'El pedido no esta vigente';
    END IF;
    IF v_order.shipment_method = 'courier' OR v_order.delivery_status = 'courier_shipped' THEN
        RAISE EXCEPTION 'El pedido se envio por encomienda';
    END IF;
    IF v_order.delivery_status IN ('out_for_delivery', 'delivered') THEN
        RAISE EXCEPTION 'El pedido ya esta en ruta o entregado';
    END IF;

    UPDATE public.dispatch_queue_items
    SET status = 'queued', cancelled_at = NULL, route_id = NULL, routed_at = NULL
    WHERE id = p_queue_item_id AND status = 'cancelled';
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Solo se pueden reactivar despachos cancelados';
    END IF;

    UPDATE public.orders SET delivery_status = NULL, route_id = NULL WHERE id = v_order.id;
END;
$$;

-- Igual a 20261208000002 mas fecha de despacho, autor y bloqueo de la cola. Las paradas
-- respetan el orden en que se envian: antes, los pedidos de una misma carga (que comparten
-- hora) quedaban en un orden al azar.
DROP FUNCTION IF EXISTS public.create_dispatch_routes_from_queue(jsonb);
CREATE OR REPLACE FUNCTION public.create_dispatch_routes_from_queue(p_items jsonb, p_dispatch_date date DEFAULT NULL)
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
    v_dispatch_date date := coalesce(p_dispatch_date, public.dispatch_today());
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
        driver_id uuid NOT NULL,
        position integer NOT NULL
    ) ON COMMIT DROP;

    INSERT INTO tmp_route_payload (queue_item_id, driver_id, position)
    SELECT
        nullif(trim(value->>'queue_item_id'), '')::uuid,
        nullif(trim(value->>'driver_id'), '')::uuid,
        ordinality::integer
    FROM jsonb_array_elements(p_items) WITH ORDINALITY AS rows(value, ordinality)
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

    -- Dos personas creando rutas con el mismo pedido: la segunda espera y falla el control.
    PERFORM 1
    FROM public.dispatch_queue_items q
    JOIN tmp_route_payload p ON p.queue_item_id = q.id
    ORDER BY q.id
    FOR UPDATE OF q;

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
        INSERT INTO public.delivery_routes (name, driver_id, status, dispatch_date, created_by, created_at)
        VALUES (
            'Ruta ' || v_group.driver_name || ' - ' || to_char(v_dispatch_date, 'DD/MM/YYYY'),
            v_group.driver_id,
            'draft',
            v_dispatch_date,
            auth.uid(),
            now()
        )
        RETURNING id INTO v_route_id;

        INSERT INTO public.route_items (route_id, order_id, sequence_order, status, created_at)
        SELECT
            v_route_id,
            q.order_id,
            row_number() OVER (ORDER BY p.position),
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

-- Igual a 20261208000002 salvo las coordenadas y el aviso de despachos cancelados.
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
           CASE WHEN q.status = 'cancelled'
               THEN 'La factura existe como despacho cancelado: usa Reactivar en Historial'
               ELSE 'La factura ya existe en despachos'
           END
    FROM tmp_dispatch_match m
    JOIN public.dispatch_queue_items q
      ON lower(btrim(q.invoice_number)) = m.invoice_number_normalized;

    INSERT INTO tmp_dispatch_errors (row_number, invoice_number, crm_order_number, delivery_address, reason)
    SELECT m.row_number, m.invoice_number, m.order_folio_input, m.delivery_address_input,
           CASE WHEN q.status = 'cancelled'
               THEN 'El pedido existe como despacho cancelado: usa Reactivar en Historial'
               ELSE 'El pedido ya fue cargado antes en despachos'
           END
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
        CASE WHEN coord_ok THEN client_lat END,
        CASE WHEN coord_ok THEN client_lng END,
        nullif(delivery_address_input, ''),
        CASE WHEN nullif(delivery_address_input, '') IS NOT NULL THEN 'excel' ELSE 'client' END,
        nullif(seller_name, ''),
        nullif(seller_email, ''),
        total_amount,
        'queued',
        now()
    FROM (
        SELECT t.*,
               -- La coordenada de la ficha solo sirve si el despacho va a la direccion de la ficha.
               (t.delivery_address_input = ''
                OR lower(btrim(t.delivery_address_input)) = lower(btrim(coalesce(t.client_address, ''))))
               AND public.dispatch_coord_is_reliable(t.client_lat::numeric, t.client_lng::numeric) AS coord_ok
        FROM tmp_dispatch_match t
    ) t;

    RETURN jsonb_build_object(
        'batch_id', v_batch_id,
        'imported_count', (SELECT COUNT(*) FROM tmp_dispatch_rows),
        'invoice_numbers', (SELECT jsonb_agg(invoice_number ORDER BY row_number) FROM tmp_dispatch_rows),
        'order_ids', (SELECT jsonb_agg(order_id) FROM tmp_dispatch_match)
    );
END;
$function$
;

-- ---------------------------------------------------------------------------
-- Correcciones de datos
-- ---------------------------------------------------------------------------

-- Pedidos "asignados" que ya no estan en ninguna ruta: vuelven a pendiente.
UPDATE public.orders o
SET delivery_status = NULL
WHERE o.delivery_status = 'assigned'
  AND o.route_id IS NULL
  AND NOT EXISTS (
      SELECT 1 FROM public.route_items ri
      WHERE ri.order_id = o.id AND ri.status = 'pending'
  );

-- Historial de intentos previos.
UPDATE public.route_items SET failure_reason = 'client_closed' WHERE status = 'closed' AND failure_reason IS NULL;

UPDATE public.dispatch_queue_items q
SET attempt_count = a.attempts, last_failure_reason = 'client_closed', last_failure_at = a.last_at
FROM (
    SELECT order_id, count(*)::integer AS attempts, max(delivered_at) AS last_at
    FROM public.route_items WHERE status = 'closed' GROUP BY order_id
) a
WHERE a.order_id = q.order_id AND q.attempt_count = 0;

-- Coordenadas de los despachos aun abiertos: se toma la de la ficha si el envio va a esa
-- direccion y es confiable; si no, queda vacia para ubicarla desde Despacho.
UPDATE public.dispatch_queue_items q
SET client_lat_snapshot = CASE WHEN x.ok THEN x.lat END,
    client_lng_snapshot = CASE WHEN x.ok THEN x.lng END
FROM (
    SELECT q2.id, c.lat::numeric AS lat, c.lng::numeric AS lng,
           lower(btrim(coalesce(q2.client_address_snapshot, ''))) = lower(btrim(coalesce(c.address, '')))
           AND public.dispatch_coord_is_reliable(c.lat::numeric, c.lng::numeric) AS ok
    FROM public.dispatch_queue_items q2
    JOIN public.clients c ON c.id = q2.client_id
    WHERE q2.status IN ('queued', 'routed')
) x
WHERE x.id = q.id;

-- ---------------------------------------------------------------------------
-- Accesos
-- ---------------------------------------------------------------------------

DO $$
DECLARE
    v_function text;
BEGIN
    FOREACH v_function IN ARRAY ARRAY[
        'complete_delivery(uuid, text, text, text, numeric, numeric, numeric, text, timestamptz)',
        'record_failed_delivery(uuid, text, text, text, numeric, numeric, numeric, timestamptz)',
        'mark_delivery_route_item_closed(uuid, text, timestamptz, double precision, double precision, text)',
        'replace_delivery_photo(uuid, text)',
        'get_driver_route(uuid)',
        'get_dispatch_route(uuid)',
        'get_dispatch_summary()',
        'get_dispatch_history(date, date, uuid, text, text, integer, integer)',
        'get_my_delivery_status(uuid)',
        'start_delivery_routes(uuid[])',
        'finish_delivery_route(uuid)',
        'close_delivery_route(uuid)',
        'remove_route_item(uuid)',
        'add_orders_to_route(uuid, uuid[])',
        'reorder_route_items(uuid, uuid[])',
        'update_delivery_route(uuid, text, uuid, date)',
        'delete_delivery_route(uuid)',
        'cancel_dispatch_item(uuid, text)',
        'requeue_dispatch_item(uuid)',
        'create_dispatch_routes_from_queue(jsonb, date)'
    ] LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon', v_function);
        EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated', v_function);
    END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';
