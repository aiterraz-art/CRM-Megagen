/**
 * Tipos, constantes y funciones puras de la pantalla de Cotizaciones.
 *
 * Viven aparte de pages/Quotations.tsx para que el componente quede enfocado en estado y
 * pantalla, y para poder probarlas sin montar React (ver quotationHelpers.test.ts).
 */
import { supabase } from '../../services/supabase';
import { Database } from '../../types/supabase';

export type QuotationSellerDirectoryRow = Database['public']['Tables']['quotation_sellers']['Row'];
export type SellerSource = 'profile' | 'directory';

export type SellerOption = {
    key: string;
    source: SellerSource;
    id: string;
    full_name: string | null;
    email: string | null;
    role: string | null;
    status: string | null;
    linked_profile_id?: string | null;
    active?: boolean | null;
};

export type QuotationOrderConversionLog = Database['public']['Tables']['quotation_order_conversion_logs']['Row'];

export type QuoteFilter = 'All' | 'Draft' | 'Sent' | 'Approved';
export const FILTER_OPTIONS: Array<{ label: string; value: QuoteFilter }> = [
    { label: 'Todos', value: 'All' },
    { label: 'Borrador', value: 'Draft' },
    { label: 'Enviadas', value: 'Sent' },
    { label: 'Aprobadas', value: 'Approved' }
];
export const toWholeMoney = (value: unknown) => {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return 0;
    return Math.max(0, Math.round(parsed));
};

export const formatMoney = (value: number) => `$${toWholeMoney(value).toLocaleString('es-CL')}`;
export const DISPATCH_SERVICE_NAME = 'SERVICIO DE DESPACHO';
export const DISPATCH_SERVICE_SKU = 'SERV-DESPACHO';
export const PAYMENT_PROOFS_BUCKET = 'payment-proofs';
export const PAYMENT_PROOF_MAX_BYTES = 20 * 1024 * 1024;
export const normalizeProductKey = (value: string) =>
    value
        .toUpperCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^A-Z0-9]/g, '');
export const DISPATCH_SERVICE_NAME_KEY = normalizeProductKey(DISPATCH_SERVICE_NAME);
export const DISPATCH_SERVICE_SKU_KEY = normalizeProductKey(DISPATCH_SERVICE_SKU);
export const ORDER_CONVERSION_TIMEOUT_MS = 60_000;
export const QUOTATIONS_PAGE_SIZE = 25;

// El filtro de la pantalla usa etiquetas propias; la base guarda los estados en minuscula.
export const QUOTATION_STATUS_BY_FILTER: Record<string, string> = {
    All: 'All',
    Draft: 'draft',
    Sent: 'sent',
    Approved: 'approved'
};

export const PAYMENT_PROOF_MODAL_DRAFT_KEY = 'quotation_payment_proof_modal';

// El borrador de la cotizacion en construccion se guarda por usuario: en un dispositivo
// compartido, el trabajo a medio hacer de una persona no debe abrirse en la sesion de otra.
export const buildQuotationDraftKey = (userId: string) => `quotations:builder:${userId}`;

export type QuotationBuilderDraft = {
    client: any;
    sourceVisitId: string | null;
    items: any;
    comments: string;
    paymentTerms: any;
    selectedSellerId: string | null;
};
export const PAYMENT_PROOF_RESTORE_MESSAGE = 'La app se recargó mientras seleccionabas el comprobante. Debes volver a elegir el archivo antes de generar el pedido.';

export const allowedPaymentProofExtensions = new Set(['pdf', 'jpg', 'jpeg', 'png', 'webp', 'heic', 'heif']);
export const canCloseQuotationSale = (
    canConvertAnyQuotation: boolean,
    actorId: string | null | undefined,
    quotationSellerId: string | null | undefined
) => quotationSellerId === actorId || canConvertAnyQuotation;
export const isQuotationConverted = (quotation: any) =>
    Boolean(quotation?.has_order || quotation?.linked_order_id || quotation?.status === 'approved');

export const getSellerDisplayName = (sellerProfile: SellerOption | null | undefined) => {
    const fullName = String(sellerProfile?.full_name || '').trim();
    if (fullName) return fullName;

    const email = String(sellerProfile?.email || '').trim();
    if (email) {
        const [emailName] = email.split('@');
        return String(emailName || email).trim().toUpperCase() || 'Vendedor';
    }

    return 'Vendedor';
};

export const buildProfileSellerOption = (profileRow: {
    id: string;
    full_name: string | null;
    email: string | null;
    role: string | null;
    status: string | null;
}): SellerOption => ({
    key: `profile:${profileRow.id}`,
    source: 'profile',
    id: profileRow.id,
    full_name: profileRow.full_name || null,
    email: profileRow.email || null,
    role: profileRow.role || null,
    status: profileRow.status || null,
    linked_profile_id: profileRow.id,
    active: profileRow.status === 'active',
});

