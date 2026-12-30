import { supabase } from './supabase';
import type { DriverRoute } from '../utils/dispatch';
import { isTransientError } from './outboxCore';

const cacheKey = (driverId: string) => `crm_driver_routes:${driverId}`;

/**
 * Rutas abiertas del repartidor. Guarda la ultima copia para poder ver las direcciones y
 * registrar entregas cuando no hay senal; `fromCache` avisa que puede no estar al dia.
 */
export const fetchDriverRoutes = async (driverId: string): Promise<{ routes: DriverRoute[]; fromCache: boolean }> => {
    const { data, error, status } = await supabase.rpc('get_driver_route', { p_driver_id: driverId });
    if (!error) {
        const routes = (data || []) as DriverRoute[];
        try {
            window.localStorage.setItem(cacheKey(driverId), JSON.stringify(routes));
        } catch {
            // Sin copia local la app sigue funcionando con senal.
        }
        return { routes, fromCache: false };
    }

    if (isTransientError({ message: error.message, code: error.code, status })) {
        const cached = window.localStorage.getItem(cacheKey(driverId));
        if (cached) return { routes: JSON.parse(cached) as DriverRoute[], fromCache: true };
        throw new Error('Sin conexión. Conéctate una vez para descargar tu ruta.');
    }
    throw new Error(error.message);
};
