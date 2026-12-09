import React, { useEffect, useMemo, useState } from 'react';
import { loadXlsx } from '../utils/lazyLibs';
import {
    Building2,
    CalendarClock,
    Camera,
    CheckCircle2,
    ChevronRight,
    Download,
    FileSpreadsheet,
    Hash,
    History as HistoryIcon,
    MapPin,
    PackageCheck,
    RotateCcw,
    Trash2,
    Truck,
    Upload,
    User,
    X
} from 'lucide-react';
import { supabase } from '../services/supabase';
import { useUser } from '../contexts/UserContext';
import { uploadFileToStorage } from '../utils/storageUpload';
import { markDeliveryAttemptClosed } from '../utils/deliveryProof';
import { ID_FILTER_CHUNK_SIZE, chunkArray } from '../utils/chunk';

import { notify, confirmAction } from '../utils/feedback';
type DispatchTab = 'upload' | 'queue' | 'routes' | 'history';

type DispatchImportRow = {
    row_number: number;
    invoice_number: string;
    client_rut: string;
    crm_order_number: string;
    delivery_address: string;
};

type DispatchImportError = {
    row_number: number;
    invoice_number: string;
    crm_order_number: string;
    delivery_address: string;
    reason: string;
};

type OrderFlowSnapshot = {
    order_status: string | null;
    order_delivery_status: string | null;
    quotation_id: string | null;
    quotation_folio: number | null;
    quotation_status: string | null;
    payment_email_status: string | null;
    payment_proof_path: string | null;
    delivery_photo_url: string | null;
};

type ProfileLite = {
    id: string;
    email: string | null;
    role: string | null;
    full_name?: string | null;
};

type DispatchBatch = {
    id: string;
    file_name: string;
    uploaded_by: string;
    row_count: number;
    created_at: string;
};

type DispatchQueueItem = {
    id: string;
    batch_id: string;
    order_id: string;
    client_id: string;
    seller_id: string | null;
    route_id: string | null;
    assigned_driver_id: string | null;
    invoice_number: string;
    client_rut_input: string;
    client_rut_normalized: string;
    order_folio_input: string;
    client_name_snapshot: string;
    client_address_snapshot: string | null;
    client_comuna_snapshot: string | null;
    client_office_snapshot: string | null;
    client_phone_snapshot: string | null;
    client_lat_snapshot: number | null;
    client_lng_snapshot: number | null;
    imported_address_input: string | null;
    address_source: 'client' | 'excel' | string | null;
    seller_name_snapshot: string | null;
    seller_email_snapshot: string | null;
    order_total_snapshot: number | null;
    status: 'queued' | 'routed' | 'delivered' | 'cancelled';
    imported_at: string;
    routed_at: string | null;
    delivered_at: string | null;
    cancelled_at: string | null;
    notes: string | null;
} & OrderFlowSnapshot;

type DeliveryRouteSummary = {
    id: string;
    name: string;
    driver_id: string | null;
    status: string;
    created_at: string;
    order_count: number;
    pending_count: number;
    completed_count: number;
};

type RouteDetailItem = {
    id: string;
    order_id: string;
    sequence_order: number;
    status: string;
    notes: string | null;
    delivered_at: string | null;
    proof_photo_url: string | null;
    order_folio: number | null;
    client_name: string;
    client_address: string;
    client_office: string | null;
    invoice_number: string | null;
    seller_name: string | null;
    address_source: 'client' | 'excel' | string | null;
} & OrderFlowSnapshot;

const normalizeText = (value: unknown) => String(value ?? '').trim();
const normalizeInvoice = (value: unknown) => normalizeText(value);
const normalizeRut = (value: unknown) => normalizeText(value).replace(/[^0-9kK]/g, '').toUpperCase();
const normalizeOrderNumber = (value: unknown) => {
    const raw = normalizeText(value);
    if (!raw) return '';
    if (/^\d+(\.0+)?$/.test(raw)) {
        return String(Math.trunc(Number(raw)));
    }
    return raw.replace(/\s+/g, '');
};
const cleanComparableText = (value: unknown) =>
    normalizeText(value)
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();

const getValueByAliases = (row: Record<string, any>, aliases: string[]) => {
    const keyMap = new Map<string, string>();
    Object.keys(row || {}).forEach((key) => keyMap.set(cleanComparableText(key), key));
    for (const alias of aliases) {
        const matchedKey = keyMap.get(cleanComparableText(alias));
        if (matchedKey) return row[matchedKey];
    }
    return undefined;
};

const isImportRowEmpty = (row: DispatchImportRow) =>
    !row.invoice_number && !row.client_rut && !row.crm_order_number && !row.delivery_address;

const formatDateTime = (value: string | null | undefined) => {
    if (!value) return '—';
    try {
        return new Date(value).toLocaleString('es-CL');
    } catch {
        return '—';
    }
};

const formatCurrency = (value: number | null | undefined) => {
    if (typeof value !== 'number' || Number.isNaN(value)) return '—';
    return new Intl.NumberFormat('es-CL', { style: 'currency', currency: 'CLP', maximumFractionDigits: 0 }).format(value);
};

const getStoragePathFromPublicUrl = (bucket: string, publicUrl: string | null | undefined) => {
    const normalizedUrl = normalizeText(publicUrl);
    if (!normalizedUrl) return null;

    try {
        const url = new URL(normalizedUrl);
        const marker = `/storage/v1/object/public/${bucket}/`;
        const markerIndex = url.pathname.indexOf(marker);
        if (markerIndex >= 0) {
            return decodeURIComponent(url.pathname.slice(markerIndex + marker.length));
        }
    } catch {
        // ignore URL parse errors
    }

    const rawMarker = `/public/${bucket}/`;
    const rawIndex = normalizedUrl.indexOf(rawMarker);
    if (rawIndex >= 0) {
        return decodeURIComponent(normalizedUrl.slice(rawIndex + rawMarker.length));
    }

    return null;
};

const queueStatusLabel: Record<DispatchQueueItem['status'], string> = {
    queued: 'Pendiente',
    routed: 'En Ruta',
    delivered: 'Entregado',
    cancelled: 'Cancelado'
};

const queueStatusClass: Record<DispatchQueueItem['status'], string> = {
    queued: 'bg-amber-50 text-amber-700 border-amber-100',
    routed: 'bg-indigo-50 text-indigo-700 border-indigo-100',
    delivered: 'bg-emerald-50 text-emerald-700 border-emerald-100',
    cancelled: 'bg-red-50 text-red-700 border-red-100'
};

const prettifyWorkflowStatus = (value: string | null | undefined, fallback = 'Sin dato') => {
    const normalized = normalizeText(value).toLowerCase();
    if (!normalized) return fallback;

    const labels: Record<string, string> = {
        draft: 'Borrador',
        sent: 'Enviada',
        approved: 'Aprobada',
        rejected: 'Rechazada',
        completed: 'Completado',
        cancelled: 'Cancelado',
        pending: 'Pendiente',
        out_for_delivery: 'En ruta',
        delivered: 'Entregado',
        not_required: 'No requerido',
        failed: 'Fallido',
        routed: 'En ruta',
        queued: 'En cola'
    };

    return labels[normalized] || normalized.replace(/_/g, ' ');
};

const getPillClass = (tone: 'slate' | 'indigo' | 'amber' | 'emerald' | 'rose') => {
    const palette: Record<string, string> = {
        slate: 'bg-slate-50 text-slate-700 border-slate-100',
        indigo: 'bg-indigo-50 text-indigo-700 border-indigo-100',
        amber: 'bg-amber-50 text-amber-700 border-amber-100',
        emerald: 'bg-emerald-50 text-emerald-700 border-emerald-100',
        rose: 'bg-rose-50 text-rose-700 border-rose-100'
    };
    return palette[tone];
};

const getQuotationStatusTone = (status: string | null | undefined) => {
    const normalized = normalizeText(status).toLowerCase();
    if (normalized === 'approved' || normalized === 'completed') return 'emerald';
    if (normalized === 'sent') return 'indigo';
    if (normalized === 'rejected' || normalized === 'cancelled') return 'rose';
    return 'slate';
};

const getPaymentStage = (row: OrderFlowSnapshot) => {
    if (row.payment_proof_path) {
        return { label: 'Comprobante cargado', tone: 'emerald' as const };
    }

    const normalized = normalizeText(row.payment_email_status).toLowerCase();
    if (normalized === 'pending') return { label: 'Pago pendiente', tone: 'amber' as const };
    if (normalized === 'sent') return { label: 'Cobro enviado', tone: 'indigo' as const };
    if (normalized === 'failed') return { label: 'Cobro con error', tone: 'rose' as const };
    return { label: 'Sin comprobante', tone: 'slate' as const };
};

const getDeliveryStage = (row: OrderFlowSnapshot & { status?: string | null }) => {
    const queueStatus = normalizeText(row.status).toLowerCase();
    const deliveryStatus = normalizeText(row.order_delivery_status).toLowerCase();

    if (queueStatus === 'cancelled') return { label: 'Despacho cancelado', tone: 'rose' as const };
    if (queueStatus === 'delivered' || deliveryStatus === 'delivered') return { label: 'Entregado', tone: 'emerald' as const };
    if (deliveryStatus === 'out_for_delivery') return { label: 'En reparto', tone: 'indigo' as const };
    if (deliveryStatus === 'assigned' || queueStatus === 'routed') return { label: 'Asignado', tone: 'amber' as const };
    return { label: 'Pendiente de despacho', tone: 'amber' as const };
};

const OrderFlowPills: React.FC<{ row: OrderFlowSnapshot & { status?: string | null } }> = ({ row }) => {
    const paymentStage = getPaymentStage(row);
    const deliveryStage = getDeliveryStage(row);
    const quotationTone = getQuotationStatusTone(row.quotation_status);

    return (
        <div className="flex flex-wrap items-center gap-2">
            <span className={`px-2 py-1 rounded-lg border text-[10px] font-black uppercase tracking-widest ${getPillClass(quotationTone)}`}>
                Cotización {row.quotation_folio ? `#${row.quotation_folio}` : 'sin folio'} · {prettifyWorkflowStatus(row.quotation_status, 'Sin cotización')}
            </span>
            <span className={`px-2 py-1 rounded-lg border text-[10px] font-black uppercase tracking-widest ${getPillClass('slate')}`}>
                Pedido · {prettifyWorkflowStatus(row.order_status, 'Sin pedido')}
            </span>
            <span className={`px-2 py-1 rounded-lg border text-[10px] font-black uppercase tracking-widest ${getPillClass(paymentStage.tone)}`}>
                Pago · {paymentStage.label}
            </span>
            <span className={`px-2 py-1 rounded-lg border text-[10px] font-black uppercase tracking-widest ${getPillClass(deliveryStage.tone)}`}>
                Entrega · {deliveryStage.label}
            </span>
        </div>
    );
};

const routeStatusLabel = (status: string) => {
    const normalized = normalizeText(status).toLowerCase();
    if (normalized === 'completed') return 'Completada';
    if (normalized === 'draft' || normalized === 'planning') return 'Asignada';
    return 'Activa';
};

const routeStatusClass = (status: string) => {
    const normalized = normalizeText(status).toLowerCase();
    if (normalized === 'completed') return 'bg-emerald-50 text-emerald-700 border-emerald-100';
    if (normalized === 'draft' || normalized === 'planning') return 'bg-amber-50 text-amber-700 border-amber-100';
    return 'bg-indigo-50 text-indigo-700 border-indigo-100';
};

