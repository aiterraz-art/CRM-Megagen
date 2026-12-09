-- Candidatos a cliente duplicado: fichas que comparten RUT o nombre.
--
-- La deteccion de duplicados ahora se basa en el RUT: mismo RUT es el mismo cliente, y RUT
-- distintos son clientes distintos aunque se llamen igual. Solo cuando falta el RUT se
-- compara por nombre mas otro dato. La pantalla de Clientes trae estos candidatos y decide
-- en el navegador (utils/clientDuplicates.ts).
--
-- vw_client_duplicate_names solo agrupaba por nombre, de modo que dos fichas con el mismo RUT
-- escrito distinto (con o sin puntos, con ceros a la izquierda) no llegaban a compararse.
-- El indice unico clients_rut_key compara el texto tal cual, asi que no lo impide.
--
-- SECURITY INVOKER: RLS sigue decidiendo que clientes ve cada rol.

CREATE OR REPLACE FUNCTION public.normalize_client_rut(value text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
    -- Mismo formato que normalizeRut en utils/clientDuplicates.ts: sin puntos ni ceros a la
    -- izquierda, con guion y digito verificador en mayuscula. Vacio si no es un RUT.
    SELECT CASE
        WHEN length(s.clean) < 2 OR ltrim(left(s.clean, -1), '0') = '' THEN ''
        ELSE ltrim(left(s.clean, -1), '0') || '-' || right(s.clean, 1)
    END
    FROM (SELECT upper(regexp_replace(coalesce(value, ''), '[^0-9kK]', '', 'g')) AS clean) s;
$$;

CREATE OR REPLACE VIEW public.vw_client_duplicate_candidates AS
SELECT 'rut'::text AS match_kind, public.normalize_client_rut(c.rut) AS match_key, array_agg(c.id ORDER BY c.created_at) AS client_ids
FROM public.clients c
WHERE public.normalize_client_rut(c.rut) <> ''
GROUP BY public.normalize_client_rut(c.rut)
HAVING count(*) > 1
UNION ALL
SELECT 'name'::text, public.normalize_client_name(c.name), array_agg(c.id ORDER BY c.created_at)
FROM public.clients c
WHERE public.normalize_client_name(c.name) <> ''
GROUP BY public.normalize_client_name(c.name)
HAVING count(*) > 1;

ALTER VIEW public.vw_client_duplicate_candidates SET (security_invoker = on);

GRANT EXECUTE ON FUNCTION public.normalize_client_rut(text) TO authenticated;
GRANT SELECT ON public.vw_client_duplicate_candidates TO authenticated;

NOTIFY pgrst, 'reload schema';
