import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { supabase } from '../../services/supabase';
import { ID_FILTER_CHUNK_SIZE, chunkArray } from '../../utils/chunk';
import { getSellerDisplayName, type QuotationSellerDirectoryRow } from '../../components/quotations/quotationHelpers';

/**
 * Pagina de cotizaciones de la pantalla Cotizaciones.
 *
 * La base resuelve busqueda, filtro de estado, orden y pagina (search_quotations_paged).
 * Despues se completan, solo para las cotizaciones de la pagina, el vendedor, la
 * ubicacion de creacion, la ultima autorizacion de descuento y el pedido vinculado.
 */

export type QuotationPageParams = {
    actorId: string | null;
    canViewAll: boolean;
    /** Estado en minuscula de la base, o 'All'. */
    status: string;
    search: string;
    page: number;
    pageSize: number;
};

export type QuotationPageTotals = {
    /** Coincidencias con el filtro y la busqueda (para paginar). */
    filtered: number;
    total: number;
    drafts: number;
    sent: number;
    approved: number;
    totalAmount: number;
    /** Aprobaciones de descuento pendientes del propio vendedor. */
    pendingMine: number;
};

export type QuotationPage = {
    quotations: any[];
    totals: QuotationPageTotals;
};

export const EMPTY_QUOTATION_TOTALS: QuotationPageTotals = {
    filtered: 0,
    total: 0,
    drafts: 0,
    sent: 0,
    approved: 0,
    totalAmount: 0,
    pendingMine: 0,
};

/**
 * Ejecuta una consulta filtrada por identificadores en bloques.
 *
 * Antes estas consultas enviaban los miles de identificadores de una sola vez. Con mas de
 * dos mil cotizaciones la URL supera los 70 KB y el servidor la rechaza, de modo que los
 * pedidos vinculados, las aprobaciones de descuento y las ubicaciones dejaban de cargarse.
 */
const fetchByIdChunks = async <T,>(
    ids: string[],
    runQuery: (chunk: string[]) => PromiseLike<{ data: T[] | null; error: any }>
): Promise<T[]> => {
    const chunkResults = await Promise.all(
        chunkArray(ids, ID_FILTER_CHUNK_SIZE).map((chunk) => runQuery(chunk))
    );

    const rows: T[] = [];
    for (const { data, error } of chunkResults) {
        if (error) throw error;
        if (data) rows.push(...data);
    }
    return rows;
};