export const buildDirectorySellerOption = (sellerRow: QuotationSellerDirectoryRow): SellerOption => ({
    key: `directory:${sellerRow.id}`,
    source: 'directory',
    id: sellerRow.id,
    full_name: sellerRow.name || null,
    email: sellerRow.email || null,
    role: 'external',
    status: sellerRow.active ? 'active' : 'inactive',
    linked_profile_id: sellerRow.linked_profile_id || null,
    active: sellerRow.active,
});

export const normalizeSuggestionValue = (value: unknown) => String(value || '').trim().toLowerCase();

export const getSuggestionMatchPriority = (
    product: { sku?: string | null; name?: string | null },
    searchValue: string,
    field: 'code' | 'detail'
) => {
    const query = normalizeSuggestionValue(searchValue);
    const primaryValue = normalizeSuggestionValue(field === 'code' ? product?.sku : product?.name);

    if (!query || !primaryValue) return 99;
    if (primaryValue === query) return 0;
    if (primaryValue.startsWith(query)) return 1;
    if (primaryValue.includes(query)) return 2;
    return 99;
};

export const getSuggestionMatchLabel = (
    product: { sku?: string | null; name?: string | null },
    searchValue: string,
    field: 'code' | 'detail'
) => {
    const priority = getSuggestionMatchPriority(product, searchValue, field);
    if (priority === 0) return 'Exacto';
    if (priority === 1) return 'Prefijo';
    return 'Parcial';
};

export const sortSuggestionResults = (
    products: any[],
    searchValue: string,
    field: 'code' | 'detail'
) => {
    return [...products].sort((left, right) => {
        const leftPriority = getSuggestionMatchPriority(left, searchValue, field);
        const rightPriority = getSuggestionMatchPriority(right, searchValue, field);
        if (leftPriority !== rightPriority) return leftPriority - rightPriority;

        const leftPrimary = normalizeSuggestionValue(field === 'code' ? left?.sku : left?.name);
        const rightPrimary = normalizeSuggestionValue(field === 'code' ? right?.sku : right?.name);
        if (leftPrimary.length !== rightPrimary.length) return leftPrimary.length - rightPrimary.length;

        return leftPrimary.localeCompare(rightPrimary, 'es');
    });
};

export const getFilteredSuggestionResults = (
    products: any[],
    searchValue: string,
    field: 'code' | 'detail'
) => {
    const sorted = sortSuggestionResults(products, searchValue, field);
    const exactMatches = sorted.filter((product) => getSuggestionMatchPriority(product, searchValue, field) === 0);

    if (exactMatches.length > 0) {
        return exactMatches;
    }

    return sorted;
};

export type PaymentProofModalDraft = {
    quotationId: string;
    actorId: string;
    updatedAt: string;
};

// Cuantos clientes muestra el selector por busqueda.
export const CLIENT_SELECTOR_LIMIT = 50;

export const withTimeout = async <T,>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> => {
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error(message)), timeoutMs);
    });

    try {
        return await Promise.race([promise, timeoutPromise]);
    } finally {
        if (timeoutId) clearTimeout(timeoutId);
    }
};

export const notifyApprovalPush = async (approvalId: string) => {
    try {
        const { error } = await supabase.functions.invoke('send-approval-push', {
            body: {
                approval_id: approvalId,
                icon: import.meta.env.VITE_COMPANY_LOGO || '/logo_megagen.png'
            }
        });
        if (error) {
            console.warn('No se pudo disparar push de aprobación:', error.message);
        }
    } catch (error: any) {
        console.warn('Error inesperado enviando push de aprobación:', error?.message || error);
    }
};

/** Celular chileno en el formato que espera wa.me (56 + 9 digitos), o null si no es valido. */
export const normalizePhoneForWhatsapp = (raw: string | null | undefined): string | null => {
    const digits = String(raw || '').replace(/\D/g, '');
    if (!digits) return null;
    if (digits.startsWith('569') && digits.length >= 11) return digits;
    if (digits.startsWith('56') && digits.length >= 10) return digits;
    if (digits.startsWith('9') && digits.length === 9) return `56${digits}`;
    return null;
};

export const getQuotationStatusStyles = (status: string) => {
    switch (status) {
        case 'approved': return 'bg-green-50 text-green-700 border-green-100';
        case 'sent': return 'bg-blue-50 text-blue-700 border-blue-100';
        case 'draft': return 'bg-gray-50 text-gray-700 border-gray-100';
        default: return 'bg-red-50 text-red-700 border-red-100';
    }
};

export const getQuotationStatusLabel = (status: string) => {
    switch (status) {
        case 'approved': return 'Aprobada';
        case 'sent': return 'Enviada';
        case 'draft': return 'Borrador';
        default: return 'Rechazada';
    }
};
