import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { supabase } from '../../services/supabase';
import type { Database } from '../../types/supabase';

type Client = Database['public']['Tables']['clients']['Row'];
type ReadonlyClientSearchResult = Database['public']['Functions']['search_clients_readonly']['Returns'][number];

/** Parametros de search_clients_paged: la busqueda, los filtros y la pagina se resuelven en la base. */
export type ClientSearchParams = {
    p_actor_id: string | null;
    p_can_view_all: boolean;
    p_portfolio_tab: string;
    p_view_mode: string;
    p_search: string;
    p_client_type: string;
    p_neglect: string;
    p_seller: string;
    p_limit: number;
    p_offset: number;
};

type ClientSearchRow = {
    client: Client;
    last_activity_days: number;
    total_count: number;
    in_risk_count: number;
    with_coordinates_count: number;
    mine_count: number;
};

export type ClientPageTotals = { total: number; inRisk: number; withCoordinates: number; mine: number };

export type ClientPage = {
    clients: Client[];
    /** Dias sin actividad de cada cliente de la pagina. */
    daysById: Record<string, number>;
    /** Calculados sobre todo el conjunto filtrado, no solo sobre la pagina. */
    totals: ClientPageTotals;
};

export const EMPTY_CLIENT_TOTALS: ClientPageTotals = { total: 0, inRisk: 0, withCoordinates: 0, mine: 0 };

export const fetchClientPage = async (params: ClientSearchParams): Promise<ClientPage> => {
    const { data, error } = await supabase.rpc('search_clients_paged', params);
    if (error) throw error;

    const rows = (data || []) as unknown as ClientSearchRow[];
    const daysById: Record<string, number> = {};
    rows.forEach((row) => {
        if (row.client?.id) daysById[row.client.id] = row.last_activity_days;
    });

    return {
        clients: rows.map((row) => row.client),
        daysById,
        totals: {
            total: Number(rows[0]?.total_count || 0),
            inRisk: Number(rows[0]?.in_risk_count || 0),
            withCoordinates: Number(rows[0]?.with_coordinates_count || 0),
            mine: Number(rows[0]?.mine_count || 0),
        },
    };
};

/** Prefijo comun de las paginas de cartera: invalidarlo refresca la pagina visible. */
export const CLIENTS_PAGE_QUERY_ROOT = 'clients-page';

export const clientsPageQueryKey = (params: ClientSearchParams) => [CLIENTS_PAGE_QUERY_ROOT, params] as const;

export const useClientsPage = (params: ClientSearchParams) =>
    useQuery({
        queryKey: clientsPageQueryKey(params),
        queryFn: () => fetchClientPage(params),
        enabled: Boolean(params.p_actor_id),
        // Al cambiar de pagina o filtro se mantiene la lista anterior hasta que llega la nueva.
        placeholderData: keepPreviousData,
    });

/**
 * Coincidencias de la busqueda en carteras ajenas, solo para consulta.
 * Solo aplica a quien no ve todas las carteras y con al menos 2 caracteres.
 */
export const useReadonlyClientSearch = (term: string, enabled: boolean) =>
    useQuery({
        queryKey: ['clients-readonly-search', term],
        queryFn: async (): Promise<ReadonlyClientSearchResult[]> => {
            const { data, error } = await supabase.rpc('search_clients_readonly', { p_search: term });
            if (error) throw error;
            return data || [];
        },
        enabled: enabled && term.length >= 2,
    });
