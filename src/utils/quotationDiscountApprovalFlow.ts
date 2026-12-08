import { supabase } from '../services/supabase';
import { buildDiscountApprovalRequestedItems, type DiscountApprovalPaymentProof } from './discountApproval';

export const SELLER_MAX_DISCOUNT_PCT = 5;
const PAYMENT_PROOFS_BUCKET = 'payment-proofs';

const toNumber = (value: unknown) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
};

export const getQuotationMaxDiscountPct = (items: any[]) => {
    return (Array.isArray(items) ? items : []).reduce((max, item) => {
        const explicitDiscount = toNumber(item?.discount ?? item?.discountPct);
        const listPrice = toNumber(item?.price);
        const netPrice = toNumber(item?.net_price ?? item?.netPrice ?? item?.price);
        const derivedDiscount = listPrice > 0 ? ((listPrice - netPrice) / listPrice) * 100 : 0;
        return Math.max(max, Number(Math.max(explicitDiscount, derivedDiscount).toFixed(2)));
    }, 0);
};

const quotationRequiresDiscountApproval = (quotation: any) => Boolean(
    quotation?.client?.requires_discount_approval
    ?? quotation?.clients?.requires_discount_approval
    ?? quotation?.requires_discount_approval
);

export const fetchLatestDiscountApproval = async (quotationId: string) => {
    const { data, error } = await supabase
        .from('approval_requests')
        .select('id, entity_id, status, approval_type, requested_at, payload')
        .eq('module', 'sales')
        .eq('approval_type', 'extra_discount')
        .eq('entity_id', quotationId)
        .order('requested_at', { ascending: false })
        .limit(1)
        .maybeSingle();

    if (error) throw error;
    return data || null;
};

/**
 * Una solicitud solo cubre la version de la cotizacion que se envio a autorizar: si los items
 * cambiaron despues (items_updated_at lo mantiene un trigger), hay que pedir una nueva.
 * La base aplica la misma regla en convert_quotation_to_order.
 */
export const isDiscountApprovalCurrent = (approval: any, quotation: any) => {
    const itemsUpdatedAt = Date.parse(String(quotation?.items_updated_at || ''));
    if (!Number.isFinite(itemsUpdatedAt)) return true;
    const requestedAt = Date.parse(String(approval?.requested_at || ''));
    return Number.isFinite(requestedAt) && requestedAt >= itemsUpdatedAt;
};

export type DiscountApprovalRequestStatus = 'new_request' | 'rejected' | 'outdated';

type ApprovalReasonContext = {
    quotation: any;
    status: DiscountApprovalRequestStatus;
    maxDiscountPct: number;
    limitPct: number;
};

type EnsureDiscountApprovalParams = {
    quotation: any;
    requesterId: string;
    sellerName: string | null | undefined;
    sellerEmail: string | null | undefined;
    requestReasonProvider: (context: ApprovalReasonContext) => Promise<string | null>;
    onApprovalCreated?: (approvalId: string) => void;
    latestApproval?: any;
    limitPct?: number;
    // Sube el comprobante de pago (clientes sin credito) justo antes de crear la solicitud,
    // para que el pedido se genere solo al aprobarla.
    paymentProofProvider?: () => Promise<{ path: string; name: string; mimeType: string } | null>;
};

type EnsureDiscountApprovalResult = {
    allowed: boolean;
    action: 'not_required' | 'approved' | 'pending' | 'requested' | 'cancelled';
    message?: string;
    approval?: any;
};

export const ensureDiscountApprovalBeforeOrderConversion = async ({
    quotation,
    requesterId,
    sellerName,
    sellerEmail,
    requestReasonProvider,
    onApprovalCreated,
    latestApproval,
    limitPct = SELLER_MAX_DISCOUNT_PCT,
    paymentProofProvider,
}: EnsureDiscountApprovalParams): Promise<EnsureDiscountApprovalResult> => {
    const maxDiscountPct = getQuotationMaxDiscountPct(quotation?.items || []);
    const requiresDiscountApproval = quotationRequiresDiscountApproval(quotation);
    if (!requiresDiscountApproval) {
        return { allowed: true, action: 'not_required' };
    }

    const effectiveLimitPct = limitPct;
    if (maxDiscountPct <= effectiveLimitPct) {
        return { allowed: true, action: 'not_required' };
    }

    const currentApproval = latestApproval === undefined
        ? await fetchLatestDiscountApproval(quotation.id)
        : latestApproval;

    const approvalIsCurrent = currentApproval ? isDiscountApprovalCurrent(currentApproval, quotation) : false;

    if (currentApproval?.status === 'approved' && approvalIsCurrent) {
        return { allowed: true, action: 'approved', approval: currentApproval };
    }

    if (currentApproval?.status === 'pending' && approvalIsCurrent) {
        return {
            allowed: false,
            action: 'pending',
            approval: currentApproval,
            message: 'Esta cotización ya tiene una aprobación de descuento pendiente. Cuando sea aprobada, el pedido se generará automáticamente.',
        };
    }

    const requestReason = await requestReasonProvider({
        quotation,
        status: currentApproval && !approvalIsCurrent
            ? 'outdated'
            : currentApproval?.status === 'rejected' ? 'rejected' : 'new_request',
        maxDiscountPct,
        limitPct: effectiveLimitPct,
    });

    if (!requestReason) {
        return {
            allowed: false,
            action: 'cancelled',
        };
    }

    const requestedItems = buildDiscountApprovalRequestedItems(quotation?.items || [], effectiveLimitPct);
    const uploadedProof = paymentProofProvider ? await paymentProofProvider() : null;
    const paymentProof: DiscountApprovalPaymentProof | null = uploadedProof
        ? { path: uploadedProof.path, name: uploadedProof.name, mime_type: uploadedProof.mimeType }
        : null;
    const { data: approvalRow, error: approvalError } = await supabase
        .from('approval_requests')
        .insert({
            module: 'sales',
            entity_id: quotation.id,
            requester_id: requesterId,
            approval_type: 'extra_discount',
            payload: {
                quotation_id: quotation.id,
                folio: quotation?.folio || null,
                client_name: quotation?.client_name || quotation?.client?.name || null,
                max_discount_pct: Number(maxDiscountPct.toFixed(2)),
                limit_pct: effectiveLimitPct,
                total_amount: Number(quotation?.total_amount || 0),
                request_reason: requestReason,
                seller_name: sellerName || quotation?.seller_name || null,
                seller_email: sellerEmail || quotation?.seller_email || null,
                requested_items: requestedItems,
                payment_proof: paymentProof,
            },
            status: 'pending',
        } as any)
        .select('id, entity_id, status, approval_type, requested_at, payload')
        .single();

    if (approvalError) {
        if (paymentProof) {
            void supabase.storage.from(PAYMENT_PROOFS_BUCKET).remove([paymentProof.path]);
        }
        throw approvalError;
    }
    if (approvalRow?.id && onApprovalCreated) {
        onApprovalCreated(approvalRow.id);
    }

    return {
        allowed: false,
        action: 'requested',
        approval: approvalRow,
        message: currentApproval?.status === 'rejected' || (currentApproval && !approvalIsCurrent)
            ? 'Se envió una nueva solicitud de autorización de descuento. Cuando sea aprobada, el pedido se generará y enviará a facturación automáticamente.'
            : 'Se envió la solicitud de autorización de descuento. Cuando sea aprobada, el pedido se generará y enviará a facturación automáticamente.',
    };
};
