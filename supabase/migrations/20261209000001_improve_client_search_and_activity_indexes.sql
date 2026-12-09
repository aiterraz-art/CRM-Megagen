-- Modulo de clientes: busqueda mas tolerante e indices para el calculo de actividad.
--
-- 1. search_clients_paged
--    La busqueda comparaba el texto tal cual, de modo que un RUT escrito con puntos
--    ("76.123.456-7") no encontraba al cliente guardado como "76123456-7", y no habia
--    forma de buscar por comuna, email o telefono. Se reemplaza en sitio, con la misma
--    firma y tipo de retorno, para no dejar la pantalla sin funcion durante el despliegue.
--
-- 2. Indices por client_id en orders y call_logs
--    vw_client_last_activity agrega la ultima cotizacion, pedido, llamada, correo,
--    WhatsApp y visita de cada cliente, y search_clients_paged la consulta en cada
--    pagina y filtro. quotations, visits, email_logs y lead_message_logs ya tienen
--    indice por client_id; orders y call_logs no, y ademas los usan la ficha del
--    cliente y la cobranza. Antes de crearlos, comprobar que no existan con otro nombre:
--
--      SELECT tablename, indexdef FROM pg_indexes
--      WHERE schemaname = 'public' AND tablename IN ('orders', 'call_logs')
--        AND indexdef ILIKE '%(client_id%';
--
-- Aplicar en ambas instancias (Megagen y 3Dental) como supabase_admin.

