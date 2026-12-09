import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { supabase } from '../../services/supabase';

/**
 * Datos del embudo de ventas (pantalla Pipeline).
 *
 * Las cotizaciones abiertas se cargan completas; las ganadas y perdidas, solo las mas
 * recientes (limites ampliables). Conteos, montos, vendedores y avisos llegan del resumen
 * get_pipeline_summary, que se calcula en la base sobre el conjunto completo.
 */

export type PipelineQuotation = {
    id: string;
    client_id: string;
    seller_id?: string;
    seller_catalog_id?: string | null;
    seller_name?: string;
    seller_name_snapshot?: string | null;
    total_amount: number;
    stage: string;
    status?: string | null;
    sent_at?: string | null;
    comments?: string | null;
    lost_reason?: string | null;
    autoLostByNoResponse?: boolean;
    created_at: string;
    clients: any; // Supabase puede devolver objeto o arreglo segun la relacion
    folio: number;
};

export type PipelineSummary = {
    stages: Record<string, { count: number; total: number }>;
    won_month: number;
    pending_lost_reasons: number;
    sellers: Array<{ id: string; name: string }>;
};

export type PipelineData = {
    quotations: PipelineQuotation[];
    summary: PipelineSummary;
};

export type PipelineParams = {
    /** Sin permiso de ver todo el equipo, cada vendedor ve solo lo suyo. */
    scopeSellerId: string | null;
    /** Filtro "Vendedor" de la pantalla. */
    filterSellerId: string | null;
    /** Fechas YYYY-MM-DD del filtro, en hora local. */
    dateFrom: string;
    dateTo: string;
    minAmount: number;
    closedLimits: { won: number; lost: number };
    /** Vendedor cuyos cierres perdidos sin motivo se cuentan para el aviso. */
    pendingSellerId: string | null;
};

export const CLOSED_PAGE_SIZE = 50;

export const CLOSED_STATUSES_BY_STAGE: Record<'won' | 'lost', string[]> = {
    won: ['approved'],
    lost: ['rejected', 'cancelled'],
};

const QUOTATION_COLUMNS = `
    id,
    client_id,
    seller_id,
    seller_catalog_id,
    seller_name_snapshot,
    total_amount,
    status,
    sent_at,
    lost_reason,
    comments,
    created_at,
    folio,
    clients (name)
`;

/** La tabla no tiene columna de etapa: se deriva del estado de la cotizacion. */
export const stageFromStatus = (status: string | null | undefined): string => {
    const value = (status || '').toLowerCase().trim();
    if (!value || value === 'draft') return 'new';
    if (value === 'sent') return 'sent';
    if (value === 'approved') return 'won';
    if (value === 'rejected' || value === 'cancelled') return 'lost';
    return 'new';
};

export const statusFromStage = (stage: string): string => {
    if (stage === 'new') return 'draft';
    if (stage === 'sent') return 'sent';
    if (stage === 'won') return 'approved';
    if (stage === 'lost') return 'rejected';
    return 'draft';
};

export const hasAutoLostNoResponse = (comments: string | null | undefined): boolean => {
    const normalized = String(comments || '').toLowerCase();
    return normalized.includes('sin respuesta negociacion perdida');
};

/** Limites del mes en curso del navegador, para "Ganado mes". */
const currentMonthRange = (now = new Date()) => ({
    monthStart: new Date(now.getFullYear(), now.getMonth(), 1).toISOString(),
    monthEnd: new Date(now.getFullYear(), now.getMonth() + 1, 1).toISOString(),
});

