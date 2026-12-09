import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ShoppingBag, Plus, Search, ChevronRight, CheckCircle2, X as XIcon, User, MapPin, Upload } from 'lucide-react';
import { supabase } from '../services/supabase';
import { useUser } from '../contexts/UserContext';
import { ID_FILTER_CHUNK_SIZE, chunkArray } from '../utils/chunk';
import {
    clearPersistedModalDraft,
    isPersistedDraftFresh,
    loadPersistedModalDraft,
    savePersistedModalDraft
} from '../utils/modalDrafts';
import { useVisit } from '../contexts/VisitContext';
import { getQuotationInteractionTypeForChannel, isVirtualVisit } from '../utils/virtualVisits';
import { checkGPSConnection } from '../utils/gps';
import { queueQuotationLocation } from '../services/locationQueue';
import { sendOrderNotificationEmail } from '../utils/orderEmail';
import { logQuotationOrderConversionSafe } from '../utils/quotationOrderConversionLog';
import { formatPaymentTermsFromCreditDays, getClientCreditDays, getPaymentTermsFromCreditDays } from '../utils/credit';
import {
    ensureDiscountApprovalBeforeOrderConversion,
    isDiscountApprovalCurrent,
    SELLER_MAX_DISCOUNT_PCT,
    getQuotationMaxDiscountPct,
    type DiscountApprovalRequestStatus,
} from '../utils/quotationDiscountApprovalFlow';
import { isHeicLikeFile, prepareBrowserImageUpload } from '../utils/heic';
import { buildQuotationPreviewData } from '../utils/quotationPreview';
import { sendQuotationEmail } from '../utils/quotationEmail';
import { generateQuotationPdfFile } from '../utils/quotationPdf';
import { formatOrderConversionErrorMessage } from '../utils/orderConversionErrors';
import { uploadFileToStorage } from '../utils/storageUpload';
import { isProspectStatus } from '../utils/prospect';
import {
    fetchCollectionsDebtSnapshotByRut,
    type CollectionsDebtSnapshot,
} from '../utils/collectionsLinking';
import InteractionTypeModal from '../components/quotations/InteractionTypeModal';
import QuotationLocationModal from '../components/quotations/QuotationLocationModal';
import ExternalSellerModal from '../components/quotations/ExternalSellerModal';
import LocationPickerModal from '../components/quotations/LocationPickerModal';
import OverdueDebtWarning from '../components/quotations/OverdueDebtWarning';
import QuotationFormSummary from '../components/quotations/QuotationFormSummary';
import ProductSuggestionList from '../components/quotations/ProductSuggestionList';
import QuotationCard from '../components/quotations/QuotationCard';
import QuotationOrderConversionHistoryModal from '../components/modals/QuotationOrderConversionHistoryModal';

import { notify, confirmAction } from '../utils/feedback';
import {
    type QuotationSellerDirectoryRow,
    type SellerOption,
    type QuotationOrderConversionLog,
    type QuoteFilter,
    FILTER_OPTIONS,
    toWholeMoney,
    formatMoney,
    PAYMENT_PROOFS_BUCKET,
    PAYMENT_PROOF_MAX_BYTES,
    normalizeProductKey,
    DISPATCH_SERVICE_NAME_KEY,
    DISPATCH_SERVICE_SKU_KEY,
    ORDER_CONVERSION_TIMEOUT_MS,
    QUOTATIONS_PAGE_SIZE,
    QUOTATION_STATUS_BY_FILTER,
    PAYMENT_PROOF_MODAL_DRAFT_KEY,
    buildQuotationDraftKey,
    type QuotationBuilderDraft,
    PAYMENT_PROOF_RESTORE_MESSAGE,
    allowedPaymentProofExtensions,
    canCloseQuotationSale,
    isQuotationConverted,
    getSellerDisplayName,
    buildProfileSellerOption,
    buildDirectorySellerOption,
    normalizeSuggestionValue,
    getFilteredSuggestionResults,
    type PaymentProofModalDraft,
    CLIENT_SELECTOR_LIMIT,
    withTimeout,
    notifyApprovalPush,
    normalizePhoneForWhatsapp,
} from '../components/quotations/quotationHelpers';

const QuotationTemplate = lazy(() => import('../components/QuotationTemplate'));

