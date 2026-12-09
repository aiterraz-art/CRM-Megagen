import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Eye, FileText, History, PackageCheck, RefreshCw, RotateCcw, Search, ShoppingCart, Send, Truck } from 'lucide-react';
import { supabase } from '../services/supabase';
import { useUser } from '../contexts/UserContext';
import {
    clearPersistedModalDraft,
    isPersistedDraftFresh,
    loadPersistedModalDraft,
    savePersistedModalDraft
} from '../utils/modalDrafts';
import { sendOrderNotificationEmail } from '../utils/orderEmail';
import { formatPaymentTermsFromCreditDays, getClientCreditDays } from '../utils/credit';
import { generateOrderPdfFile, type OrderPdfData } from '../utils/orderPdf';
import PaymentProofPreviewModal from '../components/modals/PaymentProofPreviewModal';
import OrderNotificationHistoryModal from '../components/modals/OrderNotificationHistoryModal';
import type { OrderNotificationLog } from '../utils/orderNotification';
import OrderItemsPreviewModal, { type OrderItemsPreviewItem } from '../components/modals/OrderItemsPreviewModal';
import OrderPdfPreviewModal from '../components/modals/OrderPdfPreviewModal';

import { notify, confirmAction } from '../utils/feedback';
type OrderStatusFilter = 'active' | 'completed' | 'cancelled';
type DeliveryStatusFilter = 'all' | 'pending' | 'assigned' | 'out_for_delivery' | 'delivered' | 'courier_shipped';
type ViewMode = 'all' | 'mine';
type CourierProvider = 'chileexpress' | 'fedex';

type EnrichedOrder = {
    id: string;
    folio: number | null;
    quotation_id: string | null;
    quotation_folio: number | null;
    client_name: string;
    seller_name: string;
    status: string | null;
    delivery_status: string | null;
    total_amount: number | null;
    created_at: string | null;
    user_id: string | null;
    payment_email_status: string | null;
    payment_email_error: string | null;
    payment_proof_path: string | null;
    payment_proof_name: string | null;
    payment_proof_mime_type: string | null;
    delivery_photo_url: string | null;
    shipment_method: string | null;
    courier_name: string | null;
    tracking_number: string | null;
    courier_marked_at: string | null;
};

const formatMoney = (value: number | null | undefined) => `$${Number(value || 0).toLocaleString('es-CL')}`;
const formatDate = (value: string | null | undefined) => value ? new Date(value).toLocaleString('es-CL') : '-';
const PAYMENT_PROOFS_BUCKET = 'payment-proofs';
// Ambos borradores usaban sessionStorage, que el navegador descarta al cerrar la pestana
// o la aplicacion en el movil, justo el caso en el que hacian falta.
const ORDER_ITEMS_PREVIEW_STORAGE_KEY = 'orders:items-preview';
const COURIER_MODAL_DRAFT_STORAGE_KEY = 'orders:courier-shipment';

type CourierModalDraft = {
    orderId: string;
    courierProvider: CourierProvider;
    trackingNumber: string;
};
const CHUNK_SIZE = 50;
const PAGE_SIZE = 10;

const COURIER_OPTIONS: Array<{ value: CourierProvider; label: string }> = [
    { value: 'chileexpress', label: 'Chilexpress' },
    { value: 'fedex', label: 'FedEx' }
];

const normalizeDeliveryStatus = (status: string | null | undefined) => {
    const normalized = String(status || '').trim().toLowerCase();
    return normalized || 'pending';
};

const normalizeShipmentMethod = (value: string | null | undefined) => {
    const normalized = String(value || '').trim().toLowerCase();
    return normalized || 'local_dispatch';
};

const isCourierShipment = (order: Pick<EnrichedOrder, 'shipment_method'>) =>
    normalizeShipmentMethod(order.shipment_method) === 'courier';

const getCourierLabel = (courierName: string | null | undefined) => {
    const normalized = String(courierName || '').trim().toLowerCase();
    if (normalized === 'chileexpress') return 'Chilexpress';
    if (normalized === 'fedex') return 'FedEx';
    return courierName || 'Courier';
};

const chunkArray = <T,>(values: T[], size: number) => {
    if (values.length <= size) return [values];
    const chunks: T[][] = [];
    for (let index = 0; index < values.length; index += size) {
        chunks.push(values.slice(index, index + size));
    }
    return chunks;
};

const canResendOrderEmail = (
    canResendAnyOrder: boolean,
    profileId: string | null | undefined,
    order: EnrichedOrder
) => {
    if (!profileId) return false;
    if (String(order.status || '').toLowerCase() === 'cancelled') return false;
    return canResendAnyOrder || order.user_id === profileId;
};

const canCancelOrder = (
    canCancelAnyOrder: boolean,
    profileId: string | null | undefined,
    order: EnrichedOrder
) => {
    if (!profileId) return false;
    return canCancelAnyOrder || order.user_id === profileId;
};

const getPaymentEmailStatusStyles = (status: string | null | undefined) => {
    switch ((status || '').toLowerCase()) {
        case 'sent':
            return 'bg-emerald-100 text-emerald-700';
        case 'failed':
            return 'bg-red-100 text-red-700';
        case 'pending':
            return 'bg-amber-100 text-amber-700';
        default:
            return 'bg-gray-100 text-gray-600';
    }
};

const getPaymentEmailStatusLabel = (status: string | null | undefined) => {
    switch ((status || '').toLowerCase()) {
        case 'sent':
            return 'Correo enviado';
        case 'failed':
            return 'Error correo';
        case 'pending':
            return 'Pendiente correo';
        default:
            return 'Sin envio';
    }
};

const getDeliveryStatusStyles = (status: string | null | undefined) => {
    switch (normalizeDeliveryStatus(status)) {
        case 'pending':
            return 'bg-gray-100 text-gray-600';
        case 'assigned':
            return 'bg-amber-100 text-amber-700';
        case 'out_for_delivery':
            return 'bg-indigo-100 text-indigo-700';
        case 'delivered':
            return 'bg-emerald-100 text-emerald-700';
        case 'courier_shipped':
            return 'bg-sky-100 text-sky-700';
        default:
            return 'bg-gray-100 text-gray-600';
    }
};

const getDeliveryStatusLabel = (status: string | null | undefined) => {
    switch (normalizeDeliveryStatus(status)) {
        case 'pending':
            return 'Pendiente';
        case 'assigned':
            return 'Asignado';
        case 'out_for_delivery':
            return 'En reparto';
        case 'delivered':
            return 'Entregado';
        case 'courier_shipped':
            return 'Encomienda enviada';
        default:
            return status || 'Pendiente';
    }
};

