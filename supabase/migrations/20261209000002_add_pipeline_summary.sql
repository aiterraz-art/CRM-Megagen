-- Resumen del embudo de ventas calculado en la base.
--
-- La pantalla Pipeline descargaba todas las cotizaciones de la historia (~2.600, ~1,1 MB)
-- y dibujaba una tarjeta arrastrable por cada una, solo para mostrar en las columnas
-- "Ganado" y "Perdido" unos totales y los conteos de cada etapa. Ahora carga completas
-- solo las cotizaciones abiertas y las cerradas mas recientes; los conteos, montos y
-- avisos que antes salian de recorrer la lista completa los entrega esta funcion.
--
-- SECURITY INVOKER (por omision): RLS sigue decidiendo que cotizaciones ve cada rol.
--
-- Parametros (todos opcionales):
--   p_scope_seller_id    visibilidad: sin VIEW_ALL_TEAM_STATS el usuario solo ve lo suyo.
--   p_seller_id          filtro "Vendedor" de la pantalla.
--   p_from / p_to        filtro de fechas sobre created_at (limites ya en UTC).
--   p_min_amount         filtro "Monto minimo".
--   p_month_start/_end   mes en curso del navegador, para "Ganado mes".
--   p_pending_seller_id  vendedor cuyos cierres perdidos sin motivo se cuentan
--                        (sin filtros, igual que el aviso de la pantalla).
--
-- La etapa se deriva del estado igual que stageFromStatus() en Pipeline.tsx:
-- draft/vacio -> new, sent -> sent, approved -> won, rejected/cancelled -> lost,
-- cualquier otro -> new.

CREATE OR REPLACE FUNCTION public.get_pipeline_summary(
    p_scope_seller_id uuid DEFAULT NULL,
    p_seller_id uuid DEFAULT NULL,
    p_from timestamptz DEFAULT NULL,
    p_to timestamptz DEFAULT NULL,
    p_min_amount numeric DEFAULT NULL,
    p_month_start timestamptz DEFAULT NULL,
    p_month_end timestamptz DEFAULT NULL,
    p_pending_seller_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE sql
STABLE
AS $$
WITH scoped AS (
    SELECT
        q.*,
        CASE lower(btrim(coalesce(q.status, '')))
            WHEN '' THEN 'new'
            WHEN 'draft' THEN 'new'
            WHEN 'sent' THEN 'sent'
            WHEN 'approved' THEN 'won'
            WHEN 'rejected' THEN 'lost'
            WHEN 'cancelled' THEN 'lost'
            ELSE 'new'
        END AS pipeline_stage
    FROM public.quotations q
    WHERE p_scope_seller_id IS NULL OR q.seller_id = p_scope_seller_id
),
filtered AS (
    SELECT *
    FROM scoped s
    WHERE (p_seller_id IS NULL OR s.seller_id = p_seller_id)
      AND (p_from IS NULL OR s.created_at >= p_from)
      AND (p_to IS NULL OR s.created_at <= p_to)
      AND (p_min_amount IS NULL OR p_min_amount <= 0 OR coalesce(s.total_amount, 0) >= p_min_amount)
),
stage_totals AS (
    SELECT
        st.stage,
        count(f.id) AS quote_count,
        coalesce(sum(coalesce(f.total_amount, 0)), 0) AS total_amount
    FROM (VALUES ('new'), ('sent'), ('won'), ('lost')) AS st(stage)
    LEFT JOIN filtered f ON f.pipeline_stage = st.stage
    GROUP BY st.stage
),
sellers AS (
    SELECT
        s.seller_id,
        coalesce(
            (array_agg(nullif(btrim(s.seller_name_snapshot), '') ORDER BY s.created_at DESC)
                FILTER (WHERE nullif(btrim(s.seller_name_snapshot), '') IS NOT NULL))[1],
            max(p.full_name),
            max(p.email),
            'Vendedor'
        ) AS seller_name
    FROM scoped s
    LEFT JOIN public.profiles p ON p.id = s.seller_id
    WHERE s.seller_id IS NOT NULL
    GROUP BY s.seller_id
)
SELECT jsonb_build_object(
    'stages', (
        SELECT jsonb_object_agg(stage, jsonb_build_object('count', quote_count, 'total', total_amount))
        FROM stage_totals
    ),
    'won_month', (
        SELECT coalesce(sum(coalesce(f.total_amount, 0)), 0)
        FROM filtered f
        WHERE f.pipeline_stage = 'won'
          AND p_month_start IS NOT NULL
          AND f.created_at >= p_month_start
          AND (p_month_end IS NULL OR f.created_at < p_month_end)
    ),
    'pending_lost_reasons', (
        SELECT count(*)
        FROM scoped s
        WHERE p_pending_seller_id IS NOT NULL
          AND s.seller_id = p_pending_seller_id
          AND s.pipeline_stage = 'lost'
          AND btrim(coalesce(s.lost_reason, '')) = ''
    ),
    'sellers', (
        SELECT coalesce(jsonb_agg(jsonb_build_object('id', seller_id, 'name', seller_name) ORDER BY seller_name), '[]'::jsonb)
        FROM sellers
    )
);
$$;

REVOKE ALL ON FUNCTION public.get_pipeline_summary(uuid, uuid, timestamptz, timestamptz, numeric, timestamptz, timestamptz, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_pipeline_summary(uuid, uuid, timestamptz, timestamptz, numeric, timestamptz, timestamptz, uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