const Quotations: React.FC = () => {
    const location = useLocation();
    const navigate = useNavigate();
    // La lista ya no se carga entera: la base devuelve una pagina con la busqueda, el
    // filtro de estado y el orden ya resueltos.
    const [quotations, setQuotations] = useState<any[]>([]);
    const [currentPage, setCurrentPage] = useState(1);
    const [quotationTotals, setQuotationTotals] = useState({
        filtered: 0,
        total: 0,
        drafts: 0,
        sent: 0,
        approved: 0,
        totalAmount: 0,
        pendingMine: 0
    });
    const [activeFilter, setActiveFilter] = useState<QuoteFilter>('All');
    const [loading, setLoading] = useState(true);
    const [submitting, setSubmitting] = useState(false);
    const [isDeleting, setIsDeleting] = useState<string | null>(null);
    const [selectedForTemplate, setSelectedForTemplate] = useState<any>(null);
    const [isClientModalOpen, setIsClientModalOpen] = useState(false);
    const [isItemModalOpen, setIsItemModalOpen] = useState(false);
    const [selectedClient, setSelectedClient] = useState<any | null>(null);
    const [selectedSourceVisitId, setSelectedSourceVisitId] = useState<string | null>(null);
    const [createError, setCreateError] = useState<string | null>(null);
    const [fetchError, setFetchError] = useState<string | null>(null);
    const [collectionsDebtWarning, setCollectionsDebtWarning] = useState<CollectionsDebtSnapshot | null>(null);
    const [collectionsDebtWarningLoading, setCollectionsDebtWarningLoading] = useState(false);
    // Resultados del selector de clientes. Antes se descargaba la cartera completa (todas
    // las columnas, ~1 MB) al abrir el modulo solo para filtrarla en el navegador; ahora se
    // busca en la base mientras se escribe y se trae una pagina corta.
    const [availableClients, setAvailableClients] = useState<any[]>([]);
    const [clientOptionsLoading, setClientOptionsLoading] = useState(false);
    const [quotationSearch, setQuotationSearch] = useState('');
    // La busqueda viaja a la base, asi que se espera a que el usuario deje de escribir.
    const [debouncedQuotationSearch, setDebouncedQuotationSearch] = useState('');
    const [clientSelectorSearch, setClientSelectorSearch] = useState('');
    const [selectedLocation, setSelectedLocation] = useState<any>(null); // For View Location Modal
    const [manualLocation, setManualLocation] = useState<{ lat: number; lng: number } | null>(null); // For Custom Picker
    const [isLocationPickerOpen, setIsLocationPickerOpen] = useState(false);
    const [editingQuotation, setEditingQuotation] = useState<any | null>(null);
    const [isInteractionModalOpen, setIsInteractionModalOpen] = useState(false);
    const [selectedInteractionType, setSelectedInteractionType] = useState<'Presencial' | 'WhatsApp' | 'Teléfono'>('Presencial');
    const [quotationPendingOrder, setQuotationPendingOrder] = useState<any | null>(null);
    const [paymentProofFile, setPaymentProofFile] = useState<File | null>(null);
    const [paymentProofError, setPaymentProofError] = useState<string | null>(null);
    const [paymentProofPreparing, setPaymentProofPreparing] = useState(false);
    const [orderConversionStage, setOrderConversionStage] = useState<string | null>(null);
    const [availableSellers, setAvailableSellers] = useState<SellerOption[]>([]);
    const [selectedSellerId, setSelectedSellerId] = useState<string | null>(null);
    const [isSellerDirectoryModalOpen, setIsSellerDirectoryModalOpen] = useState(false);
    const [newSellerName, setNewSellerName] = useState('');
    const [newSellerEmail, setNewSellerEmail] = useState('');
    const [creatingSeller, setCreatingSeller] = useState(false);
    const [conversionHistoryQuotation, setConversionHistoryQuotation] = useState<any | null>(null);
    const [conversionHistoryLogs, setConversionHistoryLogs] = useState<QuotationOrderConversionLog[]>([]);
    const [conversionHistoryLoading, setConversionHistoryLoading] = useState(false);
    const [conversionHistoryError, setConversionHistoryError] = useState<string | null>(null);
    const paymentProofImageInputRef = useRef<HTMLInputElement | null>(null);
    const paymentProofCameraInputRef = useRef<HTMLInputElement | null>(null);
    const paymentProofPdfInputRef = useRef<HTMLInputElement | null>(null);

    // Form State
    const [formItems, setFormItems] = useState<any[]>([{ productId: null, code: '', detail: '', qty: 1, price: 0, discountPct: 0, netPrice: 0 }]);
    const [formComments, setFormComments] = useState('');
    const [paymentTerms, setPaymentTerms] = useState<{ type: 'Contado' | 'Crédito', days: number }>({ type: 'Contado', days: 0 });

    // Inventory & Autocomplete
    const [products, setProducts] = useState<any[]>([]);
    const [suggestions, setSuggestions] = useState<any[]>([]);
    const [activeSuggestion, setActiveSuggestion] = useState<{ index: number, field: 'code' | 'detail' } | null>(null);
    const [suggestionContext, setSuggestionContext] = useState<{ index: number; field: 'code' | 'detail'; query: string } | null>(null);
    const [suggestionsLoading, setSuggestionsLoading] = useState(false);
    const suggestionSearchTimeoutRef = useRef<number | null>(null);
    const suggestionRequestIdRef = useRef(0);

    const { profile, isSupervisor, hasPermission, permissions, effectiveRole } = useUser();
    const { activeVisit } = useVisit();
    const hasOnSiteVisit = Boolean(activeVisit) && !isVirtualVisit(activeVisit);
    const isAndroidDevice = useMemo(() => {
        if (typeof navigator === 'undefined') return false;
        return /Android/i.test(navigator.userAgent || '');
    }, []);

    const canViewOrderConversionTrace = hasPermission('VIEW_AUDIT_TRACE');
    const canViewAll = hasPermission('VIEW_ALL_QUOTATIONS');
    const canViewAllClients = hasPermission('VIEW_ALL_CLIENTS');
    const canAssignQuotationSeller = hasPermission('ASSIGN_QUOTATION_SELLER');
    const canConvertAnyQuotation = hasPermission('CONVERT_ANY_QUOTATION');
    const canEditQuotePrices = hasPermission('EDIT_QUOTE_PRICES');
    // Sin este permiso aplica el tope de descuento de vendedor.
    const isDiscountLimited = !hasPermission('BYPASS_DISCOUNT_LIMIT');
    const canSimulateLocation = hasPermission('SIMULATE_LOCATION');
    const canEditQuotationRecord = useCallback((quotation: any) => {
        return isSupervisor || canCloseQuotationSale(canConvertAnyQuotation, profile?.id, quotation?.seller_id);
    }, [canConvertAnyQuotation, isSupervisor, profile?.id]);

    const requestDiscountApprovalReason = useCallback(async ({
        status,
        maxDiscountPct,
        limitPct,
    }: {
        status: DiscountApprovalRequestStatus;
        maxDiscountPct: number;
        limitPct: number;
    }) => {
        const approvalReasonText = limitPct <= 0
            ? `Este cliente requiere aprobación para cualquier descuento (${maxDiscountPct.toFixed(2)}% aplicado).`
            : `Esta cotización supera el descuento permitido (${maxDiscountPct.toFixed(2)}% > ${limitPct.toFixed(2)}%).`;
        const message = status === 'rejected'
            ? `La última autorización fue rechazada. ${approvalReasonText} Escribe el motivo para reenviar la solicitud de descuento.`
            : status === 'outdated'
                ? `La cotización cambió después de la última solicitud de autorización, así que esa autorización ya no aplica. ${approvalReasonText} Escribe el motivo para solicitar una nueva.`
                : `${approvalReasonText} Escribe el motivo para solicitar autorización antes de generar el pedido.`;
        const reason = window.prompt(message, '');
        const trimmed = String(reason || '').trim();
        return trimmed || null;
    }, []);

    const markQuotationAsSent = useCallback(async (quotationId: string) => {
        if (!quotationId) return;

        const nowIso = new Date().toISOString();
        const basePayload: any = { status: 'sent', sent_at: nowIso };

        let updateError: any = null;
        try {
            const withStagePayload: any = { ...basePayload, stage: 'sent' };
            const withStageRes = await supabase
                .from('quotations')
                .update(withStagePayload)
                .eq('id', quotationId);
            updateError = withStageRes.error;

            if (updateError && String(updateError.message || '').toLowerCase().includes('column') && String(updateError.message || '').toLowerCase().includes('stage')) {
                const fallbackRes = await supabase
                    .from('quotations')
                    .update(basePayload)
                    .eq('id', quotationId);
                updateError = fallbackRes.error;
            }
        } catch (error: any) {
            updateError = error;
        }

        if (updateError) {
            console.warn('No se pudo marcar cotización como enviada:', updateError?.message || updateError);
            return;
        }

        setQuotations((prev) => prev.map((quote) => (
            quote.id === quotationId
                ? { ...quote, status: 'sent', sent_at: nowIso, stage: 'sent' }
                : quote
        )));
        setSelectedForTemplate((prev: any) => (
            prev?.id === quotationId
                ? { ...prev, status: 'sent', sent_at: nowIso, stage: 'sent' }
                : prev
        ));
    }, []);

    const markQuotationAsConvertedLocally = useCallback((
        quotationId: string,
        linkedOrder?: {
            id?: string | null;
            folio?: number | string | null;
            status?: string | null;
        }
    ) => {
        if (!quotationId) return;

        const patch = {
            status: 'approved',
            has_order: true,
            linked_order_id: linkedOrder?.id ?? null,
            linked_order_folio: linkedOrder?.folio ?? null,
            linked_order_status: linkedOrder?.status ?? 'pending',
        };

        setQuotations((prev) => prev.map((quote) => (
            quote.id === quotationId
                ? { ...quote, ...patch }
                : quote
        )));
        setSelectedForTemplate((prev: any) => (
            prev?.id === quotationId
                ? { ...prev, ...patch }
                : prev
        ));
        setEditingQuotation((prev: any) => (
            prev?.id === quotationId
                ? { ...prev, ...patch }
                : prev
        ));
    }, []);

    const syncQuotationAsApproved = useCallback(async (
        quotationId: string,
        linkedOrder?: {
            id?: string | null;
            folio?: number | string | null;
            status?: string | null;
        }
    ) => {
        if (!quotationId) return;

        const { error } = await supabase
            .from('quotations')
            .update({ status: 'approved' })
            .eq('id', quotationId);

        if (error) {
            console.warn('No se pudo marcar la cotización como aprobada tras generar pedido:', error.message);
        }

        markQuotationAsConvertedLocally(quotationId, linkedOrder);
    }, [markQuotationAsConvertedLocally]);

    const openQuoteViaWhatsApp = useCallback(async (quote: any) => {
        const normalizedPhone = normalizePhoneForWhatsapp(quote?.client_phone || quote?.client?.phone);
        if (!normalizedPhone) {
            notify.warning('El cliente no tiene un celular válido para WhatsApp.');
            return;
        }

        const message = `Hola, te comparto la cotización Folio Nº ${quote?.folio || ''} de ${import.meta.env.VITE_COMPANY_NAME || 'Megagen Chile'}.\n\nTotal: ${formatMoney(Number(quote?.total_amount || 0))}\nVendedor: ${quote?.seller_name || 'Vendedor'}`;
        const url = `https://wa.me/${normalizedPhone}?text=${encodeURIComponent(message)}`;
        window.open(url, '_blank', 'noopener,noreferrer');
        await markQuotationAsSent(quote.id);
    }, [markQuotationAsSent]);

    const openQuoteViaEmail = useCallback(async (quote: any, pdfAttachment?: File | null) => {
        const recipient = String(quote?.client_email || quote?.client?.email || '').trim();
        if (!recipient) {
            notify.warning('El cliente no tiene correo registrado.');
            return;
        }

        const previewData = buildQuotationPreviewData(
            quote,
            formatPaymentTermsFromCreditDays(getClientCreditDays(quote?.client))
        );
        const subject = `Cotización Folio Nº ${quote?.folio || ''} - ${import.meta.env.VITE_COMPANY_NAME || 'Megagen Chile'}`;
        const shareText = [
            `Hola ${quote?.client_contact || 'cliente'},`,
            '',
            `Te comparto la cotización Folio Nº ${quote?.folio || ''}.`,
            `Total: ${formatMoney(Number(quote?.total_amount || 0))}`,
            `Vendedor: ${quote?.seller_name || 'Vendedor'}`,
            '',
            'Adjunto encontrarás el PDF formal de la cotización.',
            '',
            'Quedo atento(a) a tus comentarios.'
        ].join('\n');

        try {
            const quotationPdf = pdfAttachment || await generateQuotationPdfFile(previewData);
            if (navigator.canShare && navigator.canShare({ files: [quotationPdf] })) {
                try {
                    await navigator.share({
                        files: [quotationPdf],
                        title: subject,
                        text: shareText
                    });
                    await markQuotationAsSent(quote.id);
                    return;
                } catch (shareError: any) {
                    if (shareError?.name === 'AbortError') {
                        return;
                    }
                }
            }

            await sendQuotationEmail({
                quotation: previewData,
                recipient,
                contactName: quote?.client_contact,
                clientId: quote?.client?.id || null,
                profileId: profile?.id || undefined,
                pdfAttachment: quotationPdf
            });
            await markQuotationAsSent(quote.id);
            notify.success('Correo enviado correctamente con el PDF adjunto.');
        } catch (error: any) {
            notify.error(error?.message || 'No se pudo enviar el correo con la cotización adjunta.');
        }
    }, [markQuotationAsSent, profile?.id]);

    const fetchQuotations = useCallback(async () => {
        setLoading(true);
        setFetchError(null);

        try {
            try {
                await supabase.rpc('expire_stale_sent_quotations', { p_days: null });
            } catch (expireError) {
                console.warn('No se pudo ejecutar expiración automática de cotizaciones enviadas:', expireError);
            }

            const { data: pageRows, error: quotesError } = await supabase.rpc('search_quotations_paged', {
                p_actor_id: profile?.id ?? null,
                // Un vendedor queda acotado a sus propias cotizaciones, igual que antes.
                p_can_view_all: canViewAll,
                p_is_seller: !canViewAll,
                p_status: QUOTATION_STATUS_BY_FILTER[activeFilter] ?? 'All',
                p_search: debouncedQuotationSearch,
                p_limit: QUOTATIONS_PAGE_SIZE,
                p_offset: Math.max(0, (currentPage - 1) * QUOTATIONS_PAGE_SIZE)
            });

            if (quotesError) {
                throw quotesError;
            } else if (pageRows) {
                const rows = (pageRows || []) as any[];
                const quotesData = rows.map((row) => row.quotation);

                // Los indicadores describen todo el ambito visible, sin aplicar el filtro
                // de estado ni la busqueda, que es como se comportaban antes de paginar.
                setQuotationTotals({
                    filtered: Number(rows[0]?.total_count || 0),
                    total: Number(rows[0]?.scope_total || 0),
                    drafts: Number(rows[0]?.scope_drafts || 0),
                    sent: Number(rows[0]?.scope_sent || 0),
                    approved: Number(rows[0]?.scope_approved || 0),
                    totalAmount: Number(rows[0]?.scope_total_amount || 0),
                    pendingMine: Number(rows[0]?.pending_mine_count || 0)
                });
                // Manual Fetch for Auxiliary Data to avoid Join issues
                const sellerIds = Array.from(new Set(quotesData.map((q: any) => q.seller_id).filter(Boolean)));
                const sellerCatalogIds = Array.from(new Set(quotesData.map((q: any) => q.seller_catalog_id).filter(Boolean)));
                const quotationIds = quotesData.map((q: any) => q.id);

                let profilesMap: Record<string, any> = {};
                let sellerCatalogMap: Record<string, QuotationSellerDirectoryRow> = {};
                let locationsMap: Record<string, any> = {};
                let ordersByQuotationId: Record<string, any> = {};

                /**
                 * Ejecuta una consulta filtrada por identificadores en bloques.
                 *
                 * Antes estas consultas enviaban los miles de identificadores de una sola
                 * vez. Con mas de dos mil cotizaciones la URL supera los 70 KB y el
                 * servidor la rechaza, de modo que los pedidos vinculados, las
                 * aprobaciones de descuento y las ubicaciones dejaban de cargarse. Y como
                 * el error se descartaba, la pantalla se mostraba incompleta sin avisar.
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

                setQuotations(formattedData);
            }
        } catch (error: any) {
            console.error("Error fetching quotations:", error);
            setFetchError(error?.message || 'No se pudieron cargar las cotizaciones.');
        } finally {
            setLoading(false);
        }
    }, [
        canViewAll,
        profile?.id,
        activeFilter,
        debouncedQuotationSearch,
        currentPage
    ]);

    const upsertProductsCache = useCallback((incomingProducts: any[]) => {
        if (!Array.isArray(incomingProducts) || incomingProducts.length === 0) return;

        setProducts((currentProducts) => {
            const byId = new globalThis.Map(currentProducts.map((product) => [product.id, product]));
            incomingProducts.forEach((product) => {
                if (!product?.id) return;
                byId.set(product.id, {
                    ...(byId.get(product.id) || {}),
                    ...product,
                });
            });
            return Array.from(byId.values());
        });
    }, []);

    // `products` ya no es el catalogo completo (~4.500 filas, ~700 KB que ademas se volvian
    // a bajar en cada apertura del formulario). Es una cache con lo que el formulario
    // necesita: las sugerencias que llegan mientras se escribe y los productos de los items
    // ya cargados (cotizacion en edicion o borrador restaurado), que se piden aqui.
    const productsRef = useRef<any[]>([]);
    useEffect(() => {
        productsRef.current = products;
    }, [products]);

    const ensureProductsForItems = useCallback(async (
        items: any[],
        options: { refresh?: boolean; includeUnlinked?: boolean } = {}
    ) => {
        const cached = productsRef.current;
        const cachedIds = new Set(cached.map((product) => product.id));
        const cachedSkus = new Set(cached.map((product) => String(product.sku || '').toLowerCase()));
        const cachedNames = new Set(cached.map((product) => String(product.name || '').toLowerCase()));
        const ids = new Set<string>();
        const skus = new Set<string>();
        const names = new Set<string>();

        (items || []).forEach((item) => {
            if (item?.productId) {
                if (options.refresh || !cachedIds.has(item.productId)) ids.add(item.productId);
                return;
            }
            // Items sin producto vinculado (cotizaciones antiguas) se resuelven por codigo o
            // nombre exacto. Solo al cargar el formulario: mientras se escribe, las
            // sugerencias ya traen los productos que coinciden.
            if (!options.includeUnlinked) return;
            const code = String(item?.code || '').trim();
            const detail = String(item?.detail || '').trim();
            if (code && (options.refresh || !cachedSkus.has(code.toLowerCase()))) skus.add(code);
            else if (!code && detail && (options.refresh || !cachedNames.has(detail.toLowerCase()))) names.add(detail);
        });

        if (ids.size === 0 && skus.size === 0 && names.size === 0) return;

        const columns = 'id, sku, name, price, stock_qty, category';
        const requests = [
            ...chunkArray(Array.from(ids), ID_FILTER_CHUNK_SIZE).map((chunk) =>
                supabase.from('inventory').select(columns).in('id', chunk)),
            ...chunkArray(Array.from(skus), 50).map((chunk) =>
                supabase.from('inventory').select(columns).in('sku', chunk)),
            ...chunkArray(Array.from(names), 25).map((chunk) =>
                supabase.from('inventory').select(columns).in('name', chunk)),
        ];
        const results = await Promise.all(requests);
        const found: any[] = [];
        results.forEach(({ data, error }) => {
            if (error) {
                console.error('Error loading quotation products:', error);
                return;
            }
            found.push(...(data || []));
        });
        upsertProductsCache(found);
    }, [upsertProductsCache]);

    const fetchLiveProductSuggestions = useCallback(async (
        searchValue: string,
        field: 'code' | 'detail',
        itemIndex: number
    ) => {
        const trimmedValue = searchValue.trim();
        const minimumLength = field === 'code' ? 2 : 3;

        if (suggestionSearchTimeoutRef.current) {
            window.clearTimeout(suggestionSearchTimeoutRef.current);
            suggestionSearchTimeoutRef.current = null;
        }

        if (trimmedValue.length < minimumLength) {
            suggestionRequestIdRef.current += 1;
            setSuggestions([]);
            setSuggestionContext(null);
            setSuggestionsLoading(false);
            setActiveSuggestion(null);
            return;
        }

        setSuggestions([]);
        setSuggestionContext({ index: itemIndex, field, query: trimmedValue });
        setActiveSuggestion({ index: itemIndex, field });
        setSuggestionsLoading(true);
        const requestId = ++suggestionRequestIdRef.current;

        suggestionSearchTimeoutRef.current = window.setTimeout(async () => {
            try {
                const query = supabase
                    .from('inventory')
                    .select('id, sku, name, price, stock_qty, category')
                    .order(field === 'code' ? 'sku' : 'name')
                    .limit(20);

                const { data, error } = await (field === 'code'
                    ? query.ilike('sku', `%${trimmedValue}%`)
                    : query.ilike('name', `%${trimmedValue}%`));

                if (requestId !== suggestionRequestIdRef.current) return;
                if (error) throw error;

                const liveSuggestions = getFilteredSuggestionResults(data || [], trimmedValue, field).slice(0, 8);
                upsertProductsCache(liveSuggestions);
                setSuggestions(liveSuggestions);
                setSuggestionContext({ index: itemIndex, field, query: trimmedValue });
                setActiveSuggestion({ index: itemIndex, field });
            } catch (error) {
                if (requestId !== suggestionRequestIdRef.current) return;
                console.error('Error fetching live quotation suggestions:', error);
                setSuggestions([]);
                setSuggestionContext(null);
            } finally {
                if (requestId === suggestionRequestIdRef.current) {
                    setSuggestionsLoading(false);
                }
            }
        }, 180);
    }, [upsertProductsCache]);

    const fetchAvailableSellers = useCallback(async () => {
        if (!canAssignQuotationSeller) {
            setAvailableSellers([]);
            return;
        }

        const [
            { data: profilesData, error: profilesError },
            { data: directoryData, error: directoryError }
        ] = await Promise.all([
            supabase
                .from('profiles')
                .select('id, full_name, email, role, status')
                .eq('status', 'active')
                .in('role', ['seller', 'jefe', 'admin'])
                .order('full_name'),
            supabase
                .from('quotation_sellers')
                .select('id, name, email, linked_profile_id, active, created_at, created_by, updated_at')
                .eq('active', true)
                .order('name')
        ]);

        if (profilesError || directoryError) {
            console.error('Error fetching sellers for quotation assignment:', profilesError || directoryError);
            setAvailableSellers([]);
            return;
        }

        const internalOptions = (profilesData || []).map((row) => buildProfileSellerOption(row as SellerOption));
        const directoryOptions = (directoryData || []).map((row) => buildDirectorySellerOption(row as QuotationSellerDirectoryRow));
        const byKey = new globalThis.Map<string, SellerOption>();

        [...internalOptions, ...directoryOptions].forEach((option) => {
            byKey.set(option.key, option);
        });

        setAvailableSellers(
            Array.from(byKey.values()).sort((left, right) =>
                getSellerDisplayName(left).localeCompare(getSellerDisplayName(right), 'es')
            )
        );
    }, [canAssignQuotationSeller]);

    const clientOptionsRequestRef = useRef(0);

    const fetchClientsForModal = useCallback(async (term: string) => {
        const requestId = ++clientOptionsRequestRef.current;
        setClientOptionsLoading(true);
        try {
            let query = supabase.from('clients').select('*').order('name').limit(CLIENT_SELECTOR_LIMIT);
            if (!canViewAllClients && profile?.id) query = query.eq('created_by', profile.id);
            // Los valores van entre comillas porque comas, puntos y parentesis son reservados.
            const safeTerm = term.replace(/["\\%*]/g, ' ').trim();
            if (safeTerm) {
                const rutDigits = safeTerm.replace(/[^0-9kK]/g, '');
                const filters = [`name.ilike."*${safeTerm}*"`, `rut.ilike."*${safeTerm}*"`];
                // RUT escrito con puntos: "76.123.456-7" encuentra "76123456-7".
                if (rutDigits.length >= 3 && rutDigits !== safeTerm) {
                    const rutPattern = rutDigits.length > 7
                        ? `${rutDigits.slice(0, -1)}-${rutDigits.slice(-1)}`
                        : rutDigits;
                    filters.push(`rut.ilike."*${rutPattern}*"`);
                }
                query = query.or(filters.join(','));
            }
            const { data, error } = await query;
            if (requestId !== clientOptionsRequestRef.current) return;
            if (error) throw error;
            setAvailableClients(data || []);
        } catch (error) {
            if (requestId !== clientOptionsRequestRef.current) return;
            console.error('Error searching clients for quotation:', error);
            setAvailableClients([]);
        } finally {
            if (requestId === clientOptionsRequestRef.current) setClientOptionsLoading(false);
        }
    }, [canViewAllClients, profile?.id]);

    const handleCreateExternalSeller = useCallback(async () => {
        const normalizedName = newSellerName.trim();
        const normalizedEmail = newSellerEmail.trim().toLowerCase();

        if (!normalizedName) {
            notify.warning('Debes ingresar el nombre del vendedor.');
            return;
        }

        setCreatingSeller(true);
        try {
            const { data, error } = await supabase
                .from('quotation_sellers')
                .insert({
                    name: normalizedName,
                    email: normalizedEmail || null,
                    created_by: profile?.id || null,
                    active: true,
                    updated_at: new Date().toISOString(),
                })
                .select('id, name, email, linked_profile_id, active, created_at, created_by, updated_at')
                .single();

            if (error) throw error;

            await fetchAvailableSellers();
            setSelectedSellerId(`directory:${data.id}`);
            setNewSellerName('');
            setNewSellerEmail('');
            setIsSellerDirectoryModalOpen(false);
        } catch (error: any) {
            notify.error(error?.message || 'No se pudo crear el vendedor externo.');
        } finally {
            setCreatingSeller(false);
        }
    }, [fetchAvailableSellers, newSellerEmail, newSellerName, profile?.id]);

    useEffect(() => {
        const temporizador = window.setTimeout(
            () => setDebouncedQuotationSearch(quotationSearch.trim()),
            350
        );
        return () => window.clearTimeout(temporizador);
    }, [quotationSearch]);

    // Cambiar de filtro o de busqueda devuelve a la primera pagina: conservar la actual
    // dejaria al usuario en un tramo que quiza ya no existe en el nuevo conjunto.
    useEffect(() => {
        setCurrentPage(1);
    }, [activeFilter, debouncedQuotationSearch]);

    // La lista se recarga al cambiar de pagina o de filtro. Los catalogos auxiliares no,
    // porque no dependen de la pagina que se este viendo.
    useEffect(() => {
        void fetchQuotations();
    }, [fetchQuotations]);

    useEffect(() => {
        void fetchAvailableSellers();
    }, [fetchAvailableSellers, permissions]);

    // El selector consulta la base solo mientras esta abierto, con espera entre teclas.
    useEffect(() => {
        if (!isClientModalOpen) return;
        const timeoutId = window.setTimeout(() => {
            void fetchClientsForModal(clientSelectorSearch.trim());
        }, clientSelectorSearch.trim() ? 300 : 0);
        return () => window.clearTimeout(timeoutId);
    }, [clientSelectorSearch, fetchClientsForModal, isClientModalOpen]);

    // Al abrir el formulario se refrescan precio y stock de los productos de sus items
    // (antes se bajaba el catalogo entero en cada apertura). Despues, solo se piden los
    // productos que falten en la cache, p. ej. al restaurar un borrador.
    const itemModalProductsLoadedRef = useRef(false);
    useEffect(() => {
        if (!isItemModalOpen) {
            itemModalProductsLoadedRef.current = false;
            return;
        }
        const isFirstLoad = !itemModalProductsLoadedRef.current;
        itemModalProductsLoadedRef.current = true;
        void ensureProductsForItems(formItems, { refresh: isFirstLoad, includeUnlinked: isFirstLoad });
    }, [ensureProductsForItems, formItems, isItemModalOpen]);

    useEffect(() => {
        return () => {
            if (suggestionSearchTimeoutRef.current) {
                window.clearTimeout(suggestionSearchTimeoutRef.current);
            }
        };
    }, []);

    // Recupera la cotizacion en construccion tras una recarga real de la pagina, por
    // ejemplo al cerrar y reabrir la aplicacion en el movil. Se aplica una sola vez.
    const quotationDraftRestoredRef = useRef(false);
    // El efecto de guardado se ejecuta en el mismo ciclo que el de restauracion, todavia
    // con el modal marcado como cerrado. Sin esta marca borraria el borrador que se acaba
    // de recuperar, antes de que el nuevo estado llegue a reflejarse.
    const skipNextDraftClearRef = useRef(false);
    useEffect(() => {
        if (quotationDraftRestoredRef.current || !profile?.id) return;
        if (selectedClient || editingQuotation) return;

        quotationDraftRestoredRef.current = true;

        const storageKey = buildQuotationDraftKey(profile.id);
        const savedDraft = loadPersistedModalDraft<QuotationBuilderDraft>(storageKey);

        if (!savedDraft || !isPersistedDraftFresh(savedDraft)) {
            if (savedDraft) clearPersistedModalDraft(storageKey);
            return;
        }

        if (savedDraft.isOpen === false || !savedDraft.data?.client) return;

        skipNextDraftClearRef.current = true;
        setIsItemModalOpen(true);
        setSelectedClient(savedDraft.data.client);
        setSelectedSourceVisitId(savedDraft.data.sourceVisitId || null);
        setFormItems(savedDraft.data.items);
        setFormComments(savedDraft.data.comments);
        setPaymentTerms(savedDraft.data.paymentTerms);
        setSelectedSellerId(savedDraft.data.selectedSellerId || null);
    }, [editingQuotation, profile?.id, selectedClient]);

    useEffect(() => {
        if (!profile?.id) return;

        const storageKey = buildQuotationDraftKey(profile.id);

        // Solo se conserva la creacion. Al editar una cotizacion existente los datos ya
        // estan en la base, de modo que no hay trabajo que perder si la pagina se recarga.
        if (isItemModalOpen && selectedClient && !editingQuotation) {
            savePersistedModalDraft<QuotationBuilderDraft>(
                storageKey,
                {
                    client: selectedClient,
                    sourceVisitId: selectedSourceVisitId,
                    items: formItems,
                    comments: formComments,
                    paymentTerms,
                    selectedSellerId
                },
                true
            );
            return;
        }

        // No se descarta mientras no se haya intentado restaurar: en el primer render el
        // modal aun figura cerrado y se borraria el borrador que se acaba de recuperar.
        if (!isItemModalOpen && !editingQuotation && quotationDraftRestoredRef.current) {
            if (skipNextDraftClearRef.current) {
                skipNextDraftClearRef.current = false;
                return;
            }

            clearPersistedModalDraft(storageKey);
        }
    }, [isItemModalOpen, selectedClient, selectedSourceVisitId, formItems, formComments, paymentTerms, editingQuotation, selectedSellerId, profile?.id]);

    // Credito, politica de descuentos y nombre del cliente se leen frescos de la base al
    // elegirlo: el cliente puede venir de otra pantalla o de un borrador guardado.
    const [freshSelectedClient, setFreshSelectedClient] = useState<any | null>(null);
    useEffect(() => {
        const clientId = selectedClient?.id;
        if (!clientId) {
            setFreshSelectedClient(null);
            return;
        }
        let cancelled = false;
        void supabase
            .from('clients')
            .select('*')
            .eq('id', clientId)
            .maybeSingle()
            .then(({ data, error }) => {
                if (cancelled) return;
                if (error) {
                    console.error('Error refreshing selected client:', error);
                    return;
                }
                setFreshSelectedClient(data || null);
            });
        return () => {
            cancelled = true;
        };
    }, [selectedClient?.id]);

    useEffect(() => {
        if (!selectedClient?.id || !freshSelectedClient) return;
        const freshClient = freshSelectedClient.id === selectedClient.id ? freshSelectedClient : null;
        if (!freshClient) return;

        if (freshClient !== selectedClient) {
            setSelectedClient((prev: any) => {
                if (!prev || prev.id !== freshClient.id) return prev;
                return prev.credit_days === freshClient.credit_days
                    && prev.name === freshClient.name
                    && prev.office === freshClient.office
                    && prev.requires_discount_approval === freshClient.requires_discount_approval
                    ? prev
                    : freshClient;
            });
        }

        const nextPaymentTerms = getPaymentTermsFromCreditDays(getClientCreditDays(freshClient));
        setPaymentTerms((prev) => (
            prev.type === nextPaymentTerms.type && prev.days === nextPaymentTerms.days
                ? prev
                : nextPaymentTerms
        ));
    }, [freshSelectedClient, selectedClient]);

    useEffect(() => {
        let cancelled = false;

        const loadCollectionsWarning = async () => {
            if (!isItemModalOpen || !selectedClient?.rut) {
                setCollectionsDebtWarning(null);
                setCollectionsDebtWarningLoading(false);
                return;
            }

            setCollectionsDebtWarningLoading(true);
            try {
                const snapshot = await fetchCollectionsDebtSnapshotByRut(selectedClient.rut);
                if (!cancelled) {
                    setCollectionsDebtWarning(snapshot);
                }
            } catch (warningError) {
                console.warn('No se pudo cargar alerta de cobranzas para cotización:', warningError);
                if (!cancelled) {
                    setCollectionsDebtWarning(null);
                }
            } finally {
                if (!cancelled) {
                    setCollectionsDebtWarningLoading(false);
                }
            }
        };

        void loadCollectionsWarning();

        return () => {
            cancelled = true;
        };
    }, [isItemModalOpen, selectedClient?.id, selectedClient?.rut]);

    const handleClientSelect = (client: any, options?: { sourceVisitId?: string | null }) => {
        setSelectedClient(client);
        setSelectedSourceVisitId(options?.sourceVisitId || null);
        setIsClientModalOpen(false);
        setIsItemModalOpen(true);
        // Reset form
        setFormItems([{ productId: null, code: '', detail: '', qty: 1, price: 0, discountPct: 0, netPrice: 0 }]);
        setFormComments('');
        setPaymentTerms(getPaymentTermsFromCreditDays(getClientCreditDays(client)));
        setManualLocation(null);
        setEditingQuotation(null); // Ensure we are NOT in edit mode
        setSelectedSellerId((prev) => canAssignQuotationSeller ? prev : (profile?.id ? `profile:${profile.id}` : null));
    };

    const handleEditQuotation = async (q: any) => {
        if (!canEditQuotationRecord(q)) {
            notify.warning('Solo el vendedor dueño, jefatura, admin o facturación pueden editar esta cotización.');
            return;
        }
        if (q?.has_order || q?.linked_order_id || q?.status === 'approved') {
            const orderRef = q?.linked_order_folio ? `#${q.linked_order_folio}` : 'existente';
            notify.warning(`Esta cotización ya fue convertida a pedido ${orderRef} y ya no se puede editar.`);
            return;
        }
        // Una autorizacion de descuento cubre solo los items que se enviaron a revisar.
        const discountApproval = q?.discount_approval;
        if (discountApproval && isDiscountApprovalCurrent(discountApproval, q)) {
            if (discountApproval.status === 'pending') {
                notify.warning('Esta cotización tiene una autorización de descuento pendiente. Espera la resolución antes de editarla, para que quien aprueba revise los mismos ítems que se van a vender.');
                return;
            }
            if (discountApproval.status === 'approved'
                && !await confirmAction('Esta cotización ya tiene el descuento autorizado. Si cambias los ítems, la autorización dejará de valer y tendrás que solicitarla de nuevo para generar el pedido. ¿Continuar?')) {
                return;
            }
        }
        setEditingQuotation(q);
        setSelectedClient(q.client);
        setSelectedSourceVisitId(q.source_visit_id || null);
        const loadedItems = (q.items || []).map((item: any) => {
            const basePrice = toWholeMoney(item.price);
            const discountPct = Number(item.discount || 0);
            const netPrice = basePrice > 0 ? Math.round(basePrice * (1 - (discountPct / 100))) : toWholeMoney(item.net_price || 0);
            return {
                productId: item.product_id || null,
                code: item.code || '',
                detail: item.detail || '',
                qty: Number(item.qty || 1),
                price: basePrice,
                discountPct,
                netPrice: toWholeMoney(item.net_price ?? netPrice ?? basePrice)
            };
        });
        setFormItems(loadedItems.length > 0 ? loadedItems : [{ productId: null, code: '', detail: '', qty: 1, price: 0, discountPct: 0, netPrice: 0 }]);
        setFormComments(q.comments || '');
        setPaymentTerms(getPaymentTermsFromCreditDays(getClientCreditDays(q.client)));
        setCreateError(null);
        setSelectedSellerId(q.seller_catalog_id ? `directory:${q.seller_catalog_id}` : (q.seller_id ? `profile:${q.seller_id}` : null));
        setIsItemModalOpen(true);
    };

    const applyProductSuggestion = (index: number, product: any) => {
        const newItems = [...formItems];
        newItems[index] = {
            ...newItems[index],
            productId: product.id || null,
            code: product.sku || '',
            detail: product.name,
            price: toWholeMoney(product.price || 0),
            discountPct: 0,
            netPrice: toWholeMoney(product.price || 0)
        };
        setFormItems(newItems);
        setSuggestions([]);
        setSuggestionContext(null);
        setActiveSuggestion(null);
    };

    const applyItemPricing = (index: number, updater: (item: any) => any) => {
        setFormItems((prev: any[]) => {
            const clone = [...prev];
            const current = clone[index];
            const updated = updater({ ...current });
            const listPrice = toWholeMoney(updated.price);
            const discountPct = Math.max(0, Number(updated.discountPct || 0));
            const netPrice = listPrice > 0
                ? toWholeMoney(updated.netPrice ?? Math.round(listPrice * (1 - (discountPct / 100))))
                : toWholeMoney(updated.netPrice || 0);
            const recomputedDiscount = listPrice > 0 ? Math.max(0, ((listPrice - netPrice) / listPrice) * 100) : 0;

            clone[index] = {
                ...updated,
                price: listPrice,
                discountPct: Number(recomputedDiscount.toFixed(2)),
                netPrice
            };
            return clone;
        });
    };

    const resolveInventoryProduct = useCallback((item: any) => {
        if (item?.productId) {
            const byId = products.find((p: any) => p.id === item.productId);
            if (byId) return byId;
        }

        const code = String(item?.code || '').trim().toLowerCase();
        if (code) {
            const bySku = products.find((p: any) => (p.sku || '').toLowerCase() === code);
            if (bySku) return bySku;
        }

        const detail = String(item?.detail || '').trim().toLowerCase();
        if (detail) {
            const byName = products.find((p: any) => (p.name || '').toLowerCase() === detail);
            if (byName) return byName;
        }

        return null;
    }, [products]);

    const getEffectiveDiscountPct = useCallback((item: any) => {
        const inventoryProduct = resolveInventoryProduct(item);
        const catalogPrice = toWholeMoney(inventoryProduct?.price || 0);
        const fallbackPrice = toWholeMoney(item?.price || 0);
        const referencePrice = catalogPrice > 0 ? catalogPrice : fallbackPrice;
        const netPrice = toWholeMoney(item?.netPrice ?? item?.price ?? 0);

        if (referencePrice <= 0) return Math.max(0, Number(item?.discountPct || 0));

        const discount = ((referencePrice - netPrice) / referencePrice) * 100;
        return Math.max(0, Number(discount.toFixed(2)));
    }, [resolveInventoryProduct]);

    const isDispatchServiceProduct = useCallback((product: any | null) => {
        if (!product) return false;
        const skuKey = normalizeProductKey(String(product.sku || ''));
        const nameKey = normalizeProductKey(String(product.name || ''));
        return skuKey === DISPATCH_SERVICE_SKU_KEY || nameKey === DISPATCH_SERVICE_NAME_KEY;
    }, []);

    const getQuotationCreditDays = useCallback((quotation: any) => getClientCreditDays(quotation?.client), []);

    const validatePaymentProofFile = useCallback((file: File | null) => {
        if (!file) return 'Debes adjuntar el comprobante de pago.';
        if (file.size > PAYMENT_PROOF_MAX_BYTES) {
            return 'El comprobante supera el máximo de 20MB.';
        }
        const extension = file.name.split('.').pop()?.toLowerCase() || '';
        const mimeType = (file.type || '').toLowerCase();
        const validMime = mimeType === 'application/pdf'
            || mimeType === 'image/jpeg'
            || mimeType === 'image/png'
            || mimeType === 'image/webp'
            || mimeType === 'image/heic'
            || mimeType === 'image/heif'
            || mimeType === 'application/heic'
            || mimeType === 'application/heif';
        if (!allowedPaymentProofExtensions.has(extension) && !validMime) {
            return 'Formato inválido. Usa PDF, JPG, JPEG, PNG, WEBP o HEIC.';
        }
        return null;
    }, []);

    const uploadPaymentProof = useCallback(async (quotation: any, file: File) => {
        if (!profile?.id) throw new Error('No se pudo identificar al vendedor para subir el comprobante.');
        const fileExt = file.name.split('.').pop()?.toLowerCase() || 'bin';
        const safeBaseName = file.name
            .replace(/\.[^.]+$/, '')
            .replace(/[^a-zA-Z0-9_-]/g, '_')
            .slice(0, 80) || 'comprobante';
        const filePath = `${profile.id}/${quotation.id}/${Date.now()}_${safeBaseName}.${fileExt}`;

        await uploadFileToStorage({
            bucket: PAYMENT_PROOFS_BUCKET,
            path: filePath,
            file,
            cacheControl: '3600',
            upsert: false,
        });

        return {
            path: filePath,
            name: file.name,
            mimeType: file.type || 'application/octet-stream'
        };
    }, [profile?.id]);

    const buildOrderEmailPayload = useCallback((quotation: any, orderFolio: number | string) => {
        const creditDays = getQuotationCreditDays(quotation);
        const client = quotation?.client || {};
        return {
            folio: orderFolio,
            quotationFolio: quotation?.folio || null,
            date: new Date().toLocaleDateString('es-CL'),
            clientName: client?.name || quotation?.client_name || 'Cliente',
            clientRut: client?.rut || '',
            clientAddress: client?.address || client?.comuna || '',
            clientOffice: client?.office || '',
            clientPhone: client?.phone || '',
            clientEmail: client?.email || '',
            clientGiro: client?.giro || '',
            clientCity: client?.zone || 'Santiago',
            clientComuna: client?.comuna || '',
            clientContact: quotation?.client_contact || client?.purchase_contact || '',
            paymentTerms: formatPaymentTermsFromCreditDays(creditDays),
            sellerName: quotation?.seller_name || 'Vendedor',
            sellerEmail: quotation?.seller_email || '',
            items: (quotation?.items || []).map((item: any) => ({
                code: item.code || '',
                detail: item.detail || '',
                qty: Number(item.qty || 0),
                unit: item.unit || 'UN',
                unitPrice: toWholeMoney(item.net_price ?? item.netPrice ?? item.price ?? 0),
                total: toWholeMoney(item.total ?? (Number(item.qty || 0) * Number(item.net_price ?? item.netPrice ?? item.price ?? 0) || 0))
            })),
            totalAmount: toWholeMoney(quotation?.total_amount || 0),
            comments: quotation?.comments || (quotation?.folio ? `Pedido generado desde cotización #${quotation.folio}.` : 'Pedido generado desde CRM.')
        };
    }, [getQuotationCreditDays]);

    const syncOrderNotesFromQuotation = useCallback(async (orderId: string | null | undefined, quotation: any) => {
        const normalizedComments = String(quotation?.comments || '').trim();
        if (!orderId || !normalizedComments) return;

        const { error } = await supabase
            .from('orders')
            .update({ notes: normalizedComments })
            .eq('id', orderId);

        if (error) throw error;
    }, []);

    const openConversionHistory = useCallback(async (quotation: any) => {
        if (!canViewOrderConversionTrace) return;
        setConversionHistoryQuotation(quotation);
        setConversionHistoryLogs([]);
        setConversionHistoryError(null);
        setConversionHistoryLoading(true);

        try {
            const { data, error } = await supabase
                .from('quotation_order_conversion_logs')
                .select('*')
                .eq('quotation_id', quotation.id)
                .order('created_at', { ascending: false })
                .limit(300);

            if (error) throw error;
            setConversionHistoryLogs((data || []) as QuotationOrderConversionLog[]);
        } catch (historyError: any) {
            setConversionHistoryError(historyError?.message || 'No se pudo cargar la trazabilidad de esta cotización.');
        } finally {
            setConversionHistoryLoading(false);
        }
    }, [canViewOrderConversionTrace]);

    const loadPaymentProofModalDraft = useCallback((): PaymentProofModalDraft | null => {
        if (typeof window === 'undefined') return null;

        try {
            const raw = window.localStorage.getItem(PAYMENT_PROOF_MODAL_DRAFT_KEY);
            if (!raw) return null;

            const parsed = JSON.parse(raw) as Partial<PaymentProofModalDraft>;
            if (!parsed.quotationId || !parsed.actorId) {
                window.localStorage.removeItem(PAYMENT_PROOF_MODAL_DRAFT_KEY);
                return null;
            }

            return {
                quotationId: String(parsed.quotationId),
                actorId: String(parsed.actorId),
                updatedAt: String(parsed.updatedAt || '')
            };
        } catch (error) {
            console.error('Error restoring payment proof modal draft:', error);
            window.localStorage.removeItem(PAYMENT_PROOF_MODAL_DRAFT_KEY);
            return null;
        }
    }, []);

    const savePaymentProofModalDraft = useCallback((quotationId: string) => {
        if (typeof window === 'undefined' || !quotationId || !profile?.id) return;

        try {
            window.localStorage.setItem(PAYMENT_PROOF_MODAL_DRAFT_KEY, JSON.stringify({
                quotationId,
                actorId: profile.id,
                updatedAt: new Date().toISOString()
            } satisfies PaymentProofModalDraft));
        } catch (error) {
            console.error('Error saving payment proof modal draft:', error);
        }
    }, [profile?.id]);

    const clearPaymentProofModalDraft = useCallback(() => {
        if (typeof window === 'undefined') return;

        try {
            window.localStorage.removeItem(PAYMENT_PROOF_MODAL_DRAFT_KEY);
        } catch (error) {
            console.error('Error clearing payment proof modal draft:', error);
        }
    }, []);

    const handlePaymentProofFileChange = useCallback(async (event: React.ChangeEvent<HTMLInputElement>) => {
        const selectedFile = event.target.files?.[0] || null;
        event.target.value = '';

        if (!selectedFile) {
            setPaymentProofFile(null);
            setPaymentProofError(null);
            return;
        }

        setPaymentProofPreparing(true);
        setPaymentProofError(null);

        try {
            const preparedFile = await prepareBrowserImageUpload(selectedFile, {
                fallbackToOriginalOnFailure: isAndroidDevice,
            });
            const validationError = validatePaymentProofFile(preparedFile.file);
            if (validationError) {
                setPaymentProofFile(null);
                setPaymentProofError(validationError);
                return;
            }

            setPaymentProofFile(preparedFile.file);
            setPaymentProofError(preparedFile.message);
        } catch (error: any) {
            setPaymentProofFile(null);
            setPaymentProofError(error?.message || 'No se pudo procesar el comprobante seleccionado.');
        } finally {
            setPaymentProofPreparing(false);
        }
    }, [validatePaymentProofFile]);

    const closePaymentProofModal = useCallback(() => {
        setQuotationPendingOrder(null);
        setPaymentProofFile(null);
        setPaymentProofError(null);
        setPaymentProofPreparing(false);
        setOrderConversionStage(null);
        clearPaymentProofModalDraft();
    }, [clearPaymentProofModalDraft]);

    const handleDeleteQuotation = async (id: string) => {
        if (!await confirmAction('¿Está seguro de que desea eliminar esta cotización?')) return;

        setIsDeleting(id);
        try {
            const { error } = await supabase
                .from('quotations')
                .delete()
                .eq('id', id);

            if (error) throw error;
            fetchQuotations();
        } catch (err: any) {
            console.error('Delete error:', err);
            notify.error('Error al eliminar: ' + err.message);
        } finally {
            setIsDeleting(null);
        }
    };



    // Handle Auto-Open from Clients Page
    useEffect(() => {
        if (location.state?.client) {
            handleClientSelect(location.state.client, {
                sourceVisitId: location.state?.sourceVisitId || null
            });
            // Clear state so it doesn't reopen on refresh/navigation
            navigate(location.pathname, { replace: true, state: {} });
        }
    }, [location]);

    useEffect(() => {
        if (!profile?.id || quotationPendingOrder || quotations.length === 0) return;

        const draft = loadPaymentProofModalDraft();
        if (!draft || draft.actorId !== profile.id) return;

        const quotationToRestore = quotations.find((quote) => quote.id === draft.quotationId);
        if (!quotationToRestore) {
            clearPaymentProofModalDraft();
            return;
        }

        if (!canCloseQuotationSale(canConvertAnyQuotation, profile.id, quotationToRestore.seller_id)) {
            clearPaymentProofModalDraft();
            return;
        }

        setQuotationPendingOrder(quotationToRestore);
        setPaymentProofFile(null);
        setPaymentProofPreparing(false);
        setOrderConversionStage(null);
        setPaymentProofError(PAYMENT_PROOF_RESTORE_MESSAGE);
    }, [
        canConvertAnyQuotation,
        clearPaymentProofModalDraft,
        loadPaymentProofModalDraft,
        profile?.id,
        quotationPendingOrder,
        quotations
    ]);

    useEffect(() => {
        if (quotationPendingOrder?.id) {
            savePaymentProofModalDraft(quotationPendingOrder.id);
        }
    }, [quotationPendingOrder?.id, savePaymentProofModalDraft]);

    const openPaymentProofPicker = useCallback((picker: 'image' | 'camera' | 'pdf') => {
        if (paymentProofError === PAYMENT_PROOF_RESTORE_MESSAGE) {
            setPaymentProofError(null);
        }

        if (picker === 'camera') {
            paymentProofCameraInputRef.current?.click();
            return;
        }

        if (picker === 'pdf') {
            paymentProofPdfInputRef.current?.click();
            return;
        }

        paymentProofImageInputRef.current?.click();
    }, [paymentProofError]);

    useEffect(() => {
        if (isInteractionModalOpen) {
            if (hasOnSiteVisit) {
                setSelectedInteractionType('Presencial');
            } else if (isVirtualVisit(activeVisit)) {
                setSelectedInteractionType(getQuotationInteractionTypeForChannel(activeVisit?.channel));
            } else {
                setSelectedInteractionType('WhatsApp');
            }
        }
    }, [isInteractionModalOpen, activeVisit, hasOnSiteVisit]);

    const linkOrderToSourceVisit = useCallback(async (orderId: string | null | undefined, sourceVisitId: string | null | undefined) => {
        if (!orderId || !sourceVisitId) return;

        const { error } = await supabase
            .from('orders')
            .update({ visit_id: sourceVisitId })
            .eq('id', orderId);

        if (error) {
            console.warn('No se pudo vincular el pedido a la visita en frío de origen:', error.message);
        }
    }, []);

    const getQuotationValidationError = useCallback(() => {
        if (!profile) {
            return 'No se pudo identificar tu usuario actual. Cierra sesión y vuelve a ingresar.';
        }

        if (!selectedClient) {
            return 'Debes seleccionar un cliente antes de generar la cotización.';
        }

        const normalizedItems = formItems
            .map(item => ({
                ...item,
                detail: String(item.detail || '').trim(),
                qty: Number(item.qty) || 0,
                price: toWholeMoney(item.price),
                discountPct: Number(item.discountPct) || 0,
                netPrice: toWholeMoney(item.netPrice)
            }))
            .filter(item => item.detail.length > 0 || item.qty > 0 || item.price > 0);

        if (normalizedItems.length === 0) {
            return 'Debes agregar al menos un ítem válido.';
        }

        const invalidItem = normalizedItems.find(item => !item.detail || item.qty <= 0 || item.price < 0);
        if (invalidItem) {
            return 'Cada ítem debe tener descripción, cantidad mayor a 0 y precio válido.';
        }

        if (normalizedItems.some((item) => !resolveInventoryProduct(item))) {
            return 'Solo se permiten productos del inventario. Selecciona cada ítem desde las sugerencias.';
        }

        if (paymentTerms.type === 'Crédito' && paymentTerms.days <= 0) {
            return 'Para pago a crédito debes indicar días mayores a 0.';
        }

        return null;
    }, [formItems, paymentTerms.days, paymentTerms.type, profile, resolveInventoryProduct, selectedClient]);

    const handleOpenInteractionModal = useCallback(() => {
        const validationError = getQuotationValidationError();
        if (validationError) {
            setCreateError(validationError);
            return;
        }

        setCreateError(null);
        setIsInteractionModalOpen(true);
    }, [getQuotationValidationError]);

    const handleCreateQuotation = async () => {
        const validationError = getQuotationValidationError();
        if (validationError) {
            setCreateError(validationError);
            return;
        }

        if (!profile || !selectedClient) return;
        const actingSellerOption = buildProfileSellerOption({
            id: profile.id,
            full_name: profile.full_name || null,
            email: profile.email || null,
            role: effectiveRole,
            status: profile.status || null
        });
        const sellerOptionForQuotation = canAssignQuotationSeller
            ? selectedSellerOption
            : actingSellerOption;

        if (!sellerOptionForQuotation) {
            setCreateError('Debes seleccionar un vendedor para la cotización.');
            return;
        }

        const sellerProfileIdForQuotation = sellerOptionForQuotation.source === 'profile'
            ? sellerOptionForQuotation.id
            : sellerOptionForQuotation.linked_profile_id || null;
        const sellerCatalogIdForQuotation = sellerOptionForQuotation.source === 'directory'
            ? sellerOptionForQuotation.id
            : null;
        const sellerNameSnapshot = getSellerDisplayName(sellerOptionForQuotation);
        const sellerEmailSnapshot = String(sellerOptionForQuotation.email || '').trim() || null;
        const normalizedItems = formItems
            .map(item => ({
                ...item,
                detail: String(item.detail || '').trim(),
                qty: Number(item.qty) || 0,
                price: toWholeMoney(item.price),
                discountPct: Number(item.discountPct) || 0,
                netPrice: toWholeMoney(item.netPrice)
            }))
            .filter(item => item.detail.length > 0 || item.qty > 0 || item.price > 0);

        setSubmitting(true);
        setCreateError(null);

        try {
            const shouldPromoteProspectToEvaluating = isProspectStatus(selectedClient.status);
            let latitude: number | null = null;
            let longitude: number | null = null;
            const shouldCaptureSellerLocation = !(canAssignQuotationSeller && sellerProfileIdForQuotation !== profile.id);

            if (manualLocation && shouldCaptureSellerLocation) {
                latitude = manualLocation.lat;
                longitude = manualLocation.lng;
                console.log("Using Manual Location:", manualLocation);
            } else if (shouldCaptureSellerLocation) {
                try {
                    const position = await checkGPSConnection({ showAlert: false, timeoutMs: 12000, retries: 1, minAccuracyMeters: 600 });
                    latitude = position.coords.latitude;
                    longitude = position.coords.longitude;
                } catch (gpsError) {
                    console.warn("GPS unavailable while creating quotation. Saving quotation and deferring location.", gpsError);
                }
            }

            // ... calculations ...
            const calculatedItems = normalizedItems.map(item => {
                const inventoryProduct = resolveInventoryProduct(item);
                const qty = parseInt(item.qty) || 1;
                const price = toWholeMoney(item.price);
                const netPrice = price > 0 ? toWholeMoney(item.netPrice || price) : toWholeMoney(item.netPrice || 0);
                const discount = price > 0 ? getEffectiveDiscountPct(item) : 0;
                return {
                    ...item,
                    product_id: inventoryProduct?.id || item.productId || null,
                    qty,
                    price,
                    net_price: netPrice,
                    unit: 'UN',
                    discount,
                    total: toWholeMoney(qty * netPrice)
                };
            });
            const netAmount = calculatedItems.reduce((sum, item) => sum + toWholeMoney(item.total), 0);
            const tax = Math.round(netAmount * 0.19);
            const grandTotal = netAmount + tax;
            const shouldStartAsSent =
                selectedInteractionType === 'WhatsApp' || selectedInteractionType === 'Teléfono';
            const initialQuotationStatus = shouldStartAsSent ? 'sent' : 'draft';
            const initialSentAt = shouldStartAsSent ? new Date().toISOString() : null;

            // 3. Direct Insert (Bypassing RPC to ensure items are saved)
            if (editingQuotation) {
                const { error: updateError } = await supabase
                        .from('quotations')
                        .update({
                        seller_id: sellerProfileIdForQuotation,
                        seller_catalog_id: sellerCatalogIdForQuotation,
                        seller_name_snapshot: sellerNameSnapshot,
                        seller_email_snapshot: sellerEmailSnapshot,
                        source_visit_id: selectedSourceVisitId,
                        items: calculatedItems,
                        total_amount: grandTotal,
                        payment_terms: paymentTerms,
                        comments: formComments,
                    })
                    .eq('id', editingQuotation.id);

                if (updateError) throw updateError;
                if (shouldPromoteProspectToEvaluating) {
                    const { error: clientStatusError } = await supabase
                        .from('clients')
                        .update({ status: 'prospect_evaluating' })
                        .eq('id', selectedClient.id)
                        .in('status', ['prospect', 'prospect_new', 'prospect_contacted', 'prospect_evaluating']);

                    if (clientStatusError) throw clientStatusError;
                }
                notify.success('Cotización actualizada correctamente');
            } else {
                const { data: insertData, error: insertError } = await supabase
                    .from('quotations')
                    .insert({
                        id: crypto.randomUUID(),
                        client_id: selectedClient.id,
                        seller_id: sellerProfileIdForQuotation,
                        seller_catalog_id: sellerCatalogIdForQuotation,
                        seller_name_snapshot: sellerNameSnapshot,
                        seller_email_snapshot: sellerEmailSnapshot,
                        source_visit_id: selectedSourceVisitId,
                        items: calculatedItems,
                        total_amount: grandTotal,
                        payment_terms: paymentTerms,
                        status: initialQuotationStatus,
                        sent_at: initialSentAt,
                        comments: formComments,
                        interaction_type: selectedInteractionType,
                        created_at: new Date().toISOString()
                    })
                    .select()
                    .single();

                if (insertError) throw insertError;
                if (shouldPromoteProspectToEvaluating) {
                    const { error: clientStatusError } = await supabase
                        .from('clients')
                        .update({ status: 'prospect_evaluating' })
                        .eq('id', selectedClient.id)
                        .in('status', ['prospect', 'prospect_new', 'prospect_contacted', 'prospect_evaluating']);

                    if (clientStatusError) throw clientStatusError;
                }
                if (shouldStartAsSent && insertData?.id) {
                    await markQuotationAsSent(insertData.id);
                }
                let locationNotice = '';
                if (latitude !== null && longitude !== null && insertData) {
                    const locationResult = await queueQuotationLocation({
                        seller_id: sellerProfileIdForQuotation || profile.id,
                        quotation_id: insertData.id,
                        lat: latitude,
                        lng: longitude
                    });

                    if (locationResult.queued) {
                        locationNotice = ' Ubicación guardada en cola y se sincronizará cuando vuelva la conexión.';
                    }
                } else {
                    locationNotice = ' Cotización creada sin coordenadas GPS (puedes usar ubicación manual en próximas capturas).';
                }

                const folioLabel = insertData?.folio ? `#${insertData.folio}` : `ID ${insertData.id.slice(0, 8)}`;
                notify.success(`Cotización ${folioLabel} creada con éxito.${locationNotice}`);
            }

            // Reset and refresh
            setIsItemModalOpen(false);
            setFormItems([{ productId: null, code: '', detail: '', qty: 1, price: 0, discountPct: 0, netPrice: 0 }]);
            setFormComments('');
            setPaymentTerms({ type: 'Contado', days: 0 });
            setSelectedClient(null);
            setSelectedSourceVisitId(null);
            setCreateError(null);
            setEditingQuotation(null);
            setSelectedSellerId((prev) => canAssignQuotationSeller ? prev : profile.id);
            if (profile?.id) clearPersistedModalDraft(buildQuotationDraftKey(profile.id));
            fetchQuotations();

        } catch (error: any) {
            console.error('Error creating quotation:', error);
            const errorMsg = `Error: ${error.message} (${error.code || ''})`;
            setCreateError(errorMsg);
            notify.error(errorMsg);
        } finally {
            setSubmitting(false);
            setIsInteractionModalOpen(false);
        }
    };

    useEffect(() => {
        if (isClientModalOpen) setClientSelectorSearch('');
    }, [isClientModalOpen]);
    const executeConvertToOrder = useCallback(async (quotation: any, proofFile: File | null) => {
        if (!profile?.id) {
            notify.error('No se pudo identificar el usuario actual. Cierra y vuelve a iniciar sesión.');
            return;
        }
        if (!canCloseQuotationSale(canConvertAnyQuotation, profile.id, quotation?.seller_id)) {
            notify.warning('Solo el vendedor dueño, un admin o facturación pueden convertir esta cotización a pedido.');
            return;
        }

        const creditDays = getQuotationCreditDays(quotation);
        const requiresProof = creditDays === 0;
        const attemptId = crypto.randomUUID();
        let normalizedProofFile = proofFile;

        if (requiresProof && !proofFile) {
            const validationError = 'Debes adjuntar el comprobante de pago.';
            setPaymentProofError(validationError);
            await logQuotationOrderConversionSafe({
                attemptId,
                quotationId: quotation.id,
                actorId: profile.id,
                stage: 'payment_proof_upload',
                status: 'failed',
                message: validationError,
                metadata: {
                    requiresProof,
                    quotationFolio: quotation?.folio || null,
                },
            });
            return;
        }

        if (requiresProof && proofFile) {
            try {
                setPaymentProofPreparing(true);
                setOrderConversionStage(isHeicLikeFile(proofFile) ? 'Validando comprobante HEIC...' : 'Validando comprobante de pago...');
                const validationError = validatePaymentProofFile(normalizedProofFile);
                if (validationError) {
                    setPaymentProofFile(null);
                    setPaymentProofError(validationError);
                    await logQuotationOrderConversionSafe({
                        attemptId,
                        quotationId: quotation.id,
                        actorId: profile.id,
                        stage: 'payment_proof_upload',
                        status: 'failed',
                        message: validationError,
                        metadata: {
                            requiresProof,
                            quotationFolio: quotation?.folio || null,
                            fileName: normalizedProofFile?.name || proofFile.name,
                        },
                    });
                    return;
                }
                setPaymentProofFile(normalizedProofFile);
                setPaymentProofError((currentMessage) => currentMessage);
            } catch (proofPreparationError: any) {
                const message = proofPreparationError?.message || 'No se pudo procesar el comprobante seleccionado.';
                setPaymentProofFile(null);
                setPaymentProofError(message);
                await logQuotationOrderConversionSafe({
                    attemptId,
                    quotationId: quotation.id,
                    actorId: profile.id,
                    stage: 'payment_proof_upload',
                    status: 'failed',
                    message,
                    metadata: {
                        requiresProof,
                        quotationFolio: quotation?.folio || null,
                        fileName: proofFile.name,
                        fileType: proofFile.type || null,
                    },
                });
                return;
            } finally {
                setPaymentProofPreparing(false);
            }
        }

        let approvalGate: Awaited<ReturnType<typeof ensureDiscountApprovalBeforeOrderConversion>>;
        try {
            approvalGate = await ensureDiscountApprovalBeforeOrderConversion({
                quotation,
                requesterId: profile.id,
                sellerName: quotation?.seller_name,
                sellerEmail: quotation?.seller_email,
                latestApproval: quotation?.discount_approval ?? undefined,
                requestReasonProvider: requestDiscountApprovalReason,
                // El comprobante viaja con la solicitud para que el pedido se genere solo al aprobarla.
                paymentProofProvider: requiresProof && normalizedProofFile
                    ? async () => {
                        setSubmitting(true);
                        setOrderConversionStage('Subiendo comprobante de pago...');
                        try {
                            return await uploadPaymentProof(quotation, normalizedProofFile as File);
                        } finally {
                            setSubmitting(false);
                            setOrderConversionStage(null);
                        }
                    }
                    : undefined,
                onApprovalCreated: (approvalId) => {
                    void notifyApprovalPush(approvalId);
                },
            });
        } catch (approvalRequestError: any) {
            const message = approvalRequestError?.message || 'No se pudo enviar la solicitud de autorización de descuento.';
            setPaymentProofError(message);
            notify.error(message);
            return;
        }

        if (!approvalGate.allowed) {
            if (approvalGate.approval) {
                setQuotations((prev) => prev.map((item) => (
                    item.id === quotation.id
                        ? { ...item, discount_approval: approvalGate.approval }
                        : item
                )));
            }
            if (approvalGate.message) {
                notify.error(approvalGate.message);
            }
            if (approvalGate.action === 'requested') {
                closePaymentProofModal();
                await fetchQuotations();
            }
            return;
        }

        setSubmitting(true);
        setPaymentProofError(null);
        setOrderConversionStage(requiresProof ? 'Subiendo comprobante de pago...' : 'Generando pedido...');
        let uploadedProof: { path: string; name: string; mimeType: string } | null = null;
        let createdOrderId: string | null = null;

        try {
            await logQuotationOrderConversionSafe({
                attemptId,
                quotationId: quotation.id,
                actorId: profile.id,
                stage: 'started',
                status: 'info',
                message: 'Inicio de conversión de cotización a pedido.',
                metadata: {
                    quotationFolio: quotation?.folio || null,
                    requiresProof,
                    creditDays,
                },
            });

            if (requiresProof && normalizedProofFile) {
                try {
                    uploadedProof = await withTimeout(
                        uploadPaymentProof(quotation, normalizedProofFile),
                        ORDER_CONVERSION_TIMEOUT_MS,
                        'La subida del comprobante tardó demasiado. Revisa tu conexión e inténtalo nuevamente.'
                    );
                    await logQuotationOrderConversionSafe({
                        attemptId,
                        quotationId: quotation.id,
                        actorId: profile.id,
                        stage: 'payment_proof_upload',
                        status: 'success',
                        message: 'Comprobante subido correctamente.',
                        metadata: {
                            path: uploadedProof.path,
                            mimeType: uploadedProof.mimeType,
                            name: uploadedProof.name,
                        },
                    });
                } catch (proofError: any) {
                    await logQuotationOrderConversionSafe({
                        attemptId,
                        quotationId: quotation.id,
                        actorId: profile.id,
                        stage: 'payment_proof_upload',
                        status: 'failed',
                        message: proofError?.message || 'Error subiendo comprobante.',
                        metadata: {
                            requiresProof: true,
                            fileName: normalizedProofFile.name,
                            fileSize: normalizedProofFile.size,
                            fileType: normalizedProofFile.type || null,
                        },
                    });
                    throw proofError;
                }
            }

            setOrderConversionStage('Generando pedido...');
            let data: any = null;
            try {
                const rpcResponse = await withTimeout(
                    (async () => await supabase.rpc('convert_quotation_to_order', {
                        p_quotation_id: quotation.id,
                        p_user_id: profile.id,
                        p_payment_proof_path: uploadedProof?.path ?? null,
                        p_payment_proof_name: uploadedProof?.name ?? null,
                        p_payment_proof_mime_type: uploadedProof?.mimeType ?? null
                    }))(),
                    ORDER_CONVERSION_TIMEOUT_MS,
                    'La generación del pedido tardó demasiado. Vuelve a revisar en Pedidos antes de reintentar para evitar duplicados.'
                );

                if (rpcResponse.error) throw rpcResponse.error;
                data = rpcResponse.data;
            } catch (orderError: any) {
                await logQuotationOrderConversionSafe({
                    attemptId,
                    quotationId: quotation.id,
                    actorId: profile.id,
                    stage: 'order_creation',
                    status: 'failed',
                    message: orderError?.message || 'Error creando pedido.',
                    metadata: {
                        uploadedProofPath: uploadedProof?.path || null,
                    },
                });
                throw orderError;
            }

            const response = (data || {}) as any;
            const sourceVisitId = quotation?.source_visit_id || null;
            await logQuotationOrderConversionSafe({
                attemptId,
                quotationId: quotation.id,
                actorId: profile.id,
                orderId: response?.order_id || null,
                stage: 'order_creation',
                status: 'success',
                message: response?.already_exists ? 'La cotización ya tenía pedido asociado.' : 'Pedido creado correctamente.',
                metadata: {
                    orderFolio: response?.order_folio || null,
                    alreadyExists: Boolean(response?.already_exists),
                },
            });
            if (response?.already_exists) {
                await linkOrderToSourceVisit(response?.order_id || null, sourceVisitId);
                await syncQuotationAsApproved(quotation.id, {
                    id: response?.order_id || null,
                    folio: response?.order_folio || null,
                    status: 'pending',
                });
                await logQuotationOrderConversionSafe({
                    attemptId,
                    quotationId: quotation.id,
                    actorId: profile.id,
                    orderId: response?.order_id || null,
                    stage: 'completed',
                    status: 'success',
                    message: 'Conversión finalizada reutilizando pedido existente.',
                    metadata: {
                        alreadyExists: true,
                    },
                });
                closePaymentProofModal();
                notify.info('Esta cotización ya tenía un pedido asociado. Revisa el módulo de Pedidos para su estado de correo.');
                void fetchQuotations();
                return;
            }

            createdOrderId = response?.order_id || null;
            await linkOrderToSourceVisit(createdOrderId, sourceVisitId);
            await syncQuotationAsApproved(quotation.id, {
                id: createdOrderId,
                folio: response?.order_folio || null,
                status: 'pending',
            });
            await syncOrderNotesFromQuotation(createdOrderId, quotation);
            const orderFolio = response?.order_folio || response?.order_id?.slice?.(0, 8) || 'N/A';

            try {
                setOrderConversionStage('Enviando correo a facturación...');
                await withTimeout(sendOrderNotificationEmail({
                    orderId: createdOrderId || response?.order_id,
                    requestSource: 'quotation_conversion',
                    order: buildOrderEmailPayload(quotation, orderFolio),
                }), ORDER_CONVERSION_TIMEOUT_MS, 'El correo a facturación tardó demasiado. El pedido se generó igual y puedes reenviarlo desde Pedidos.');
                await logQuotationOrderConversionSafe({
                    attemptId,
                    quotationId: quotation.id,
                    actorId: profile.id,
                    orderId: createdOrderId || response?.order_id || null,
                    stage: 'notification',
                    status: 'success',
                    message: 'Correo a facturación enviado correctamente.',
                    metadata: {
                        orderFolio,
                    },
                });
                notify.success('Pedido generado y correo enviado a facturación correctamente.');
            } catch (emailError: any) {
                console.warn('Order notification failed:', emailError);
                await logQuotationOrderConversionSafe({
                    attemptId,
                    quotationId: quotation.id,
                    actorId: profile.id,
                    orderId: createdOrderId || response?.order_id || null,
                    stage: 'notification',
                    status: 'failed',
                    message: emailError?.message || 'Error enviando correo a facturación.',
                    metadata: {
                        orderFolio,
                    },
                });
                notify.error(`Pedido generado, pero el correo a facturación falló. ${emailError?.message || 'Puedes reenviarlo desde el módulo de Pedidos.'}`);
            }

            await logQuotationOrderConversionSafe({
                attemptId,
                quotationId: quotation.id,
                actorId: profile.id,
                orderId: createdOrderId || response?.order_id || null,
                stage: 'completed',
                status: 'success',
                message: 'Conversión de cotización a pedido finalizada.',
                metadata: {
                    orderFolio,
                },
            });
            closePaymentProofModal();
            void fetchQuotations();
        } catch (error: any) {
            if (uploadedProof?.path && !createdOrderId) {
                void supabase.storage
                    .from(PAYMENT_PROOFS_BUCKET)
                    .remove([uploadedProof.path])
                    .then(({ error: cleanupError }) => {
                        if (cleanupError) {
                            console.warn('No se pudo limpiar comprobante temporal tras fallo de conversión:', cleanupError.message);
                            void logQuotationOrderConversionSafe({
                                attemptId,
                                quotationId: quotation.id,
                                actorId: profile.id,
                                stage: 'cleanup',
                                status: 'failed',
                                message: cleanupError.message,
                                metadata: {
                                    path: uploadedProof?.path || null,
                                },
                            });
                            return;
                        }
                        void logQuotationOrderConversionSafe({
                            attemptId,
                            quotationId: quotation.id,
                            actorId: profile.id,
                            stage: 'cleanup',
                            status: 'success',
                            message: 'Comprobante temporal eliminado tras fallo de conversión.',
                            metadata: {
                                path: uploadedProof?.path || null,
                            },
                        });
                    })
                    .catch((cleanupError) => {
                        console.warn('Error inesperado limpiando comprobante temporal tras fallo de conversión:', cleanupError);
                        void logQuotationOrderConversionSafe({
                            attemptId,
                            quotationId: quotation.id,
                            actorId: profile.id,
                            stage: 'cleanup',
                            status: 'failed',
                            message: cleanupError?.message || 'Error inesperado limpiando comprobante temporal.',
                            metadata: {
                                path: uploadedProof?.path || null,
                            },
                        });
                    });
            }
            console.error('Error converting to order:', error);
            const errorMessage = formatOrderConversionErrorMessage(
                error?.message || error?.details || 'Ocurrió un error al generar el pedido.',
                quotation?.items || []
            );
            await logQuotationOrderConversionSafe({
                attemptId,
                quotationId: quotation.id,
                actorId: profile.id,
                orderId: createdOrderId,
                stage: 'completed',
                status: 'failed',
                message: errorMessage,
                metadata: {
                    uploadedProofPath: uploadedProof?.path || null,
                },
            });
            setPaymentProofError(errorMessage);
            notify.error(`Error al generar la venta: ${errorMessage}`);
        } finally {
            setSubmitting(false);
            setOrderConversionStage(null);
        }
    }, [
        buildOrderEmailPayload,
        closePaymentProofModal,
        fetchQuotations,
        getQuotationCreditDays,
        linkOrderToSourceVisit,
        requestDiscountApprovalReason,
        canConvertAnyQuotation,
        profile?.id,
        syncQuotationAsApproved,
        syncOrderNotesFromQuotation,
        uploadPaymentProof,
        validatePaymentProofFile
    ]);

    const handleConvertToOrder = async (quotation: any) => {
        if (!await confirmAction('¿Confirmar que el cliente aceptó esta cotización? Se generará un pedido y se enviará a facturación desde el buzón corporativo.')) return;
        if (!profile?.id) {
            notify.error('No se pudo identificar el usuario actual. Cierra y vuelve a iniciar sesión.');
            return;
        }
        if (quotation?.has_order || quotation?.linked_order_id || quotation?.status === 'approved') {
            const orderRef = quotation?.linked_order_folio ? `#${quotation.linked_order_folio}` : 'existente';
            notify.warning(`Esta cotización ya fue convertida a pedido ${orderRef}. Revisa el módulo de Pedidos para su seguimiento.`);
            return;
        }
        if (!canCloseQuotationSale(canConvertAnyQuotation, profile.id, quotation?.seller_id)) {
            notify.warning('Solo el vendedor dueño, un admin o facturación pueden convertir esta cotización a pedido.');
            return;
        }

        const creditDays = getQuotationCreditDays(quotation);
        if (creditDays === 0) {
            if (isAndroidDevice) {
                clearPaymentProofModalDraft();
                navigate(`/quotations/${quotation.id}/order-proof`);
                return;
            }
            setQuotationPendingOrder(quotation);
            setPaymentProofFile(null);
            setPaymentProofError(null);
            setPaymentProofPreparing(false);
            return;
        }

        await executeConvertToOrder(quotation, null);
    };


    // La base ya aplica el filtro de estado, la busqueda y el orden, incluido el que
    // pone primero las aprobaciones pendientes del propio vendedor.
    const filteredQuotations = quotations;

    const quotationStats = quotationTotals;

    const totalQuotationPages = Math.max(1, Math.ceil(quotationTotals.filtered / QUOTATIONS_PAGE_SIZE));

    // Si el conjunto encoge tras recargar, la pagina actual puede quedar fuera de rango.
    useEffect(() => {
        if (currentPage > totalQuotationPages) setCurrentPage(totalQuotationPages);
    }, [currentPage, totalQuotationPages]);
    const pendingApprovalMineCount = isDiscountLimited ? quotationTotals.pendingMine : 0;
    const formMaxDiscountPct = useMemo(() => {
        return getQuotationMaxDiscountPct(formItems);
    }, [formItems]);
    const formSubtotal = useMemo(() => {
        return formItems.reduce((sum, item) => {
            const qty = Number(item.qty || 0);
            const unitNet = toWholeMoney(item.netPrice ?? item.price ?? 0);
            return sum + (qty * unitNet);
        }, 0);
    }, [formItems]);
    const formTax = useMemo(() => Math.round(formSubtotal * 0.19), [formSubtotal]);
    const formGrandTotal = useMemo(() => formSubtotal + formTax, [formSubtotal, formTax]);
    const formItemCount = useMemo(() => {
        return formItems.reduce((count, item) => count + (Number(item.qty || 0) > 0 ? Number(item.qty || 0) : 0), 0);
    }, [formItems]);
    const selectedSellerOption = useMemo(() => {
        if (!selectedSellerId) return null;
        if (profile?.id && selectedSellerId === `profile:${profile.id}`) {
            return buildProfileSellerOption({
                id: profile.id,
                full_name: profile.full_name || null,
                email: profile.email || null,
                role: effectiveRole,
                status: profile.status || null
            });
        }
        return availableSellers.find((seller) => seller.key === selectedSellerId) || null;
    }, [availableSellers, effectiveRole, profile?.email, profile?.full_name, profile?.id, profile?.status, selectedSellerId]);

    return (
        <div className="space-y-6 sm:space-y-8 max-w-6xl mx-auto">
            {/* Header */}
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 md:gap-6">
                <div className="min-w-0">
                    <h2 className="text-2xl sm:text-4xl font-black text-gray-900 tracking-tight">Cotizaciones</h2>
                    <p className="text-gray-400 font-medium mt-1 text-sm sm:text-lg">Administra y sigue tus propuestas comerciales</p>
                </div>
                <button
                    onClick={() => setIsClientModalOpen(true)}
                    disabled={submitting}
                    className="w-full md:w-auto justify-center bg-side-gradient text-white px-8 py-4 rounded-[2rem] font-bold flex items-center shadow-xl shadow-indigo-100 active:scale-95 transition-all disabled:opacity-50"
                >
                    <Plus size={20} className="mr-3" />
                    {submitting ? 'Generando...' : 'Generar Cotización'}
                </button>
            </div>

            {/* Filter Bar */}
            <div className="flex flex-col md:flex-row gap-4">
                <div className="relative flex-1">
                    <Search className="absolute left-5 top-1/2 -translate-y-1/2 text-gray-400" size={18} />
                    <input
                        type="text"
                        placeholder="Buscar por cliente o folio..."
                        className="w-full pl-14 pr-6 py-3 sm:py-4 bg-white border border-transparent rounded-3xl shadow-sm focus:ring-4 focus:ring-indigo-50 outline-none transition-all text-gray-600 font-medium text-base"
                        value={quotationSearch}
                        onChange={(e) => setQuotationSearch(e.target.value)}
                    />
                </div>
                <div className="flex gap-2 overflow-x-auto no-scrollbar -mx-1 px-1 md:mx-0 md:px-0">
                    {FILTER_OPTIONS.map((filter) => (
                        <button
                            key={filter.value}
                            onClick={() => setActiveFilter(filter.value)}
                            className={`shrink-0 whitespace-nowrap px-4 py-3 sm:px-6 sm:py-4 rounded-3xl font-bold text-sm transition-all shadow-sm ${activeFilter === filter.value ? 'bg-white text-indigo-600 border border-indigo-100' : 'bg-gray-50 text-gray-400 hover:bg-white border border-transparent'}`}
                        >
                            {filter.label}
                        </button>
                    ))}
                </div>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
                <div className="bg-white rounded-2xl border border-gray-100 p-4">
                    <p className="text-[10px] text-gray-400 font-black uppercase tracking-wider">Total</p>
                    <p className="text-2xl font-black text-gray-900 mt-1">{quotationStats.total}</p>
                </div>
                <div className="bg-white rounded-2xl border border-gray-100 p-4">
                    <p className="text-[10px] text-gray-400 font-black uppercase tracking-wider">Borrador</p>
                    <p className="text-2xl font-black text-gray-700 mt-1">{quotationStats.drafts}</p>
                </div>
                <div className="bg-white rounded-2xl border border-gray-100 p-4">
                    <p className="text-[10px] text-gray-400 font-black uppercase tracking-wider">Enviadas</p>
                    <p className="text-2xl font-black text-blue-600 mt-1">{quotationStats.sent}</p>
                </div>
                <div className="bg-white rounded-2xl border border-gray-100 p-4">
                    <p className="text-[10px] text-gray-400 font-black uppercase tracking-wider">Aprobadas</p>
                    <p className="text-2xl font-black text-emerald-600 mt-1">{quotationStats.approved}</p>
                </div>
                <div className="bg-white rounded-2xl border border-gray-100 p-4 col-span-2 md:col-span-1">
                    <p className="text-[10px] text-gray-400 font-black uppercase tracking-wider">Total cotizado</p>
                    <p className="text-xl font-black text-indigo-600 mt-1">{formatMoney(quotationStats.totalAmount)}</p>
                </div>
            </div>

            {fetchError && (
                <div className="p-4 rounded-2xl border border-red-100 bg-red-50 text-red-700 text-sm font-medium">
                    {fetchError}
                </div>
            )}

            {isDiscountLimited && pendingApprovalMineCount > 0 && (
                <div className="p-4 rounded-2xl border border-amber-200 bg-amber-50 text-amber-800 text-sm font-bold">
                    Tienes {pendingApprovalMineCount} cotización(es) pendiente(s) de aprobación. Se muestran primero en el listado.
                </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                {loading ? (
                    Array(4).fill(0).map((_, i) => (
                        <div key={i} className="bg-white rounded-2xl p-4 h-32 animate-pulse shadow-sm"></div>
                    ))
                ) : filteredQuotations.length === 0 ? (
                    <div className="md:col-span-2 bg-white rounded-[2rem] border border-gray-100 p-6 sm:p-12 text-center">
                        <p className="text-lg font-black text-gray-900">No hay cotizaciones para este filtro</p>
                        <p className="text-sm text-gray-500 mt-2">Ajusta búsqueda o estado para ver resultados.</p>
                    </div>
                ) : (
                    filteredQuotations.map((q) => (
                        <QuotationCard
                            key={q.id}
                            q={q}
                            actorId={profile?.id}
                            canConvertAnyQuotation={canConvertAnyQuotation}
                            canViewConversionTrace={canViewOrderConversionTrace}
                            canEdit={canEditQuotationRecord(q)}
                            submitting={submitting}
                            isDeleting={isDeleting === q.id}
                            onView={setSelectedForTemplate}
                            onShareWhatsApp={openQuoteViaWhatsApp}
                            onShareEmail={openQuoteViaEmail}
                            onConvertToOrder={handleConvertToOrder}
                            onShowLocation={setSelectedLocation}
                            onShowConversionHistory={(quotation) => void openConversionHistory(quotation)}
                            onEdit={(quotation) => void handleEditQuotation(quotation)}
                            onDelete={handleDeleteQuotation}
                        />
                    ))
                )}
            </div>

            {!loading && quotationTotals.filtered > QUOTATIONS_PAGE_SIZE && (
                <div className="mt-8 flex flex-col items-center justify-between gap-4 rounded-3xl border border-gray-100 bg-white p-4 sm:p-6 shadow-sm sm:flex-row">
                    <p className="text-xs font-bold uppercase tracking-widest text-gray-400">
                        Mostrando {filteredQuotations.length} de {quotationTotals.filtered} cotización(es). Página {currentPage} de {totalQuotationPages}.
                    </p>

                    <div className="flex w-full items-center justify-between gap-3 sm:w-auto sm:justify-start">
                        <button
                            type="button"
                            onClick={() => setCurrentPage((page) => Math.max(1, page - 1))}
                            disabled={currentPage <= 1}
                            className="rounded-2xl border border-gray-200 px-5 py-3 text-xs font-black uppercase tracking-widest text-gray-600 transition-all hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-30"
                        >
                            Anterior
                        </button>
                        <span className="text-sm font-black text-gray-900">
                            {currentPage} / {totalQuotationPages}
                        </span>
                        <button
                            type="button"
                            onClick={() => setCurrentPage((page) => Math.min(totalQuotationPages, page + 1))}
                            disabled={currentPage >= totalQuotationPages}
                            className="rounded-2xl border border-gray-200 px-5 py-3 text-xs font-black uppercase tracking-widest text-gray-600 transition-all hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-30"
                        >
                            Siguiente
                        </button>
                    </div>
                </div>
            )}

            {/* Location Map Modal */}
            {
                conversionHistoryQuotation && (
                    <QuotationOrderConversionHistoryModal
                        isOpen={Boolean(conversionHistoryQuotation)}
                        quotationFolio={conversionHistoryQuotation?.folio ?? null}
                        clientName={conversionHistoryQuotation?.client_name || 'Cliente'}
                        logs={conversionHistoryLogs}
                        loading={conversionHistoryLoading}
                        error={conversionHistoryError}
                        onClose={() => {
                            setConversionHistoryQuotation(null);
                            setConversionHistoryLogs([]);
                            setConversionHistoryError(null);
                            setConversionHistoryLoading(false);
                        }}
                    />
                )
            }

            {selectedLocation && (
                <QuotationLocationModal quotation={selectedLocation} onClose={() => setSelectedLocation(null)} />
            )}

            {/* Template Modal */}
            {
                selectedForTemplate && (
                    <Suspense fallback={<div className="fixed inset-0 z-[9999] bg-black/50 backdrop-blur-sm" />}>
                        <QuotationTemplate
                            data={buildQuotationPreviewData(
                                selectedForTemplate,
                                formatPaymentTermsFromCreditDays(getClientCreditDays(selectedForTemplate.client))
                            )}
                            onSendEmail={(pdfAttachment) => openQuoteViaEmail(selectedForTemplate, pdfAttachment)}
                            onMarkedAsSent={async () => {
                                if (isQuotationConverted(selectedForTemplate)) return;
                                await markQuotationAsSent(selectedForTemplate.id);
                            }}
                            canShareAndDownload={!isQuotationConverted(selectedForTemplate)}
                            shareBlockReason={isQuotationConverted(selectedForTemplate)
                                ? `Esta cotización ya fue convertida a pedido${selectedForTemplate.linked_order_folio ? ` #${selectedForTemplate.linked_order_folio}` : ''}.`
                                : undefined}
                            readOnly={isQuotationConverted(selectedForTemplate)}
                            onClose={() => setSelectedForTemplate(null)}
                        />
                    </Suspense>
                )
            }

            {
                isClientModalOpen && (
                    <div className="fixed inset-0 z-[2000] bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4">
                        <div className="bg-white w-full sm:max-w-md rounded-t-[2rem] sm:rounded-3xl shadow-2xl overflow-hidden animate-in fade-in zoom-in duration-300 flex flex-col max-h-[92dvh] sm:max-h-none">
                            <div className="p-5 sm:p-6 bg-gradient-to-br from-indigo-600 to-purple-700 text-white flex justify-between items-center shrink-0">
                                <div className="flex items-center space-x-2">
                                    <User size={20} />
                                    <h3 className="font-bold text-lg">Seleccionar Cliente</h3>
                                </div>
                                <button onClick={() => setIsClientModalOpen(false)} className="p-2 hover:bg-white/20 rounded-full transition-all">
                                    <XIcon size={20} />
                                </button>
                            </div>
                            <div className="p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:p-6 space-y-4 overflow-y-auto overscroll-contain">
                                <div className="relative">
                                    <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400" size={18} />
                                    <input
                                        type="text"
                                        placeholder="Buscar cliente por nombre o RUT..."
                                        className="w-full pl-12 pr-4 py-3 bg-gray-50 border border-transparent rounded-2xl focus:ring-2 focus:ring-indigo-500 outline-none transition-all font-medium text-base"
                                        value={clientSelectorSearch}
                                        onChange={(e) => setClientSelectorSearch(e.target.value)}
                                        autoFocus
                                    />
                                </div>
                                <div className="max-h-[50dvh] sm:max-h-64 overflow-y-auto overscroll-contain space-y-2 pr-1">
                                    {availableClients
                                        .map(client => (
                                            <button
                                                key={client.id}
                                                onClick={() => handleClientSelect(client)}
                                                className="w-full p-4 flex items-center justify-between bg-white border border-gray-100 hover:border-indigo-300 hover:bg-indigo-50 rounded-2xl transition-all group"
                                            >
                                                <div className="text-left min-w-0">
                                                    <p className="font-bold text-gray-900 group-hover:text-indigo-700 transition-colors uppercase text-sm break-words">{client.name}</p>
                                                    <p className="text-[10px] text-gray-400 font-bold uppercase tracking-widest">{client.zone || 'Sin Zona'}</p>
                                                </div>
                                                <ChevronRight size={18} className="shrink-0 text-gray-300 group-hover:text-indigo-500 transition-colors" />
                                            </button>
                                        ))
                                    }
                                    {clientOptionsLoading && availableClients.length === 0 && (
                                        <div className="text-center py-8 text-gray-400">
                                            <p className="text-sm font-medium animate-pulse">Buscando clientes...</p>
                                        </div>
                                    )}
                                    {!clientOptionsLoading && availableClients.length === 0 && (
                                        <div className="text-center py-8 text-gray-400">
                                            <p className="text-sm font-medium">No se encontraron clientes.</p>
                                        </div>
                                    )}
                                    {availableClients.length >= CLIENT_SELECTOR_LIMIT && (
                                        <p className="text-center text-xs font-medium text-gray-400 py-2">
                                            Mostrando los primeros {CLIENT_SELECTOR_LIMIT}. Escribe el nombre o RUT para acotar.
                                        </p>
                                    )}
                                </div>
                            </div>
                        </div>
                    </div>
                )
            }

            {
                quotationPendingOrder && (
                    <div className="fixed inset-0 z-[2100] bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4">
                        <div className="bg-white w-full sm:max-w-lg rounded-t-[2rem] sm:rounded-3xl shadow-2xl overflow-hidden animate-in fade-in zoom-in duration-300 flex flex-col max-h-[92dvh]">
                            <div className="p-5 sm:p-6 bg-gradient-to-br from-emerald-600 to-teal-700 text-white flex justify-between items-center gap-3 shrink-0">
                                <div className="min-w-0">
                                    <h3 className="font-bold text-lg">Comprobante de Pago</h3>
                                    <p className="text-white/80 text-sm truncate">{quotationPendingOrder.client_name}</p>
                                </div>
                                <button onClick={closePaymentProofModal} className="p-2 hover:bg-white/20 rounded-full transition-all">
                                    <XIcon size={20} />
                                </button>
                            </div>

                            <div className="p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:p-6 space-y-4 overflow-y-auto overscroll-contain">
                                <div className="rounded-2xl border border-amber-100 bg-amber-50 p-4 text-sm font-medium text-amber-900">
                                    Este cliente no tiene crédito. Debes adjuntar el comprobante de pago para generar el pedido y enviarlo a facturación.
                                </div>

                                <div className="rounded-2xl border border-gray-100 bg-gray-50 p-4">
                                    <p className="text-[10px] uppercase tracking-widest font-black text-gray-400">Archivos permitidos</p>
                                    <p className="mt-1 text-sm font-bold text-gray-700">PDF, JPG, JPEG, PNG, WEBP, HEIC hasta 20MB</p>
                                    <p className="mt-1 text-xs text-gray-500">Los archivos HEIC/HEIF se convierten automáticamente a JPG.</p>
                                    {isAndroidDevice && (
                                        <p className="mt-2 text-xs font-medium text-amber-700">
                                            En Android usa preferentemente "Elegir imagen" o "Tomar foto" para evitar el explorador genérico.
                                        </p>
                                    )}
                                </div>

                                <div className="space-y-3">
                                    <div className="grid gap-3 sm:grid-cols-2">
                                        <button
                                            type="button"
                                            onClick={() => openPaymentProofPicker('image')}
                                            className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-bold text-emerald-700 transition-all hover:bg-emerald-100"
                                        >
                                            Elegir imagen
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => openPaymentProofPicker('pdf')}
                                            className="rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm font-bold text-slate-700 transition-all hover:bg-slate-100"
                                        >
                                            Elegir PDF
                                        </button>
                                        {isAndroidDevice && (
                                            <button
                                                type="button"
                                                onClick={() => openPaymentProofPicker('camera')}
                                                className="rounded-2xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm font-bold text-blue-700 transition-all hover:bg-blue-100 sm:col-span-2"
                                            >
                                                Tomar foto
                                            </button>
                                        )}
                                    </div>
                                    <input
                                        ref={paymentProofImageInputRef}
                                        type="file"
                                        accept="image/*,.heic,.heif"
                                        onChange={handlePaymentProofFileChange}
                                        className="hidden"
                                    />
                                    <input
                                        ref={paymentProofPdfInputRef}
                                        type="file"
                                        accept="application/pdf,.pdf"
                                        onChange={handlePaymentProofFileChange}
                                        className="hidden"
                                    />
                                    <input
                                        ref={paymentProofCameraInputRef}
                                        type="file"
                                        accept="image/*"
                                        capture="environment"
                                        onChange={handlePaymentProofFileChange}
                                        className="hidden"
                                    />
                                    {paymentProofFile && (
                                        <div className="rounded-2xl border border-gray-100 bg-white px-4 py-3">
                                            <p className="text-sm font-bold text-gray-800 break-all">{paymentProofFile.name}</p>
                                            <p className="text-xs text-gray-500 mt-1">{(paymentProofFile.size / 1024 / 1024).toFixed(2)} MB</p>
                                        </div>
                                    )}
                                    {paymentProofPreparing && (
                                        <div className="rounded-2xl border border-blue-100 bg-blue-50 px-4 py-3 text-sm font-medium text-blue-700">
                                            Convirtiendo archivo HEIC para compatibilidad...
                                        </div>
                                    )}
                                    {paymentProofError && (
                                        <div className={`rounded-2xl px-4 py-3 text-sm font-medium ${paymentProofError.includes('convertido automáticamente')
                                            ? 'border border-amber-100 bg-amber-50 text-amber-700'
                                            : 'border border-red-100 bg-red-50 text-red-700'
                                            }`}>
                                            {paymentProofError}
                                        </div>
                                    )}
                                    {submitting && orderConversionStage && (
                                        <div className="rounded-2xl border border-blue-100 bg-blue-50 px-4 py-3 text-sm font-medium text-blue-700">
                                            {orderConversionStage}
                                        </div>
                                    )}
                                </div>

                                <div className="flex flex-col-reverse sm:flex-row gap-3 pt-2">
                                    <button
                                        type="button"
                                        onClick={closePaymentProofModal}
                                        className="flex-1 px-4 py-3 rounded-2xl border border-gray-200 text-gray-600 font-bold hover:bg-gray-50 transition-all"
                                    >
                                        Cancelar
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => executeConvertToOrder(quotationPendingOrder, paymentProofFile)}
                                        disabled={submitting || paymentProofPreparing}
                                        className="flex-1 px-4 py-3 rounded-2xl bg-emerald-600 text-white font-bold hover:bg-emerald-700 transition-all disabled:opacity-50 flex items-center justify-center"
                                    >
                                        {submitting ? (
                                            <div className="w-5 h-5 border-2 border-white border-t-transparent animate-spin rounded-full" />
                                        ) : (
                                            <>
                                                <Upload size={16} className="mr-2" />
                                                Generar Pedido
                                            </>
                                        )}
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>
                )
            }

            {/* Item Entry Modal */}
            {
                isItemModalOpen && selectedClient && (
                    <div className="fixed inset-0 z-[2000] bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4">
                        <div className="bg-white w-full sm:max-w-2xl rounded-t-[2rem] sm:rounded-3xl shadow-2xl overflow-hidden animate-in fade-in zoom-in duration-300 flex flex-col max-h-[92dvh] sm:max-h-[85dvh]">
                            <div className="p-5 sm:p-6 bg-gradient-to-br from-indigo-600 to-purple-700 text-white flex justify-between items-center gap-3 shrink-0">
                                <div className="min-w-0">
                                    <h3 className="font-bold text-lg">Detalles de Cotización</h3>
                                    <p className="text-white/80 text-sm truncate">Cliente: {selectedClient.name}</p>
                                </div>
                                <div className="flex gap-2 shrink-0">
                                    {canSimulateLocation && (
                                        <button
                                            onClick={() => setIsLocationPickerOpen(true)}
                                            className={`p-2 rounded-full transition-all border ${manualLocation ? 'bg-green-400 text-white border-green-500' : 'bg-white/10 border-white/20 hover:bg-white/20'}`}
                                            title={manualLocation ? "Ubicación Simulada Activa" : "Simular Ubicación en Mapa"}
                                        >
                                            <MapPin size={20} />
                                        </button>
                                    )}
                                    <button onClick={() => setIsItemModalOpen(false)} className="p-2 hover:bg-white/20 rounded-full transition-all">
                                        <XIcon size={20} />
                                    </button>
                                </div>
                            </div>

                            <div className="p-4 sm:p-6 overflow-y-auto overscroll-contain">
                                {isDiscountLimited && (
                                    <div className="mb-4 p-3 rounded-xl border border-indigo-100 bg-indigo-50 text-indigo-800 text-xs font-bold">
                                        Vista comercial: costos y márgenes internos no se muestran en esta pantalla.
                                        <div className="mt-1 font-semibold">
                                            Puedes editar precio neto manual. Si supera {SELLER_MAX_DISCOUNT_PCT}% de descuento, se solicitará autorización.
                                        </div>
                                    </div>
                                )}
                                {collectionsDebtWarningLoading && (
                                    <div className="mb-4 p-3 rounded-xl border border-gray-200 bg-gray-50 text-gray-600 text-xs font-medium">
                                        Revisando estado de cobranzas del cliente...
                                    </div>
                                )}
                                {!collectionsDebtWarningLoading && collectionsDebtWarning && collectionsDebtWarning.overdue_documents > 0 && (
                                    <OverdueDebtWarning debt={collectionsDebtWarning} />
                                )}
                                {canAssignQuotationSeller && (
                                    <div className="mb-6 rounded-2xl border border-indigo-100 bg-indigo-50/60 p-4">
                                        <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                                            <div>
                                                <label className="text-[10px] uppercase font-black tracking-widest text-indigo-500">Vendedor asignado</label>
                                                {selectedSellerOption && (
                                                    <p className="mt-2 text-sm font-bold text-indigo-900">
                                                        {getSellerDisplayName(selectedSellerOption)}
                                                        <span className="ml-2 text-xs font-medium text-indigo-600">
                                                            {selectedSellerOption.source === 'directory' ? 'Externo sin usuario' : 'Usuario CRM'}
                                                        </span>
                                                    </p>
                                                )}
                                            </div>
                                            <button
                                                type="button"
                                                onClick={() => setIsSellerDirectoryModalOpen(true)}
                                                className="rounded-2xl border border-indigo-200 bg-white px-4 py-3 md:py-2 text-xs font-black uppercase tracking-widest text-indigo-700 transition hover:bg-indigo-100"
                                            >
                                                Agregar vendedor externo
                                            </button>
                                        </div>
                                        <select
                                            value={selectedSellerId || ''}
                                            onChange={(e) => setSelectedSellerId(e.target.value || null)}
                                            className="mt-3 w-full rounded-2xl border border-indigo-200 bg-white px-4 py-3 text-base sm:text-sm font-bold text-gray-800 outline-none focus:ring-2 focus:ring-indigo-500"
                                        >
                                            <option value="">Selecciona un vendedor</option>
                                            {availableSellers.map((seller) => (
                                                <option key={seller.key} value={seller.key}>
                                                    {`${getSellerDisplayName(seller).toUpperCase()}${seller.source === 'directory' ? ' · EXTERNO' : ''}`}
                                                </option>
                                            ))}
                                        </select>
                                        <p className="mt-2 text-xs font-medium text-indigo-700">
                                            Puedes asignar usuarios reales del CRM o vendedores externos sin cuenta. La cotización conservará el nombre comercial seleccionado.
                                        </p>
                                    </div>
                                )}
                                <h4 className="font-bold text-gray-700 mb-4 flex items-center"><ShoppingBag size={18} className="mr-2 text-indigo-500" /> Ítems</h4>

                                <div className="space-y-4">
                                    {formItems.map((item, index) => (
                                        <div key={index} className="grid grid-cols-2 md:grid-cols-12 gap-3 p-3 sm:p-4 bg-gray-50 rounded-2xl border border-gray-100 relative group">
                                            {(() => {
                                                const resolvedProduct = resolveInventoryProduct(item);
                                                const selectedProduct = item?.productId ? resolvedProduct : null;
                                                const allowManualUnitPrice = canEditQuotePrices || isDispatchServiceProduct(resolvedProduct);
                                                const allowManualNetPrice = canEditQuotePrices || Boolean(resolvedProduct);
                                                const codeSuggestionVisible =
                                                    activeSuggestion?.index === index &&
                                                    activeSuggestion.field === 'code' &&
                                                    suggestionContext?.index === index &&
                                                    suggestionContext.field === 'code' &&
                                                    normalizeSuggestionValue(item.code) === normalizeSuggestionValue(suggestionContext.query) &&
                                                    (suggestionsLoading || suggestions.length > 0);
                                                const detailSuggestionVisible =
                                                    activeSuggestion?.index === index &&
                                                    activeSuggestion.field === 'detail' &&
                                                    suggestionContext?.index === index &&
                                                    suggestionContext.field === 'detail' &&
                                                    normalizeSuggestionValue(item.detail) === normalizeSuggestionValue(suggestionContext.query) &&
                                                    (suggestionsLoading || suggestions.length > 0);
                                                return (
                                                    <>
                                            <div className="col-span-2 md:col-span-3 relative">
                                                <label className="text-[10px] uppercase font-bold text-gray-400">Código (SKU)</label>
                                                <input
                                                    type="text"
                                                    className="w-full bg-white border border-gray-200 rounded-lg px-3 py-2.5 sm:py-2 text-base sm:text-sm font-medium focus:ring-2 focus:ring-indigo-500 outline-none"
                                                    placeholder="SKU..."
                                                    value={item.code}
                                                    onChange={(e) => {
                                                        const val = e.target.value;
                                                        const newItems = [...formItems];
                                                        newItems[index].code = val;
                                                        newItems[index].productId = null;
                                                        setFormItems(newItems);
                                                        void fetchLiveProductSuggestions(val, 'code', index);
                                                    }}
                                                    onBlur={() => setTimeout(() => {
                                                        setActiveSuggestion(null);
                                                        setSuggestionContext(null);
                                                    }, 200)}
                                                />
                                                {codeSuggestionVisible && (
                                                    <ProductSuggestionList
                                                        field="code"
                                                        query={item.code}
                                                        suggestions={suggestions}
                                                        loading={suggestionsLoading}
                                                        onPick={(product) => applyProductSuggestion(index, product)}
                                                    />
                                                )}
                                            </div>
                                            <div className="col-span-2 md:col-span-9 relative">
                                                <label className="text-[10px] uppercase font-bold text-gray-400">Descripción</label>
                                                <input
                                                    type="text"
                                                    className="w-full bg-white border border-gray-200 rounded-lg px-3 py-2.5 sm:py-2 text-base sm:text-sm font-medium focus:ring-2 focus:ring-indigo-500 outline-none"
                                                    placeholder="Descripción del producto..."
                                                    value={item.detail}
                                                    onChange={(e) => {
                                                        const val = e.target.value;
                                                        const newItems = [...formItems];
                                                        newItems[index].detail = val;
                                                        newItems[index].productId = null;
                                                        setFormItems(newItems);
                                                        void fetchLiveProductSuggestions(val, 'detail', index);
                                                    }}
                                                    onBlur={() => setTimeout(() => {
                                                        setActiveSuggestion(null);
                                                        setSuggestionContext(null);
                                                    }, 200)}
                                                />
                                                {detailSuggestionVisible && (
                                                    <ProductSuggestionList
                                                        field="detail"
                                                        query={item.detail}
                                                        suggestions={suggestions}
                                                        loading={suggestionsLoading}
                                                        onPick={(product) => applyProductSuggestion(index, product)}
                                                    />
                                                )}
                                            </div>
                                            <div className="col-span-1 md:col-span-3">
                                                <label className="text-[10px] uppercase font-bold text-gray-400">Cantidad</label>
                                                <input
                                                    type="number"
                                                    min="1"
                                                    className="w-full bg-white border border-gray-200 rounded-lg px-3 py-2.5 sm:py-2 text-base sm:text-sm font-medium focus:ring-2 focus:ring-indigo-500 outline-none"
                                                    value={item.qty}
                                                    onChange={(e) => {
                                                        const newItems = [...formItems];
                                                        newItems[index].qty = parseInt(e.target.value) || 0;
                                                        setFormItems(newItems);
                                                    }}
                                                />
                                            </div>
                                            <div className="col-span-1 md:col-span-4">
                                                <label className="text-[10px] uppercase font-bold text-gray-400">Precio Unitario</label>
                                                <input
                                                    type="number"
                                                    min="0"
                                                    step="1"
                                                    disabled={!allowManualUnitPrice}
                                                    className={`w-full border rounded-lg px-3 py-2.5 sm:py-2 text-base sm:text-sm font-medium outline-none ${allowManualUnitPrice
                                                        ? 'bg-white border-gray-200 focus:ring-2 focus:ring-indigo-500'
                                                        : 'bg-gray-100 border-gray-200 text-gray-400 cursor-not-allowed'
                                                        }`}
                                                    placeholder="$ 0"
                                                    value={item.price}
                                                    onChange={(e) => {
                                                        if (!allowManualUnitPrice) return;
                                                        const price = toWholeMoney(e.target.value);
                                                        applyItemPricing(index, (current) => ({ ...current, price, netPrice: price }));
                                                    }}
                                                />
                                            </div>
                                            <div className="col-span-1 md:col-span-2">
                                                <label className="text-[10px] uppercase font-bold text-gray-400">% Desc</label>
                                                <input
                                                    type="number"
                                                    min="0"
                                                    max="100"
                                                    className="w-full bg-white border border-gray-200 rounded-lg px-3 py-2.5 sm:py-2 text-base sm:text-sm font-medium focus:ring-2 focus:ring-indigo-500 outline-none"
                                                    value={item.discountPct || 0}
                                                    onChange={(e) => {
                                                        const discountPct = Math.max(0, Math.min(100, parseFloat(e.target.value) || 0));
                                                        applyItemPricing(index, (current) => {
                                                            const listPrice = toWholeMoney(current.price || 0);
                                                            const netPrice = listPrice > 0 ? toWholeMoney(listPrice * (1 - (discountPct / 100))) : 0;
                                                            return { ...current, discountPct, netPrice };
                                                        });
                                                    }}
                                                />
                                            </div>
                                            <div className="col-span-1 md:col-span-3">
                                                <label className="text-[10px] uppercase font-bold text-gray-400">Precio Neto</label>
                                                <input
                                                    type="number"
                                                    min="0"
                                                    step="1"
                                                    disabled={!allowManualNetPrice}
                                                    className={`w-full border rounded-lg px-3 py-2.5 sm:py-2 text-base sm:text-sm font-medium outline-none ${allowManualNetPrice
                                                        ? 'bg-white border-gray-200 focus:ring-2 focus:ring-indigo-500'
                                                        : 'bg-gray-100 border-gray-200 text-gray-400 cursor-not-allowed'
                                                        }`}
                                                    value={item.netPrice ?? item.price ?? 0}
                                                    onChange={(e) => {
                                                        if (!allowManualNetPrice) return;
                                                        const netPrice = toWholeMoney(e.target.value);
                                                        applyItemPricing(index, (current) => ({ ...current, netPrice }));
                                                    }}
                                                />
                                            </div>
                                            <div className="col-span-2 md:col-span-12 flex items-end justify-between md:justify-end gap-3">
                                                <p className="text-xs font-bold text-gray-400 uppercase tracking-wider">
                                                    Desc. aplicado: {getEffectiveDiscountPct(item).toFixed(2)}%
                                                </p>
                                                <p className="font-black text-lg text-gray-700">{formatMoney((item.qty || 0) * (item.netPrice || item.price || 0))}</p>
                                            </div>
                                            {selectedProduct && (
                                                <div className="col-span-2 md:col-span-12 rounded-xl border border-indigo-100 bg-indigo-50 px-3 py-2">
                                                    <p className="text-[10px] font-black uppercase tracking-widest text-indigo-500">Producto seleccionado</p>
                                                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                                                        <span className="font-black text-indigo-900">{selectedProduct.sku || 'SIN-SKU'}</span>
                                                        <span className="font-medium text-indigo-800 break-words">{selectedProduct.name || 'Sin nombre'}</span>
                                                        <span className="font-black text-indigo-600">Stock actual: {selectedProduct.stock_qty ?? 0}</span>
                                                    </div>
                                                </div>
                                            )}
                                                    </>
                                                );
                                            })()}

                                            {formItems.length > 1 && (
                                                <button
                                                    onClick={() => {
                                                        const newItems = formItems.filter((_, i) => i !== index);
                                                        setFormItems(newItems);
                                                    }}
                                                    className="absolute -top-2 -right-2 bg-red-100 text-red-500 p-2 md:p-1 rounded-full opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-all"
                                                >
                                                    <XIcon size={14} />
                                                </button>
                                            )}
                                        </div>
                                    ))}

                                    <button
                                        onClick={() => setFormItems([...formItems, { productId: null, code: '', detail: '', qty: 1, price: 0, discountPct: 0, netPrice: 0 }])}
                                        className="w-full py-3 border-2 border-dashed border-indigo-200 rounded-xl text-indigo-500 font-bold hover:bg-indigo-50 transition-all flex items-center justify-center"
                                    >
                                        <Plus size={18} className="mr-2" /> Agregar otro ítem
                                    </button>
                                </div>

                                <div className="mt-6 grid grid-cols-1 md:grid-cols-2 gap-4 md:gap-6">
                                    <div>
                                        <label className="text-xs uppercase font-bold text-gray-400 mb-2 block">Condición de Pago</label>
                                        <div className="rounded-2xl border border-indigo-100 bg-indigo-50 px-4 py-4">
                                            <p className="text-lg font-black text-indigo-700">{formatPaymentTermsFromCreditDays(getClientCreditDays(selectedClient))}</p>
                                            <p className="mt-1 text-xs font-medium text-indigo-600">
                                                Se toma automáticamente desde la ficha del cliente y no se puede modificar en la cotización.
                                            </p>
                                        </div>
                                    </div>
                                    <div>
                                        <label className="text-xs uppercase font-bold text-gray-400 mb-2 block">Comentarios Adicionales</label>
                                        <textarea
                                            className="w-full bg-white border border-gray-200 rounded-xl px-4 py-3 text-base sm:text-sm font-medium focus:ring-2 focus:ring-indigo-500 outline-none h-24 resize-none"
                                            placeholder="Instrucciones de entrega..."
                                            value={formComments}
                                            onChange={(e) => setFormComments(e.target.value)}
                                        ></textarea>
                                    </div>
                                </div>

                                <QuotationFormSummary
                                    itemCount={formItemCount}
                                    subtotal={formSubtotal}
                                    tax={formTax}
                                    total={formGrandTotal}
                                    maxDiscountPct={formMaxDiscountPct}
                                    sellerLimited={isDiscountLimited}
                                />
                            </div>


                            {createError && (
                                <div className="mx-4 sm:mx-6 mb-4 bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-lg flex items-start sm:items-center gap-3">
                                    <span className="font-bold">Error:</span>
                                    <span className="text-sm min-w-0 break-words">{createError}</span>
                                </div>
                            )}

                            {isSellerDirectoryModalOpen && (
                                <ExternalSellerModal
                                    externalSellers={availableSellers.filter((seller) => seller.source === 'directory')}
                                    selectedKey={selectedSellerId}
                                    name={newSellerName}
                                    email={newSellerEmail}
                                    saving={creatingSeller}
                                    onNameChange={setNewSellerName}
                                    onEmailChange={setNewSellerEmail}
                                    onPick={(sellerKey) => {
                                        setSelectedSellerId(sellerKey);
                                        setIsSellerDirectoryModalOpen(false);
                                    }}
                                    onClose={() => setIsSellerDirectoryModalOpen(false)}
                                    onSave={() => void handleCreateExternalSeller()}
                                />
                            )}

                            {isLocationPickerOpen && (
                                <LocationPickerModal
                                    location={manualLocation}
                                    onPick={setManualLocation}
                                    onClose={() => setIsLocationPickerOpen(false)}
                                />
                            )}

                            <div className="p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] md:p-6 border-t border-gray-100 bg-gray-50 flex flex-col md:flex-row justify-between items-center shrink-0 gap-3 md:gap-0">
                                <div className="w-full md:w-auto text-center md:text-left">
                                    <p className="text-[10px] font-black uppercase tracking-widest text-gray-400">Total Estimado</p>
                                    <p className="text-xl md:text-2xl font-black text-indigo-600">
                                        {formatMoney(formGrandTotal)}
                                    </p>
                                    {isDiscountLimited && (
                                        <p className={`text-xs font-bold mt-1 ${formMaxDiscountPct > SELLER_MAX_DISCOUNT_PCT ? 'text-red-600' : 'text-gray-500'}`}>
                                            Máx descuento aplicado: {formMaxDiscountPct.toFixed(2)}% (límite vendedor {SELLER_MAX_DISCOUNT_PCT}%)
                                        </p>
                                    )}
                                </div>
                                <div className="w-full md:w-auto flex gap-2">
                                    <button
                                        onClick={handleOpenInteractionModal}
                                        disabled={submitting}
                                        className="w-full md:w-auto bg-indigo-600 text-white px-8 py-3 md:py-4 rounded-2xl font-bold flex items-center justify-center shadow-lg shadow-indigo-200 hover:bg-indigo-700 active:scale-95 transition-all disabled:opacity-50"
                                    >
                                        <CheckCircle2 size={20} className="mr-2" />
                                        {submitting ? 'Confirmando...' : 'Confirmar Cotización'}
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>

                )
            }

            {isInteractionModalOpen && (
                <InteractionTypeModal
                    selected={selectedInteractionType}
                    hasOnSiteVisit={hasOnSiteVisit}
                    submitting={submitting}
                    error={createError}
                    onSelect={setSelectedInteractionType}
                    onBack={() => setIsInteractionModalOpen(false)}
                    onSubmit={handleCreateQuotation}
                />
            )}
            {/* Empty State Help */}
            {!loading && quotations.length === 0 && (
                <div className="bg-indigo-50/50 border-2 border-dashed border-indigo-100 rounded-3xl sm:rounded-[3rem] p-6 sm:p-12 text-center mt-8">

                    <div className="w-16 h-16 bg-white rounded-2xl flex items-center justify-center mx-auto mb-6 shadow-sm">
                        <ShoppingBag className="text-indigo-400" size={28} />
                    </div>
                    <h4 className="text-xl font-bold text-gray-900 mb-2">Need to create a fast quote?</h4>
                    <p className="text-gray-500 max-w-md mx-auto mb-8 font-medium">Use our quick template system to generate professional PDF proposals in seconds during your clinic visits.</p>
                    <button className="bg-white border-2 border-indigo-100 px-10 py-4 rounded-[2rem] font-bold text-indigo-600 hover:bg-indigo-600 hover:text-white hover:border-indigo-600 transition-all shadow-sm">
                        View Templates
                    </button>
                </div>
            )}
        </div>
    );
};

export default Quotations;