const routeItemStatusLabel = (status: string | null | undefined) => {
    const normalized = normalizeText(status).toLowerCase();
    if (normalized === 'delivered') return 'Entregado';
    if (normalized === 'closed') return 'Cliente cerrado';
    if (normalized === 'failed') return 'Fallido';
    if (normalized === 'rescheduled') return 'Reagendado';
    return 'Pendiente';
};

const routeItemStatusClass = (status: string | null | undefined) => {
    const normalized = normalizeText(status).toLowerCase();
    if (normalized === 'delivered') return 'bg-emerald-50 text-emerald-700 border-emerald-100';
    if (normalized === 'closed') return 'bg-rose-50 text-rose-700 border-rose-100';
    if (normalized === 'failed') return 'bg-red-50 text-red-700 border-red-100';
    if (normalized === 'rescheduled') return 'bg-amber-50 text-amber-700 border-amber-100';
    return 'bg-amber-50 text-amber-700 border-amber-100';
};

const parseRpcValidationErrors = (error: any): DispatchImportError[] | null => {
    const rawMessage = String(error?.message || '').trim();
    if (!rawMessage) return null;

    const candidates = [rawMessage];
    const jsonStart = rawMessage.indexOf('{');
    const jsonEnd = rawMessage.lastIndexOf('}');
    if (jsonStart >= 0 && jsonEnd > jsonStart) {
        candidates.push(rawMessage.slice(jsonStart, jsonEnd + 1));
    }

    for (const candidate of candidates) {
        try {
            const parsed = JSON.parse(candidate);
            if (parsed?.type === 'validation' && Array.isArray(parsed.errors)) {
                return parsed.errors.map((item: any) => ({
                    row_number: Number(item?.row_number || 0),
                    invoice_number: normalizeText(item?.invoice_number),
                    crm_order_number: normalizeText(item?.crm_order_number),
                    delivery_address: normalizeText(item?.delivery_address),
                    reason: normalizeText(item?.reason) || 'Error de validación'
                }));
            }
        } catch {
            // ignore
        }
    }

    return null;
};

