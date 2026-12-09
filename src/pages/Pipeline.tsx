import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DragDropContext, Droppable, Draggable, DropResult } from '@hello-pangea/dnd';
import { supabase } from '../services/supabase';
import { useUser } from '../contexts/UserContext';
import { AlertTriangle, ShoppingBag, X } from 'lucide-react';
import { formatPaymentTermsFromCreditDays, getClientCreditDays } from '../utils/credit';
import { buildQuotationPreviewData } from '../utils/quotationPreview';
import { hasLostReason, notifyLostReasonUpdated } from '../utils/lostReason';

import { notify } from '../utils/feedback';
interface PipelineStage {
    id: string;
    title: string;
    color: string;
}

const STAGES: PipelineStage[] = [
    { id: 'new', title: 'Nueva / Borrador', color: 'bg-gray-100 border-gray-200' },
    { id: 'sent', title: 'Enviada / Negociación', color: 'bg-blue-50 border-blue-200' },
    { id: 'won', title: 'Cierre Ganado', color: 'bg-emerald-50 border-emerald-200' },
    { id: 'lost', title: 'Cierre Perdido', color: 'bg-red-50 border-red-200' }
];

interface Quotation {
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
    clients: any; // Supabase can return object or array depending on relationship setup
    folio: number;
}

const DEFAULT_QUOTATION_LOSS_DAYS = 3;

