-- Acelera Cobranzas y la lista de Cotizaciones sin cambiar quien ve que.
--
-- 1) Regla de lectura de collections_pending.
--    La regla llamaba a can_see_collection(seller_id, seller_email) por cada fila: en cada
--    llamada volvia a leer el perfil del usuario y a revisar dos permisos. Con ~1.300 filas
--    el historial de pagos tardaba 300-400 ms para un usuario de la app frente a 10 ms sin
--    la regla. Ahora el perfil y los permisos se resuelven una vez por consulta (subconsultas
--    "(SELECT ...)", que Postgres evalua una sola vez) y cada fila solo compara valores.
--    La logica es la misma que can_see_collection, que se conserva para otros usos:
--      - VIEW_ALL_COLLECTIONS ve todo;
--      - VIEW_COLLECTIONS ve lo propio: vendedor asignado o el mismo correo (sin espacios
--        ni mayusculas), siempre que el perfil tenga correo;
--      - sin sesion o sin permisos, nada.
--
-- 2) Indice para la ultima autorizacion de descuento de cada cotizacion.
--    search_quotations_paged busca, por cada cotizacion visible, su ultima solicitud
--    extra_discount. Sin indice era un recorrido completo de approval_requests por cada
--    cotizacion (~975.000 recorridos en dos semanas); con el indice la lista de un
--    administrador pasa de ~130 ms a ~22 ms.

CREATE OR REPLACE FUNCTION public.current_profile_email_normalized()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
    SELECT nullif(lower(btrim(coalesce(p.email, ''))), '')
    FROM public.profiles p
    WHERE p.id = auth.uid();
$$;

REVOKE ALL ON FUNCTION public.current_profile_email_normalized() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.current_profile_email_normalized() TO authenticated;

DROP POLICY IF EXISTS collections_pending_select ON public.collections_pending;
CREATE POLICY collections_pending_select ON public.collections_pending
    FOR SELECT
    TO authenticated
    USING (
        (SELECT auth.uid()) IS NOT NULL
        AND (
            (SELECT public.auth_user_has_permission('VIEW_ALL_COLLECTIONS'))
            OR (
                (SELECT public.auth_user_has_permission('VIEW_COLLECTIONS'))
                AND (
                    seller_id = (SELECT auth.uid())
                    OR (
                        seller_email IS NOT NULL
                        AND lower(btrim(seller_email)) = (SELECT public.current_profile_email_normalized())
                    )
                )
            )
        )
    );

CREATE INDEX IF NOT EXISTS idx_approval_requests_extra_discount_entity
    ON public.approval_requests (entity_id, requested_at DESC)
    WHERE approval_type = 'extra_discount';

ANALYZE public.approval_requests;

NOTIFY pgrst, 'reload schema';
