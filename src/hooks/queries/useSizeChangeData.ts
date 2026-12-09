import { useQuery } from '@tanstack/react-query';
import { supabase } from '../../services/supabase';
import type { Database } from '../../types/supabase';

export type SizeChangeRequestRow = Database['public']['Tables']['size_change_requests']['Row'];
export type SizeChangeRequestItemRow = Database['public']['Tables']['size_change_request_items']['Row'];
// Solo se piden id, nombre, correo, rol y estado; el tipo completo se conserva por compatibilidad.
export type SizeChangeProfileRow = Database['public']['Tables']['profiles']['Row'];

export type SizeChangeData = {
    requests: SizeChangeRequestRow[];
    items: SizeChangeRequestItemRow[];
    profiles: SizeChangeProfileRow[];
};

/** Solicitudes de cambio de medida con sus lineas y los perfiles para mostrar nombres. */
export const fetchSizeChangeData = async (): Promise<SizeChangeData> => {
    // Clientes e inventario no se descargan completos: el formulario los busca.
    const [requestsRes, itemsRes, profilesRes] = await Promise.all([
        supabase.from('size_change_requests').select('*').order('created_at', { ascending: false }),
        supabase.from('size_change_request_items').select('*'),
        supabase.from('profiles').select('id, full_name, email, role, status').order('full_name'),
    ]);

    if (requestsRes.error) throw requestsRes.error;
    if (itemsRes.error) throw itemsRes.error;
    if (profilesRes.error) throw profilesRes.error;

    return {
        requests: (requestsRes.data || []) as SizeChangeRequestRow[],
        items: (itemsRes.data || []) as SizeChangeRequestItemRow[],
        profiles: (profilesRes.data || []) as SizeChangeProfileRow[],
    };
};

/** La clave incluye al usuario: lo que ve cada uno depende de sus permisos (RLS). */
export const sizeChangeQueryKey = (userId: string | null | undefined) => ['size-changes', userId ?? 'anon'] as const;

export const useSizeChangeData = (userId: string | null | undefined, enabled: boolean) =>
    useQuery({
        queryKey: sizeChangeQueryKey(userId),
        queryFn: fetchSizeChangeData,
        enabled: enabled && Boolean(userId),
    });
