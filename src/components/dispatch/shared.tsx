import { supabase } from '../../services/supabase';
import { ID_FILTER_CHUNK_SIZE, chunkArray } from '../../utils/chunk';
import { badgeClass } from '../logistics/ui';

export type Driver = { id: string; name: string };

/** Datos del pedido que la oficina revisa antes de despachar. */
export type OrderFlow = {
    order_status: string | null;
    quotation_folio: number | null;
    quotation_status: string | null;
    payment_email_status: string | null;
    payment_proof_path: string | null;
};

export type QueueItem = {
    id: string;
    batch_id: string;
    order_id: string;
    assigned_driver_id: string | null;
    invoice_number: string;
    client_rut_input: string;
    order_folio_input: string;
    client_name_snapshot: string;
    client_address_snapshot: string | null;
    client_comuna_snapshot: string | null;
    client_office_snapshot: string | null;
    client_phone_snapshot: string | null;
    client_lat_snapshot: number | null;
    client_lng_snapshot: number | null;
    address_source: string | null;
    seller_name_snapshot: string | null;
    seller_email_snapshot: string | null;
    order_total_snapshot: number | null;
    imported_at: string;
    notes: string | null;
    attempt_count: number;
    last_failure_reason: string | null;
    last_failure_at: string | null;
} & OrderFlow;

export type RouteSummary = {
    id: string;
    name: string;
    driver_id: string | null;
    status: 'draft' | 'in_progress' | 'completed';
    dispatch_date: string;
    created_at: string;
    total: number;
    pending: number;
    delivered: number;
    failed: number;
};

export const DELIVERY_PROOFS_BUCKET = import.meta.env.VITE_DELIVERY_PROOFS_BUCKET || 'evidence-photos';

export const cleanText = (value: unknown) =>
    String(value ?? '').trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export const fetchRowsByIds = async <T,>(
    ids: string[],
    query: (chunk: string[]) => PromiseLike<{ data: T[] | null; error: any }>
): Promise<T[]> => {
    const results = await Promise.all(chunkArray(ids, ID_FILTER_CHUNK_SIZE).map(query));
    const failed = results.find((result) => result.error);
    if (failed) throw failed.error;
    return results.flatMap((result) => result.data || []);
};

const EMPTY_FLOW: OrderFlow = { order_status: null, quotation_folio: null, quotation_status: null, payment_email_status: null, payment_proof_path: null };

export const fetchQueue = async (): Promise<QueueItem[]> => {
    const { data, error } = await supabase.from('dispatch_queue_items').select('*').eq('status', 'queued').order('imported_at', { ascending: false }).order('id');
    if (error) throw error;
    const items = data || [];
    const orders = await fetchRowsByIds<any>(items.map((item) => item.order_id), (ids) =>
        supabase.from('orders').select('id, status, payment_email_status, payment_proof_path, quotation_id').in('id', ids));
    const quotationIds = Array.from(new Set(orders.map((order) => order.quotation_id).filter(Boolean))) as string[];
    const quotations = new Map((await fetchRowsByIds<any>(quotationIds, (ids) => supabase.from('quotations').select('id, folio, status').in('id', ids))).map((row) => [row.id, row]));
    const flows = new Map<string, OrderFlow>(orders.map((order) => {
        const quotation = quotations.get(order.quotation_id);
        return [order.id, {
            order_status: order.status,
            quotation_folio: quotation?.folio ?? null,
            quotation_status: quotation?.status ?? null,
            payment_email_status: order.payment_email_status,
            payment_proof_path: order.payment_proof_path,
        }];
    }));
    return items.map((item) => ({ ...item, ...(flows.get(item.order_id) || EMPTY_FLOW) }));
};

const STATUS_LABELS: Record<string, string> = {
    draft: 'Borrador', sent: 'Enviada', approved: 'Aprobada', rejected: 'Rechazada', completed: 'Completado', cancelled: 'Cancelado', pending: 'Pendiente',
};
const label = (value: string | null, fallback: string) => (value ? STATUS_LABELS[value.toLowerCase()] || value.replace(/_/g, ' ') : fallback);

const TONES = {
    slate: 'bg-slate-50 text-slate-700 border-slate-200',
    amber: 'bg-amber-50 text-amber-800 border-amber-100',
    emerald: 'bg-emerald-50 text-emerald-800 border-emerald-100',
    rose: 'bg-rose-50 text-rose-800 border-rose-100',
    indigo: 'bg-indigo-50 text-indigo-800 border-indigo-100',
};

const paymentStage = (row: OrderFlow): [string, keyof typeof TONES] => {
    if (row.payment_proof_path) return ['Comprobante cargado', 'emerald'];
    switch ((row.payment_email_status || '').toLowerCase()) {
        case 'pending': return ['Pago pendiente', 'amber'];
        case 'sent': return ['Cobro enviado', 'indigo'];
        case 'failed': return ['Cobro con error', 'rose'];
        default: return ['Sin comprobante', 'slate'];
    }
};

export const OrderFlowPills = ({ row }: { row: OrderFlow }) => {
    const [payment, tone] = paymentStage(row);
    return (
        <div className="flex flex-wrap gap-2">
            <span className={`${badgeClass} ${TONES.slate}`}>Cotización {row.quotation_folio ? `#${row.quotation_folio}` : ''} {label(row.quotation_status, 'sin registro')}</span>
            <span className={`${badgeClass} ${row.order_status === 'cancelled' ? TONES.rose : TONES.slate}`}>Pedido {label(row.order_status, 'sin registro')}</span>
            <span className={`${badgeClass} ${TONES[tone]}`}>{payment}</span>
        </div>
    );
};

export const errorText = (error: any, fallback: string) => error?.message || fallback;
