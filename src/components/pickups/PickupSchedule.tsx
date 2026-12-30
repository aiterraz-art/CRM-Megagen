import { useState } from 'react';
import { supabase } from '../../services/supabase';
import { chileToday } from '../../utils/dispatch';
import { ClientPickup, PICKUP_REASONS, PickupReason } from '../../utils/pickups';
import { notify } from '../../utils/feedback';
import Modal from '../logistics/Modal';
import { fieldClass, labelClass, primaryButton, secondaryButton } from '../logistics/ui';
import ClientPicker from './ClientPicker';

export type DriverOption = { id: string; name: string };

/** Oficina: programa un retiro o edita uno que el repartidor aun no completa. */
const PickupSchedule = ({ pickup, drivers, onClose, onSaved }: { pickup: ClientPickup | null; drivers: DriverOption[]; onClose: () => void; onSaved: () => void }) => {
    // El id se fija al abrir: si se pierde la respuesta y se reintenta, no se duplica.
    const [id] = useState(() => pickup?.id || crypto.randomUUID());
    const [values, setValues] = useState({
        driverId: pickup?.driver_id || (drivers.length === 1 ? drivers[0].id : ''),
        clientId: pickup?.client_id || null,
        clientName: pickup?.client_name || '',
        clientRut: pickup?.client_rut || '',
        clientAddress: pickup?.client_address || '',
        clientPhone: pickup?.client_phone || '',
        reason: (pickup?.reason || '') as PickupReason | '',
        reasonDetail: pickup?.reason_detail || '',
        productsDescription: pickup?.products_description || '',
        documentReference: pickup?.document_reference || '',
        scheduledFor: pickup?.scheduled_for || chileToday(),
        note: pickup?.schedule_note || '',
    });
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const update = (changes: Partial<typeof values>) => setValues((prev) => ({ ...prev, ...changes }));

    const save = async (event: React.FormEvent) => {
        event.preventDefault();
        const problem = !values.clientName.trim() ? 'Indica la razón social del cliente.'
            : !values.clientAddress.trim() ? 'Indica la dirección del retiro.'
                : !values.driverId ? 'Elige el repartidor.'
                    : !values.scheduledFor ? 'Elige la fecha.'
                        : !values.reason ? 'Elige el motivo.'
                            : values.reason === 'other' && !values.reasonDetail.trim() ? 'Describe el motivo.' : null;
        if (problem) {
            setError(problem);
            return;
        }
        setSaving(true);
        setError(null);
        const { error: saveError } = await supabase.rpc('schedule_client_pickup', {
            p_id: id,
            p_driver_id: values.driverId,
            p_client_id: values.clientId,
            p_client_name: values.clientName.trim(),
            p_client_rut: values.clientRut.trim() || null,
            p_client_address: values.clientAddress.trim(),
            p_client_phone: values.clientPhone.trim() || null,
            p_reason: values.reason,
            p_reason_detail: values.reasonDetail.trim() || null,
            p_products_description: values.productsDescription.trim() || null,
            p_document_reference: values.documentReference.trim() || null,
            p_scheduled_for: values.scheduledFor,
            p_schedule_note: values.note.trim() || null,
        });
        setSaving(false);
        if (saveError) {
            setError(saveError.message);
            return;
        }
        notify.success(pickup ? 'Retiro actualizado.' : 'Retiro programado. El repartidor lo verá en su ruta.');
        onSaved();
    };

    return (
        <Modal
            title={pickup ? `Editar retiro #${pickup.folio}` : 'Programar retiro'}
            onClose={onClose}
            footer={<>
                <button type="button" onClick={onClose} className={secondaryButton}>Volver</button>
                <button type="submit" form="pickup-schedule" disabled={saving} className={primaryButton}>{saving ? 'Guardando...' : pickup ? 'Guardar cambios' : 'Programar'}</button>
            </>}
        >
            <form id="pickup-schedule" onSubmit={save} className="space-y-4">
                <ClientPicker value={values} onChange={update} />
                <div className="grid gap-4 sm:grid-cols-2">
                    <label className={`${labelClass} sm:col-span-2`}>Dirección del retiro
                        <input value={values.clientAddress} onChange={(event) => update({ clientAddress: event.target.value })} className={fieldClass} />
                    </label>
                    <label className={labelClass}>Teléfono <span className="font-medium text-gray-500">(opcional)</span>
                        <input type="tel" value={values.clientPhone} onChange={(event) => update({ clientPhone: event.target.value })} className={fieldClass} />
                    </label>
                    <label className={labelClass}>RUT <span className="font-medium text-gray-500">(opcional)</span>
                        <input value={values.clientRut} onChange={(event) => update({ clientRut: event.target.value })} className={fieldClass} />
                    </label>
                    <label className={labelClass}>Repartidor
                        <select value={values.driverId} onChange={(event) => update({ driverId: event.target.value })} className={fieldClass}>
                            <option value="">Elige un repartidor</option>
                            {drivers.map((driver) => <option key={driver.id} value={driver.id}>{driver.name}</option>)}
                        </select>
                    </label>
                    <label className={labelClass}>Fecha
                        <input type="date" value={values.scheduledFor} onChange={(event) => update({ scheduledFor: event.target.value })} className={fieldClass} />
                    </label>
                    <label className={labelClass}>Motivo
                        <select value={values.reason} onChange={(event) => update({ reason: event.target.value as PickupReason })} className={fieldClass}>
                            <option value="">Elige un motivo</option>
                            {PICKUP_REASONS.map((reason) => <option key={reason.value} value={reason.value}>{reason.label}</option>)}
                        </select>
                    </label>
                    <label className={labelClass}>Factura o pedido <span className="font-medium text-gray-500">(opcional)</span>
                        <input value={values.documentReference} onChange={(event) => update({ documentReference: event.target.value })} className={fieldClass} />
                    </label>
                </div>
                <label className={labelClass}>Detalle del motivo {values.reason !== 'other' && <span className="font-medium text-gray-500">(opcional)</span>}
                    <textarea rows={2} value={values.reasonDetail} onChange={(event) => update({ reasonDetail: event.target.value })} className={`${fieldClass} resize-none`} />
                </label>
                <label className={labelClass}>Productos a retirar <span className="font-medium text-gray-500">(opcional)</span>
                    <textarea rows={2} value={values.productsDescription} onChange={(event) => update({ productsDescription: event.target.value })} className={`${fieldClass} resize-none`} />
                </label>
                <label className={labelClass}>Indicaciones para el repartidor <span className="font-medium text-gray-500">(opcional)</span>
                    <textarea rows={2} value={values.note} onChange={(event) => update({ note: event.target.value })} className={`${fieldClass} resize-none`} />
                </label>
                {error && <p role="alert" className="rounded-xl border border-red-100 bg-red-50 px-4 py-3 text-sm font-bold text-red-700">{error}</p>}
            </form>
        </Modal>
    );
};

export default PickupSchedule;