const Dispatch: React.FC = () => {
    const { hasPermission } = useUser();
    const canManageDispatch = hasPermission('MANAGE_DISPATCH');

    const [activeTab, setActiveTab] = useState<DispatchTab>('queue');
    const [loading, setLoading] = useState(true);
    const [uploading, setUploading] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [batches, setBatches] = useState<DispatchBatch[]>([]);
    const [queueItems, setQueueItems] = useState<DispatchQueueItem[]>([]);
    const [routes, setRoutes] = useState<DeliveryRouteSummary[]>([]);
    const [drivers, setDrivers] = useState<ProfileLite[]>([]);
    const [driverMap, setDriverMap] = useState<Record<string, ProfileLite>>({});
    const [selectedQueueIds, setSelectedQueueIds] = useState<Set<string>>(new Set());
    const [bulkDriverId, setBulkDriverId] = useState('');
    const [queueSearch, setQueueSearch] = useState('');
    const [historySearch, setHistorySearch] = useState('');
    const [importErrors, setImportErrors] = useState<DispatchImportError[]>([]);
    const [selectedRoute, setSelectedRoute] = useState<DeliveryRouteSummary | null>(null);
    const [routeDetails, setRouteDetails] = useState<RouteDetailItem[] | null>(null);
    const [proofViewerUrl, setProofViewerUrl] = useState<string | null>(null);
    const [routeEditState, setRouteEditState] = useState({ name: '', driverId: '' });
    const [routeItemDrafts, setRouteItemDrafts] = useState<Record<string, { sequence_order: string; notes: string }>>({});
    const [proofDrafts, setProofDrafts] = useState<Record<string, File | null>>({});
    const [savingRouteMeta, setSavingRouteMeta] = useState(false);
    const [savingRouteItemId, setSavingRouteItemId] = useState<string | null>(null);
    const [uploadingProofItemId, setUploadingProofItemId] = useState<string | null>(null);
    const [deletingProofItemId, setDeletingProofItemId] = useState<string | null>(null);
    const [finishingRouteId, setFinishingRouteId] = useState<string | null>(null);
    const [deletingRouteId, setDeletingRouteId] = useState<string | null>(null);
    const deliveryProofsBucket = import.meta.env.VITE_DELIVERY_PROOFS_BUCKET || 'evidence-photos';

    // PostgREST lleva los filtros `in` en la URL: con cientos de UUID la peticion supera el
    // limite del proxy y el navegador solo ve "Failed to fetch". Se consulta por bloques.
    const fetchRowsByIds = async <T,>(
        ids: string[],
        query: (chunk: string[]) => PromiseLike<{ data: T[] | null; error: any }>
    ): Promise<T[]> => {
        const results = await Promise.all(chunkArray(ids, ID_FILTER_CHUNK_SIZE).map(query));
        const failed = results.find((result) => result.error);
        if (failed) throw failed.error;
        return results.flatMap((result) => result.data || []);
    };

    const fetchOrderFlowMap = async (orderIds: string[]) => {
        const normalizedIds = Array.from(new Set(orderIds.filter(Boolean)));
        if (normalizedIds.length === 0) return new Map<string, OrderFlowSnapshot>();

        const orders = await fetchRowsByIds<any>(normalizedIds, (ids) => supabase
            .from('orders')
            .select('id, status, delivery_status, payment_email_status, payment_proof_path, delivery_photo_url, quotation_id')
            .in('id', ids));
        const quotationIds = Array.from(new Set(orders.map((order: any) => order.quotation_id).filter(Boolean)));
        const quotationsMap = new Map<string, { folio: number | null; status: string | null }>();

        if (quotationIds.length > 0) {
            const quotationRows = await fetchRowsByIds<any>(quotationIds, (ids) => supabase
                .from('quotations')
                .select('id, folio, status')
                .in('id', ids));

            quotationRows.forEach((quotation: any) => {
                quotationsMap.set(quotation.id, {
                    folio: quotation.folio ?? null,
                    status: quotation.status ?? null
                });
            });
        }

        return new Map<string, OrderFlowSnapshot>(
            orders.map((order: any) => {
                const quotation = order.quotation_id ? quotationsMap.get(order.quotation_id) : undefined;
                return [order.id, {
                    order_status: order.status ?? null,
                    order_delivery_status: order.delivery_status ?? null,
                    quotation_id: order.quotation_id ?? null,
                    quotation_folio: quotation?.folio ?? null,
                    quotation_status: quotation?.status ?? null,
                    payment_email_status: order.payment_email_status ?? null,
                    payment_proof_path: order.payment_proof_path ?? null,
                    delivery_photo_url: order.delivery_photo_url ?? null
                }];
            })
        );
    };

    const fetchDrivers = async () => {
        const { data, error } = await supabase
            .from('profiles')
            .select('id, email, role, full_name')
            .eq('role', 'driver')
            .order('full_name', { ascending: true });

        if (error) throw error;
        const rows = (data || []) as ProfileLite[];
        setDrivers(rows);
        setDriverMap(rows.reduce<Record<string, ProfileLite>>((acc, item) => {
            acc[item.id] = item;
            return acc;
        }, {}));
    };

    const fetchBatches = async () => {
        const { data, error } = await supabase
            .from('dispatch_import_batches')
            .select('*')
            .order('created_at', { ascending: false })
            .limit(50);

        if (error) throw error;
        const rows = (data || []) as DispatchBatch[];
        setBatches(rows);
    };

    const fetchQueueItems = async () => {
        const { data, error } = await supabase
            .from('dispatch_queue_items')
            .select('*')
            .order('imported_at', { ascending: false })
            .limit(1000);

        if (error) throw error;
        const rows = (data || []) as DispatchQueueItem[];
        const orderFlowMap = await fetchOrderFlowMap(rows.map((row) => row.order_id));
        setQueueItems(rows.map((row) => ({
            ...row,
            ...(orderFlowMap.get(row.order_id) || {
                order_status: null,
                order_delivery_status: null,
                quotation_id: null,
                quotation_folio: null,
                quotation_status: null,
                payment_email_status: null,
                payment_proof_path: null,
                delivery_photo_url: null
            })
        })));
    };

    const fetchRoutes = async () => {
        const { data: routesData, error: routesError } = await supabase
            .from('delivery_routes')
            .select('*')
            .order('created_at', { ascending: false });

        if (routesError) throw routesError;

        const routeRows = (routesData || []) as Array<{ id: string; name: string; driver_id: string | null; status: string; created_at: string }>;
        if (routeRows.length === 0) {
            setRoutes([]);
            return;
        }

        const routeIds = routeRows.map((route) => route.id);
        const itemRows = await fetchRowsByIds<any>(routeIds, (ids) => supabase
            .from('route_items')
            .select('route_id, status')
            .in('route_id', ids));

        const itemsByRoute = new Map<string, Array<{ route_id: string | null; status: string }>>();
        itemRows.forEach((item: any) => {
            if (!item.route_id) return;
            if (!itemsByRoute.has(item.route_id)) itemsByRoute.set(item.route_id, []);
            itemsByRoute.get(item.route_id)!.push(item);
        });

        const summaries: DeliveryRouteSummary[] = routeRows.map((route) => {
            const routeItems = itemsByRoute.get(route.id) || [];
            const pendingCount = routeItems.filter((item) => ['pending', 'rescheduled', 'failed'].includes(normalizeText(item.status).toLowerCase())).length;
            const completedCount = routeItems.filter((item) => normalizeText(item.status).toLowerCase() === 'delivered').length;
            return {
                id: route.id,
                name: route.name,
                driver_id: route.driver_id,
                status: route.status,
                created_at: route.created_at,
                order_count: routeItems.length,
                pending_count: pendingCount,
                completed_count: completedCount
            };
        });

        setRoutes(summaries);
    };

    const refreshAll = async () => {
        setLoading(true);
        try {
            await Promise.all([fetchDrivers(), fetchBatches(), fetchQueueItems(), fetchRoutes()]);
        } catch (error: any) {
            console.error('Error loading dispatch module:', error);
            notify.error(`Error cargando despacho: ${error?.message || 'desconocido'}`);
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        if (!canManageDispatch) return;
        refreshAll();
    }, [canManageDispatch]);

    const queuedItems = useMemo(() => queueItems.filter((item) => item.status === 'queued'), [queueItems]);
    const routedItems = useMemo(() => queueItems.filter((item) => item.status === 'routed'), [queueItems]);
    const historyItems = useMemo(() => queueItems.filter((item) => item.status === 'delivered' || item.status === 'cancelled'), [queueItems]);
    const activeRoutes = useMemo(
        () => routes.filter((route) => normalizeText(route.status).toLowerCase() !== 'completed'),
        [routes]
    );
    const closedRoutes = useMemo(
        () => routes.filter((route) => normalizeText(route.status).toLowerCase() === 'completed'),
        [routes]
    );

    const filteredQueueItems = useMemo(() => {
        const term = cleanComparableText(queueSearch);
        if (!term) return queuedItems;
        return queuedItems.filter((item) => {
            const driver = item.assigned_driver_id ? driverMap[item.assigned_driver_id] : null;
            return [
                item.invoice_number,
                item.order_folio_input,
                item.client_rut_input,
                item.client_name_snapshot,
                item.client_address_snapshot,
                item.imported_address_input,
                item.client_comuna_snapshot,
                item.seller_name_snapshot,
                item.seller_email_snapshot,
                item.quotation_folio,
                item.quotation_status,
                item.order_status,
                item.payment_email_status,
                driver?.full_name,
                driver?.email
            ].some((value) => cleanComparableText(value).includes(term));
        });
    }, [queuedItems, queueSearch, driverMap]);

    const filteredHistoryItems = useMemo(() => {
        const term = cleanComparableText(historySearch);
        if (!term) return historyItems;
        return historyItems.filter((item) => {
            const driver = item.assigned_driver_id ? driverMap[item.assigned_driver_id] : null;
            return [
                item.invoice_number,
                item.order_folio_input,
                item.client_rut_input,
                item.client_name_snapshot,
                item.client_address_snapshot,
                item.seller_name_snapshot,
                item.quotation_folio,
                item.quotation_status,
                item.payment_email_status,
                driver?.full_name,
                driver?.email,
                item.notes
            ].some((value) => cleanComparableText(value).includes(term));
        });
    }, [historyItems, historySearch, driverMap]);

    const latestBatch = batches[0] || null;

    const renderRouteCard = (route: DeliveryRouteSummary) => {
        const driver = route.driver_id ? driverMap[route.driver_id] : null;
        return (
            <button
                key={route.id}
                type="button"
                onClick={() => fetchRouteDetails(route)}
                className="text-left min-w-0 bg-white p-4 sm:p-6 rounded-[2rem] border border-gray-100 shadow-sm hover:shadow-lg hover:border-indigo-100 transition-all"
            >
                <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                        <p className="text-[10px] uppercase tracking-widest font-black text-indigo-400">Ruta</p>
                        <h3 className="text-lg sm:text-xl font-black text-slate-900 mt-1 break-words">{route.name}</h3>
                        <p className="text-sm font-bold text-indigo-600 mt-2 break-all">{driver?.full_name || driver?.email || 'Sin repartidor'}</p>
                        <p className="text-xs text-gray-500 font-medium mt-1">{formatDateTime(route.created_at)}</p>
                    </div>
                    <span className={`shrink-0 px-2 py-1 rounded-lg border text-[10px] font-black uppercase tracking-widest ${routeStatusClass(route.status)}`}>{routeStatusLabel(route.status)}</span>
                </div>
                <div className="mt-5 grid grid-cols-3 gap-2 sm:gap-3 text-center">
                    <div className="bg-slate-50 rounded-2xl px-1.5 sm:px-3 py-3 sm:py-4 min-w-0">
                        <p className="text-[10px] uppercase tracking-wide sm:tracking-widest font-black truncate text-slate-400">Total</p>
                        <p className="text-2xl font-black text-slate-900 mt-1">{route.order_count}</p>
                    </div>
                    <div className="bg-amber-50 rounded-2xl px-1.5 sm:px-3 py-3 sm:py-4 min-w-0">
                        <p className="text-[10px] uppercase tracking-wide sm:tracking-widest font-black truncate text-amber-400">Pendientes</p>
                        <p className="text-2xl font-black text-amber-600 mt-1">{route.pending_count}</p>
                    </div>
                    <div className="bg-emerald-50 rounded-2xl px-1.5 sm:px-3 py-3 sm:py-4 min-w-0">
                        <p className="text-[10px] uppercase tracking-wide sm:tracking-widest font-black truncate text-emerald-400">Entregados</p>
                        <p className="text-2xl font-black text-emerald-600 mt-1">{route.completed_count}</p>
                    </div>
                </div>
                <div className="mt-4 flex items-center gap-1 text-[10px] font-black text-indigo-500 uppercase tracking-widest">
                    Ver detalle <ChevronRight size={12} />
                </div>
            </button>
        );
    };

    const hydrateRouteDrafts = (route: DeliveryRouteSummary, details: RouteDetailItem[]) => {
        setRouteEditState({
            name: route.name || '',
            driverId: route.driver_id || ''
        });
        setRouteItemDrafts(
            details.reduce<Record<string, { sequence_order: string; notes: string }>>((acc, item) => {
                acc[item.id] = {
                    sequence_order: String(item.sequence_order ?? 0),
                    notes: item.notes || ''
                };
                return acc;
            }, {})
        );
        setProofDrafts({});
    };

    const handleDownloadImportTemplate = async () => {
        const { read, utils, writeFile } = await loadXlsx();
        const worksheet = utils.aoa_to_sheet([
            ['numero_factura', 'numero_pedido_crm', 'direccion'],
            ['FAC-100234', '100234', 'Av. Apoquindo 3000, Las Condes, Santiago, Chile'],
            ['FAC-100235', '100235', '']
        ]);
        const workbook = utils.book_new();
        utils.book_append_sheet(workbook, worksheet, 'despacho');
        writeFile(workbook, 'plantilla_rutas_despacho.xlsx');
    };

    const handleDownloadImportErrors = async () => {
        const { read, utils, writeFile } = await loadXlsx();
        if (importErrors.length === 0) return;
        const worksheet = utils.aoa_to_sheet([
            ['fila', 'numero_factura', 'numero_pedido_crm', 'direccion', 'error'],
            ...importErrors.map((item) => [item.row_number, item.invoice_number, item.crm_order_number, item.delivery_address, item.reason])
        ]);
        const workbook = utils.book_new();
        utils.book_append_sheet(workbook, worksheet, 'errores');
        writeFile(workbook, 'errores_importacion_despacho.xlsx');
    };

    const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
        const { read, utils, writeFile } = await loadXlsx();
        const file = event.target.files?.[0];
        if (!file) return;

        setUploading(true);
        setImportErrors([]);

        try {
            const data = await file.arrayBuffer();
            const workbook = read(data);
            const worksheet = workbook.Sheets[workbook.SheetNames[0]];
            const rawRows: Record<string, any>[] = utils.sheet_to_json(worksheet, { defval: '' });

            const parsedRows: DispatchImportRow[] = rawRows
                .map((row, index) => ({
                    row_number: index + 2,
                    invoice_number: normalizeInvoice(getValueByAliases(row, ['numero_factura', 'factura', 'nro_factura', 'folio_factura'])),
                    client_rut: normalizeText(getValueByAliases(row, ['rut_cliente', 'rut'])),
                    crm_order_number: normalizeOrderNumber(getValueByAliases(row, ['numero_pedido_crm', 'pedido', 'pedido_crm', 'folio_pedido'])),
                    delivery_address: normalizeText(getValueByAliases(row, ['direccion', 'direccion_entrega', 'direccion_google', 'direccion_normalizada']))
                }))
                .filter((row) => !isImportRowEmpty(row));

            if (parsedRows.length === 0) {
                throw new Error('El archivo no contiene filas con numero_factura y numero_pedido_crm.');
            }

            const { error } = await supabase.rpc('import_dispatch_invoice_batch', {
                p_rows: parsedRows,
                p_file_name: file.name
            });

            if (error) {
                const validationErrors = parseRpcValidationErrors(error);
                if (validationErrors) {
                    setImportErrors(validationErrors);
                    setActiveTab('upload');
                    return;
                }
                throw error;
            }

            notify.success(`Carga realizada correctamente. Se agregaron ${parsedRows.length} filas a la cola de despacho.`);
            setSelectedQueueIds(new Set());
            setBulkDriverId('');
            setActiveTab('queue');
            await refreshAll();
        } catch (error: any) {
            console.error('Error importing dispatch file:', error);
            notify.error(`Error al importar despacho: ${error?.message || 'desconocido'}`);
        } finally {
            setUploading(false);
            event.target.value = '';
        }
    };

    const toggleQueueSelection = (queueItemId: string) => {
        setSelectedQueueIds((prev) => {
            const next = new Set(prev);
            if (next.has(queueItemId)) next.delete(queueItemId);
            else next.add(queueItemId);
            return next;
        });
    };

    const handleSelectAllQueue = (checked: boolean) => {
        if (checked) {
            setSelectedQueueIds(new Set(filteredQueueItems.map((item) => item.id)));
            return;
        }
        setSelectedQueueIds(new Set());
    };

    const persistAssignedDriver = async (queueItemId: string, driverId: string) => {
        try {
            const { error } = await supabase
                .from('dispatch_queue_items')
                .update({ assigned_driver_id: driverId || null })
                .eq('id', queueItemId)
                .eq('status', 'queued');
            if (error) throw error;
            setQueueItems((prev) => prev.map((item) => item.id === queueItemId ? { ...item, assigned_driver_id: driverId || null } : item));
        } catch (error: any) {
            console.error('Error assigning driver:', error);
            notify.error(`No se pudo asignar repartidor: ${error?.message || 'desconocido'}`);
        }
    };

    const handleBulkAssignDriver = async () => {
        if (!bulkDriverId || selectedQueueIds.size === 0) return;
        try {
            const selectedIds = Array.from(selectedQueueIds);
            const { error } = await supabase
                .from('dispatch_queue_items')
                .update({ assigned_driver_id: bulkDriverId })
                .in('id', selectedIds)
                .eq('status', 'queued');
            if (error) throw error;
            setQueueItems((prev) => prev.map((item) => selectedQueueIds.has(item.id) ? { ...item, assigned_driver_id: bulkDriverId } : item));
            setBulkDriverId('');
        } catch (error: any) {
            console.error('Error bulk assigning driver:', error);
            notify.error(`No se pudo asignar repartidor masivamente: ${error?.message || 'desconocido'}`);
        }
    };

    const handleCancelQueueItem = async (item: DispatchQueueItem) => {
        if (!await confirmAction(`¿Cancelar el despacho pendiente de la factura ${item.invoice_number}?`)) return;
        try {
            const { error } = await supabase
                .from('dispatch_queue_items')
                .update({ status: 'cancelled', cancelled_at: new Date().toISOString() })
                .eq('id', item.id)
                .eq('status', 'queued');
            if (error) throw error;
            setQueueItems((prev) => prev.map((row) => row.id === item.id ? { ...row, status: 'cancelled', cancelled_at: new Date().toISOString() } : row));
            setSelectedQueueIds((prev) => {
                const next = new Set(prev);
                next.delete(item.id);
                return next;
            });
        } catch (error: any) {
            console.error('Error cancelling queue item:', error);
            notify.error(`No se pudo cancelar el item de despacho: ${error?.message || 'desconocido'}`);
        }
    };

    const handleCreateRoutes = async () => {
        const selectedItems = filteredQueueItems.filter((item) => selectedQueueIds.has(item.id));
        if (selectedItems.length === 0) {
            notify.warning('Selecciona al menos un item de la cola para crear rutas.');
            return;
        }

        const missingDriver = selectedItems.filter((item) => !item.assigned_driver_id);
        if (missingDriver.length > 0) {
            const sample = missingDriver.slice(0, 5).map((item) => `Factura ${item.invoice_number}`).join(', ');
            notify.warning(`Faltan repartidores asignados en ${missingDriver.length} item(s): ${sample}`);
            return;
        }

        setSubmitting(true);
        try {
            const payload = selectedItems.map((item) => ({
                queue_item_id: item.id,
                driver_id: item.assigned_driver_id
            }));
            const { error } = await supabase.rpc('create_dispatch_routes_from_queue', { p_items: payload });
            if (error) throw error;
            notify.success('Rutas creadas correctamente.');
            setSelectedQueueIds(new Set());
            setActiveTab('routes');
            await refreshAll();
        } catch (error: any) {
            console.error('Error creating dispatch routes:', error);
            notify.error(`No se pudieron crear las rutas: ${error?.message || 'desconocido'}`);
        } finally {
            setSubmitting(false);
        }
    };

    const fetchRouteDetails = async (route: DeliveryRouteSummary) => {
        setSelectedRoute(route);
        setRouteDetails(null);
        try {
            const { data: routeItemRows, error: routeItemsError } = await supabase
                .from('route_items')
                .select(`
                    id,
                    route_id,
                    order_id,
                    sequence_order,
                    status,
                    notes,
                    delivered_at,
                    proof_photo_url,
                    order:orders (
                        id,
                        folio,
                        client:clients (
                            name,
                            address,
                            office
                        )
                    )
                `)
                .eq('route_id', route.id)
                .order('sequence_order', { ascending: true });

            if (routeItemsError) throw routeItemsError;

            const orderIds = (routeItemRows || []).map((row: any) => row.order_id).filter(Boolean);
            const { data: queueRows, error: queueError } = orderIds.length === 0
                ? { data: [], error: null }
                : await supabase
                    .from('dispatch_queue_items')
                    .select('order_id, invoice_number, seller_name_snapshot, seller_email_snapshot, client_address_snapshot, client_office_snapshot, address_source')
                    .in('order_id', orderIds);

            if (queueError) throw queueError;

            const orderFlowMap = await fetchOrderFlowMap(orderIds);
            const queueByOrderId = new Map<string, {
                invoice_number: string;
                seller_name_snapshot: string | null;
                seller_email_snapshot: string | null;
                client_address_snapshot: string | null;
                client_office_snapshot: string | null;
                address_source: 'client' | 'excel' | string | null;
            }>();
            (queueRows || []).forEach((row: any) => {
                queueByOrderId.set(row.order_id, row);
            });

            const mappedDetails: RouteDetailItem[] = (routeItemRows || []).map((item: any) => {
                const queue = queueByOrderId.get(item.order_id);
                const flow = orderFlowMap.get(item.order_id) || {
                    order_status: null,
                    order_delivery_status: null,
                    quotation_id: null,
                    quotation_folio: null,
                    quotation_status: null,
                    payment_email_status: null,
                    payment_proof_path: null,
                    delivery_photo_url: null
                };
                return {
                    id: item.id,
                    order_id: item.order_id,
                    sequence_order: item.sequence_order || 0,
                    status: item.status || 'pending',
                    notes: item.notes || null,
                    delivered_at: item.delivered_at,
                    proof_photo_url: item.proof_photo_url,
                    order_folio: item.order?.folio || null,
                    client_name: item.order?.client?.name || 'Cliente sin nombre',
                    client_address: queue?.client_address_snapshot || item.order?.client?.address || 'Sin dirección registrada',
                    client_office: queue?.client_office_snapshot || item.order?.client?.office || null,
                    invoice_number: queue?.invoice_number || null,
                    seller_name: queue?.seller_name_snapshot || queue?.seller_email_snapshot || null,
                    address_source: queue?.address_source || 'client',
                    ...flow
                };
            });

            setRouteDetails(mappedDetails);
            hydrateRouteDrafts(route, mappedDetails);
        } catch (error: any) {
            console.error('Error fetching route details:', error);
            notify.error(`No se pudieron cargar los detalles de la ruta: ${error?.message || 'desconocido'}`);
            setSelectedRoute(null);
            setRouteDetails([]);
        }
    };

    const handleDownloadImage = async (url: string, filename: string) => {
        try {
            const response = await fetch(url);
            const blob = await response.blob();
            const blobUrl = window.URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = blobUrl;
            link.download = filename || 'entrega.jpg';
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
            window.URL.revokeObjectURL(blobUrl);
        } catch (error) {
            console.error('Error downloading image:', error);
            notify.error('No se pudo descargar la imagen.');
        }
    };

    const refreshSelectedRoute = async (routeOverride?: DeliveryRouteSummary | null) => {
        const route = routeOverride || selectedRoute;
        if (!route) return;

        const refreshedRoute = routes.find((item) => item.id === route.id) || route;
        await fetchRouteDetails(refreshedRoute);
    };

    const handleSaveRouteMeta = async () => {
        if (!selectedRoute) return;
        const normalizedName = normalizeText(routeEditState.name);
        if (!normalizedName) {
            notify.warning('Debes ingresar un nombre para la ruta.');
            return;
        }
        if (!routeEditState.driverId) {
            notify.warning('Debes seleccionar un repartidor.');
            return;
        }

        setSavingRouteMeta(true);
        try {
            const { error: routeError } = await supabase
                .from('delivery_routes')
                .update({
                    name: normalizedName,
                    driver_id: routeEditState.driverId
                })
                .eq('id', selectedRoute.id);

            if (routeError) throw routeError;

            const { error: queueError } = await supabase
                .from('dispatch_queue_items')
                .update({ assigned_driver_id: routeEditState.driverId })
                .eq('route_id', selectedRoute.id);

            if (queueError) throw queueError;

            const updatedRoute = {
                ...selectedRoute,
                name: normalizedName,
                driver_id: routeEditState.driverId
            };
            setSelectedRoute(updatedRoute);
            await fetchRoutes();
            await refreshSelectedRoute(updatedRoute);
            notify.success('Ruta actualizada correctamente.');
        } catch (error: any) {
            console.error('Error updating route meta:', error);
            notify.error(`No se pudo actualizar la ruta: ${error?.message || 'desconocido'}`);
        } finally {
            setSavingRouteMeta(false);
        }
    };

    const handleSaveRouteItem = async (item: RouteDetailItem) => {
        const draft = routeItemDrafts[item.id];
        if (!draft) return;

        const sequenceOrder = Math.max(1, Math.trunc(Number(draft.sequence_order || item.sequence_order || 1)));
        setSavingRouteItemId(item.id);
        try {
            const { error } = await supabase
                .from('route_items')
                .update({
                    sequence_order: sequenceOrder,
                    notes: draft.notes.trim() || null
                })
                .eq('id', item.id);

            if (error) throw error;

            await fetchRoutes();
            await refreshSelectedRoute();
            notify.success('Pedido de la ruta actualizado.');
        } catch (error: any) {
            console.error('Error updating route item:', error);
            notify.error(`No se pudo actualizar el pedido de la ruta: ${error?.message || 'desconocido'}`);
        } finally {
            setSavingRouteItemId(null);
        }
    };

    const handleFinishSelectedRoute = async () => {
        if (!selectedRoute) return;

        setFinishingRouteId(selectedRoute.id);
        try {
            const { error } = await supabase.rpc('finish_delivery_route', {
                p_route_id: selectedRoute.id
            });

            if (error) throw error;

            await fetchRoutes();
            await refreshSelectedRoute({
                ...selectedRoute,
                status: 'completed'
            });
            notify.success('Ruta terminada correctamente.');
        } catch (error: any) {
            console.error('Error finishing selected route:', error);
            notify.error(`No se pudo terminar la ruta: ${error?.message || 'desconocido'}`);
        } finally {
            setFinishingRouteId(null);
        }
    };

    const handleDeleteSelectedRoute = async () => {
        if (!selectedRoute) return;

        const confirmed = await confirmAction(
            `¿Eliminar la ruta "${selectedRoute.name}"?\n\nLos pedidos volverán a la cola de despacho para rearmar una nueva ruta. Esta acción no se permite si la ruta ya tiene entregas registradas.`
        );
        if (!confirmed) return;

        setDeletingRouteId(selectedRoute.id);
        try {
            const { error } = await supabase.rpc('delete_delivery_route', {
                p_route_id: selectedRoute.id
            });

            if (error) throw error;

            await refreshAll();
            setSelectedRoute(null);
            setRouteDetails(null);
            notify.success('Ruta eliminada y pedidos devueltos a la cola de despacho.');
        } catch (error: any) {
            console.error('Error deleting route:', error);
            notify.error(`No se pudo eliminar la ruta: ${error?.message || 'desconocido'}`);
        } finally {
            setDeletingRouteId(null);
        }
    };

    const handleAdminProofUpload = async (item: RouteDetailItem, markDelivered: boolean) => {
        const file = proofDrafts[item.id];
        if (!file) {
            notify.warning('Debes seleccionar una imagen primero.');
            return;
        }

        setUploadingProofItemId(item.id);
        try {
            const extension = file.name.split('.').pop() || 'jpg';
            const path = `manual-delivery-proofs/${selectedRoute?.id || 'route'}/${item.order_id}_${Date.now()}.${extension}`;
            await uploadFileToStorage({
                bucket: deliveryProofsBucket,
                path,
                file
            });

            const { data: publicData } = supabase.storage
                .from(deliveryProofsBucket)
                .getPublicUrl(path);
            const publicUrl = publicData.publicUrl;
            const deliveredAt = item.delivered_at || new Date().toISOString();

            const routeItemPayload: Record<string, any> = {
                proof_photo_url: publicUrl,
            };
            if (markDelivered) {
                routeItemPayload.status = 'delivered';
                routeItemPayload.delivered_at = deliveredAt;
            }

            const { error: routeItemError } = await supabase
                .from('route_items')
                .update(routeItemPayload)
                .eq('id', item.id);

            if (routeItemError) throw routeItemError;

            const orderPayload: Record<string, any> = {
                delivery_photo_url: publicUrl,
            };
            if (markDelivered) {
                orderPayload.delivery_status = 'delivered';
                orderPayload.delivered_at = deliveredAt;
            }

            const { error: orderError } = await supabase
                .from('orders')
                .update(orderPayload)
                .eq('id', item.order_id);

            if (orderError) throw orderError;

            setProofDrafts((prev) => ({ ...prev, [item.id]: null }));
            await fetchRoutes();
            await refreshSelectedRoute();
            notify.success(markDelivered ? 'Entrega registrada manualmente con imagen.' : 'Imagen de entrega adjuntada correctamente.');
        } catch (error: any) {
            console.error('Error uploading admin delivery proof:', error);
            notify.error(`No se pudo adjuntar la imagen de entrega: ${error?.message || 'desconocido'}`);
        } finally {
            setUploadingProofItemId(null);
        }
    };

    const handleAdminMarkClosed = async (item: RouteDetailItem) => {
        const file = proofDrafts[item.id];
        if (!file) {
            notify.warning('Debes seleccionar una imagen primero.');
            return;
        }

        setUploadingProofItemId(item.id);
        try {
            await markDeliveryAttemptClosed({
                order: {
                    id: item.order_id,
                    route_item_id: item.id,
                },
                photoFile: file,
                bucket: deliveryProofsBucket,
                notes: routeItemDrafts[item.id]?.notes ?? item.notes ?? null,
            });

            setProofDrafts((prev) => ({ ...prev, [item.id]: null }));
            await fetchRoutes();
            await refreshSelectedRoute();
            notify.success('Cliente marcado como cerrado y pedido devuelto a la cola de despacho.');
        } catch (error: any) {
            console.error('Error marking admin delivery as closed:', error);
            notify.error(`No se pudo registrar cliente cerrado: ${error?.message || 'desconocido'}`);
        } finally {
            setUploadingProofItemId(null);
        }
    };

    const handleDeleteProofPhoto = async (item: RouteDetailItem) => {
        if (!item.proof_photo_url && !item.delivery_photo_url) {
            notify.warning('Este pedido no tiene una foto de entrega guardada.');
            return;
        }

        const confirmed = await confirmAction('¿Eliminar la foto de prueba de entrega? Luego podrás subir una nueva imagen.');
        if (!confirmed) return;

        setDeletingProofItemId(item.id);
        try {
            const proofPath = getStoragePathFromPublicUrl(deliveryProofsBucket, item.proof_photo_url || item.delivery_photo_url);
            if (proofPath) {
                const { error: storageError } = await supabase.storage
                    .from(deliveryProofsBucket)
                    .remove([proofPath]);

                if (storageError && !String(storageError.message || '').toLowerCase().includes('not found')) {
                    throw storageError;
                }
            }

            const { error: routeItemError } = await supabase
                .from('route_items')
                .update({ proof_photo_url: null })
                .eq('id', item.id);

            if (routeItemError) throw routeItemError;

            const { error: orderError } = await supabase
                .from('orders')
                .update({ delivery_photo_url: null })
                .eq('id', item.order_id);

            if (orderError) throw orderError;

            setProofDrafts((prev) => ({ ...prev, [item.id]: null }));
            if (proofViewerUrl && proofViewerUrl === (item.proof_photo_url || item.delivery_photo_url)) {
                setProofViewerUrl(null);
            }
            await fetchRoutes();
            await refreshSelectedRoute();
            notify.success('Foto de prueba eliminada. Ya puedes subir una nueva.');
        } catch (error: any) {
            console.error('Error deleting delivery proof photo:', error);
            notify.error(`No se pudo eliminar la foto de entrega: ${error?.message || 'desconocido'}`);
        } finally {
            setDeletingProofItemId(null);
        }
    };

    if (!canManageDispatch) {
        return <div className="p-10 text-center font-bold text-gray-500">Acceso denegado. Este módulo es solo para Admin, Facturación y Tesorería.</div>;
    }

    if (loading) {
        return <div className="p-10 text-center font-bold text-gray-500">Cargando centro de despacho...</div>;
    }

    return (
        <div className="space-y-6 sm:space-y-8 w-full mx-auto">
            <div className="space-y-4">
                <div className="flex flex-col lg:flex-row justify-between gap-4 lg:items-end">
                    <div className="min-w-0">
                        <h2 className="text-2xl sm:text-4xl font-black text-gray-900 tracking-tight">Centro de Despacho</h2>
                        <p className="text-gray-400 font-medium mt-1 text-sm sm:text-lg">Carga facturas, valida pedidos CRM y arma rutas desde una cola controlada</p>
                    </div>

                    <div className="flex sm:inline-flex max-w-full overflow-x-auto no-scrollbar bg-gray-100 p-1 rounded-2xl self-stretch sm:self-start lg:self-auto sm:flex-wrap gap-1">
                        <button onClick={() => setActiveTab('upload')} className={`shrink-0 whitespace-nowrap px-3 sm:px-4 py-2 rounded-xl text-sm font-black transition-all ${activeTab === 'upload' ? 'bg-slate-900 text-white shadow' : 'text-gray-500 hover:text-gray-700'}`}>Carga</button>
                        <button onClick={() => setActiveTab('queue')} className={`shrink-0 whitespace-nowrap px-3 sm:px-4 py-2 rounded-xl text-sm font-black transition-all ${activeTab === 'queue' ? 'bg-slate-900 text-white shadow' : 'text-gray-500 hover:text-gray-700'}`}>Cola pendiente</button>
                        <button onClick={() => setActiveTab('routes')} className={`shrink-0 whitespace-nowrap px-3 sm:px-4 py-2 rounded-xl text-sm font-black transition-all ${activeTab === 'routes' ? 'bg-slate-900 text-white shadow' : 'text-gray-500 hover:text-gray-700'}`}>Rutas</button>
                        <button onClick={() => setActiveTab('history')} className={`shrink-0 whitespace-nowrap px-3 sm:px-4 py-2 rounded-xl text-sm font-black transition-all ${activeTab === 'history' ? 'bg-slate-900 text-white shadow' : 'text-gray-500 hover:text-gray-700'}`}>Historial</button>
                    </div>
                </div>

                <div className="grid grid-cols-2 md:grid-cols-4 gap-3 sm:gap-4">
                    <div className="bg-white p-4 sm:p-6 rounded-3xl border border-gray-100 shadow-sm flex items-center justify-between gap-2">
                        <div>
                            <p className="text-[10px] uppercase font-black text-gray-400 tracking-widest">Lotes</p>
                            <p className="text-2xl sm:text-3xl font-black text-gray-900">{batches.length}</p>
                        </div>
                        <div className="hidden sm:flex w-12 h-12 bg-gray-50 rounded-2xl items-center justify-center text-gray-500"><FileSpreadsheet size={24} /></div>
                    </div>
                    <div className="bg-white p-4 sm:p-6 rounded-3xl border border-amber-100 shadow-sm flex items-center justify-between gap-2">
                        <div>
                            <p className="text-[10px] uppercase font-black text-amber-400 tracking-widest">En cola</p>
                            <p className="text-2xl sm:text-3xl font-black text-amber-600">{queuedItems.length}</p>
                        </div>
                        <div className="hidden sm:flex w-12 h-12 bg-amber-50 rounded-2xl items-center justify-center text-amber-500"><PackageCheck size={24} /></div>
                    </div>
                    <div className="bg-white p-4 sm:p-6 rounded-3xl border border-indigo-100 shadow-sm flex items-center justify-between gap-2">
                        <div>
                            <p className="text-[10px] uppercase font-black text-indigo-400 tracking-widest">En ruta</p>
                            <p className="text-2xl sm:text-3xl font-black text-indigo-600">{routedItems.length}</p>
                        </div>
                        <div className="hidden sm:flex w-12 h-12 bg-indigo-50 rounded-2xl items-center justify-center text-indigo-500"><Truck size={24} /></div>
                    </div>
                    <div className="bg-white p-4 sm:p-6 rounded-3xl border border-emerald-100 shadow-sm flex items-center justify-between gap-2">
                        <div>
                            <p className="text-[10px] uppercase font-black text-emerald-400 tracking-widest">Cerrados</p>
                            <p className="text-2xl sm:text-3xl font-black text-emerald-600">{historyItems.length}</p>
                        </div>
                        <div className="hidden sm:flex w-12 h-12 bg-emerald-50 rounded-2xl items-center justify-center text-emerald-500"><CheckCircle2 size={24} /></div>
                    </div>
                </div>
            </div>

            {activeTab === 'upload' && (
                <div className="space-y-6">
                    <div className="bg-white border border-gray-100 rounded-[2rem] p-4 sm:p-6 shadow-sm">
                        <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4">
                            <div className="min-w-0">
                                <p className="text-[10px] uppercase tracking-widest font-black text-gray-400">Importación oficial</p>
                                <h3 className="text-xl sm:text-2xl font-black text-gray-900 mt-1">Cargar rutas desde Excel</h3>
                                <p className="text-sm font-medium text-gray-500 mt-2">Columnas esperadas: <span className="font-black text-gray-700">numero_factura</span>, <span className="font-black text-gray-700">numero_pedido_crm</span> y <span className="font-black text-gray-700">direccion</span> opcional.</p>
                                <p className="text-xs font-bold text-indigo-600 mt-2">Si la dirección viene vacía, se usa la dirección registrada del cliente en el CRM.</p>
                                <p className="text-xs font-bold text-red-500 mt-2">Si una fila falla, se cancela la carga completa.</p>
                            </div>

                            <div className="flex flex-wrap items-center gap-2">
                                <div className="relative">
                                    <input
                                        type="file"
                                        accept=".xlsx,.xls,.csv"
                                        onChange={handleFileUpload}
                                        className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                                        disabled={uploading || submitting}
                                    />
                                    <button className={`px-5 py-2.5 rounded-xl text-sm font-black flex items-center transition-all ${uploading ? 'bg-gray-200 text-gray-400' : 'bg-emerald-500 hover:bg-emerald-600 text-white'}`}>
                                        <Upload size={16} className="mr-2" />
                                        {uploading ? 'Validando...' : 'Subir Excel'}
                                    </button>
                                </div>
                                <button onClick={handleDownloadImportTemplate} className="bg-white text-gray-700 px-4 py-2.5 rounded-xl text-sm font-bold flex items-center border border-gray-200 hover:bg-gray-50 transition-all">
                                    <Download size={16} className="mr-2" /> Plantilla
                                </button>
                                <button onClick={refreshAll} className="bg-white text-gray-700 px-4 py-2.5 rounded-xl text-sm font-bold flex items-center border border-gray-200 hover:bg-gray-50 transition-all">
                                    <RotateCcw size={16} className="mr-2" /> Actualizar
                                </button>
                            </div>
                        </div>
                    </div>

                    {latestBatch && (
                        <div className="bg-indigo-50 border border-indigo-100 rounded-[2rem] p-4 sm:p-6">
                            <p className="text-[10px] uppercase tracking-widest font-black text-indigo-400">Última carga exitosa</p>
                            <div className="mt-3 grid grid-cols-2 md:grid-cols-4 gap-4 text-sm font-bold text-slate-700">
                                <div className="col-span-2 md:col-span-1">
                                    <p className="text-xs text-slate-400 uppercase tracking-widest">Archivo</p>
                                    <p className="mt-1 break-all">{latestBatch.file_name}</p>
                                </div>
                                <div>
                                    <p className="text-xs text-slate-400 uppercase tracking-widest">Filas</p>
                                    <p className="mt-1">{latestBatch.row_count}</p>
                                </div>
                                <div>
                                    <p className="text-xs text-slate-400 uppercase tracking-widest">Fecha</p>
                                    <p className="mt-1">{formatDateTime(latestBatch.created_at)}</p>
                                </div>
                                <div>
                                    <p className="text-xs text-slate-400 uppercase tracking-widest">Lote</p>
                                    <p className="mt-1">{latestBatch.id.slice(0, 8)}</p>
                                </div>
                            </div>
                        </div>
                    )}

                    {importErrors.length > 0 && (
                        <div className="bg-red-50 border border-red-100 rounded-[2rem] p-4 sm:p-6 space-y-4">
                            <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                                <div>
                                    <h4 className="font-black text-red-700">Errores de importación</h4>
                                    <p className="text-sm font-medium text-red-500">No se guardó ninguna fila. Corrige el archivo y vuelve a subirlo.</p>
                                </div>
                                <button onClick={handleDownloadImportErrors} className="self-start bg-white text-red-600 px-4 py-2 rounded-xl text-sm font-bold border border-red-200 hover:bg-red-50 transition-all">
                                    Descargar errores Excel
                                </button>
                            </div>
                            <div className="overflow-x-auto rounded-2xl border border-red-100 bg-white">
                                <table className="min-w-[640px] md:min-w-full text-sm">
                                    <thead className="bg-red-50 text-red-600 uppercase text-[10px] tracking-widest font-black">
                                        <tr>
                                            <th className="px-4 py-3 text-left">Fila</th>
                                            <th className="px-4 py-3 text-left">Factura</th>
                                            <th className="px-4 py-3 text-left">Pedido CRM</th>
                                            <th className="px-4 py-3 text-left">Dirección</th>
                                            <th className="px-4 py-3 text-left">Motivo</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {importErrors.map((errorItem, index) => (
                                            <tr key={`${errorItem.row_number}-${index}`} className="border-t border-red-50 text-slate-700">
                                                <td className="px-4 py-3 font-black">{errorItem.row_number}</td>
                                                <td className="px-4 py-3">{errorItem.invoice_number || '—'}</td>
                                                <td className="px-4 py-3">{errorItem.crm_order_number || '—'}</td>
                                                <td className="px-4 py-3">{errorItem.delivery_address || '—'}</td>
                                                <td className="px-4 py-3 text-red-600 font-bold">{errorItem.reason}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    )}
                </div>
            )}

            {activeTab === 'queue' && (
                <div className="space-y-6">
                    <div className="bg-white border border-gray-100 rounded-[2rem] p-4 sm:p-5 shadow-sm">
                        <div className="flex flex-col xl:flex-row gap-3 xl:items-center xl:justify-between">
                            <div className="flex-1">
                                <p className="text-[10px] uppercase tracking-widest font-black text-gray-400">Cola pendiente</p>
                                <p className="text-sm font-bold text-gray-700 mt-1">Items importados, validados y listos para asignar a repartidor.</p>
                            </div>
                            <div className="flex flex-col md:flex-row gap-2 w-full xl:w-auto">
                                <input
                                    value={queueSearch}
                                    onChange={(event) => setQueueSearch(event.target.value)}
                                    placeholder="Buscar por factura, pedido, cliente, direccion, vendedor o repartidor"
                                    className="w-full md:w-auto md:min-w-[320px] rounded-xl border border-gray-200 px-4 py-3 text-base sm:text-sm font-medium outline-none focus:border-indigo-300"
                                />
                                <select
                                    value={bulkDriverId}
                                    onChange={(event) => setBulkDriverId(event.target.value)}
                                    className="w-full md:w-auto rounded-xl border border-gray-200 px-4 py-3 text-base sm:text-sm font-bold outline-none focus:border-indigo-300"
                                >
                                    <option value="">Asignar repartidor a seleccionados</option>
                                    {drivers.map((driver) => (
                                        <option key={driver.id} value={driver.id}>{driver.full_name || driver.email}</option>
                                    ))}
                                </select>
                                <button
                                    onClick={handleBulkAssignDriver}
                                    disabled={!bulkDriverId || selectedQueueIds.size === 0}
                                    className={`rounded-xl px-4 py-3 text-sm font-black transition-all ${!bulkDriverId || selectedQueueIds.size === 0 ? 'bg-gray-200 text-gray-400' : 'bg-slate-900 text-white hover:bg-slate-800'}`}
                                >
                                    Aplicar
                                </button>
                            </div>
                        </div>
                    </div>

                    {filteredQueueItems.length > 0 && (
                        <div className="bg-white p-4 sm:p-5 rounded-[2rem] shadow-sm border border-gray-100 flex flex-col md:flex-row justify-between gap-3 sm:gap-4 md:items-center sticky bottom-2 sm:bottom-6 z-20">
                            <label className="flex items-center gap-3 text-sm font-bold text-gray-700">
                                <input
                                    type="checkbox"
                                    checked={filteredQueueItems.length > 0 && selectedQueueIds.size === filteredQueueItems.length}
                                    onChange={(event) => handleSelectAllQueue(event.target.checked)}
                                    className="w-5 h-5 rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
                                />
                                Seleccionar visibles ({filteredQueueItems.length})
                            </label>
                            <div className="flex items-center justify-between sm:justify-start gap-3">
                                <span className="text-sm font-black text-indigo-600">{selectedQueueIds.size} seleccionados</span>
                                <button
                                    onClick={handleCreateRoutes}
                                    disabled={submitting || selectedQueueIds.size === 0}
                                    className={`px-6 py-3 rounded-xl text-sm font-black transition-all ${submitting || selectedQueueIds.size === 0 ? 'bg-gray-200 text-gray-400' : 'bg-indigo-600 text-white hover:bg-indigo-700 shadow-indigo-200 shadow-lg'}`}
                                >
                                    {submitting ? 'Creando rutas...' : 'Crear rutas'}
                                </button>
                            </div>
                        </div>
                    )}

                    {filteredQueueItems.length === 0 ? (
                        <div className="bg-white border border-gray-100 rounded-[2rem] p-6 sm:p-10 text-center text-gray-400 font-bold">
                            No hay items pendientes en la cola de despacho.
                        </div>
                    ) : (
                        <div className="space-y-4">
                            {filteredQueueItems.map((item) => {
                                const assignedDriver = item.assigned_driver_id ? driverMap[item.assigned_driver_id] : null;
                                return (
                                    <div key={item.id} className="bg-white p-4 sm:p-6 rounded-[2rem] border border-gray-100 shadow-sm">
                                        <div className="flex flex-col xl:flex-row xl:items-start xl:justify-between gap-4">
                                            <div className="flex items-start gap-3 sm:gap-4 flex-1 min-w-0">
                                                <input
                                                    type="checkbox"
                                                    checked={selectedQueueIds.has(item.id)}
                                                    onChange={() => toggleQueueSelection(item.id)}
                                                    className="mt-1 w-5 h-5 shrink-0 rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
                                                />
                                                <div className="space-y-3 flex-1 min-w-0">
                                                    <div className="flex flex-wrap items-center gap-2">
                                                        <span className="px-2 py-1 rounded-lg bg-slate-900 text-white text-[10px] font-black uppercase tracking-widest">Factura {item.invoice_number}</span>
                                                        <span className="px-2 py-1 rounded-lg bg-indigo-50 text-indigo-700 text-[10px] font-black uppercase tracking-widest">Pedido #{item.order_folio_input}</span>
                                                        <span className={`px-2 py-1 rounded-lg border text-[10px] font-black uppercase tracking-widest ${queueStatusClass[item.status]}`}>{queueStatusLabel[item.status]}</span>
                                                        <span className="px-2 py-1 rounded-lg bg-gray-50 text-gray-500 text-[10px] font-black uppercase tracking-widest">Lote {item.batch_id.slice(0, 8)}</span>
                                                    </div>

                                                    <div>
                                                        <h3 className="text-lg sm:text-xl font-black text-slate-900 break-words">{item.client_name_snapshot}</h3>
                                                        <div className="mt-2 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3 text-sm text-slate-600 font-medium">
                                                            <p className="flex flex-wrap items-start gap-x-2 gap-y-0.5 min-w-0"><Hash size={15} className="mt-0.5 shrink-0 text-slate-400" /> RUT: <span className="font-black text-slate-800">{item.client_rut_input}</span></p>
                                                            <p className="flex flex-wrap items-start gap-x-2 gap-y-0.5 min-w-0"><Building2 size={15} className="mt-0.5 shrink-0 text-slate-400" /> Vendedor: <span className="font-black text-slate-800 break-all">{item.seller_name_snapshot || item.seller_email_snapshot || 'Sin vendedor'}</span></p>
                                                            <p className="flex items-start gap-2 min-w-0 break-words"><MapPin size={15} className="mt-0.5 shrink-0 text-slate-400" /> {item.client_address_snapshot || 'Sin dirección'}{item.client_office_snapshot ? ` (${item.client_office_snapshot})` : ''}</p>
                                                            <p className="flex items-start gap-2"><CalendarClock size={15} className="mt-0.5 text-slate-400" /> Cargado: <span className="font-black text-slate-800">{formatDateTime(item.imported_at)}</span></p>
                                                        </div>
                                                    </div>

                                                    <OrderFlowPills row={item} />

                                                    <div className="flex flex-wrap items-center gap-3 text-xs font-bold text-slate-500">
                                                        <span>Total pedido: <span className="text-slate-900">{formatCurrency(item.order_total_snapshot)}</span></span>
                                                        <span>Comuna: <span className="text-slate-900">{item.client_comuna_snapshot || '—'}</span></span>
                                                        <span>Teléfono: <span className="text-slate-900">{item.client_phone_snapshot || '—'}</span></span>
                                                        <span>Dirección origen: <span className="text-slate-900">{item.address_source === 'excel' ? 'Excel' : 'Ficha cliente'}</span></span>
                                                    </div>
                                                </div>
                                            </div>

                                            <div className="w-full xl:w-[320px] space-y-3 shrink-0">
                                                <div>
                                                    <p className="text-[10px] uppercase tracking-widest font-black text-gray-400 mb-2">Repartidor</p>
                                                    <select
                                                        value={item.assigned_driver_id || ''}
                                                        onChange={(event) => persistAssignedDriver(item.id, event.target.value)}
                                                        className="w-full rounded-xl border border-gray-200 px-4 py-3 text-base sm:text-sm font-bold outline-none focus:border-indigo-300"
                                                    >
                                                        <option value="">Seleccionar repartidor...</option>
                                                        {drivers.map((driver) => (
                                                            <option key={driver.id} value={driver.id}>{driver.full_name || driver.email}</option>
                                                        ))}
                                                    </select>
                                                    <p className="mt-1 text-xs text-gray-400 font-medium">{assignedDriver ? `Asignado a ${assignedDriver.full_name || assignedDriver.email}` : 'Aún no asignado'}</p>
                                                </div>

                                                <button
                                                    onClick={() => handleCancelQueueItem(item)}
                                                    className="w-full rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-black text-red-600 hover:bg-red-100 transition-all"
                                                >
                                                    Cancelar item
                                                </button>
                                            </div>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            )}

            {activeTab === 'routes' && (
                <div className="space-y-6">
                    <div className="bg-white border border-gray-100 rounded-[2rem] p-4 sm:p-5 shadow-sm flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                        <div className="min-w-0">
                            <p className="text-[10px] uppercase tracking-widest font-black text-gray-400">Rutas de despacho</p>
                            <p className="text-sm font-bold text-gray-700 mt-1">Revisa rutas activas y también las rutas cerradas recientes.</p>
                        </div>
                        <button onClick={fetchRoutes} className="self-start sm:self-auto shrink-0 bg-white text-gray-700 px-4 py-2.5 rounded-xl text-sm font-bold flex items-center border border-gray-200 hover:bg-gray-50 transition-all">
                            <RotateCcw size={16} className="mr-2" /> Actualizar
                        </button>
                    </div>

                    <div className="grid grid-cols-3 gap-3 sm:gap-4">
                        <div className="bg-white rounded-[2rem] border border-gray-100 p-4 sm:p-5 shadow-sm">
                            <p className="text-[10px] uppercase tracking-widest font-black text-gray-400">Activas</p>
                            <p className="mt-2 text-2xl sm:text-3xl font-black text-indigo-600">{activeRoutes.length}</p>
                        </div>
                        <div className="bg-white rounded-[2rem] border border-gray-100 p-4 sm:p-5 shadow-sm">
                            <p className="text-[10px] uppercase tracking-widest font-black text-gray-400">Cerradas</p>
                            <p className="mt-2 text-2xl sm:text-3xl font-black text-emerald-600">{closedRoutes.length}</p>
                        </div>
                        <div className="bg-white rounded-[2rem] border border-gray-100 p-4 sm:p-5 shadow-sm">
                            <p className="text-[10px] uppercase tracking-widest font-black text-gray-400">Total rutas</p>
                            <p className="mt-2 text-2xl sm:text-3xl font-black text-slate-900">{routes.length}</p>
                        </div>
                    </div>

                    <div className="space-y-4">
                        <div className="flex items-center justify-between gap-3">
                            <div className="min-w-0">
                                <h3 className="text-lg sm:text-xl font-black text-slate-900">Rutas activas</h3>
                                <p className="text-sm font-bold text-gray-500 mt-1">Incluye rutas asignadas y en progreso.</p>
                            </div>
                            <span className="px-3 py-1 rounded-full bg-indigo-50 text-indigo-700 text-xs font-black uppercase tracking-widest">{activeRoutes.length}</span>
                        </div>
                        {activeRoutes.length === 0 ? (
                            <div className="bg-white rounded-[2rem] p-6 sm:p-10 border border-gray-100 text-center text-gray-400 font-bold">No hay rutas activas en este momento.</div>
                        ) : (
                            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 sm:gap-6">
                                {activeRoutes.map(renderRouteCard)}
                            </div>
                        )}
                    </div>

                    <div className="space-y-4">
                        <div className="flex items-center justify-between gap-3">
                            <div className="min-w-0">
                                <h3 className="text-lg sm:text-xl font-black text-slate-900">Rutas cerradas recientes</h3>
                                <p className="text-sm font-bold text-gray-500 mt-1">Aquí podrás revisar rutas ya terminadas, incluyendo las de hoy.</p>
                            </div>
                            <span className="px-3 py-1 rounded-full bg-emerald-50 text-emerald-700 text-xs font-black uppercase tracking-widest">{closedRoutes.length}</span>
                        </div>
                        {closedRoutes.length === 0 ? (
                            <div className="bg-white rounded-[2rem] p-6 sm:p-10 border border-gray-100 text-center text-gray-400 font-bold">No hay rutas cerradas todavía.</div>
                        ) : (
                            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 sm:gap-6">
                                {closedRoutes.map(renderRouteCard)}
                            </div>
                        )}
                    </div>
                </div>
            )}

            {activeTab === 'history' && (
                <div className="space-y-6">
                    <div className="bg-white border border-gray-100 rounded-[2rem] p-4 sm:p-5 shadow-sm">
                        <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4">
                            <div>
                                <p className="text-[10px] uppercase tracking-widest font-black text-gray-400">Historial</p>
                                <p className="text-sm font-bold text-gray-700 mt-1">Revisa lotes subidos y despachos ya cerrados o cancelados.</p>
                            </div>
                            <input
                                value={historySearch}
                                onChange={(event) => setHistorySearch(event.target.value)}
                                placeholder="Buscar por factura, pedido, cliente, direccion, vendedor o repartidor"
                                className="w-full xl:w-auto xl:min-w-[320px] rounded-xl border border-gray-200 px-4 py-3 text-base sm:text-sm font-medium outline-none focus:border-indigo-300"
                            />
                        </div>
                    </div>

                    <div className="grid grid-cols-1 xl:grid-cols-[360px_minmax(0,1fr)] gap-4 sm:gap-6">
                        <div className="bg-white border border-gray-100 rounded-[2rem] p-4 sm:p-6 shadow-sm space-y-4">
                            <div className="flex items-center gap-2 text-slate-900 font-black">
                                <HistoryIcon size={18} /> Lotes importados
                            </div>
                            {batches.length === 0 ? (
                                <p className="text-sm text-gray-400 font-bold">Aún no hay lotes registrados.</p>
                            ) : (
                                <div className="space-y-3 max-h-[560px] overflow-y-auto pr-1">
                                    {batches.map((batch) => (
                                        <div key={batch.id} className="rounded-2xl border border-slate-100 bg-slate-50 p-4">
                                            <p className="text-xs font-black text-slate-900 break-all">{batch.file_name}</p>
                                            <div className="mt-2 text-xs font-medium text-slate-500 space-y-1">
                                                <p>Filas: <span className="font-black text-slate-700">{batch.row_count}</span></p>
                                                <p>Fecha: <span className="font-black text-slate-700">{formatDateTime(batch.created_at)}</span></p>
                                                <p>Lote: <span className="font-black text-slate-700">{batch.id.slice(0, 8)}</span></p>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>

                        <div className="bg-white border border-gray-100 rounded-[2rem] p-4 sm:p-6 shadow-sm min-w-0">
                            <div className="flex items-center gap-2 text-slate-900 font-black mb-4">
                                <CheckCircle2 size={18} /> Despachos cerrados o cancelados
                            </div>
                            {filteredHistoryItems.length === 0 ? (
                                <p className="text-sm text-gray-400 font-bold">No hay items de historial para mostrar.</p>
                            ) : (
                                <div className="overflow-x-auto">
                                    <table className="min-w-[860px] md:min-w-full text-sm">
                                        <thead className="text-[10px] uppercase tracking-widest font-black text-gray-400">
                                            <tr>
                                                <th className="text-left py-3 pr-4">Factura</th>
                                                <th className="text-left py-3 pr-4">Pedido</th>
                                                <th className="text-left py-3 pr-4">Cliente</th>
                                                <th className="text-left py-3 pr-4">Vendedor</th>
                                                <th className="text-left py-3 pr-4">Repartidor</th>
                                                <th className="text-left py-3 pr-4">Estado</th>
                                                <th className="text-left py-3 pr-4">Prueba</th>
                                                <th className="text-left py-3 pr-4">Fecha</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {filteredHistoryItems.map((item) => {
                                                const driver = item.assigned_driver_id ? driverMap[item.assigned_driver_id] : null;
                                                const effectiveDate = item.delivered_at || item.cancelled_at || item.routed_at || item.imported_at;
                                                return (
                                                    <tr key={item.id} className="border-t border-gray-100">
                                                        <td className="py-3 pr-4 font-black text-slate-900">{item.invoice_number}</td>
                                                        <td className="py-3 pr-4 text-slate-600">#{item.order_folio_input}</td>
                                                        <td className="py-3 pr-4 text-slate-600">{item.client_name_snapshot}</td>
                                                        <td className="py-3 pr-4 text-slate-600">{item.seller_name_snapshot || item.seller_email_snapshot || '—'}</td>
                                                        <td className="py-3 pr-4 text-slate-600">{driver?.full_name || driver?.email || '—'}</td>
                                                        <td className="py-3 pr-4"><span className={`px-2 py-1 rounded-lg border text-[10px] font-black uppercase tracking-widest ${queueStatusClass[item.status]}`}>{queueStatusLabel[item.status]}</span></td>
                                                        <td className="py-3 pr-4">
                                                            {item.status === 'delivered' && item.delivery_photo_url ? (
                                                                <button
                                                                    type="button"
                                                                    onClick={() => setProofViewerUrl(item.delivery_photo_url)}
                                                                    className="inline-flex items-center gap-2 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-[11px] font-black uppercase tracking-widest text-indigo-700 transition hover:bg-indigo-100"
                                                                >
                                                                    <Camera size={14} />
                                                                    Ver foto
                                                                </button>
                                                            ) : item.status === 'delivered' ? (
                                                                <span className="text-xs font-bold text-gray-400">Sin foto</span>
                                                            ) : (
                                                                <span className="text-xs font-bold text-gray-300">—</span>
                                                            )}
                                                        </td>
                                                        <td className="py-3 pr-4 text-slate-600">{formatDateTime(effectiveDate)}</td>
                                                    </tr>
                                                );
                                            })}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            )}

            {selectedRoute && (
                <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4">
                    <div className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm" onClick={() => setSelectedRoute(null)} />
                    <div className="relative z-10 w-full max-w-5xl max-h-[92dvh] sm:max-h-[90vh] overflow-hidden rounded-t-[2rem] sm:rounded-[2.5rem] bg-white shadow-2xl flex flex-col">
                        <div className="bg-slate-900 p-5 sm:p-8 text-white flex justify-between items-center gap-3 shrink-0">
                            <div className="min-w-0">
                                <h3 className="text-xl sm:text-2xl font-black italic break-words">{selectedRoute.name}</h3>
                                <p className="text-slate-400 text-sm font-bold mt-1 break-all">{selectedRoute.driver_id ? (driverMap[selectedRoute.driver_id]?.full_name || driverMap[selectedRoute.driver_id]?.email || 'Repartidor') : 'Sin repartidor'}</p>
                            </div>
                            <button onClick={() => setSelectedRoute(null)} className="shrink-0 w-10 h-10 sm:w-12 sm:h-12 bg-white/10 rounded-full flex items-center justify-center hover:bg-white/20 transition-all">
                                <X size={24} />
                            </button>
                        </div>

                        <div className="flex-1 overflow-y-auto overscroll-contain p-3 pb-[calc(1rem+env(safe-area-inset-bottom))] sm:p-8 bg-gray-50/50">
                            {routeDetails === null ? (
                                <div className="text-center py-20">
                                    <div className="animate-spin w-12 h-12 border-4 border-indigo-500 border-t-transparent rounded-full mx-auto mb-4"></div>
                                    <p className="text-gray-400 font-bold uppercase tracking-widest text-xs">Cargando detalle de la ruta...</p>
                                </div>
                            ) : routeDetails.length === 0 ? (
                                <div className="text-center py-20 text-gray-400 font-bold">Esta ruta no tiene pedidos visibles.</div>
                            ) : (
                                <div className="space-y-6">
                                    {normalizeText(selectedRoute.status).toLowerCase() !== 'completed' && (
                                        <div className="rounded-[1.5rem] sm:rounded-[2rem] border border-indigo-100 bg-white p-4 sm:p-6 shadow-sm">
                                            <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-5">
                                                <div className="space-y-4 flex-1 min-w-0">
                                                    <div>
                                                        <p className="text-[10px] uppercase tracking-widest font-black text-indigo-400">Control de ruta</p>
                                                        <h4 className="mt-1 text-lg font-black text-slate-900">Editar ruta activa</h4>
                                                        <p className="mt-1 text-sm font-medium text-gray-500">Cambia nombre, repartidor, orden de entregas o deja la ruta terminada desde administración.</p>
                                                    </div>
                                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                                        <div>
                                                            <label className="text-[10px] uppercase tracking-widest font-black text-gray-400">Nombre de la ruta</label>
                                                            <input
                                                                value={routeEditState.name}
                                                                onChange={(event) => setRouteEditState((prev) => ({ ...prev, name: event.target.value }))}
                                                                className="mt-2 w-full rounded-2xl border border-gray-200 bg-gray-50 px-4 py-3 text-base sm:text-sm font-bold text-slate-900 outline-none focus:border-indigo-300"
                                                            />
                                                        </div>
                                                        <div>
                                                            <label className="text-[10px] uppercase tracking-widest font-black text-gray-400">Repartidor asignado</label>
                                                            <select
                                                                value={routeEditState.driverId}
                                                                onChange={(event) => setRouteEditState((prev) => ({ ...prev, driverId: event.target.value }))}
                                                                className="mt-2 w-full rounded-2xl border border-gray-200 bg-gray-50 px-4 py-3 text-base sm:text-sm font-bold text-slate-900 outline-none focus:border-indigo-300"
                                                            >
                                                                <option value="">Selecciona repartidor</option>
                                                                {drivers.map((driver) => (
                                                                    <option key={driver.id} value={driver.id}>
                                                                        {driver.full_name || driver.email || 'Repartidor'}
                                                                    </option>
                                                                ))}
                                                            </select>
                                                        </div>
                                                    </div>
                                                </div>
                                                <div className="flex flex-col sm:flex-row gap-3">
                                                    <button
                                                        onClick={handleSaveRouteMeta}
                                                        disabled={savingRouteMeta}
                                                        className="px-5 py-3 rounded-2xl bg-indigo-600 text-white text-sm font-black hover:bg-indigo-700 transition-all disabled:opacity-60"
                                                    >
                                                        {savingRouteMeta ? 'Guardando...' : 'Guardar ruta'}
                                                    </button>
                                                    <button
                                                        onClick={handleFinishSelectedRoute}
                                                        disabled={finishingRouteId === selectedRoute.id}
                                                        className="px-5 py-3 rounded-2xl bg-emerald-500 text-white text-sm font-black hover:bg-emerald-600 transition-all disabled:opacity-60"
                                                    >
                                                        {finishingRouteId === selectedRoute.id ? 'Terminando...' : 'Dar por terminada'}
                                                    </button>
                                                    <button
                                                        onClick={handleDeleteSelectedRoute}
                                                        disabled={deletingRouteId === selectedRoute.id}
                                                        className="px-5 py-3 rounded-2xl bg-rose-500 text-white text-sm font-black hover:bg-rose-600 transition-all disabled:opacity-60"
                                                    >
                                                        {deletingRouteId === selectedRoute.id ? 'Eliminando...' : 'Eliminar ruta'}
                                                    </button>
                                                </div>
                                            </div>
                                        </div>
                                    )}

                                    <div className="space-y-4">
                                    {routeDetails.map((item) => (
                                        <div key={item.id} className="bg-white p-4 sm:p-6 rounded-[1.5rem] sm:rounded-[2rem] border border-gray-100 shadow-sm flex flex-col xl:flex-row gap-4 xl:items-center xl:justify-between">
                                            <div className="flex items-start gap-3 sm:gap-4 flex-1 min-w-0">
                                                <div className="w-9 h-9 sm:w-11 sm:h-11 rounded-2xl bg-slate-50 text-slate-400 font-black flex items-center justify-center shrink-0">{item.sequence_order}</div>
                                                <div className="min-w-0 flex-1 space-y-2">
                                                    <div className="flex flex-wrap items-center gap-2">
                                                        <span className="px-2 py-1 rounded-lg bg-slate-900 text-white text-[10px] font-black uppercase tracking-widest">Factura {item.invoice_number || '—'}</span>
                                                        <span className="px-2 py-1 rounded-lg bg-indigo-50 text-indigo-700 text-[10px] font-black uppercase tracking-widest">Pedido #{item.order_folio || item.order_id.slice(0, 8)}</span>
                                                        <span className={`px-2 py-1 rounded-lg border text-[10px] font-black uppercase tracking-widest ${routeItemStatusClass(item.status)}`}>{routeItemStatusLabel(item.status)}</span>
                                                        {item.address_source === 'excel' && (
                                                            <span className="px-2 py-1 rounded-lg border text-[10px] font-black uppercase tracking-widest bg-fuchsia-50 text-fuchsia-700 border-fuchsia-100">Dirección Excel</span>
                                                        )}
                                                    </div>
                                                    <h4 className="font-black text-slate-900 text-base sm:text-lg break-words">{item.client_name}</h4>
                                                    <p className="text-sm text-slate-500 font-medium flex items-start gap-2 break-words"><MapPin size={15} className="mt-0.5 shrink-0" /> {item.client_address}{item.client_office ? ` (${item.client_office})` : ''}</p>
                                                    <p className="text-xs font-bold text-slate-500 flex items-center gap-2 min-w-0"><User size={13} className="shrink-0" /> {item.seller_name || 'Sin vendedor'}</p>
                                                    <OrderFlowPills row={item} />
                                                    {normalizeText(selectedRoute.status).toLowerCase() !== 'completed' && (
                                                        <div className="mt-3 rounded-2xl border border-slate-100 bg-slate-50 p-3 sm:p-4 space-y-3">
                                                            <div className="grid grid-cols-1 md:grid-cols-[120px_minmax(0,1fr)_auto] gap-3 items-start">
                                                                <div>
                                                                    <label className="text-[10px] uppercase tracking-widest font-black text-gray-400">Orden</label>
                                                                    <input
                                                                        type="number"
                                                                        min={1}
                                                                        value={routeItemDrafts[item.id]?.sequence_order || String(item.sequence_order)}
                                                                        onChange={(event) => setRouteItemDrafts((prev) => ({
                                                                            ...prev,
                                                                            [item.id]: {
                                                                                sequence_order: event.target.value,
                                                                                notes: prev[item.id]?.notes ?? item.notes ?? ''
                                                                            }
                                                                        }))}
                                                                        className="mt-2 w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-base sm:text-sm font-bold text-slate-900 outline-none focus:border-indigo-300"
                                                                    />
                                                                </div>
                                                                <div>
                                                                    <label className="text-[10px] uppercase tracking-widest font-black text-gray-400">Nota interna de entrega</label>
                                                                    <textarea
                                                                        rows={2}
                                                                        value={routeItemDrafts[item.id]?.notes ?? item.notes ?? ''}
                                                                        onChange={(event) => setRouteItemDrafts((prev) => ({
                                                                            ...prev,
                                                                            [item.id]: {
                                                                                sequence_order: prev[item.id]?.sequence_order ?? String(item.sequence_order),
                                                                                notes: event.target.value
                                                                            }
                                                                        }))}
                                                                        className="mt-2 w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-base sm:text-sm font-medium text-slate-700 outline-none focus:border-indigo-300 resize-none"
                                                                        placeholder="Ej: recibido por conserjería, reagendado, incidencia, etc."
                                                                    />
                                                                </div>
                                                                <button
                                                                    onClick={() => handleSaveRouteItem(item)}
                                                                    disabled={savingRouteItemId === item.id}
                                                                    className="w-full md:w-auto md:mt-6 px-4 py-3 md:py-2 rounded-xl bg-slate-900 text-white text-xs font-black uppercase tracking-widest hover:bg-slate-800 transition-all disabled:opacity-60"
                                                                >
                                                                    {savingRouteItemId === item.id ? 'Guardando...' : 'Guardar item'}
                                                                </button>
                                                            </div>

                                                        </div>
                                                    )}
                                                    <div className="mt-3 rounded-2xl border border-slate-100 bg-slate-50 p-3 sm:p-4 space-y-3">
                                                        <div className="grid grid-cols-2 md:grid-cols-[minmax(0,1fr)_auto_auto] gap-2 sm:gap-3 items-end">
                                                            <div className="col-span-2 md:col-span-1 min-w-0">
                                                                <label className="text-[10px] uppercase tracking-widest font-black text-gray-400">Imagen de entrega manual</label>
                                                                <input
                                                                    type="file"
                                                                    accept="image/*"
                                                                    onChange={(event) => setProofDrafts((prev) => ({
                                                                        ...prev,
                                                                        [item.id]: event.target.files?.[0] || null
                                                                    }))}
                                                                    className="mt-2 block w-full min-w-0 rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm font-medium text-slate-700"
                                                                />
                                                                {proofDrafts[item.id] && (
                                                                    <p className="mt-2 text-xs font-bold text-indigo-600 break-all">{proofDrafts[item.id]?.name}</p>
                                                                )}
                                                            </div>
                                                            <button
                                                                onClick={() => handleAdminProofUpload(item, false)}
                                                                disabled={uploadingProofItemId === item.id}
                                                                className="px-2 sm:px-4 py-3 rounded-xl border border-indigo-200 bg-indigo-50 text-indigo-700 text-xs font-black uppercase tracking-wide sm:tracking-widest hover:bg-indigo-100 transition-all disabled:opacity-60"
                                                            >
                                                                {uploadingProofItemId === item.id ? 'Subiendo...' : 'Adjuntar imagen'}
                                                            </button>
                                                            <button
                                                                onClick={() => handleDeleteProofPhoto(item)}
                                                                disabled={deletingProofItemId === item.id || (!item.proof_photo_url && !item.delivery_photo_url)}
                                                                className="px-2 sm:px-4 py-3 rounded-xl border border-rose-200 bg-white text-rose-700 text-xs font-black uppercase tracking-wide sm:tracking-widest hover:bg-rose-50 transition-all disabled:opacity-50"
                                                            >
                                                                {deletingProofItemId === item.id ? 'Eliminando...' : 'Eliminar foto'}
                                                            </button>
                                                            {normalizeText(item.status).toLowerCase() !== 'delivered' && (
                                                                <button
                                                                    onClick={() => handleAdminMarkClosed(item)}
                                                                    disabled={uploadingProofItemId === item.id}
                                                                    className="px-2 sm:px-4 py-3 rounded-xl border border-rose-200 bg-rose-50 text-rose-700 text-xs font-black uppercase tracking-wide sm:tracking-widest hover:bg-rose-100 transition-all disabled:opacity-60"
                                                                >
                                                                    {uploadingProofItemId === item.id ? 'Guardando...' : 'Cliente cerrado'}
                                                                </button>
                                                            )}
                                                            {normalizeText(item.status).toLowerCase() !== 'delivered' && (
                                                                <button
                                                                    onClick={() => handleAdminProofUpload(item, true)}
                                                                    disabled={uploadingProofItemId === item.id}
                                                                    className="px-2 sm:px-4 py-3 rounded-xl bg-emerald-500 text-white text-xs font-black uppercase tracking-wide sm:tracking-widest hover:bg-emerald-600 transition-all disabled:opacity-60"
                                                                >
                                                                    {uploadingProofItemId === item.id ? 'Registrando...' : 'Marcar entregado'}
                                                                </button>
                                                            )}
                                                        </div>
                                                    </div>
                                                </div>
                                            </div>

                                            <div className="flex items-center justify-end gap-4 shrink-0">
                                                <div className="text-right">
                                                    <p className="text-[10px] uppercase tracking-widest font-black text-gray-400">
                                                        {normalizeText(item.status).toLowerCase() === 'closed' ? 'Cerrado' : 'Entregado'}
                                                    </p>
                                                    <p className="text-xs font-bold text-gray-700 mt-1">{formatDateTime(item.delivered_at)}</p>
                                                </div>
                                                {item.proof_photo_url ? (
                                                    <div className="relative group/proof">
                                                        <img
                                                            src={item.proof_photo_url}
                                                            alt="Prueba de entrega"
                                                            className="w-20 h-20 object-cover rounded-2xl cursor-zoom-in border border-gray-100 shadow-sm"
                                                            onClick={() => setProofViewerUrl(item.proof_photo_url)}
                                                        />
                                                        <button
                                                            onClick={(event) => {
                                                                event.stopPropagation();
                                                                handleDownloadImage(item.proof_photo_url!, `entrega_factura_${item.invoice_number || item.order_folio || item.id}.jpg`);
                                                            }}
                                                            className="absolute top-1 right-1 w-7 h-7 bg-white/90 rounded-lg flex items-center justify-center text-indigo-600 opacity-100 sm:opacity-0 sm:group-hover/proof:opacity-100 transition-opacity shadow-lg"
                                                            title="Descargar foto"
                                                        >
                                                            <Download size={14} />
                                                        </button>
                                                        <button
                                                            onClick={(event) => {
                                                                event.stopPropagation();
                                                                void handleDeleteProofPhoto(item);
                                                            }}
                                                            disabled={deletingProofItemId === item.id}
                                                            className="absolute bottom-1 right-1 w-7 h-7 bg-white/90 rounded-lg flex items-center justify-center text-rose-600 opacity-100 sm:opacity-0 sm:group-hover/proof:opacity-100 transition-opacity shadow-lg disabled:opacity-60"
                                                            title="Eliminar foto"
                                                        >
                                                            <Trash2 size={14} />
                                                        </button>
                                                    </div>
                                                ) : (
                                                    <div className="w-20 h-20 bg-gray-50 rounded-2xl border border-dashed border-gray-200 flex flex-col items-center justify-center text-gray-300 gap-1">
                                                        <Camera size={16} />
                                                        <span className="text-[8px] font-black">SIN FOTO</span>
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                    ))}
                                    </div>
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            )}

            {proofViewerUrl && (
                <div className="fixed inset-0 z-[60] bg-black/95 flex items-center justify-center p-4">
                    <div className="absolute top-[calc(1rem+env(safe-area-inset-top))] right-4 sm:top-8 sm:right-8 flex gap-3 sm:gap-4">
                        <button
                            onClick={() => handleDownloadImage(proofViewerUrl, 'prueba_entrega.jpg')}
                            className="w-12 h-12 bg-white/10 rounded-full flex items-center justify-center text-white hover:bg-white/20 transition-all z-10"
                            title="Descargar"
                        >
                            <Download size={24} />
                        </button>
                        <button
                            onClick={() => setProofViewerUrl(null)}
                            className="w-12 h-12 bg-white/10 rounded-full flex items-center justify-center text-white hover:bg-white/20 transition-all z-10"
                        >
                            <X size={24} />
                        </button>
                    </div>
                    <img src={proofViewerUrl} alt="Prueba de entrega" className="max-w-full max-h-full object-contain rounded-lg shadow-2xl" />
                </div>
            )}
        </div>
    );
};

export default Dispatch;