export const fetchQuotationPage = async (params: QuotationPageParams): Promise<QuotationPage> => {
    // Las enviadas sin respuesta por demasiados dias pasan a perdidas antes de listar.
    try {
        await supabase.rpc('expire_stale_sent_quotations', { p_days: null });
    } catch (expireError) {
        console.warn('No se pudo ejecutar expiración automática de cotizaciones enviadas:', expireError);
    }

    const { data: pageRows, error: quotesError } = await supabase.rpc('search_quotations_paged', {
        p_actor_id: params.actorId,
        // Un vendedor queda acotado a sus propias cotizaciones.
        p_can_view_all: params.canViewAll,
        p_is_seller: !params.canViewAll,
        p_status: params.status,
        p_search: params.search,
        p_limit: params.pageSize,
        p_offset: Math.max(0, (params.page - 1) * params.pageSize)
    });

    if (quotesError) throw quotesError;

    const rows = (pageRows || []) as any[];
    const quotesData = rows.map((row) => row.quotation);

    // Los indicadores describen todo el ambito visible, sin aplicar el filtro
    // de estado ni la busqueda, que es como se comportaban antes de paginar.
    const totals: QuotationPageTotals = {
        filtered: Number(rows[0]?.total_count || 0),
        total: Number(rows[0]?.scope_total || 0),
        drafts: Number(rows[0]?.scope_drafts || 0),
        sent: Number(rows[0]?.scope_sent || 0),
        approved: Number(rows[0]?.scope_approved || 0),
        totalAmount: Number(rows[0]?.scope_total_amount || 0),
        pendingMine: Number(rows[0]?.pending_mine_count || 0)
    };
    // Manual Fetch for Auxiliary Data to avoid Join issues
    const sellerIds = Array.from(new Set(quotesData.map((q: any) => q.seller_id).filter(Boolean)));
    const sellerCatalogIds = Array.from(new Set(quotesData.map((q: any) => q.seller_catalog_id).filter(Boolean)));
    const quotationIds = quotesData.map((q: any) => q.id);

    const profilesMap: Record<string, any> = {};
    const sellerCatalogMap: Record<string, QuotationSellerDirectoryRow> = {};
    const locationsMap: Record<string, any> = {};
    const ordersByQuotationId: Record<string, any> = {};

    // Parallel fetches
    const promises = [];

    if (sellerIds.length > 0) {
        promises.push(
            fetchByIdChunks<any>(sellerIds, (chunk) =>
                supabase
                    .from('profiles')
                    .select('id, email, full_name, role')
                    .in('id', chunk)
            ).then((rows) => {
                rows.forEach((p) => profilesMap[p.id] = p);
            })
        );
    }

    if (sellerCatalogIds.length > 0) {
        promises.push(
            fetchByIdChunks<QuotationSellerDirectoryRow>(sellerCatalogIds, (chunk) =>
                supabase
                    .from('quotation_sellers')
                    .select('id, name, email, linked_profile_id, active, created_at, created_by, updated_at')
                    .in('id', chunk)
            ).then((rows) => {
                rows.forEach((seller) => {
                    sellerCatalogMap[seller.id] = seller;
                });
            })
        );
    }

    if (quotationIds.length > 0) {
        promises.push(
            fetchByIdChunks<any>(quotationIds, (chunk) =>
                supabase
                    .from('seller_locations')
                    .select('quotation_id, lat, lng')
                    .in('quotation_id', chunk)
            ).then((rows) => {
                rows.forEach((l) => locationsMap[l.quotation_id] = l);
            })
        );
        promises.push(
            // Cada bloque llega ordenado de mas reciente a mas antigua y los
            // bloques no comparten identificadores, de modo que conservar la
            // primera aparicion sigue dando la aprobacion mas reciente.
            fetchByIdChunks<any>(quotationIds, (chunk) =>
                supabase
                    .from('approval_requests')
                    .select('id, entity_id, status, approval_type, requested_at, payload')
                    .eq('approval_type', 'extra_discount')
                    .in('entity_id', chunk)
                    .order('requested_at', { ascending: false })
            ).then((rows) => {
                rows.forEach((a: any) => {
                    if (!a.entity_id) return;
                    if (!locationsMap[`approval-${a.entity_id}`]) {
                        locationsMap[`approval-${a.entity_id}`] = a;
                    }
                });
            })
        );
        promises.push(
            fetchByIdChunks<any>(quotationIds, (chunk) =>
                supabase
                    .from('orders')
                    .select('id, folio, quotation_id, status')
                    .in('quotation_id', chunk)
            ).then((rows) => {
                rows.forEach((order) => {
                    if (String(order.status || '').toLowerCase() === 'cancelled') return;
                    if (!order.quotation_id || ordersByQuotationId[order.quotation_id]) return;
                    ordersByQuotationId[order.quotation_id] = order;
                });
            })
        );
    }

    await Promise.all(promises);

    const formattedData = quotesData.map((q: any) => {
        const sellerProfile = profilesMap[q.seller_id];
        const directorySeller = q.seller_catalog_id ? sellerCatalogMap[q.seller_catalog_id] : null;
        const loc = locationsMap[q.id];
        const linkedOrder = ordersByQuotationId[q.id] || null;
        const isConverted = Boolean(linkedOrder?.id || q.status === 'approved');
        // Handle both object and array join formats
        const client = Array.isArray(q.clients) ? q.clients[0] : q.clients;

        return {
            ...q,
            client: client,
            seller: sellerProfile,
            client_name: client?.name || 'Unknown Client',
            client_address: client?.address || client?.comuna || 'Sin Dirección',
            client_phone: client?.phone || 'Sin Teléfono',
            client_email: client?.email || 'Sin Correo',
            client_contact: client?.purchase_contact || 'Sin Nombre de Contacto',
            client_giro: client?.giro || '',
            client_comuna: client?.comuna || '',
            seller_email: q.seller_email_snapshot || directorySeller?.email || sellerProfile?.email || 'N/A',
            seller_name: q.seller_name_snapshot || directorySeller?.name || getSellerDisplayName(sellerProfile),
            seller_role: sellerProfile?.role || null,
            seller_catalog: directorySeller,
            linked_order_id: linkedOrder?.id || null,
            linked_order_folio: linkedOrder?.folio || null,
            linked_order_status: linkedOrder?.status || null,
            has_order: isConverted,
            location: loc || null,
            items: typeof q.items === 'string' ? (() => { try { return JSON.parse(q.items) } catch { return [] } })() : (q.items || []),
            discount_approval: locationsMap[`approval-${q.id}`] || null
        };
    });

    return { quotations: formattedData, totals };
};

/** Prefijo comun de las paginas de cotizaciones: invalidarlo refresca la pagina visible. */
export const QUOTATIONS_PAGE_QUERY_ROOT = 'quotations-page';

export const quotationsPageQueryKey = (params: QuotationPageParams) => [QUOTATIONS_PAGE_QUERY_ROOT, params] as const;

export const useQuotationsPage = (params: QuotationPageParams) =>
    useQuery({
        queryKey: quotationsPageQueryKey(params),
        queryFn: () => fetchQuotationPage(params),
        enabled: Boolean(params.actorId),
        // Al cambiar de pagina, filtro o busqueda se mantiene la lista anterior hasta que llega la nueva.
        placeholderData: keepPreviousData,
    });
