-- Registro de notificaciones push que reasigna el dispositivo a quien inicia sesion.
--
-- push_subscriptions tiene un registro por dispositivo (endpoint unico) y su regla de
-- actualizacion solo permite tocar registros propios. En un equipo compartido, cuando otro
-- usuario iniciaba sesion, el upsert del navegador chocaba con el registro del anterior y se
-- rechazaba (403, 8 de 223 registros en una semana en Megagen): el nuevo usuario no recibia
-- sus avisos y los del anterior seguian llegando a un equipo que ya usa otra persona.
--
-- Esta funcion guarda el dispositivo a nombre de quien la llama, reemplazando al usuario
-- anterior si lo habia. Solo puede hacerlo quien tiene el endpoint, que el navegador genera
-- para ese dispositivo y no se expone a otros usuarios.

CREATE OR REPLACE FUNCTION public.register_push_subscription(
    p_endpoint text,
    p_p256dh text,
    p_auth text,
    p_user_agent text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_actor uuid := auth.uid();
BEGIN
    IF v_actor IS NULL THEN
        RAISE EXCEPTION 'Se requiere una sesion activa' USING ERRCODE = '42501';
    END IF;

    IF coalesce(btrim(p_endpoint), '') = '' OR coalesce(btrim(p_p256dh), '') = '' OR coalesce(btrim(p_auth), '') = '' THEN
        RAISE EXCEPTION 'Suscripcion push incompleta' USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.push_subscriptions (user_id, endpoint, p256dh, auth, user_agent, last_seen_at, updated_at)
    VALUES (v_actor, p_endpoint, p_p256dh, p_auth, p_user_agent, now(), now())
    ON CONFLICT (endpoint) DO UPDATE
        SET user_id = EXCLUDED.user_id,
            p256dh = EXCLUDED.p256dh,
            auth = EXCLUDED.auth,
            user_agent = EXCLUDED.user_agent,
            last_seen_at = EXCLUDED.last_seen_at,
            updated_at = EXCLUDED.updated_at;
END;
$$;

REVOKE ALL ON FUNCTION public.register_push_subscription(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.register_push_subscription(text, text, text, text) TO authenticated;

NOTIFY pgrst, 'reload schema';
