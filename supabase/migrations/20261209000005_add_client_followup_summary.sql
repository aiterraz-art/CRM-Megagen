-- Resumen de seguimiento de cartera para el Dashboard.
--
-- El Dashboard descargaba en cada carga la ultima actividad de toda la cartera (~1.080
-- filas, ~280 KB; 31 MB en una semana) solo para mostrar cuatro datos. Esta funcion
-- calcula esos datos en la base con la misma regla que usaba la pantalla:
--   - ultima actividad = la mas reciente entre visita completada, pedido, cotizacion,
--     llamada, correo y WhatsApp enviado (vw_client_last_activity);
--   - "enfriandose": tuvo actividad y lleva entre active_warning_days (por defecto 15) y
--     p_window_days (por defecto 60) dias sin contacto; se ordena por facturacion historica
--     y luego por dias sin contacto, y se devuelve el primero ("el mas valioso");
--   - "nunca contactados": sin ninguna actividad;
--   - "dormidos": tuvo actividad y lleva mas de p_window_days dias sin contacto.
-- Solo cuenta clientes no archivados; sin VIEW_ALL_CLIENTS, solo los del propio vendedor.
--
-- SECURITY INVOKER (por omision): RLS sigue decidiendo que clientes ve cada rol.

CREATE OR REPLACE FUNCTION public.get_client_followup_summary(
    p_actor_id uuid,
    p_view_all boolean DEFAULT false,
    p_window_days integer DEFAULT 60
)
RETURNS jsonb
LANGUAGE sql
STABLE
AS $$
WITH settings AS (
    SELECT coalesce(
        (SELECT nullif(s.active_warning_days, 0) FROM public.client_followup_settings s WHERE s.id = 'default'),
        15
    ) AS warning_days
),
scoped AS (
    SELECT c.id, c.name
    FROM public.clients c
    WHERE c.archived_at IS NULL
      AND (p_view_all OR c.created_by = p_actor_id)
),
activity AS (
    SELECT
        s.id,
        s.name,
        coalesce(a.lifetime_amount, 0) AS lifetime_amount,
        greatest(a.last_visit_at, a.last_order_at, a.last_quotation_at, a.last_call_at, a.last_email_at, a.last_whatsapp_at) AS last_activity_at
    FROM scoped s
    LEFT JOIN public.vw_client_last_activity a ON a.client_id = s.id
),
classified AS (
    SELECT
        a.*,
        CASE WHEN a.last_activity_at IS NULL THEN NULL
             ELSE floor(extract(epoch FROM (now() - a.last_activity_at)) / 86400)::integer
        END AS days_since
    FROM activity a
),
at_risk AS (
    SELECT c.*
    FROM classified c, settings
    WHERE c.days_since IS NOT NULL
      AND c.days_since >= settings.warning_days
      AND c.days_since <= p_window_days
)
SELECT jsonb_build_object(
    'warning_days', (SELECT warning_days FROM settings),
    'at_risk_count', (SELECT count(*) FROM at_risk),
    'top_at_risk', (
        SELECT jsonb_build_object(
            'id', r.id,
            'name', r.name,
            'lifetime_amount', r.lifetime_amount,
            'days_since', r.days_since
        )
        FROM at_risk r
        ORDER BY r.lifetime_amount DESC, r.days_since DESC
        LIMIT 1
    ),
    'never_contacted_count', (SELECT count(*) FROM classified WHERE last_activity_at IS NULL),
    'dormant_count', (SELECT count(*) FROM classified WHERE days_since > p_window_days)
);
$$;

REVOKE ALL ON FUNCTION public.get_client_followup_summary(uuid, boolean, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_client_followup_summary(uuid, boolean, integer) TO authenticated;

NOTIFY pgrst, 'reload schema';