export const fetchPipelineData = async (params: PipelineParams): Promise<PipelineData> => {
    // Las cotizaciones enviadas sin respuesta por demasiados dias pasan a perdidas antes de
    // mostrar el embudo. Si falla no se bloquea la pantalla.
    try {
        await supabase.rpc('expire_stale_sent_quotations', { p_days: null });
    } catch (expireError) {
        console.warn('No se pudo ejecutar expiración automática de cotizaciones enviadas:', expireError);
    }

    const fromIso = params.dateFrom ? new Date(`${params.dateFrom}T00:00:00`).toISOString() : null;
    const toIso = params.dateTo ? new Date(`${params.dateTo}T23:59:59`).toISOString() : null;
    const { monthStart, monthEnd } = currentMonthRange();

    // Los filtros de la pantalla se aplican en la base, igual para las tres columnas.
    const buildQuery = () => {
        let query = supabase.from('quotations').select(QUOTATION_COLUMNS);
        if (params.scopeSellerId) query = query.eq('seller_id', params.scopeSellerId);
        if (params.filterSellerId) query = query.eq('seller_id', params.filterSellerId);
        if (fromIso) query = query.gte('created_at', fromIso);
        if (toIso) query = query.lte('created_at', toIso);
        if (params.minAmount > 0) query = query.gte('total_amount', params.minAmount);
        return query.order('created_at', { ascending: false });
    };

    const closedStatuses = [...CLOSED_STATUSES_BY_STAGE.won, ...CLOSED_STATUSES_BY_STAGE.lost];
    const [openRes, wonRes, lostRes, summaryRes] = await Promise.all([
        // Abiertas: todo lo que no esta cerrado (incluye estado vacio), son pocas.
        buildQuery().or(`status.is.null,status.not.in.(${closedStatuses.join(',')})`),
        buildQuery().in('status', CLOSED_STATUSES_BY_STAGE.won).limit(params.closedLimits.won),
        buildQuery().in('status', CLOSED_STATUSES_BY_STAGE.lost).limit(params.closedLimits.lost),
        supabase.rpc('get_pipeline_summary' as any, {
            p_scope_seller_id: params.scopeSellerId,
            p_seller_id: params.filterSellerId,
            p_from: fromIso,
            p_to: toIso,
            p_min_amount: params.minAmount > 0 ? params.minAmount : null,
            p_month_start: monthStart,
            p_month_end: monthEnd,
            p_pending_seller_id: params.pendingSellerId,
        } as any),
    ]);

    if (openRes.error) throw openRes.error;
    if (wonRes.error) throw wonRes.error;
    if (lostRes.error) throw lostRes.error;
    if (summaryRes.error) throw summaryRes.error;

    const rows = [...(openRes.data || []), ...(wonRes.data || []), ...(lostRes.data || [])] as any[];

    // Nombres de vendedores: el nombre guardado en la cotizacion manda; si no hay, se busca.
    const sellerIds = Array.from(new Set(rows.map((q) => q.seller_id).filter(Boolean))) as string[];
    const sellerCatalogIds = Array.from(new Set(rows.map((q) => q.seller_catalog_id).filter(Boolean))) as string[];
    const sellersById: Record<string, string> = {};
    const catalogSellersById: Record<string, string> = {};
    if (sellerIds.length > 0) {
        const { data: sellerProfiles } = await supabase.from('profiles').select('id, full_name, email').in('id', sellerIds);
        (sellerProfiles || []).forEach((s: any) => {
            sellersById[s.id] = s.full_name || s.email || 'Vendedor';
        });
    }
    if (sellerCatalogIds.length > 0) {
        const { data: sellerCatalog } = await supabase.from('quotation_sellers').select('id, name').in('id', sellerCatalogIds);
        (sellerCatalog || []).forEach((seller: any) => {
            catalogSellersById[seller.id] = seller.name || 'Vendedor externo';
        });
    }

    const quotations = rows.map((q) => ({
        ...q,
        stage: stageFromStatus(q.status),
        seller_name: q.seller_name_snapshot
            || (q.seller_catalog_id ? catalogSellersById[q.seller_catalog_id] : null)
            || (q.seller_id ? sellersById[q.seller_id] || 'Vendedor' : 'Sin vendedor'),
        autoLostByNoResponse: stageFromStatus(q.status) === 'lost' && hasAutoLostNoResponse(q.comments),
    })) as PipelineQuotation[];

    return { quotations, summary: summaryRes.data as unknown as PipelineSummary };
};

export const pipelineQueryKey = (userId: string | null | undefined, params: PipelineParams) =>
    ['pipeline', userId ?? 'anon', params] as const;

export const usePipelineData = (userId: string | null | undefined, params: PipelineParams) =>
    useQuery({
        queryKey: pipelineQueryKey(userId, params),
        queryFn: () => fetchPipelineData(params),
        enabled: Boolean(userId),
        // Al cambiar un filtro se mantiene el embudo anterior hasta que llega el nuevo,
        // en vez de volver a mostrar la pantalla de carga.
        placeholderData: keepPreviousData,
    });
