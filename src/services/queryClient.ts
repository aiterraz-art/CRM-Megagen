import { QueryClient } from '@tanstack/react-query';
import { supabase } from './supabase';

/**
 * Cliente de react-query de la aplicacion.
 *
 * Las pantallas que cargan datos con useQuery comparten este cache: al volver a una
 * pantalla se muestra al instante lo ya cargado mientras se actualiza por detras, y una
 * respuesta antigua nunca reemplaza a una mas nueva (cada consulta tiene una sola
 * peticion en curso por clave).
 */

/** Errores que no tiene sentido reintentar: permisos, datos invalidos, recurso inexistente. */
const isNonRetryableError = (error: unknown) => {
    const candidate = error as { code?: string; status?: number } | null;
    const code = String(candidate?.code || '');
    const status = Number(candidate?.status || 0);
    // PGRST*: errores de PostgREST (consulta mal formada, sin permiso, etc.).
    // 42501: permiso denegado en Postgres. 4xx: error del cliente.
    return code.startsWith('PGRST') || code === '42501' || (status >= 400 && status < 500);
};

export const createQueryClient = () => new QueryClient({
    defaultOptions: {
        queries: {
            // Durante 30 s se reutiliza lo cargado sin volver a pedirlo.
            staleTime: 30_000,
            // Un reintento ante fallas de red; los errores de permisos o datos no se reintentan.
            retry: (failureCount, error) => failureCount < 1 && !isNonRetryableError(error),
            // La app ya tiene su propio refresco al volver a la pestana; evitar duplicarlo.
            refetchOnWindowFocus: false,
        },
    },
});

export const queryClient = createQueryClient();

// En un equipo compartido, lo que vio un usuario no debe quedar en memoria para el siguiente.
supabase.auth.onAuthStateChange((event) => {
    if (event === 'SIGNED_OUT') queryClient.clear();
});
