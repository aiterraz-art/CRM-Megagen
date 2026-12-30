-- El repartidor deja de escribir directamente sobre pedidos, rutas e items.
--
-- Las politicas "Drivers update ..." le permitian cambiar cualquier columna de los pedidos de su
-- ruta, incluidos montos y estado. Desde 20261230000001 todo lo que registra pasa por funciones.
--
-- Las politicas se conservan a proposito. Sin ellas, la escritura directa de una app antigua
-- afectaria 0 filas sin error y el telefono diria "entrega completada" sin haber guardado nada.
-- Con ellas la fila llega al trigger, que la rechaza con un mensaje que el repartidor si ve.
--
-- El efecto es el mismo que quitar las politicas: solo pasa quien cumple las demas
-- ("Update orders", "Managers all routes", "Managers all items"). Las funciones SECURITY DEFINER
-- y service_role no corren como "authenticated" y no se ven afectadas.

CREATE OR REPLACE FUNCTION public.reject_direct_driver_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_allowed boolean;
BEGIN
    IF current_user <> 'authenticated' THEN
        RETURN NEW;
    END IF;

    IF TG_TABLE_NAME = 'orders' THEN
        v_allowed := OLD.user_id = auth.uid()
            OR public.auth_user_has_permission('MANAGE_ALL_ORDERS');
    ELSE
        v_allowed := public.auth_user_has_permission('MANAGE_DISPATCH')
            OR public.auth_user_has_permission('MANAGE_COURIER_SHIPMENTS');
    END IF;

    IF v_allowed IS NOT TRUE THEN
        RAISE EXCEPTION 'No se guardo. Tu app esta desactualizada: cierrala, vuelve a abrirla con señal y registra de nuevo.'
            USING ERRCODE = '42501';
    END IF;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.reject_direct_driver_write() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS reject_direct_driver_write ON public.orders;
CREATE TRIGGER reject_direct_driver_write BEFORE UPDATE ON public.orders
    FOR EACH ROW EXECUTE FUNCTION public.reject_direct_driver_write();

DROP TRIGGER IF EXISTS reject_direct_driver_write ON public.delivery_routes;
CREATE TRIGGER reject_direct_driver_write BEFORE UPDATE ON public.delivery_routes
    FOR EACH ROW EXECUTE FUNCTION public.reject_direct_driver_write();

DROP TRIGGER IF EXISTS reject_direct_driver_write ON public.route_items;
CREATE TRIGGER reject_direct_driver_write BEFORE UPDATE ON public.route_items
    FOR EACH ROW EXECUTE FUNCTION public.reject_direct_driver_write();