CREATE INDEX IF NOT EXISTS idx_orders_client_id ON public.orders (client_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_call_logs_client_id ON public.call_logs (client_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.search_clients_paged(
    p_actor_id uuid,
    p_can_view_all boolean DEFAULT false,
    p_portfolio_tab text DEFAULT 'portfolio',
    p_view_mode text DEFAULT 'all',
    p_search text DEFAULT '',
    p_client_type text DEFAULT 'all',
    p_neglect text DEFAULT 'all',
    p_seller text DEFAULT 'all',
    p_limit integer DEFAULT 25,
    p_offset integer DEFAULT 0
)
-- Los totales se calculan sobre el conjunto filtrado completo, no sobre la pagina, para
-- que los indicadores de la pantalla sigan significando lo mismo que antes de paginar.
RETURNS TABLE (
    client jsonb,
    last_activity_days integer,
    total_count bigint,
    in_risk_count bigint,
    with_coordinates_count bigint,
    mine_count bigint
)
-- SECURITY INVOKER por omision: RLS sigue decidiendo que filas alcanza cada rol, igual
-- que cuando la consulta se armaba desde el navegador.
LANGUAGE sql
STABLE
AS $$
WITH settings AS (
    SELECT
        coalesce(s.active_warning_days, 15) AS active_warning_days,
        coalesce(s.active_critical_days, 30) AS active_critical_days,
        coalesce(s.prospect_warning_days, 15) AS prospect_warning_days,
        coalesce(s.prospect_critical_days, 30) AS prospect_critical_days,
        coalesce(s.pool_reassignment_days, 30) AS pool_reassignment_days
    FROM public.client_followup_settings s
    WHERE s.id = 'default'
),
effective_settings AS (
    SELECT * FROM settings
    UNION ALL
    SELECT 15, 30, 15, 30, 30
    WHERE NOT EXISTS (SELECT 1 FROM settings)
),
scored AS (
    SELECT
        c.*,
        (lower(coalesce(c.status, '')) = 'prospect'
            OR lower(coalesce(c.status, '')) LIKE 'prospect\_%') AS is_prospect,
        CASE
            WHEN greatest(
                coalesce(c.last_visit_date, '-infinity'::timestamptz),
                coalesce(a.last_quotation_at, '-infinity'::timestamptz),
                coalesce(a.last_order_at, '-infinity'::timestamptz),
                coalesce(a.last_call_at, '-infinity'::timestamptz),
                coalesce(a.last_email_at, '-infinity'::timestamptz),
                coalesce(a.last_whatsapp_at, '-infinity'::timestamptz),
                coalesce(c.created_at, '-infinity'::timestamptz)
            ) = '-infinity'::timestamptz THEN 999
            ELSE greatest(0, floor(extract(epoch FROM (
                now() - greatest(
                    coalesce(c.last_visit_date, '-infinity'::timestamptz),
                    coalesce(a.last_quotation_at, '-infinity'::timestamptz),
                    coalesce(a.last_order_at, '-infinity'::timestamptz),
                    coalesce(a.last_call_at, '-infinity'::timestamptz),
                    coalesce(a.last_email_at, '-infinity'::timestamptz),
                    coalesce(a.last_whatsapp_at, '-infinity'::timestamptz),
                    coalesce(c.created_at, '-infinity'::timestamptz)
                )
            )) / 86400)::int)
        END AS days
    FROM public.clients c
    LEFT JOIN public.vw_client_last_activity a ON a.client_id = c.id
),
filtered AS (
    SELECT s.*
    FROM scored s
    CROSS JOIN effective_settings es
    WHERE
        -- Busqueda por nombre, RUT, direccion, comuna, email o telefono
        (
            coalesce(btrim(p_search), '') = ''
            OR s.name ILIKE '%' || btrim(p_search) || '%'
            OR coalesce(s.rut, '') ILIKE '%' || btrim(p_search) || '%'
            OR coalesce(s.address, '') ILIKE '%' || btrim(p_search) || '%'
            OR coalesce(s.comuna, '') ILIKE '%' || btrim(p_search) || '%'
            OR coalesce(s.email, '') ILIKE '%' || btrim(p_search) || '%'
            -- RUT escrito con o sin puntos ni guion: "76.123.456-7" encuentra "76123456-7".
            OR (
                length(regexp_replace(p_search, '[^0-9kK]', '', 'g')) >= 3
                AND regexp_replace(coalesce(s.rut, ''), '[^0-9kK]', '', 'g')
                    ILIKE '%' || regexp_replace(p_search, '[^0-9kK]', '', 'g') || '%'
            )
            -- Telefono por sus digitos, sin importar espacios, guiones ni "+56".
            OR (
                length(regexp_replace(p_search, '[^0-9]', '', 'g')) >= 6
                AND regexp_replace(coalesce(s.phone, ''), '[^0-9]', '', 'g')
                    LIKE '%' || regexp_replace(p_search, '[^0-9]', '', 'g') || '%'
            )
        )
        -- Filtro por vendedor, disponible solo para quien ve toda la cartera
        AND (
            NOT p_can_view_all
            OR p_seller = 'all'
            OR (p_seller = '__unassigned__' AND s.created_by IS NULL)
            OR (p_seller <> '__unassigned__' AND s.created_by::text = p_seller)
        )
        -- Un cliente archivado deja de contar como cartera y solo se ve en su pestaña.
        AND (
            CASE WHEN p_portfolio_tab = 'archived'
                 THEN s.archived_at IS NOT NULL
                 ELSE s.archived_at IS NULL END
        )
        AND (
            CASE
                WHEN p_portfolio_tab = 'pool' THEN
                    -- Bolsa de prospectos abandonados, disponible para reasignar.
                    -- La lista de estados reproduce la que acotaba la consulta anterior:
                    -- un estado nuevo de prospecto no debe entrar aqui sin decidirlo.
                    lower(coalesce(s.status, '')) IN (
                        'prospect', 'prospect_new', 'prospect_contacted', 'prospect_evaluating'
                    )
                    AND s.days >= es.pool_reassignment_days
                WHEN p_can_view_all THEN
                    (p_view_mode = 'all' OR s.created_by = p_actor_id)
                    AND (
                        p_client_type = 'all'
                        OR (p_client_type = 'active' AND NOT s.is_prospect)
                        OR (p_client_type = 'prospect' AND s.is_prospect)
                    )
                    AND (
                        p_neglect = 'all'
                        OR s.days >= CASE WHEN s.is_prospect
                            THEN es.prospect_warning_days
                            ELSE es.active_warning_days END
                    )
                ELSE
                    s.created_by = p_actor_id
                    AND (
                        p_client_type = 'all'
                        OR (p_client_type = 'active' AND NOT s.is_prospect)
                        OR (p_client_type = 'prospect' AND s.is_prospect)
                    )
                    AND (
                        p_neglect = 'all'
                        OR s.days >= CASE WHEN s.is_prospect
                            THEN es.prospect_warning_days
                            ELSE es.active_warning_days END
                    )
            END
        )
)
SELECT
    to_jsonb(f) - 'is_prospect' - 'days' AS client,
    f.days AS last_activity_days,
    count(*) OVER () AS total_count,
    count(*) FILTER (
        WHERE f.days >= CASE WHEN f.is_prospect
            THEN (SELECT prospect_warning_days FROM effective_settings)
            ELSE (SELECT active_warning_days FROM effective_settings) END
    ) OVER () AS in_risk_count,
    count(*) FILTER (WHERE f.lat IS NOT NULL AND f.lng IS NOT NULL) OVER () AS with_coordinates_count,
    count(*) FILTER (WHERE f.created_by = p_actor_id) OVER () AS mine_count
FROM filtered f
ORDER BY f.name
LIMIT greatest(1, least(coalesce(p_limit, 25), 200))
OFFSET greatest(0, coalesce(p_offset, 0));
$$;

NOTIFY pgrst, 'reload schema';
