export type PickupStatus = 'scheduled' | 'in_transit' | 'completed' | 'cancelled';
export type PickupReason = 'wrong_product' | 'defective' | 'expired' | 'size_change' | 'kit_return' | 'client_withdraws' | 'other';

export type ClientPickup = {
    id: string;
    folio: number;
    status: PickupStatus;
    origin: 'driver' | 'office';
    driver_id: string;
    client_id: string | null;
    client_name: string;
    client_rut: string | null;
    client_address: string | null;
    client_phone: string | null;
    reason: PickupReason;
    reason_detail: string | null;
    products_description: string | null;
    document_reference: string | null;
    delivered_by_name: string | null;
    photo_paths: string[];
    scheduled_for: string | null;
    schedule_note: string | null;
    picked_up_at: string | null;
    lat: number | null;
    lng: number | null;
    created_by: string | null;
    created_at: string;
    received_by: string | null;
    received_at: string | null;
    reception_note: string | null;
    cancelled_at: string | null;
    cancellation_reason: string | null;
};

export const PICKUP_PHOTOS_BUCKET = 'pickup-photos';
export const MAX_PICKUP_PHOTOS = 5;

export const PICKUP_REASONS: { value: PickupReason; label: string }[] = [
    { value: 'wrong_product', label: 'Producto equivocado' },
    { value: 'defective', label: 'Producto defectuoso' },
    { value: 'expired', label: 'Producto vencido' },
    { value: 'size_change', label: 'Cambio de medida' },
    { value: 'kit_return', label: 'Devolución de kit' },
    { value: 'client_withdraws', label: 'Cliente desiste de la compra' },
    { value: 'other', label: 'Otro motivo' },
];

export const pickupReasonLabel = (reason: string | null | undefined) =>
    PICKUP_REASONS.find((item) => item.value === reason)?.label || 'Sin motivo';

export const PICKUP_STATUS: Record<PickupStatus, { label: string; className: string }> = {
    scheduled: { label: 'Programado', className: 'bg-amber-50 text-amber-700 border-amber-100' },
    in_transit: { label: 'En tránsito', className: 'bg-indigo-50 text-indigo-700 border-indigo-100' },
    completed: { label: 'Finalizado', className: 'bg-emerald-50 text-emerald-700 border-emerald-100' },
    cancelled: { label: 'Cancelado', className: 'bg-slate-50 text-slate-500 border-slate-200' },
};

export type PickupFormValues = {
    clientId: string | null;
    clientName: string;
    clientRut: string;
    clientAddress: string;
    deliveredByName: string;
    reason: PickupReason | '';
    reasonDetail: string;
    productsDescription: string;
    documentReference: string;
};

/** Primer dato que falta, en el orden en que aparece en el formulario; null si esta completo. */
export const validatePickup = (values: PickupFormValues, photoCount: number): string | null => {
    if (!values.clientName.trim()) return 'Indica la razón social del cliente.';
    if (!values.deliveredByName.trim()) return 'Indica el nombre de quien entrega.';
    if (!values.reason) return 'Elige el motivo de la devolución.';
    if (values.reason === 'other' && !values.reasonDetail.trim()) return 'Describe el motivo de la devolución.';
    if (photoCount < 1) return 'Agrega al menos una foto de los productos.';
    if (photoCount > MAX_PICKUP_PHOTOS) return `Puedes adjuntar hasta ${MAX_PICKUP_PHOTOS} fotos.`;
    return null;
};
