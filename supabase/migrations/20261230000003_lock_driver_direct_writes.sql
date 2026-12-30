-- El repartidor deja de escribir directamente sobre pedidos, rutas e items.
--
-- Estas politicas le permitian cambiar cualquier columna de los pedidos de su ruta, incluidos
-- montos y estado. Desde 20261230000001 todo lo que registra pasa por funciones.
--
-- APLICAR SOLO cuando los repartidores ya usen la app nueva: la version anterior escribe
-- directo y, sin estas politicas, sus entregas se perderian sin mostrar error.

DROP POLICY IF EXISTS "Drivers update assigned route orders" ON public.orders;
DROP POLICY IF EXISTS "Drivers update status" ON public.delivery_routes;
DROP POLICY IF EXISTS "Drivers update items" ON public.route_items;

NOTIFY pgrst, 'reload schema';
