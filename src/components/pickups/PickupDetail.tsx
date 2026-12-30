import { ReactNode, useState } from 'react';
import { MapPin } from 'lucide-react';
import { supabase } from '../../services/supabase';
import { formatDateOnly, formatDateTime } from '../../utils/dispatch';
import { ClientPickup, PICKUP_STATUS, pickupReasonLabel } from '../../utils/pickups';
import { notify } from '../../utils/feedback';
import Modal from '../logistics/Modal';
import { badgeClass, dangerButton, fieldClass, labelClass, primaryButton, secondaryButton } from '../logistics/ui';
import PickupPhotos from './PickupPhotos';

type PickupDetailProps = {
    pickup: ClientPickup;
    nameOf: (id: string | null) => string;
    canManage: boolean;
    canReceive: boolean;
    onClose: () => void;
    onEdit: () => void;
    onChanged: () => void;
};

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
    <div className="grid gap-0.5 py-2 sm:grid-cols-[11rem_1fr] sm:gap-4">
        <dt className="text-sm font-medium text-gray-500">{label}</dt>
        <dd className="min-w-0 whitespace-pre-line break-words text-sm font-bold text-gray-900">{children || '—'}</dd>
    </div>
);

const PickupDetail = ({ pickup, nameOf, canManage, canReceive, onClose, onEdit, onChanged }: PickupDetailProps) => {
    const [action, setAction] = useState<'receive' | 'cancel' | null>(null);
    const [note, setNote] = useState('');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const status = PICKUP_STATUS[pickup.status];
    const canCancel = canManage && (pickup.status === 'scheduled' || pickup.status === 'in_transit');

    const confirm = async () => {
        if (action === 'cancel' && !note.trim()) {
            setError('Indica por qué se cancela.');
            return;
        }
        setSaving(true);
        setError(null);
        const { error: actionError } = action === 'receive'
            ? await supabase.rpc('receive_client_pickup', { p_id: pickup.id, p_note: note.trim() || null })
            : await supabase.rpc('cancel_client_pickup', { p_id: pickup.id, p_reason: note.trim() });
        setSaving(false);
        if (actionError) {
            setError(actionError.message);
            return;
        }
        notify.success(action === 'receive' ? 'Recepción confirmada. El retiro quedó finalizado.' : 'Retiro cancelado.');
        onChanged();
    };

    const closeAction = () => {
        setAction(null);
        setNote('');
        setError(null);
    };

    return (
        <Modal
            title={`Retiro #${pickup.folio}`}
            subtitle={<span className={`${badgeClass} ${status.className}`}>{status.label}</span>}
            onClose={onClose}
            footer={action ? (
                <>
                    <button type="button" onClick={closeAction} disabled={saving} className={secondaryButton}>Volver</button>
                    <button type="button" onClick={confirm} disabled={saving} className={action === 'cancel' ? dangerButton : primaryButton}>{saving ? 'Guardando...' : action === 'receive' ? 'Confirmar recepción' : 'Cancelar retiro'}</button>
                </>
            ) : (
                <>
                    {canCancel && <button type="button" onClick={() => setAction('cancel')} className={dangerButton}>Cancelar retiro</button>}
                    {canManage && pickup.status === 'scheduled' && <button type="button" onClick={onEdit} className={secondaryButton}>Editar</button>}
                    {canReceive && pickup.status === 'in_transit' && <button type="button" onClick={() => setAction('receive')} className={primaryButton}>Confirmar recepción</button>}
                </>
            )}
        >
            {action ? (
                <div className="space-y-4">
                    <p className="text-sm font-medium text-gray-700">
                        {action === 'receive' ? 'Confirmas que los productos llegaron. El retiro queda finalizado y el stock no cambia.' : 'El retiro quedará cancelado y el repartidor dejará de verlo como pendiente.'}
                    </p>
                    <label className={labelClass}>{action === 'receive' ? 'Observación' : 'Motivo de la cancelación'} {action === 'receive' && <span className="font-medium text-gray-500">(opcional)</span>}
                        <textarea autoFocus rows={3} value={note} onChange={(event) => setNote(event.target.value)} className={`${fieldClass} resize-none`} />
                    </label>
                    {error && <p role="alert" className="rounded-xl border border-red-100 bg-red-50 px-4 py-3 text-sm font-bold text-red-700">{error}</p>}
                </div>
            ) : (
                <div className="space-y-5">
                    <PickupPhotos paths={pickup.photo_paths || []} />
                    <dl className="divide-y divide-gray-100">
                        <Row label="Razón social">{pickup.client_name}</Row>
                        <Row label="RUT">{pickup.client_rut}</Row>
                        <Row label="Dirección">{pickup.client_address}</Row>
                        <Row label="Teléfono">{pickup.client_phone}</Row>
                        <Row label="Motivo">{pickupReasonLabel(pickup.reason)}{pickup.reason_detail ? `\n${pickup.reason_detail}` : ''}</Row>
                        <Row label="Productos">{pickup.products_description}</Row>
                        <Row label="Factura o pedido">{pickup.document_reference}</Row>
                        <Row label="Repartidor">{nameOf(pickup.driver_id)}</Row>
                        {pickup.origin === 'office' && <Row label="Programado">{`${formatDateOnly(pickup.scheduled_for)}, por ${nameOf(pickup.created_by)}${pickup.schedule_note ? `\n${pickup.schedule_note}` : ''}`}</Row>}
                        {pickup.picked_up_at && <Row label="Entregó">{pickup.delivered_by_name}</Row>}
                        {pickup.picked_up_at && <Row label="Retirado">{formatDateTime(pickup.picked_up_at)}</Row>}
                        {pickup.picked_up_at && (
                            <Row label="Ubicación">
                                {pickup.lat !== null && pickup.lng !== null
                                    ? <a href={`https://www.google.com/maps/search/?api=1&query=${pickup.lat},${pickup.lng}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-indigo-700 underline"><MapPin size={14} /> Ver en el mapa</a>
                                    : 'Sin GPS'}
                            </Row>
                        )}
                        {pickup.received_at && <Row label="Recepción">{`${formatDateTime(pickup.received_at)}, por ${nameOf(pickup.received_by)}${pickup.reception_note ? `\n${pickup.reception_note}` : ''}`}</Row>}
                        {pickup.cancelled_at && <Row label="Cancelado">{`${formatDateTime(pickup.cancelled_at)}\n${pickup.cancellation_reason || ''}`}</Row>}
                    </dl>
                </div>
            )}
        </Modal>
    );
};

export default PickupDetail;