// Las columnas cerradas (ganado / perdido) acumulan toda la historia: se muestran las mas
// recientes y se amplian bajo demanda. Conteos y montos llegan completos del resumen.
const CLOSED_PAGE_SIZE = 50;
const CLOSED_STATUSES_BY_STAGE: Record<'won' | 'lost', string[]> = {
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

type PipelineSummary = {
    stages: Record<string, { count: number; total: number }>;
    won_month: number;
    pending_lost_reasons: number;
    sellers: Array<{ id: string; name: string }>;
};
const QuotationTemplate = lazy(() => import('../components/QuotationTemplate'));

const normalizeStage = (stage: string | null | undefined): string => {
    const value = (stage || '').toLowerCase().trim();
    if (!value || value === 'draft' || value === 'new') return 'new';
    if (value === 'contacted' || value === 'negotiation' || value === 'sent') return 'sent';
    if (value === 'won' || value === 'lost') return value;
    return 'new';
};

const stageFromStatus = (status: string | null | undefined): string => {
    const value = (status || '').toLowerCase().trim();
    if (!value || value === 'draft') return 'new';
    if (value === 'sent') return 'sent';
    if (value === 'approved') return 'won';
    if (value === 'rejected' || value === 'cancelled') return 'lost';
    return 'new';
};

const statusFromStage = (stage: string): string => {
    if (stage === 'new') return 'draft';
    if (stage === 'sent') return 'sent';
    if (stage === 'won') return 'approved';
    if (stage === 'lost') return 'rejected';
    return 'draft';
};

const hasAutoLostNoResponse = (comments: string | null | undefined): boolean => {
    const normalized = String(comments || '').toLowerCase();
    return normalized.includes('sin respuesta negociacion perdida');
};

const extractAutoLostNoResponseMessage = (comments: string | null | undefined, fallbackDays: number): string => {
    const normalized = String(comments || '').toLowerCase();
    const match = normalized.match(/\((\d+)\s+dias?\s+sin\s+respuesta\s+negociacion\s+perdida\)/i);
    if (match?.[0]) return match[0];
    return `(${fallbackDays} dias sin respuesta negociacion perdida)`;
};

type LostReasonDialogState = {
    quote: Quotation;
    mode: 'stage_change' | 'edit';
};

const Pipeline = () => {
    const { profile, effectiveRole, hasPermission } = useUser();
    const [quotations, setQuotations] = useState<Quotation[]>([]);
    const [loading, setLoading] = useState(true);
    const [fetchError, setFetchError] = useState<string | null>(null);
    const [summary, setSummary] = useState<PipelineSummary | null>(null);
    const [closedLimits, setClosedLimits] = useState({ won: CLOSED_PAGE_SIZE, lost: CLOSED_PAGE_SIZE });
    const [sellerFilter, setSellerFilter] = useState<string>('all');
    const [dateFrom, setDateFrom] = useState('');
    const [dateTo, setDateTo] = useState('');
    const [minAmount, setMinAmount] = useState('');
    const [lostReasonDialog, setLostReasonDialog] = useState<LostReasonDialogState | null>(null);
    const [lostReasonDraft, setLostReasonDraft] = useState('');
    const [savingLostReason, setSavingLostReason] = useState(false);
    const [selectedLostPreview, setSelectedLostPreview] = useState<any | null>(null);
    const [loadingLostPreviewId, setLoadingLostPreviewId] = useState<string | null>(null);
    const canViewAllPipeline = hasPermission('VIEW_ALL_TEAM_STATS');
    // El monto minimo se escribe tecla a tecla: se espera a que el usuario termine.
    const [debouncedMinAmount, setDebouncedMinAmount] = useState('');
    useEffect(() => {
        const timeoutId = window.setTimeout(() => setDebouncedMinAmount(minAmount), 400);
        return () => window.clearTimeout(timeoutId);
    }, [minAmount]);

    const hasLoadedRef = useRef(false);
    const fetchSeqRef = useRef(0);

    useEffect(() => {
        void fetchPipeline({ silent: hasLoadedRef.current });
    }, [profile?.id, effectiveRole, canViewAllPipeline, sellerFilter, dateFrom, dateTo, debouncedMinAmount, closedLimits]);

    const fetchPipeline = async (options: { silent?: boolean; skipExpire?: boolean } = {}) => {
        const requestSeq = ++fetchSeqRef.current;
        const isStale = () => requestSeq !== fetchSeqRef.current;
        try {
            if (!options.silent) setLoading(true);
            setFetchError(null);
            if (!options.skipExpire) {
                try {
                    await supabase.rpc('expire_stale_sent_quotations', { p_days: null });
                } catch (expireError) {
                    console.warn('No se pudo ejecutar expiración automática de cotizaciones enviadas:', expireError);
                }
            }

            // Visibility rule: only admin/jefe can see all. Others see only their quotations.
            const scopeSellerId = !canViewAllPipeline && profile?.id ? profile.id : null;
            const filterSellerId = canViewAllPipeline && sellerFilter !== 'all' ? sellerFilter : null;
            const fromIso = dateFrom ? new Date(`${dateFrom}T00:00:00`).toISOString() : null;
            const toIso = dateTo ? new Date(`${dateTo}T23:59:59`).toISOString() : null;
            const minAmountNumber = Number(debouncedMinAmount || 0);
            const now = new Date();
            const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
            const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 1).toISOString();

            // Los filtros de la pantalla se aplican en la base, igual para las tres columnas.
            const buildQuery = () => {
                let query = supabase.from('quotations').select(QUOTATION_COLUMNS);
                if (scopeSellerId) query = query.eq('seller_id', scopeSellerId);
                if (filterSellerId) query = query.eq('seller_id', filterSellerId);
                if (fromIso) query = query.gte('created_at', fromIso);
                if (toIso) query = query.lte('created_at', toIso);
                if (minAmountNumber > 0) query = query.gte('total_amount', minAmountNumber);
                return query.order('created_at', { ascending: false });
            };

            const [openRes, wonRes, lostRes, summaryRes] = await Promise.all([
                // Abiertas: todo lo que no esta cerrado (incluye estado vacio), son pocas.
                buildQuery().or(`status.is.null,status.not.in.(${[...CLOSED_STATUSES_BY_STAGE.won, ...CLOSED_STATUSES_BY_STAGE.lost].join(',')})`),
                buildQuery().in('status', CLOSED_STATUSES_BY_STAGE.won).limit(closedLimits.won),
                buildQuery().in('status', CLOSED_STATUSES_BY_STAGE.lost).limit(closedLimits.lost),
                supabase.rpc('get_pipeline_summary' as any, {
                    p_scope_seller_id: scopeSellerId,
                    p_seller_id: filterSellerId,
                    p_from: fromIso,
                    p_to: toIso,
                    p_min_amount: minAmountNumber > 0 ? minAmountNumber : null,
                    p_month_start: monthStart,
                    p_month_end: monthEnd,
                    p_pending_seller_id: effectiveRole === 'seller' && profile?.id ? profile.id : null,
                } as any),
            ]);

            if (isStale()) return;
            if (openRes.error) throw openRes.error;
            if (wonRes.error) throw wonRes.error;
            if (lostRes.error) throw lostRes.error;
            if (summaryRes.error) throw summaryRes.error;

            const data = [...(openRes.data || []), ...(wonRes.data || []), ...(lostRes.data || [])] as any[];

            const sellerIds = Array.from(new Set(((data || []) as any[]).map((q) => q.seller_id).filter(Boolean)));
            const sellerCatalogIds = Array.from(new Set(((data || []) as any[]).map((q) => q.seller_catalog_id).filter(Boolean)));
            let sellersById: Record<string, string> = {};
            let catalogSellersById: Record<string, string> = {};
            if (sellerIds.length > 0) {
                const { data: sellerProfiles } = await supabase
                    .from('profiles')
                    .select('id, full_name, email')
                    .in('id', sellerIds as string[]);
                (sellerProfiles || []).forEach((s: any) => {
                    sellersById[s.id] = s.full_name || s.email || 'Vendedor';
                });
            }
            if (sellerCatalogIds.length > 0) {
                const { data: sellerCatalog } = await supabase
                    .from('quotation_sellers')
                    .select('id, name')
                    .in('id', sellerCatalogIds as string[]);
                (sellerCatalog || []).forEach((seller: any) => {
                    catalogSellersById[seller.id] = seller.name || 'Vendedor externo';
                });
            }

            if (isStale()) return;
            const normalizedQuotes = ((data || []) as any[]).map((q) => ({
                ...q,
                stage: stageFromStatus(q.status),
                seller_name: q.seller_name_snapshot || (q.seller_catalog_id ? catalogSellersById[q.seller_catalog_id] : null) || (q.seller_id ? sellersById[q.seller_id] || 'Vendedor' : 'Sin vendedor'),
                autoLostByNoResponse: stageFromStatus(q.status) === 'lost' && hasAutoLostNoResponse(q.comments)
            }));
            setQuotations(normalizedQuotes as Quotation[]);
            setSummary(summaryRes.data as unknown as PipelineSummary);
            hasLoadedRef.current = true;

        } catch (error: any) {
            if (isStale()) return;
            console.error('Error fetching pipeline:', error);
            setFetchError(error?.message || 'No se pudo cargar el embudo.');
        } finally {
            if (!isStale()) setLoading(false);
        }
    };

    const persistQuotationStage = async (quote: Quotation, newStage: string, lostReason: string | null) => {
        // Optimistic Update
        const previousQuotations = quotations;
        const updatedQuotations = quotations.map(q =>
            q.id === quote.id
                ? { ...q, stage: newStage, lost_reason: newStage === 'lost' ? lostReason : null }
                : q
        );
        setQuotations(updatedQuotations);

        // API Call. La tabla no tiene columna `stage`: la etapa se deriva del estado.
        const updatePayload: any = { status: statusFromStage(newStage) };
        updatePayload.lost_reason = newStage === 'lost' ? lostReason : null;
        if (newStage === 'sent') {
            updatePayload.sent_at = new Date().toISOString();
        }
        if (newStage === 'new') {
            updatePayload.sent_at = null;
        }

        const { error } = await supabase
            .from('quotations')
            .update(updatePayload)
            .eq('id', quote.id);

        if (error) {
            console.error('Error updating stage:', error);
            setQuotations(previousQuotations);
            notify.error('Error al actualizar etapa.');
            return false;
        }
        notifyLostReasonUpdated();
        // Conteos y montos salen del resumen de la base: se recalculan sin parpadeo.
        void fetchPipeline({ silent: true, skipExpire: true });
        return true;
    };

    const openLostReasonDialog = (quote: Quotation, mode: 'stage_change' | 'edit') => {
        setLostReasonDialog({ quote, mode });
        setLostReasonDraft(quote.lost_reason || '');
    };

    const closeLostReasonDialog = () => {
        if (savingLostReason) return;
        setLostReasonDialog(null);
        setLostReasonDraft('');
    };

    const handleConfirmLostReason = async () => {
        if (!lostReasonDialog) return;
        const normalizedReason = lostReasonDraft.trim();
        if (!normalizedReason) {
            notify.warning('Debes indicar la razón del cierre perdido.');
            return;
        }

        setSavingLostReason(true);
        try {
            const saved = await persistQuotationStage(lostReasonDialog.quote, 'lost', normalizedReason);
            if (saved) {
                closeLostReasonDialog();
            }
        } finally {
            setSavingLostReason(false);
        }
    };

    const openLostPreview = useCallback(async (quote: Quotation) => {
        setLoadingLostPreviewId(quote.id);
        try {
            const { data, error } = await supabase
                .from('quotations')
                .select(`
                    id,
                    folio,
                    created_at,
                    total_amount,
                    comments,
                    items,
                    seller_id,
                    clients (
                        id,
                        name,
                        rut,
                        address,
                        comuna,
                        zone,
                        giro,
                        phone,
                        email,
                        purchase_contact
                    )
                `)
                .eq('id', quote.id)
                .single();

            if (error) throw error;

            const client = Array.isArray(data?.clients) ? data.clients[0] : data?.clients;
            setSelectedLostPreview({
                ...data,
                client,
                clients: client,
                client_name: client?.name || (Array.isArray(quote.clients) ? quote.clients[0]?.name : quote.clients?.name) || 'Cliente',
                seller_name: quote.seller_name || 'Vendedor',
            });
        } catch (error: any) {
            console.error('Error loading lost quotation preview:', error);
            notify.error(error?.message || 'No se pudo cargar la vista previa de la cotización.');
        } finally {
            setLoadingLostPreviewId(null);
        }
    }, []);

    const onDragEnd = async (result: DropResult) => {
        const { destination, source, draggableId } = result;

        if (!destination) return;
        if (destination.droppableId === source.droppableId) {
            return;
        }

        const newStage = normalizeStage(destination.droppableId);
        const currentQuote = quotations.find((quote) => quote.id === draggableId);
        if (!currentQuote) return;

        if (newStage === 'lost' && normalizeStage(currentQuote.stage) !== 'lost') {
            openLostReasonDialog(currentQuote, 'stage_change');
            return;
        }

        await persistQuotationStage(currentQuote, newStage, newStage === 'lost' ? currentQuote.lost_reason || null : null);
    };

    const quotesByStage = useMemo(() => {
        const minAmountNumber = Number(minAmount || 0);
        const filtered = quotations.filter((q) => {
            if (canViewAllPipeline && sellerFilter !== 'all' && q.seller_id !== sellerFilter) return false;
            if (dateFrom) {
                const from = new Date(`${dateFrom}T00:00:00`).getTime();
                if (new Date(q.created_at).getTime() < from) return false;
            }
            if (dateTo) {
                const to = new Date(`${dateTo}T23:59:59`).getTime();
                if (new Date(q.created_at).getTime() > to) return false;
            }
            if (minAmountNumber > 0 && Number(q.total_amount || 0) < minAmountNumber) return false;
            return true;
        });

        return STAGES.reduce((acc, stage) => {
            acc[stage.id] = filtered.filter((q) => normalizeStage(q.stage) === stage.id);
            return acc;
        }, {} as Record<string, Quotation[]>);
    }, [quotations, sellerFilter, dateFrom, dateTo, minAmount, canViewAllPipeline]);

    // Vendedores, aviso de motivos pendientes e indicadores salen del resumen de la base,
    // porque la pantalla ya no tiene cargadas todas las cotizaciones cerradas.
    const sellerOptions = useMemo(
        () => [...(summary?.sellers || [])].sort((a, b) => a.name.localeCompare(b.name)),
        [summary]
    );

    const pendingLostReasonCount = effectiveRole === 'seller' && profile?.id
        ? Number(summary?.pending_lost_reasons || 0)
        : 0;

    const stageSummary = (stageId: string) => summary?.stages?.[stageId] || { count: 0, total: 0 };
    const stats = {
        totalPipeline: Number(stageSummary('new').total) + Number(stageSummary('sent').total),
        wonMonth: Number(summary?.won_month || 0),
        openQuotes: Number(stageSummary('new').count) + Number(stageSummary('sent').count),
    };

    const formatCurrency = (amount: number) => {
        return new Intl.NumberFormat('es-CL', {
            style: 'currency',
            currency: 'CLP'
        }).format(amount);
    };

    if (loading) return (
        <div className="flex justify-center items-center h-[50vh]">
            <div className="animate-spin rounded-full h-12 w-12 border-t-2 border-b-2 border-indigo-600"></div>
        </div>
    );

    return (
        <div className="space-y-6 sm:space-y-8 max-w-[1600px] mx-auto pb-12">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div className="min-w-0">
                    <h2 className="text-2xl sm:text-3xl font-black text-gray-900 tracking-tight flex items-center">
                        <ShoppingBag className="mr-3 text-indigo-600" />
                        Embudo de Ventas
                    </h2>
                    <p className="text-gray-500 font-medium">Gestiona el ciclo de vida de tus cotizaciones</p>
                </div>

                <div className="grid grid-cols-3 gap-2 sm:flex sm:gap-0 sm:space-x-4">
                    <div className="bg-white px-3 sm:px-6 py-3 rounded-2xl shadow-sm border border-gray-100 flex flex-col items-end min-w-0">
                        <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest text-right">Total en Pipeline</span>
                        <span className="text-sm sm:text-xl font-black text-indigo-600 break-all sm:break-normal text-right">{formatCurrency(stats.totalPipeline)}</span>
                    </div>
                    <div className="bg-white px-3 sm:px-6 py-3 rounded-2xl shadow-sm border border-gray-100 flex flex-col items-end min-w-0">
                        <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Ganado Mes</span>
                        <span className="text-sm sm:text-xl font-black text-emerald-600 break-all sm:break-normal text-right">{formatCurrency(stats.wonMonth)}</span>
                    </div>
                    <div className="bg-white px-3 sm:px-6 py-3 rounded-2xl shadow-sm border border-gray-100 flex flex-col items-end min-w-0">
                        <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Abiertas</span>
                        <span className="text-sm sm:text-xl font-black text-gray-700">{stats.openQuotes}</span>
                    </div>
                </div>
            </div>

            {fetchError && (
                <div className="p-4 rounded-2xl border border-red-100 bg-red-50 text-red-700 text-sm font-medium">
                    {fetchError}
                </div>
            )}

            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                {canViewAllPipeline && (
                    <div className="bg-white border border-gray-100 rounded-2xl p-3">
                        <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1">Vendedor</p>
                        <select
                            value={sellerFilter}
                            onChange={(e) => setSellerFilter(e.target.value)}
                            className="w-full min-w-0 px-3 py-2 rounded-xl bg-gray-50 border border-gray-100 text-base sm:text-sm font-bold text-gray-700"
                        >
                            <option value="all">Todos</option>
                            {sellerOptions.map((s) => (
                                <option key={s.id} value={s.id}>{s.name}</option>
                            ))}
                        </select>
                    </div>
                )}
                <div className="bg-white border border-gray-100 rounded-2xl p-3">
                    <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1">Desde</p>
                    <input
                        type="date"
                        value={dateFrom}
                        onChange={(e) => setDateFrom(e.target.value)}
                        className="w-full min-w-0 px-3 py-2 rounded-xl bg-gray-50 border border-gray-100 text-base sm:text-sm font-bold text-gray-700"
                    />
                </div>
                <div className="bg-white border border-gray-100 rounded-2xl p-3">
                    <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1">Hasta</p>
                    <input
                        type="date"
                        value={dateTo}
                        onChange={(e) => setDateTo(e.target.value)}
                        className="w-full min-w-0 px-3 py-2 rounded-xl bg-gray-50 border border-gray-100 text-base sm:text-sm font-bold text-gray-700"
                    />
                </div>
                <div className="bg-white border border-gray-100 rounded-2xl p-3">
                    <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1">Monto mínimo</p>
                    <input
                        type="number"
                        min="0"
                        placeholder="0"
                        value={minAmount}
                        onChange={(e) => setMinAmount(e.target.value)}
                        className="w-full min-w-0 px-3 py-2 rounded-xl bg-gray-50 border border-gray-100 text-base sm:text-sm font-bold text-gray-700"
                    />
                </div>
            </div>

            {effectiveRole === 'seller' && pendingLostReasonCount > 0 && (
                <div className="rounded-[2rem] border border-red-200 bg-gradient-to-r from-red-50 via-amber-50 to-white px-5 py-4 shadow-sm">
                    <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                        <div className="flex items-start gap-3">
                            <div className="mt-0.5 rounded-2xl bg-red-100 p-2 text-red-600">
                                <AlertTriangle size={18} />
                            </div>
                            <div>
                                <p className="text-[11px] font-black uppercase tracking-[0.24em] text-red-500">Acción obligatoria</p>
                                <h3 className="mt-1 text-lg font-black text-gray-900">
                                    Tienes {pendingLostReasonCount} cierre{pendingLostReasonCount === 1 ? '' : 's'} perdido{pendingLostReasonCount === 1 ? '' : 's'} sin motivo registrado
                                </h3>
                                <p className="mt-1 text-sm font-medium text-gray-600">
                                    Cada cotización perdida debe quedar con su razón documentada para cerrar bien el seguimiento comercial.
                                </p>
                            </div>
                        </div>
                        <div className="rounded-2xl border border-red-100 bg-white px-4 py-3 text-sm font-bold text-gray-700 shadow-sm">
                            Revisa la columna <span className="text-red-600">Cierre Perdido</span> y usa <span className="text-red-600">Agregar motivo obligatorio</span>.
                        </div>
                    </div>
                </div>
            )}

            <DragDropContext onDragEnd={onDragEnd}>
                <div className="flex snap-x snap-mandatory gap-4 h-[calc(100dvh-220px)] overflow-x-auto pb-4 md:grid md:grid-cols-4 md:snap-none md:h-[calc(100vh-250px)]">
                    {STAGES.map(stage => {
                        const stageItems = quotesByStage[stage.id] || [];
                        const stageTotal = Number(stageSummary(stage.id).total);
                        const stageCount = Number(stageSummary(stage.id).count);
                        const isClosedStage = stage.id === 'won' || stage.id === 'lost';
                        const hasMoreClosed = isClosedStage && stageItems.length < stageCount;

                        return (
                            <div key={stage.id} className="flex flex-col h-full w-[82vw] max-w-[320px] shrink-0 snap-start md:w-auto md:max-w-none md:shrink bg-gray-50/50 rounded-2xl border border-gray-100/50">
                                {/* Column Header */}
                                <div className={`p-3 rounded-t-2xl border-b ${stage.color} bg-white/50 backdrop-blur-sm sticky top-0 z-10`}>
                                    <div className="flex justify-between items-center mb-1">
                                        <h3 className="font-black text-gray-700 text-[12px] uppercase tracking-wide">{stage.title}</h3>
                                        <span className="bg-white px-2 py-0.5 rounded-md text-[10px] font-bold shadow-sm">{stageCount}</span>
                                    </div>
                                    <p className="text-right font-black text-gray-500 text-[11px]">{formatCurrency(stageTotal)}</p>
                                </div>

                                {/* Droppable Area */}
                                <Droppable droppableId={stage.id}>
                                    {(provided, snapshot) => (
                                        <div
                                            {...provided.droppableProps}
                                            ref={provided.innerRef}
                                            className={`flex-1 p-1.5 overflow-y-auto space-y-1.5 transition-colors ${snapshot.isDraggingOver ? 'bg-indigo-50/50' : ''}`}
                                        >
                                            {stageItems.map((quote, index) => (
                                                <Draggable key={quote.id} draggableId={quote.id} index={index}>
                                                    {(provided, snapshot) => (
                                                        <div
                                                            ref={provided.innerRef}
                                                            {...provided.draggableProps}
                                                            {...provided.dragHandleProps}
                                                            onClick={() => {
                                                                if (normalizeStage(quote.stage) === 'lost') {
                                                                    void openLostPreview(quote);
                                                                }
                                                            }}
                                                            className={`bg-white p-2 rounded-md shadow-sm border border-gray-100 group hover:shadow-md transition-all will-change-transform ${normalizeStage(quote.stage) === 'lost' ? 'cursor-pointer' : 'cursor-grab'} ${snapshot.isDragging ? 'shadow-xl scale-[1.02]' : ''} ${snapshot.isDropAnimating ? 'transition-transform duration-150 ease-out' : ''} ${normalizeStage(quote.stage) === 'lost' && !hasLostReason(quote.lost_reason) ? 'ring-2 ring-red-200 border-red-200 bg-red-50/40' : ''}`}
                                                        >
                                                            <div className="flex justify-between items-start mb-0.5">
                                                                <span className="text-[8px] font-black text-gray-400">#{quote.folio}</span>
                                                                <span className="text-[8px] text-gray-400">{new Date(quote.created_at).toLocaleDateString()}</span>
                                                            </div>
                                                            <h4
                                                                className="font-bold text-[11px] text-gray-900 leading-tight mb-1 line-clamp-1"
                                                                title={Array.isArray(quote.clients) ? quote.clients[0]?.name : quote.clients?.name || 'Cliente Desconocido'}
                                                            >
                                                                {Array.isArray(quote.clients) ? quote.clients[0]?.name : quote.clients?.name || 'Cliente Desconocido'}
                                                            </h4>
                                                            <p className="text-[9px] text-gray-500 font-semibold mb-1 truncate" title={quote.seller_name || 'Sin vendedor'}>
                                                                Vendedor: {quote.seller_name || 'Sin vendedor'}
                                                            </p>
                                                            <div className="flex justify-between items-center pt-1 border-t border-gray-50">
                                                                <span className="font-black text-indigo-600 text-[11px]">
                                                                    {formatCurrency(quote.total_amount || 0)}
                                                                </span>
                                                                {loadingLostPreviewId === quote.id && (
                                                                    <span className="text-[8px] font-black uppercase tracking-widest text-indigo-500">
                                                                        Cargando...
                                                                    </span>
                                                                )}
                                                            </div>
                                                            {normalizeStage(quote.stage) === 'lost' && quote.autoLostByNoResponse && (
                                                                <p className="mt-1 text-[9px] font-black text-red-600 leading-tight">
                                                                    {extractAutoLostNoResponseMessage(quote.comments, DEFAULT_QUOTATION_LOSS_DAYS)}
                                                                </p>
                                                            )}
                                                            {normalizeStage(quote.stage) === 'lost' && quote.lost_reason && (
                                                                <p className="mt-1 text-[9px] font-bold text-red-700 leading-tight">
                                                                    Motivo: {quote.lost_reason}
                                                                </p>
                                                            )}
                                                            {normalizeStage(quote.stage) === 'lost' && !hasLostReason(quote.lost_reason) && (
                                                                <p className="mt-1 text-[9px] font-black uppercase tracking-wide text-red-600 leading-tight">
                                                                    Motivo pendiente obligatorio
                                                                </p>
                                                            )}
                                                            {normalizeStage(quote.stage) === 'lost' && (
                                                                <button
                                                                    type="button"
                                                                    onClick={(event) => {
                                                                        event.preventDefault();
                                                                        event.stopPropagation();
                                                                        openLostReasonDialog(quote, 'edit');
                                                                    }}
                                                                    className="mt-2 rounded-lg border border-red-100 bg-red-50 px-2 py-1 text-[8px] font-black uppercase tracking-widest text-red-700 hover:bg-red-100"
                                                                >
                                                                    {quote.lost_reason ? 'Editar motivo' : 'Agregar motivo obligatorio'}
                                                                </button>
                                                            )}
                                                        </div>
                                                    )}
                                                </Draggable>
                                            ))}
                                            {stageItems.length === 0 && (
                                                <div className="text-center py-8 text-gray-400 text-xs font-bold uppercase tracking-widest">
                                                    Sin cotizaciones
                                                </div>
                                            )}
                                            {provided.placeholder}
                                            {hasMoreClosed && (
                                                <button
                                                    type="button"
                                                    onClick={() => setClosedLimits((current) => ({
                                                        ...current,
                                                        [stage.id]: current[stage.id as 'won' | 'lost'] + CLOSED_PAGE_SIZE,
                                                    }))}
                                                    className="w-full rounded-md border border-dashed border-gray-200 bg-white py-2 text-[10px] font-black uppercase tracking-widest text-gray-500 hover:bg-gray-50"
                                                >
                                                    Ver más ({stageItems.length} de {stageCount})
                                                </button>
                                            )}
                                        </div>
                                    )}
                                </Droppable>
                            </div>
                        );
                    })}
                </div>
            </DragDropContext>

            {lostReasonDialog && (
                <div className="fixed inset-0 z-[110] flex items-end sm:items-center justify-center bg-black/50 sm:p-4 backdrop-blur-sm">
                    <div className="w-full sm:max-w-lg rounded-t-[2rem] sm:rounded-[2rem] bg-white shadow-2xl border border-gray-100 overflow-hidden max-h-[92dvh] overflow-y-auto overscroll-contain pb-[env(safe-area-inset-bottom)] sm:pb-0">
                        <div className="flex items-start justify-between gap-4 border-b border-gray-100 px-6 py-5">
                            <div>
                                <p className="text-[10px] font-black uppercase tracking-[0.28em] text-red-500">Cierre perdido</p>
                                <h3 className="mt-1 text-xl font-black text-gray-900">
                                    {lostReasonDialog.mode === 'edit' ? 'Editar motivo de pérdida' : 'Indicar motivo de pérdida'}
                                </h3>
                                <p className="mt-2 text-sm font-medium text-gray-500">
                                    {Array.isArray(lostReasonDialog.quote.clients)
                                        ? lostReasonDialog.quote.clients[0]?.name
                                        : lostReasonDialog.quote.clients?.name || `Cotización #${lostReasonDialog.quote.folio}`}
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={closeLostReasonDialog}
                                className="rounded-full p-2 text-gray-400 transition hover:bg-gray-100 hover:text-gray-600"
                                disabled={savingLostReason}
                            >
                                <X size={18} />
                            </button>
                        </div>

                        <div className="px-6 py-5">
                            <label className="mb-2 block text-[11px] font-black uppercase tracking-widest text-gray-400">
                                Razón de pérdida
                            </label>
                            <textarea
                                value={lostReasonDraft}
                                onChange={(event) => setLostReasonDraft(event.target.value)}
                                rows={4}
                                placeholder="Ej. precio fuera de presupuesto, eligió otro proveedor, cierre postergado, etc."
                                className="w-full rounded-2xl border border-gray-200 bg-gray-50 px-4 py-3 text-base sm:text-sm font-medium text-gray-700 outline-none transition focus:border-red-300 focus:bg-white"
                            />
                        </div>

                        <div className="flex flex-col-reverse gap-3 border-t border-gray-100 bg-gray-50/70 px-6 py-4 sm:flex-row sm:justify-end">
                            <button
                                type="button"
                                onClick={closeLostReasonDialog}
                                className="rounded-2xl px-5 py-3 text-sm font-black text-gray-500 transition hover:bg-gray-200/70"
                                disabled={savingLostReason}
                            >
                                Cancelar
                            </button>
                            <button
                                type="button"
                                onClick={() => void handleConfirmLostReason()}
                                className="rounded-2xl bg-red-600 px-5 py-3 text-sm font-black text-white shadow-lg shadow-red-200 transition hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-60"
                                disabled={savingLostReason}
                            >
                                {savingLostReason ? 'Guardando...' : 'Guardar motivo'}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {selectedLostPreview && (
                <Suspense fallback={<div className="fixed inset-0 z-[9999] bg-black/50 backdrop-blur-sm" />}>
                    <QuotationTemplate
                        data={buildQuotationPreviewData(
                            selectedLostPreview,
                            formatPaymentTermsFromCreditDays(getClientCreditDays(selectedLostPreview.client))
                        )}
                        canShareAndDownload={false}
                        readOnly
                        onClose={() => setSelectedLostPreview(null)}
                    />
                </Suspense>
            )}
        </div>
    );
};

export default Pipeline;