const Orders = () => {
    const { profile, hasPermission } = useUser();
    // La lista ya no se carga entera: la base devuelve una pagina con la busqueda, los
    // filtros y el orden ya resueltos.
    const [orders, setOrders] = useState<EnrichedOrder[]>([]);
    const [orderTotals, setOrderTotals] = useState({ total: 0, completed: 0, delivered: 0, billedAmount: 0 });
    const [loading, setLoading] = useState(true);
    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    const [lastRefreshAt, setLastRefreshAt] = useState<string | null>(null);
    const [search, setSearch] = useState('');
    // La busqueda viaja a la base, asi que se espera a que el usuario deje de escribir.
    const [debouncedSearch, setDebouncedSearch] = useState('');
    const [orderStatusFilter, setOrderStatusFilter] = useState<OrderStatusFilter>('active');
    const [deliveryStatusFilter, setDeliveryStatusFilter] = useState<DeliveryStatusFilter>('all');
    const [dateFrom, setDateFrom] = useState('');
    const [dateTo, setDateTo] = useState('');
    const [viewMode, setViewMode] = useState<ViewMode>('all');
    const [currentPage, setCurrentPage] = useState(1);
    const [resendingOrderId, setResendingOrderId] = useState<string | null>(null);
    const [selectedProofOrder, setSelectedProofOrder] = useState<EnrichedOrder | null>(null);
    const [proofPreviewState, setProofPreviewState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
    const [proofFile, setProofFile] = useState<File | null>(null);
    const [proofBlobUrl, setProofBlobUrl] = useState<string | null>(null);
    const [proofError, setProofError] = useState<string | null>(null);
    const [selectedDeliveryProofOrder, setSelectedDeliveryProofOrder] = useState<EnrichedOrder | null>(null);
    const [deliveryProofPreviewState, setDeliveryProofPreviewState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
    const [deliveryProofFile, setDeliveryProofFile] = useState<File | null>(null);
    const [deliveryProofBlobUrl, setDeliveryProofBlobUrl] = useState<string | null>(null);
    const [deliveryProofError, setDeliveryProofError] = useState<string | null>(null);
    const [notificationLogsByOrderId, setNotificationLogsByOrderId] = useState<Record<string, OrderNotificationLog[]>>({});
    const [selectedNotificationOrder, setSelectedNotificationOrder] = useState<EnrichedOrder | null>(null);
    const [notificationHistoryLoading, setNotificationHistoryLoading] = useState(false);
    const [notificationHistoryError, setNotificationHistoryError] = useState<string | null>(null);
    const [selectedItemsOrder, setSelectedItemsOrder] = useState<EnrichedOrder | null>(null);
    const [orderItemsPreviewState, setOrderItemsPreviewState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
    const [orderItemsPreview, setOrderItemsPreview] = useState<OrderItemsPreviewItem[]>([]);
    const [orderItemsPreviewError, setOrderItemsPreviewError] = useState<string | null>(null);
    const [pendingItemsPreviewRestoreId, setPendingItemsPreviewRestoreId] = useState<string | null>(() => {
        const savedDraft = loadPersistedModalDraft<{ orderId: string }>(ORDER_ITEMS_PREVIEW_STORAGE_KEY);

        if (!savedDraft || !isPersistedDraftFresh(savedDraft)) {
            if (savedDraft) clearPersistedModalDraft(ORDER_ITEMS_PREVIEW_STORAGE_KEY);
            return null;
        }

        return savedDraft.data?.orderId || null;
    });
    const [selectedOrderPdfOrder, setSelectedOrderPdfOrder] = useState<EnrichedOrder | null>(null);
    const [orderPdfPreviewState, setOrderPdfPreviewState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
    const [orderPdfFile, setOrderPdfFile] = useState<File | null>(null);
    const [orderPdfBlobUrl, setOrderPdfBlobUrl] = useState<string | null>(null);
    const [orderPdfError, setOrderPdfError] = useState<string | null>(null);
    const [cancellingOrderId, setCancellingOrderId] = useState<string | null>(null);
    const [courierModalOrder, setCourierModalOrder] = useState<EnrichedOrder | null>(null);
    const [courierProvider, setCourierProvider] = useState<CourierProvider>('chileexpress');
    const [trackingNumber, setTrackingNumber] = useState('');
    const [courierModalError, setCourierModalError] = useState<string | null>(null);
    const [savingCourierOrderId, setSavingCourierOrderId] = useState<string | null>(null);
    const [pendingCourierModalRestoreId, setPendingCourierModalRestoreId] = useState<string | null>(() => {
        const savedDraft = loadPersistedModalDraft<CourierModalDraft>(COURIER_MODAL_DRAFT_STORAGE_KEY);

        if (!savedDraft || !isPersistedDraftFresh(savedDraft)) {
            if (savedDraft) clearPersistedModalDraft(COURIER_MODAL_DRAFT_STORAGE_KEY);
            return null;
        }

        return savedDraft.data?.orderId || null;
    });

    const canViewAll = hasPermission('VIEW_ALL_ORDERS');
    const canResendAnyOrder = hasPermission('RESEND_ORDER_EMAIL');
    const canCancelAnyOrder = hasPermission('CANCEL_ORDERS');
    const canManageCourierShipment = hasPermission('MANAGE_COURIER_SHIPMENTS');

    const fetchOrders = useCallback(async () => {
        setLoading(true);
        setErrorMessage(null);
        try {
            // Los limites de fecha se calculan aqui, con la hora local del navegador,
            // exactamente como cuando el filtro se aplicaba sobre la lista ya cargada.
            const { data, error } = await supabase.rpc('search_orders_paged', {
                p_actor_id: profile?.id ?? null,
                p_can_view_all: canViewAll,
                p_view_mode: viewMode,
                p_order_status: orderStatusFilter,
                p_delivery_status: deliveryStatusFilter,
                p_search: debouncedSearch,
                p_date_from: dateFrom ? new Date(`${dateFrom}T00:00:00`).toISOString() : null,
                p_date_to: dateTo ? new Date(`${dateTo}T23:59:59`).toISOString() : null,
                p_limit: PAGE_SIZE,
                p_offset: Math.max(0, (currentPage - 1) * PAGE_SIZE)
            });
            if (error) throw error;

            const rows = (data || []) as Array<any>;
            const loaded = rows.map((row) => row.order) as Array<any>;

            // Los indicadores describen el conjunto filtrado completo, no la pagina.
            setOrderTotals({
                total: Number(rows[0]?.total_count || 0),
                completed: Number(rows[0]?.completed_count || 0),
                delivered: Number(rows[0]?.delivered_count || 0),
                billedAmount: Number(rows[0]?.billed_amount || 0)
            });

            if (loaded.length === 0) {
                setOrders([]);
                setLastRefreshAt(new Date().toISOString());
                return;
            }

            const clientIds = Array.from(new Set(loaded.map((o) => o.client_id).filter(Boolean)));
            const userIds = Array.from(new Set(loaded.map((o) => o.user_id).filter(Boolean)));
            const quotationIds = Array.from(new Set(loaded.map((o) => o.quotation_id).filter(Boolean)));

            const fetchChunkedRows = async <TRow,>(
                table: 'clients' | 'profiles' | 'quotations',
                selectClause: string,
                ids: string[]
            ): Promise<TRow[]> => {
                if (ids.length === 0) return [];

                const chunks = chunkArray(ids, CHUNK_SIZE);
                const results = await Promise.all(
                    chunks.map(async (chunk) => {
                        const { data, error } = await supabase.from(table).select(selectClause).in('id', chunk);
                        if (error) throw error;
                        return (data || []) as TRow[];
                    })
                );

                return results.flat();
            };

            const [clientsRows, profilesRows, quotationsRows] = await Promise.all([
                fetchChunkedRows<any>('clients', 'id, name', clientIds),
                fetchChunkedRows<any>('profiles', 'id, full_name, email', userIds),
                fetchChunkedRows<any>('quotations', 'id, folio', quotationIds)
            ]);

            const clientsMap = new Map<string, any>(clientsRows.map((client: any) => [client.id, client]));
            const profilesMap = new Map<string, any>(profilesRows.map((profileRow: any) => [profileRow.id, profileRow]));
            const quotationsMap = new Map<string, any>(quotationsRows.map((quotation: any) => [quotation.id, quotation]));

            const enriched: EnrichedOrder[] = loaded.map((order: any) => {
                const seller = profilesMap.get(order.user_id || '');
                const client = clientsMap.get(order.client_id || '');
                const quotation = quotationsMap.get(order.quotation_id || '');

                return {
                    id: order.id,
                    folio: order.folio ?? null,
                    quotation_id: order.quotation_id ?? null,
                    quotation_folio: quotation?.folio ?? null,
                    client_name: client?.name || 'Cliente no disponible',
                    seller_name: seller?.full_name || seller?.email || 'Sin vendedor',
                    status: order.status ?? null,
                    delivery_status: order.delivery_status ?? null,
                    total_amount: order.total_amount ?? 0,
                    created_at: order.created_at ?? null,
                    user_id: order.user_id ?? null,
                    payment_email_status: order.payment_email_status ?? null,
                    payment_email_error: order.payment_email_error ?? null,
                    payment_proof_path: order.payment_proof_path ?? null,
                    payment_proof_name: order.payment_proof_name ?? null,
                    payment_proof_mime_type: order.payment_proof_mime_type ?? null,
                    delivery_photo_url: order.delivery_photo_url ?? null,
                    shipment_method: order.shipment_method ?? null,
                    courier_name: order.courier_name ?? null,
                    tracking_number: order.tracking_number ?? null,
                    courier_marked_at: order.courier_marked_at ?? null
                };
            });

            setOrders(enriched);
            setLastRefreshAt(new Date().toISOString());
        } catch (error: any) {
            console.error('Error fetching orders:', error);
            setErrorMessage(error?.message || 'No se pudo cargar el módulo de pedidos.');
            setOrders([]);
            setNotificationLogsByOrderId({});
        } finally {
            setLoading(false);
        }
    }, [
        canViewAll,
        profile?.id,
        viewMode,
        orderStatusFilter,
        deliveryStatusFilter,
        debouncedSearch,
        dateFrom,
        dateTo,
        currentPage
    ]);

    const openNotificationHistory = useCallback(async (order: EnrichedOrder) => {
        setSelectedNotificationOrder(order);
        setNotificationHistoryLoading(true);
        setNotificationHistoryError(null);

        if (notificationLogsByOrderId[order.id]) {
            setNotificationHistoryLoading(false);
            return;
        }

        try {
            const { data, error } = await supabase
                .from('order_notification_logs')
                .select('id, order_id, sender_email, to_recipients, cc_recipients, status, gmail_message_id, gmail_thread_id, error_message, request_source, sent_at, created_at')
                .eq('order_id', order.id)
                .order('created_at', { ascending: false });

            if (error) throw error;

            setNotificationLogsByOrderId((prev) => ({
                ...prev,
                [order.id]: (data || []) as OrderNotificationLog[]
            }));
        } catch (error: any) {
            console.error('Error loading order notification history:', error);
            setNotificationHistoryError(error?.message || 'No se pudo cargar el historial de correos.');
        } finally {
            setNotificationHistoryLoading(false);
        }
    }, [notificationLogsByOrderId]);

    useEffect(() => {
        if (profile?.id) {
            fetchOrders();
        }
    }, [fetchOrders, profile?.id]);

    const cleanupProofPreview = useCallback(() => {
        if (proofBlobUrl) {
            URL.revokeObjectURL(proofBlobUrl);
        }
        setProofBlobUrl(null);
        setProofFile(null);
        setProofError(null);
        setProofPreviewState('idle');
    }, [proofBlobUrl]);

    useEffect(() => {
        return () => {
            if (proofBlobUrl) {
                URL.revokeObjectURL(proofBlobUrl);
            }
        };
    }, [proofBlobUrl]);

    useEffect(() => {
        return () => {
            if (deliveryProofBlobUrl) {
                URL.revokeObjectURL(deliveryProofBlobUrl);
            }
        };
    }, [deliveryProofBlobUrl]);

    useEffect(() => {
        return () => {
            if (orderPdfBlobUrl) {
                URL.revokeObjectURL(orderPdfBlobUrl);
            }
        };
    }, [orderPdfBlobUrl]);

    const closeProofPreview = useCallback(() => {
        cleanupProofPreview();
        setSelectedProofOrder(null);
    }, [cleanupProofPreview]);

    const cleanupDeliveryProofPreview = useCallback(() => {
        if (deliveryProofBlobUrl) {
            URL.revokeObjectURL(deliveryProofBlobUrl);
        }
        setDeliveryProofBlobUrl(null);
        setDeliveryProofFile(null);
        setDeliveryProofError(null);
        setDeliveryProofPreviewState('idle');
    }, [deliveryProofBlobUrl]);

    const closeDeliveryProofPreview = useCallback(() => {
        cleanupDeliveryProofPreview();
        setSelectedDeliveryProofOrder(null);
    }, [cleanupDeliveryProofPreview]);

    const downloadProofFile = useCallback((file: File | null) => {
        if (!file) return;
        const url = URL.createObjectURL(file);
        const link = document.createElement('a');
        link.href = url;
        link.download = file.name || 'comprobante_pago';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
    }, []);

    const cleanupOrderPdfPreview = useCallback(() => {
        if (orderPdfBlobUrl) {
            URL.revokeObjectURL(orderPdfBlobUrl);
        }
        setOrderPdfBlobUrl(null);
        setOrderPdfFile(null);
        setOrderPdfError(null);
        setOrderPdfPreviewState('idle');
    }, [orderPdfBlobUrl]);

    const loadProofForOrder = useCallback(async (order: EnrichedOrder) => {
        if (!order.payment_proof_path) {
            setProofPreviewState('error');
            setProofError('Este pedido no tiene un comprobante de pago guardado.');
            return;
        }

        setProofPreviewState('loading');
        setProofError(null);

        try {
            const { data, error } = await supabase.storage
                .from(PAYMENT_PROOFS_BUCKET)
                .download(order.payment_proof_path);

            if (error) throw error;

            if (proofBlobUrl) {
                URL.revokeObjectURL(proofBlobUrl);
            }

            const file = new File(
                [data],
                order.payment_proof_name || 'comprobante_pago',
                { type: order.payment_proof_mime_type || data.type || 'application/octet-stream' }
            );
            const blobUrl = URL.createObjectURL(file);
            setProofFile(file);
            setProofBlobUrl(blobUrl);
            setProofPreviewState('ready');
        } catch (error: any) {
            console.error('Error loading payment proof:', error);
            setProofFile(null);
            setProofBlobUrl(null);
            setProofPreviewState('error');
            setProofError(error?.message || 'No se pudo descargar el comprobante.');
        }
    }, [proofBlobUrl]);

    const openPaymentProofPreview = useCallback(async (order: EnrichedOrder) => {
        setSelectedProofOrder(order);
        setProofFile(null);
        setProofBlobUrl(null);
        setProofError(null);
        setProofPreviewState('idle');
        await loadProofForOrder(order);
    }, [loadProofForOrder]);

    const loadDeliveryProofForOrder = useCallback(async (order: EnrichedOrder) => {
        if (!order.delivery_photo_url) {
            setDeliveryProofPreviewState('error');
            setDeliveryProofError('Este pedido no tiene una prueba de entrega guardada.');
            return;
        }

        setDeliveryProofPreviewState('loading');
        setDeliveryProofError(null);

        try {
            const response = await fetch(order.delivery_photo_url);
            if (!response.ok) {
                throw new Error('No se pudo descargar la prueba de entrega.');
            }
            const blob = await response.blob();

            if (deliveryProofBlobUrl) {
                URL.revokeObjectURL(deliveryProofBlobUrl);
            }

            const file = new File(
                [blob],
                `prueba_entrega_pedido_${order.folio ?? order.id}.jpg`,
                { type: blob.type || 'image/jpeg' }
            );
            const blobUrl = URL.createObjectURL(file);
            setDeliveryProofFile(file);
            setDeliveryProofBlobUrl(blobUrl);
            setDeliveryProofPreviewState('ready');
        } catch (error: any) {
            console.error('Error loading delivery proof:', error);
            setDeliveryProofFile(null);
            setDeliveryProofBlobUrl(null);
            setDeliveryProofPreviewState('error');
            setDeliveryProofError(error?.message || 'No se pudo descargar la prueba de entrega.');
        }
    }, [deliveryProofBlobUrl]);

    const openDeliveryProofPreview = useCallback(async (order: EnrichedOrder) => {
        setSelectedDeliveryProofOrder(order);
        setDeliveryProofFile(null);
        setDeliveryProofBlobUrl(null);
        setDeliveryProofError(null);
        setDeliveryProofPreviewState('idle');
        await loadDeliveryProofForOrder(order);
    }, [loadDeliveryProofForOrder]);

    const closeOrderItemsPreview = useCallback(() => {
        setSelectedItemsOrder(null);
        setOrderItemsPreviewState('idle');
        setOrderItemsPreview([]);
        setOrderItemsPreviewError(null);
    }, []);

    const closeOrderPdfPreview = useCallback(() => {
        cleanupOrderPdfPreview();
        setSelectedOrderPdfOrder(null);
    }, [cleanupOrderPdfPreview]);

    const buildOrderPdfPayload = useCallback(async (order: EnrichedOrder): Promise<{ orderRow: any; orderPdfData: OrderPdfData; creditDays: number }> => {
        const { data: orderRow, error: orderError } = await supabase
            .from('orders')
            .select('id, folio, client_id, user_id, total_amount, notes, payment_proof_path, payment_proof_name, payment_proof_mime_type')
            .eq('id', order.id)
            .single();

        if (orderError) throw orderError;

        const [clientRes, sellerRes, itemsRes, quotationRes] = await Promise.all([
            supabase
                .from('clients')
                .select('id, name, rut, address, office, phone, email, giro, credit_days, comuna, zone, purchase_contact')
                .eq('id', orderRow.client_id)
                .single(),
            supabase
                .from('profiles')
                .select('id, full_name, email')
                .eq('id', orderRow.user_id)
                .single(),
            supabase
                .from('order_items')
                .select('quantity, unit_price, total_price, inventory(name, sku)')
                .eq('order_id', order.id),
            order.quotation_id
                ? supabase
                    .from('quotations')
                    .select('id, comments')
                    .eq('id', order.quotation_id)
                    .single()
                : Promise.resolve({ data: null, error: null })
        ]);

        if (clientRes.error) throw clientRes.error;
        if (sellerRes.error) throw sellerRes.error;
        if (itemsRes.error) throw itemsRes.error;
        if (quotationRes?.error) throw quotationRes.error;

        const client = clientRes.data;
        const seller = sellerRes.data;
        const creditDays = getClientCreditDays(client);
        const normalizedComments = String(orderRow.notes || '').trim()
            || String(quotationRes?.data?.comments || '').trim()
            || (order.quotation_folio ? `Pedido generado desde cotización #${order.quotation_folio}.` : 'Pedido generado desde CRM.');

        return {
            orderRow,
            creditDays,
            orderPdfData: {
                folio: orderRow.folio || order.id.slice(0, 8),
                quotationFolio: order.quotation_folio,
                date: new Date(order.created_at || new Date().toISOString()).toLocaleDateString('es-CL'),
                clientName: client.name,
                clientRut: client.rut || '',
                clientAddress: client.address || '',
                clientOffice: client.office || '',
                clientPhone: client.phone || '',
                clientEmail: client.email || '',
                clientGiro: client.giro || '',
                clientCity: client.zone || 'Santiago',
                clientComuna: client.comuna || '',
                clientContact: client.purchase_contact || '',
                paymentTerms: formatPaymentTermsFromCreditDays(creditDays),
                sellerName: seller.full_name || seller.email || 'Vendedor',
                sellerEmail: seller.email || '',
                items: (itemsRes.data || []).map((item: any) => ({
                    code: item.inventory?.sku || '',
                    detail: item.inventory?.name || 'Producto',
                    qty: Number(item.quantity || 0),
                    unit: 'UN',
                    unitPrice: Number(item.unit_price || 0),
                    total: Number(item.total_price || 0)
                })),
                totalAmount: Number(orderRow.total_amount || 0),
                comments: normalizedComments
            }
        };
    }, []);

    const loadOrderItemsPreview = useCallback(async (order: EnrichedOrder) => {
        setOrderItemsPreviewState('loading');
        setOrderItemsPreview([]);
        setOrderItemsPreviewError(null);

        try {
            const { data, error } = await supabase
                .from('order_items')
                .select('id, quantity, unit_price, total_price, inventory(name, sku)')
                .eq('order_id', order.id)
                .order('id', { ascending: true });

            if (error) throw error;

            const items = (data || []).map((item: any) => ({
                sku: item.inventory?.sku || '',
                productName: item.inventory?.name || 'Producto',
                quantity: Number(item.quantity || 0),
                value: Number(item.total_price || (Number(item.unit_price || 0) * Number(item.quantity || 0)))
            }));

            setOrderItemsPreview(items);
            setOrderItemsPreviewState('ready');
        } catch (error: any) {
            console.error('Error loading order items preview:', error);
            setOrderItemsPreview([]);
            setOrderItemsPreviewState('error');
            setOrderItemsPreviewError(error?.message || 'No se pudo cargar el detalle del pedido.');
        }
    }, []);

    const openOrderItemsPreview = useCallback(async (order: EnrichedOrder) => {
        setSelectedItemsOrder(order);
        setOrderItemsPreviewState('idle');
        setOrderItemsPreview([]);
        setOrderItemsPreviewError(null);
        await loadOrderItemsPreview(order);
    }, [loadOrderItemsPreview]);

    useEffect(() => {
        if (selectedItemsOrder?.id) {
            savePersistedModalDraft(ORDER_ITEMS_PREVIEW_STORAGE_KEY, { orderId: selectedItemsOrder.id }, true);
        } else {
            clearPersistedModalDraft(ORDER_ITEMS_PREVIEW_STORAGE_KEY);
        }
    }, [selectedItemsOrder?.id]);

    useEffect(() => {
        if (loading || !pendingItemsPreviewRestoreId || selectedItemsOrder) return;

        const restoredOrder = orders.find((order) => order.id === pendingItemsPreviewRestoreId);
        if (!restoredOrder) {
            clearPersistedModalDraft(ORDER_ITEMS_PREVIEW_STORAGE_KEY);
            setPendingItemsPreviewRestoreId(null);
            return;
        }

        setPendingItemsPreviewRestoreId(null);
        void openOrderItemsPreview(restoredOrder);
    }, [loading, openOrderItemsPreview, orders, pendingItemsPreviewRestoreId, selectedItemsOrder]);

    const loadOrderPdfPreview = useCallback(async (order: EnrichedOrder) => {
        setOrderPdfPreviewState('loading');
        setOrderPdfFile(null);
        setOrderPdfError(null);

        try {
            const { orderPdfData } = await buildOrderPdfPayload(order);
            const pdfFile = await generateOrderPdfFile(orderPdfData);

            if (orderPdfBlobUrl) {
                URL.revokeObjectURL(orderPdfBlobUrl);
            }

            const blobUrl = URL.createObjectURL(pdfFile);
            setOrderPdfFile(pdfFile);
            setOrderPdfBlobUrl(blobUrl);
            setOrderPdfPreviewState('ready');
        } catch (error: any) {
            console.error('Error loading order PDF preview:', error);
            setOrderPdfFile(null);
            setOrderPdfBlobUrl(null);
            setOrderPdfPreviewState('error');
            setOrderPdfError(error?.message || 'No se pudo generar el PDF del pedido.');
        }
    }, [buildOrderPdfPayload, orderPdfBlobUrl]);

    const openOrderPdfPreview = useCallback(async (order: EnrichedOrder) => {
        setSelectedOrderPdfOrder(order);
        cleanupOrderPdfPreview();
        await loadOrderPdfPreview(order);
    }, [cleanupOrderPdfPreview, loadOrderPdfPreview]);

    const handleResendOrderEmail = useCallback(async (order: EnrichedOrder) => {
        if (!profile?.id) {
            notify.error('No se pudo identificar al usuario actual.');
            return;
        }
        const canResend = canResendOrderEmail(canResendAnyOrder, profile.id, order);
        if (!canResend) {
            notify.warning('No tienes permisos para reenviar este correo.');
            return;
        }

        setResendingOrderId(order.id);
        try {
            const { orderRow, orderPdfData, creditDays } = await buildOrderPdfPayload(order);

            if (orderRow.payment_proof_path) {
                const { error: proofError } = await supabase.storage
                    .from(PAYMENT_PROOFS_BUCKET)
                    .download(orderRow.payment_proof_path);

                if (proofError) throw proofError;
            } else if (creditDays === 0) {
                throw new Error('El pedido no tiene un comprobante de pago guardado para reenviar.');
            }

            await sendOrderNotificationEmail({
                orderId: order.id,
                requestSource: 'manual_resend',
                order: orderPdfData
            });

            await fetchOrders();
            notify.success('Correo reenviado a facturación correctamente.');
        } catch (error: any) {
            const message = error?.message || 'No se pudo reenviar el correo';
            await fetchOrders();
            notify.error(message);
        } finally {
            setResendingOrderId(null);
        }
    }, [buildOrderPdfPayload, canResendAnyOrder, fetchOrders, profile?.id]);

    const handleCancelOrder = useCallback(async (order: EnrichedOrder) => {
        if (!profile?.id) {
            notify.error('No se pudo identificar al usuario actual.');
            return;
        }

        const canCancel = canCancelOrder(canCancelAnyOrder, profile.id, order);
        if (!canCancel) {
            notify.warning('No tienes permisos para cancelar este pedido.');
            return;
        }

        if (String(order.status || '').toLowerCase() === 'cancelled') {
            notify.warning('Este pedido ya está cancelado.');
            return;
        }

        if (['assigned', 'out_for_delivery', 'delivered'].includes(String(order.delivery_status || '').toLowerCase())) {
            notify.warning('Este pedido ya está en despacho o entregado y no puede reabrirse desde aquí.');
            return;
        }

        if (isCourierShipment(order) || String(order.delivery_status || '').toLowerCase() === 'courier_shipped') {
            notify.warning('Este pedido ya se envió por encomienda y no puede cancelarse desde aquí.');
            return;
        }

        const reason = window.prompt(
            `Motivo de cancelación del pedido #${order.folio ?? order.id.slice(0, 8)}:`,
            'Comprobante adjunto por error'
        );

        if (reason === null) return;

        if (!await confirmAction(`¿Cancelar el pedido #${order.folio ?? '-'} y reabrir la cotización #${order.quotation_folio ?? '-'}?`)) {
            return;
        }

        setCancellingOrderId(order.id);
        try {
            const { data, error } = await supabase.rpc('cancel_order_and_reopen_quotation', {
                p_order_id: order.id,
                p_reason: String(reason || '').trim() || null,
            });

            if (error) throw error;

            await fetchOrders();

            const response = (data || {}) as {
                quotation_folio?: number | null;
                quotation_status?: string | null;
                quotation_reopened?: boolean;
            };

            const reopenedLabel = response.quotation_reopened
                ? ` La cotización quedó nuevamente disponible con estado ${response.quotation_status || 'draft'}.`
                : '';

            notify.success(`Pedido #${order.folio ?? '-'} cancelado correctamente.${reopenedLabel}`);
        } catch (error: any) {
            console.error('Error cancelling order:', error);
            notify.error(error?.message || 'No se pudo cancelar el pedido.');
        } finally {
            setCancellingOrderId(null);
        }
    }, [canCancelAnyOrder, fetchOrders, profile?.id]);

    const closeCourierModal = useCallback(() => {
        setCourierModalOrder(null);
        setCourierProvider('chileexpress');
        setTrackingNumber('');
        setCourierModalError(null);
        clearPersistedModalDraft(COURIER_MODAL_DRAFT_STORAGE_KEY);
    }, []);

    const openCourierModal = useCallback((order: EnrichedOrder) => {
        setCourierModalOrder(order);
        const currentCourier = String(order.courier_name || '').trim().toLowerCase();
        setCourierProvider(currentCourier === 'fedex' ? 'fedex' : 'chileexpress');
        setTrackingNumber(String(order.tracking_number || '').trim());
        setCourierModalError(null);
    }, []);

    useEffect(() => {
        if (!courierModalOrder) return;

        savePersistedModalDraft<CourierModalDraft>(
            COURIER_MODAL_DRAFT_STORAGE_KEY,
            {
                orderId: courierModalOrder.id,
                courierProvider,
                trackingNumber
            },
            true
        );
    }, [courierModalOrder, courierProvider, trackingNumber]);

    useEffect(() => {
        if (loading || !pendingCourierModalRestoreId || courierModalOrder) return;

        const restoredOrder = orders.find((order) => order.id === pendingCourierModalRestoreId);
        if (!restoredOrder) {
            clearPersistedModalDraft(COURIER_MODAL_DRAFT_STORAGE_KEY);
            setPendingCourierModalRestoreId(null);
            return;
        }

        try {
            const savedDraft = loadPersistedModalDraft<CourierModalDraft>(COURIER_MODAL_DRAFT_STORAGE_KEY);
            const draftData = isPersistedDraftFresh(savedDraft) ? savedDraft?.data : null;

            setCourierModalOrder(restoredOrder);
            setCourierProvider(draftData?.courierProvider === 'fedex' ? 'fedex' : 'chileexpress');
            setTrackingNumber(String(draftData?.trackingNumber || restoredOrder.tracking_number || '').trim());
            setCourierModalError(null);
        } catch {
            openCourierModal(restoredOrder);
        } finally {
            setPendingCourierModalRestoreId(null);
        }
    }, [courierModalOrder, loading, openCourierModal, orders, pendingCourierModalRestoreId]);

    const handleSaveCourierShipment = useCallback(async () => {
        if (!courierModalOrder) return;
        if (!profile?.id) {
            setCourierModalError('No se pudo identificar al usuario actual.');
            return;
        }
        if (!canManageCourierShipment) {
            setCourierModalError('No tienes permisos para marcar encomiendas.');
            return;
        }

        const normalizedTracking = trackingNumber.trim();
        if (!normalizedTracking) {
            setCourierModalError('Debes ingresar el número de seguimiento.');
            return;
        }

        setSavingCourierOrderId(courierModalOrder.id);
        setCourierModalError(null);

        try {
            // La base valida el estado del pedido y lo retira de la cola de despacho local,
            // para que no salga dos veces.
            const { data, error } = await supabase.rpc('mark_order_courier_shipment', {
                p_order_id: courierModalOrder.id,
                p_courier_name: courierProvider,
                p_tracking_number: normalizedTracking
            });

            if (error) throw error;

            const removedFromDispatch = Number((data as { removed_queue_items?: number } | null)?.removed_queue_items || 0) > 0;
            await fetchOrders();
            closeCourierModal();
            notify.success(`Pedido #${courierModalOrder.folio ?? '-'} marcado como encomienda correctamente.${removedFromDispatch ? ' Se retiró de la cola de despacho local.' : ''}`);
        } catch (error: any) {
            console.error('Error saving courier shipment:', error);
            setCourierModalError(error?.message || 'No se pudo guardar la encomienda.');
        } finally {
            setSavingCourierOrderId(null);
        }
    }, [closeCourierModal, courierModalOrder, canManageCourierShipment, courierProvider, fetchOrders, profile?.id, trackingNumber]);

    // La base ya aplica busqueda, estados, vista y rango de fechas.
    const filteredOrders = orders;

    useEffect(() => {
        const temporizador = window.setTimeout(() => setDebouncedSearch(search.trim()), 350);
        return () => window.clearTimeout(temporizador);
    }, [search]);

    // Cambiar cualquier filtro devuelve a la primera pagina.
    useEffect(() => {
        setCurrentPage(1);
    }, [debouncedSearch, orderStatusFilter, deliveryStatusFilter, viewMode, dateFrom, dateTo]);

    const totalPages = Math.max(1, Math.ceil(orderTotals.total / PAGE_SIZE));
    // La pagina llega ya recortada desde la base.
    const paginatedOrders = filteredOrders;
    useEffect(() => {
        if (currentPage > totalPages) {
            setCurrentPage(totalPages);
        }
    }, [currentPage, totalPages]);

    const orderStats = orderTotals;

    const getOrderRowContext = (order: EnrichedOrder) => {
        const canResend = canResendOrderEmail(canResendAnyOrder, profile?.id, order);
        const canRetryEmail = canResend && ['failed', 'pending'].includes(String(order.payment_email_status || '').toLowerCase());
        const canCancel = canCancelOrder(canCancelAnyOrder, profile?.id, order);
        const canManageCourier = canManageCourierShipment;
        const isCancelled = String(order.status || '').toLowerCase() === 'cancelled';
        const isDispatchLocked = ['assigned', 'out_for_delivery', 'delivered'].includes(String(order.delivery_status || '').toLowerCase());
        const hasCourier = isCourierShipment(order);
        const canEditCourier = canManageCourier && !isCancelled && (!isDispatchLocked || hasCourier);
        const isShippedByCourier = hasCourier || String(order.delivery_status || '').toLowerCase() === 'courier_shipped';
        return { canResend, canRetryEmail, canCancel, canManageCourier, isCancelled, isDispatchLocked, hasCourier, canEditCourier, isShippedByCourier };
    };

    const renderOrderStatusBadge = (order: EnrichedOrder) => (
        <span className={`px-2 py-1 rounded-full text-[10px] font-black uppercase ${String(order.status || '').toLowerCase() === 'completed' ? 'bg-emerald-100 text-emerald-700' : 'bg-gray-100 text-gray-600'}`}>
            {order.status || 'N/A'}
        </span>
    );

    const renderEmailStatus = (order: EnrichedOrder) => {
        const { canRetryEmail } = getOrderRowContext(order);
        return (
            <div className="space-y-1">
                <span className={`px-2 py-1 rounded-full text-[10px] font-black uppercase ${getPaymentEmailStatusStyles(order.payment_email_status)}`}>
                    {getPaymentEmailStatusLabel(order.payment_email_status)}
                </span>
                {order.payment_email_error && (
                    <p className="text-[11px] font-medium text-red-600 max-w-[200px] truncate" title={order.payment_email_error}>
                        {order.payment_email_error}
                    </p>
                )}
                {canRetryEmail ? (
                    <button
                        onClick={() => handleResendOrderEmail(order)}
                        disabled={resendingOrderId === order.id}
                        className="mt-2 inline-flex items-center px-3 py-2 rounded-xl border border-red-200 bg-red-50 text-red-700 text-[11px] font-black uppercase tracking-wider hover:bg-red-100 transition-all disabled:opacity-50"
                    >
                        {resendingOrderId === order.id ? (
                            <div className="w-4 h-4 border-2 border-red-700 border-t-transparent animate-spin rounded-full" />
                        ) : (
                            <>
                                <Send size={14} className="mr-2" />
                                Reenviar correo
                            </>
                        )}
                    </button>
                ) : null}
            </div>
        );
    };

    const renderDeliveryStatus = (order: EnrichedOrder) => {
        const { hasCourier } = getOrderRowContext(order);
        return (
            <div className="space-y-1">
                <span className={`px-2 py-1 rounded-full text-[10px] font-black uppercase ${getDeliveryStatusStyles(order.delivery_status)}`}>
                    {getDeliveryStatusLabel(order.delivery_status)}
                </span>
                {hasCourier ? (
                    <div className="space-y-1">
                        <p className="text-[11px] font-black text-sky-700">
                            {getCourierLabel(order.courier_name)}
                        </p>
                        <p className="text-[11px] font-medium text-gray-500 break-all">
                            Seguimiento: {order.tracking_number || 'Sin número'}
                        </p>
                    </div>
                ) : null}
            </div>
        );
    };

    // Acciones compartidas entre la tabla (desktop) y las tarjetas (móvil).
    const renderOrderActions = (order: EnrichedOrder, variant: 'table' | 'card') => {
        const { canResend, canCancel, canManageCourier, isCancelled, isDispatchLocked, hasCourier, canEditCourier, isShippedByCourier } = getOrderRowContext(order);
        const isCard = variant === 'card';
        const containerClass = isCard ? 'grid grid-cols-2 gap-2' : 'flex flex-col items-start gap-2';
        const sizeClass = isCard ? 'justify-center min-h-[40px] text-center' : '';
        return (
            <div className={containerClass}>
                {order.payment_proof_path ? (
                    <button
                        onClick={() => openPaymentProofPreview(order)}
                        className={`inline-flex items-center px-3 py-2 rounded-xl border border-gray-200 bg-white text-gray-700 text-[11px] font-black uppercase tracking-wider hover:bg-gray-50 transition-all ${sizeClass}`}
                    >
                        <Eye size={14} className="mr-2" />
                        Ver comprobante
                    </button>
                ) : !isCard ? (
                    <span className="text-xs text-gray-400 font-medium">Sin comprobante</span>
                ) : null}

                {order.delivery_photo_url ? (
                    <button
                        onClick={() => void openDeliveryProofPreview(order)}
                        className={`inline-flex items-center px-3 py-2 rounded-xl border border-emerald-200 bg-emerald-50 text-emerald-700 text-[11px] font-black uppercase tracking-wider hover:bg-emerald-100 transition-all ${sizeClass}`}
                    >
                        <Eye size={14} className="mr-2" />
                        Ver entrega
                    </button>
                ) : !isCard ? (
                    <span className="text-xs text-gray-400 font-medium">Sin prueba de entrega</span>
                ) : null}

                <button
                    onClick={() => void openOrderPdfPreview(order)}
                    className={`inline-flex items-center px-3 py-2 rounded-xl border border-gray-200 bg-white text-gray-700 text-[11px] font-black uppercase tracking-wider hover:bg-gray-50 transition-all ${sizeClass}`}
                >
                    <FileText size={14} className="mr-2" />
                    Ver PDF
                </button>

                <button
                    onClick={() => void openNotificationHistory(order)}
                    className={`inline-flex items-center px-3 py-2 rounded-xl border border-gray-200 bg-white text-gray-700 text-[11px] font-black uppercase tracking-wider hover:bg-gray-50 transition-all ${sizeClass}`}
                >
                    <History size={14} className="mr-2" />
                    Historial correo
                </button>

                {canResend ? (
                    <button
                        onClick={() => handleResendOrderEmail(order)}
                        disabled={resendingOrderId === order.id}
                        className={`inline-flex items-center px-3 py-2 rounded-xl bg-indigo-600 text-white text-[11px] font-black uppercase tracking-wider hover:bg-indigo-700 transition-all disabled:opacity-50 ${sizeClass}`}
                    >
                        {resendingOrderId === order.id ? (
                            <div className="w-4 h-4 border-2 border-white border-t-transparent animate-spin rounded-full" />
                        ) : (
                            <>
                                <Send size={14} className="mr-2" />
                                Reenviar
                            </>
                        )}
                    </button>
                ) : null}

                {canManageCourier ? (
                    <button
                        onClick={() => openCourierModal(order)}
                        disabled={!canEditCourier || savingCourierOrderId === order.id}
                        title={
                            !canEditCourier
                                ? 'No se puede marcar encomienda en un pedido ya tomado por despacho local o cancelado.'
                                : hasCourier
                                    ? 'Editar datos de encomienda'
                                    : 'Marcar pedido enviado por encomienda'
                        }
                        className={`inline-flex items-center px-3 py-2 rounded-xl border border-sky-200 bg-sky-50 text-sky-700 text-[11px] font-black uppercase tracking-wider hover:bg-sky-100 transition-all disabled:opacity-50 disabled:cursor-not-allowed ${sizeClass}`}
                    >
                        {savingCourierOrderId === order.id ? (
                            <div className="w-4 h-4 border-2 border-sky-700 border-t-transparent animate-spin rounded-full" />
                        ) : (
                            <>
                                <Truck size={14} className="mr-2" />
                                {hasCourier ? 'Editar encomienda' : 'Marcar encomienda'}
                            </>
                        )}
                    </button>
                ) : null}

                {canCancel ? (
                    <button
                        onClick={() => handleCancelOrder(order)}
                        disabled={isCancelled || isDispatchLocked || isShippedByCourier || cancellingOrderId === order.id}
                        title={
                            isCancelled
                                ? 'Este pedido ya fue cancelado.'
                                : isDispatchLocked
                                    ? 'No se puede cancelar un pedido ya asignado a despacho o entregado.'
                                    : isShippedByCourier
                                        ? 'No se puede cancelar un pedido ya enviado por encomienda.'
                                        : 'Cancelar pedido y reabrir cotización'
                        }
                        className={`inline-flex items-center px-3 py-2 rounded-xl border border-amber-200 bg-amber-50 text-amber-700 text-[11px] font-black uppercase tracking-wider hover:bg-amber-100 transition-all disabled:opacity-50 disabled:cursor-not-allowed ${sizeClass}`}
                    >
                        {cancellingOrderId === order.id ? (
                            <div className="w-4 h-4 border-2 border-amber-700 border-t-transparent animate-spin rounded-full" />
                        ) : (
                            <>
                                <RotateCcw size={14} className="mr-2" />
                                Cancelar
                            </>
                        )}
                    </button>
                ) : null}
            </div>
        );
    };

    return (
        <div className="space-y-6 sm:space-y-8 max-w-7xl mx-auto">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div className="min-w-0">
                    <h2 className="text-2xl sm:text-4xl font-black text-gray-900 tracking-tight flex items-center gap-3">
                        <ShoppingCart className="text-indigo-600" />
                        Pedidos
                    </h2>
                    <p className="text-gray-500 font-medium mt-1">Pedidos convertidos desde cotizaciones. No está permitida la creación manual.</p>
                    {lastRefreshAt && (
                        <p className="text-xs text-gray-400 mt-2">Última actualización: {new Date(lastRefreshAt).toLocaleString('es-CL')}</p>
                    )}
                </div>
                <div className="grid grid-cols-2 gap-3 sm:flex sm:items-center">
                    <Link
                        to="/quotations"
                        className="px-3 sm:px-4 py-3 rounded-2xl bg-indigo-600 text-white text-sm font-bold inline-flex items-center justify-center hover:bg-indigo-700 transition-all"
                    >
                        <FileText size={16} className="mr-2" />
                        Ir a Cotizaciones
                    </Link>
                    <button
                        onClick={fetchOrders}
                        className="px-3 sm:px-4 py-3 rounded-2xl bg-white border border-gray-200 text-gray-700 text-sm font-bold inline-flex items-center justify-center hover:bg-gray-50 transition-all"
                    >
                        <RefreshCw size={16} className="mr-2" />
                        Actualizar
                    </button>
                </div>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 sm:gap-4">
                <div className="premium-card p-4">
                    <p className="text-[10px] uppercase tracking-widest font-black text-gray-400">Total Pedidos</p>
                    <p className="text-2xl sm:text-3xl font-black text-gray-900 mt-2">{orderStats.total}</p>
                </div>
                <div className="premium-card p-4">
                    <p className="text-[10px] uppercase tracking-widest font-black text-gray-400">Completados</p>
                    <p className="text-2xl sm:text-3xl font-black text-emerald-600 mt-2">{orderStats.completed}</p>
                </div>
                <div className="premium-card p-4">
                    <p className="text-[10px] uppercase tracking-widest font-black text-gray-400">Entregados</p>
                    <p className="text-2xl sm:text-3xl font-black text-indigo-600 mt-2">{orderStats.delivered}</p>
                </div>
                <div className="premium-card p-4 col-span-2 md:col-span-1 min-w-0">
                    <p className="text-[10px] uppercase tracking-widest font-black text-gray-400">Monto Facturado</p>
                    <p className="text-2xl sm:text-3xl font-black text-gray-900 mt-2 break-words">{formatMoney(orderStats.billedAmount)}</p>
                </div>
            </div>

            <div className="premium-card p-4 md:p-6 border border-gray-100 space-y-4">
                <div className="flex flex-col md:flex-row gap-3">
                    <div className="flex-1 relative">
                        <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                        <input
                            value={search}
                            onChange={(e) => setSearch(e.target.value)}
                            placeholder="Buscar por cliente, vendedor, folio pedido o cotización..."
                            className="w-full pl-10 pr-4 py-3 rounded-xl border border-gray-200 bg-white text-base sm:text-sm font-medium outline-none focus:ring-2 focus:ring-indigo-500"
                        />
                    </div>

                    <div className="grid grid-cols-2 gap-3 md:min-w-[320px]">
                        <input
                            type="date"
                            value={dateFrom}
                            onChange={(e) => setDateFrom(e.target.value)}
                            className="w-full px-4 py-3 rounded-xl border border-gray-200 bg-white text-base sm:text-sm font-medium outline-none focus:ring-2 focus:ring-indigo-500"
                            aria-label="Fecha desde"
                        />
                        <input
                            type="date"
                            value={dateTo}
                            onChange={(e) => setDateTo(e.target.value)}
                            className="w-full px-4 py-3 rounded-xl border border-gray-200 bg-white text-base sm:text-sm font-medium outline-none focus:ring-2 focus:ring-indigo-500"
                            aria-label="Fecha hasta"
                        />
                    </div>

                    {canViewAll && (
                        <div className="flex bg-gray-100 p-1 rounded-xl">
                            <button
                                onClick={() => setViewMode('all')}
                                className={`flex-1 md:flex-none px-4 py-2 text-xs font-bold rounded-lg transition-all ${viewMode === 'all' ? 'bg-white shadow text-gray-900' : 'text-gray-500 hover:text-gray-700'}`}
                            >
                                Todos
                            </button>
                            <button
                                onClick={() => setViewMode('mine')}
                                className={`flex-1 md:flex-none px-4 py-2 text-xs font-bold rounded-lg transition-all ${viewMode === 'mine' ? 'bg-white shadow text-gray-900' : 'text-gray-500 hover:text-gray-700'}`}
                            >
                                Mis Pedidos
                            </button>
                        </div>
                    )}
                </div>

                {(dateFrom || dateTo) && (
                    <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-indigo-100 bg-indigo-50/70 px-4 py-3">
                        <p className="text-xs font-bold text-indigo-700">
                            Periodo seleccionado: {dateFrom || 'inicio'} a {dateTo || 'hoy'}
                        </p>
                        <button
                            type="button"
                            onClick={() => {
                                setDateFrom('');
                                setDateTo('');
                            }}
                            className="rounded-xl border border-indigo-200 bg-white px-3 py-2 text-[11px] font-black uppercase tracking-wider text-indigo-700 transition hover:bg-indigo-100"
                        >
                            Limpiar fechas
                        </button>
                    </div>
                )}

                <div className="-mx-4 flex gap-2 overflow-x-auto no-scrollbar px-4 md:mx-0 md:flex-wrap md:overflow-visible md:px-0">
                    {([
                        { key: 'active', label: 'Activos' },
                        { key: 'completed', label: 'Completados' },
                        { key: 'cancelled', label: 'Cancelados' }
                    ] as Array<{ key: OrderStatusFilter; label: string }>).map((option) => (
                        <button
                            key={`order-${option.key}`}
                            onClick={() => setOrderStatusFilter(option.key)}
                            className={`shrink-0 whitespace-nowrap px-3 py-2 rounded-xl text-[11px] font-black uppercase tracking-wider border ${orderStatusFilter === option.key ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-gray-600 border-gray-200 hover:border-gray-300'}`}
                        >
                            {option.label}
                        </button>
                    ))}
                    {([
                        { key: 'all', label: 'Despacho: Todos' },
                        { key: 'pending', label: 'Despacho: Pendiente' },
                        { key: 'assigned', label: 'Despacho: Asignado' },
                        { key: 'out_for_delivery', label: 'Despacho: En reparto' },
                        { key: 'delivered', label: 'Despacho: Entregado' },
                        { key: 'courier_shipped', label: 'Despacho: Encomienda' }
                    ] as Array<{ key: DeliveryStatusFilter; label: string }>).map((option) => (
                        <button
                            key={`delivery-${option.key}`}
                            onClick={() => setDeliveryStatusFilter(option.key)}
                            className={`shrink-0 whitespace-nowrap px-3 py-2 rounded-xl text-[11px] font-black uppercase tracking-wider border ${deliveryStatusFilter === option.key ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-white text-gray-600 border-gray-200 hover:border-gray-300'}`}
                        >
                            {option.label}
                        </button>
                    ))}
                </div>

                {loading ? (
                    <div className="py-12 text-center">
                        <div className="w-10 h-10 border-4 border-indigo-600 border-t-transparent rounded-full animate-spin mx-auto" />
                    </div>
                ) : errorMessage ? (
                    <div className="bg-red-50 border border-red-200 rounded-xl p-4 text-red-700 text-sm font-bold">
                        {errorMessage}
                    </div>
                ) : filteredOrders.length === 0 ? (
                    <div className="py-12 text-center text-gray-500 font-bold">
                        No hay pedidos convertidos para los filtros seleccionados.
                    </div>
                ) : (
                    <div className="space-y-4">
                    {/* Vista móvil: tarjetas */}
                    <div className="md:hidden space-y-3">
                        {paginatedOrders.map((order) => (
                            <div key={order.id} className="rounded-2xl border border-gray-100 bg-white p-4 shadow-sm space-y-3">
                                <div className="flex items-start justify-between gap-3">
                                    <div className="min-w-0">
                                        <button
                                            onClick={() => void openOrderItemsPreview(order)}
                                            className="inline-flex items-center rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm font-black text-gray-900 hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700 transition-all"
                                        >
                                            #{order.folio ?? '-'}
                                        </button>
                                        <p className="mt-2 font-bold text-gray-800 break-words">{order.client_name}</p>
                                        <p className="text-xs font-medium text-gray-500 break-words">
                                            <span className="font-bold text-indigo-600">Cot. #{order.quotation_folio ?? '-'}</span> · {order.seller_name}
                                        </p>
                                        <p className="text-[11px] font-medium text-gray-400 mt-1">{formatDate(order.created_at)}</p>
                                    </div>
                                    <p className="shrink-0 text-right font-black text-gray-900">{formatMoney(order.total_amount)}</p>
                                </div>
                                <div className="grid grid-cols-2 gap-3 rounded-xl bg-gray-50 p-3">
                                    <div className="min-w-0 space-y-1">
                                        <p className="text-[10px] uppercase tracking-widest font-black text-gray-400">Venta</p>
                                        {renderOrderStatusBadge(order)}
                                    </div>
                                    <div className="min-w-0 space-y-1">
                                        <p className="text-[10px] uppercase tracking-widest font-black text-gray-400">Despacho</p>
                                        {renderDeliveryStatus(order)}
                                    </div>
                                    <div className="col-span-2 min-w-0 space-y-1">
                                        <p className="text-[10px] uppercase tracking-widest font-black text-gray-400">Correo</p>
                                        {renderEmailStatus(order)}
                                    </div>
                                </div>
                                {renderOrderActions(order, 'card')}
                            </div>
                        ))}
                    </div>
                    <div className="hidden md:block overflow-x-auto">
                        <table className="w-full min-w-[1240px] text-sm">
                            <thead className="bg-gray-50 border-y border-gray-100">
                                <tr>
                                    <th className="text-left px-4 py-3 text-[10px] uppercase tracking-widest font-black text-gray-500">Pedido</th>
                                    <th className="text-left px-4 py-3 text-[10px] uppercase tracking-widest font-black text-gray-500">Cotización</th>
                                    <th className="text-left px-4 py-3 text-[10px] uppercase tracking-widest font-black text-gray-500">Cliente</th>
                                    <th className="text-left px-4 py-3 text-[10px] uppercase tracking-widest font-black text-gray-500">Vendedor</th>
                                    <th className="text-left px-4 py-3 text-[10px] uppercase tracking-widest font-black text-gray-500">Estado Venta</th>
                                    <th className="text-left px-4 py-3 text-[10px] uppercase tracking-widest font-black text-gray-500">Correo</th>
                                    <th className="text-left px-4 py-3 text-[10px] uppercase tracking-widest font-black text-gray-500">Estado Despacho</th>
                                    <th className="text-right px-4 py-3 text-[10px] uppercase tracking-widest font-black text-gray-500">Total</th>
                                    <th className="text-left px-4 py-3 text-[10px] uppercase tracking-widest font-black text-gray-500">Fecha</th>
                                    <th className="text-left px-4 py-3 text-[10px] uppercase tracking-widest font-black text-gray-500">Acciones</th>
                                </tr>
                            </thead>
                            <tbody>
                                {paginatedOrders.map((order) => (
                                    <tr key={order.id} className="border-b border-gray-100 last:border-0">
                                        <td className="px-4 py-3">
                                            <button
                                                onClick={() => void openOrderItemsPreview(order)}
                                                className="inline-flex items-center rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm font-black text-gray-900 hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700 transition-all"
                                            >
                                                #{order.folio ?? '-'}
                                            </button>
                                        </td>
                                        <td className="px-4 py-3 font-bold text-indigo-600">#{order.quotation_folio ?? '-'}</td>
                                        <td className="px-4 py-3 font-bold text-gray-800">{order.client_name}</td>
                                        <td className="px-4 py-3 font-medium text-gray-700">{order.seller_name}</td>
                                        <td className="px-4 py-3">
                                            {renderOrderStatusBadge(order)}
                                        </td>
                                        <td className="px-4 py-3">
                                            {renderEmailStatus(order)}
                                        </td>
                                        <td className="px-4 py-3">
                                            {renderDeliveryStatus(order)}
                                        </td>
                                        <td className="px-4 py-3 text-right font-black text-gray-900">{formatMoney(order.total_amount)}</td>
                                        <td className="px-4 py-3 font-medium text-gray-500">{formatDate(order.created_at)}</td>
                                        <td className="px-4 py-3">
                                            {renderOrderActions(order, 'table')}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                        <p className="text-xs font-bold text-gray-500">
                            Mostrando {paginatedOrders.length} de {filteredOrders.length} pedido(s) filtrados. Página {Math.min(currentPage, totalPages)} de {totalPages}.
                        </p>
                        <div className="flex items-center gap-2">
                            <button
                                onClick={() => setCurrentPage((page) => Math.max(1, page - 1))}
                                disabled={currentPage <= 1}
                                className="rounded-xl border border-gray-200 bg-white px-4 py-2 text-xs font-black uppercase tracking-wider text-gray-700 transition-all hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                                Anterior
                            </button>
                            <div className="rounded-xl bg-gray-100 px-4 py-2 text-xs font-black uppercase tracking-wider text-gray-700">
                                {Math.min(currentPage, totalPages)} / {totalPages}
                            </div>
                            <button
                                onClick={() => setCurrentPage((page) => Math.min(totalPages, page + 1))}
                                disabled={currentPage >= totalPages}
                                className="rounded-xl border border-gray-200 bg-white px-4 py-2 text-xs font-black uppercase tracking-wider text-gray-700 transition-all hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                                Siguiente
                            </button>
                        </div>
                    </div>
                    </div>
                )}
            </div>

            <PaymentProofPreviewModal
                isOpen={Boolean(selectedProofOrder)}
                orderFolio={selectedProofOrder?.folio ?? null}
                clientName={selectedProofOrder?.client_name || 'Cliente'}
                title="Comprobante de pago"
                fileName={proofFile?.name || selectedProofOrder?.payment_proof_name || null}
                blobUrl={proofBlobUrl}
                fileType={proofFile?.type || selectedProofOrder?.payment_proof_mime_type || null}
                loading={proofPreviewState === 'loading'}
                error={proofPreviewState === 'error' ? proofError : null}
                canDownload={Boolean(proofFile)}
                onClose={closeProofPreview}
                onRetry={() => {
                    if (selectedProofOrder) {
                        void loadProofForOrder(selectedProofOrder);
                    }
                }}
                onDownload={() => downloadProofFile(proofFile)}
            />

            <PaymentProofPreviewModal
                isOpen={Boolean(selectedDeliveryProofOrder)}
                orderFolio={selectedDeliveryProofOrder?.folio ?? null}
                clientName={selectedDeliveryProofOrder?.client_name || 'Cliente'}
                title="Prueba de entrega"
                fileName={deliveryProofFile?.name || null}
                blobUrl={deliveryProofBlobUrl}
                fileType={deliveryProofFile?.type || 'image/jpeg'}
                loading={deliveryProofPreviewState === 'loading'}
                error={deliveryProofPreviewState === 'error' ? deliveryProofError : null}
                canDownload={Boolean(deliveryProofFile)}
                onClose={closeDeliveryProofPreview}
                onRetry={() => {
                    if (selectedDeliveryProofOrder) {
                        void loadDeliveryProofForOrder(selectedDeliveryProofOrder);
                    }
                }}
                onDownload={() => downloadProofFile(deliveryProofFile)}
            />

            <OrderPdfPreviewModal
                isOpen={Boolean(selectedOrderPdfOrder)}
                orderFolio={selectedOrderPdfOrder?.folio ?? null}
                clientName={selectedOrderPdfOrder?.client_name || 'Cliente'}
                fileName={orderPdfFile?.name || null}
                blobUrl={orderPdfBlobUrl}
                loading={orderPdfPreviewState === 'loading'}
                error={orderPdfPreviewState === 'error' ? orderPdfError : null}
                canDownload={Boolean(orderPdfFile)}
                onClose={closeOrderPdfPreview}
                onRetry={() => {
                    if (selectedOrderPdfOrder) {
                        void loadOrderPdfPreview(selectedOrderPdfOrder);
                    }
                }}
                onDownload={() => downloadProofFile(orderPdfFile)}
            />

            <OrderNotificationHistoryModal
                isOpen={Boolean(selectedNotificationOrder)}
                orderFolio={selectedNotificationOrder?.folio ?? null}
                clientName={selectedNotificationOrder?.client_name || 'Cliente'}
                logs={selectedNotificationOrder ? (notificationLogsByOrderId[selectedNotificationOrder.id] || []) : []}
                loading={notificationHistoryLoading}
                error={notificationHistoryError}
                onClose={() => {
                    setSelectedNotificationOrder(null);
                    setNotificationHistoryLoading(false);
                    setNotificationHistoryError(null);
                }}
            />

            <OrderItemsPreviewModal
                isOpen={Boolean(selectedItemsOrder)}
                orderFolio={selectedItemsOrder?.folio ?? null}
                clientName={selectedItemsOrder?.client_name || 'Cliente'}
                items={orderItemsPreview}
                loading={orderItemsPreviewState === 'loading'}
                error={orderItemsPreviewState === 'error' ? orderItemsPreviewError : null}
                onClose={closeOrderItemsPreview}
                onRetry={() => {
                    if (selectedItemsOrder) {
                        void loadOrderItemsPreview(selectedItemsOrder);
                    }
                }}
            />

            {courierModalOrder ? (
                <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/55 sm:p-4">
                    <div className="w-full sm:max-w-lg rounded-t-[2rem] sm:rounded-[2rem] bg-white p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:p-6 shadow-2xl shadow-slate-900/20 max-h-[92dvh] overflow-y-auto overscroll-contain">
                        <div className="flex items-start gap-4">
                            <div className="flex h-12 w-12 sm:h-14 sm:w-14 shrink-0 items-center justify-center rounded-2xl bg-sky-100 text-sky-700">
                                <PackageCheck size={26} />
                            </div>
                            <div className="flex-1 min-w-0">
                                <p className="text-[11px] font-black uppercase tracking-[0.24em] text-sky-600">Encomienda</p>
                                <h3 className="mt-1 text-xl sm:text-2xl font-black text-slate-900">
                                    Pedido #{courierModalOrder.folio ?? '-'}
                                </h3>
                                <p className="mt-2 text-sm font-medium text-slate-500">
                                    Registra el courier y el número de seguimiento para este pedido.
                                </p>
                            </div>
                        </div>

                        <div className="mt-6 space-y-5">
                            <div>
                                <label className="mb-2 block text-[11px] font-black uppercase tracking-[0.22em] text-slate-400">
                                    Courier
                                </label>
                                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                    {COURIER_OPTIONS.map((option) => (
                                        <button
                                            key={option.value}
                                            type="button"
                                            onClick={() => setCourierProvider(option.value)}
                                            className={`rounded-2xl border px-4 py-4 text-left transition-all ${courierProvider === option.value ? 'border-sky-500 bg-sky-50 text-sky-700 shadow-sm' : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300'}`}
                                        >
                                            <p className="text-sm font-black">{option.label}</p>
                                            <p className="mt-1 text-xs font-medium text-slate-400">Seleccionar courier</p>
                                        </button>
                                    ))}
                                </div>
                            </div>

                            <div>
                                <label htmlFor="tracking-number" className="mb-2 block text-[11px] font-black uppercase tracking-[0.22em] text-slate-400">
                                    Número de seguimiento
                                </label>
                                <input
                                    id="tracking-number"
                                    value={trackingNumber}
                                    onChange={(event) => setTrackingNumber(event.target.value)}
                                    placeholder="Ej. 123456789CL"
                                    className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-4 py-4 text-base sm:text-sm font-bold text-slate-900 outline-none transition focus:border-sky-400 focus:bg-white focus:ring-2 focus:ring-sky-200"
                                />
                            </div>

                            {courierModalError ? (
                                <div className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-bold text-red-700">
                                    {courierModalError}
                                </div>
                            ) : null}
                        </div>

                        <div className="mt-6 sm:mt-8 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
                            <button
                                type="button"
                                onClick={closeCourierModal}
                                disabled={savingCourierOrderId === courierModalOrder.id}
                                className="rounded-2xl border border-slate-200 bg-white px-5 py-3 text-sm font-black text-slate-600 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                                Cancelar
                            </button>
                            <button
                                type="button"
                                onClick={() => void handleSaveCourierShipment()}
                                disabled={savingCourierOrderId === courierModalOrder.id}
                                className="inline-flex items-center justify-center rounded-2xl bg-sky-600 px-5 py-3 text-sm font-black text-white transition hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                                {savingCourierOrderId === courierModalOrder.id ? (
                                    <div className="h-4 w-4 rounded-full border-2 border-white border-t-transparent animate-spin" />
                                ) : (
                                    <>
                                        <Truck size={16} className="mr-2" />
                                        Guardar encomienda
                                    </>
                                )}
                            </button>
                        </div>
                    </div>
                </div>
            ) : null}
        </div>
    );
};

export default Orders;
