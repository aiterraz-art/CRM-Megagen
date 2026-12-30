import { useState } from 'react';
import { ArrowLeft, RefreshCw } from 'lucide-react';
import { useUser } from '../../contexts/UserContext';
import { usePersistentFormState } from '../../hooks/usePersistentFormState';
import { submitFieldRecord } from '../../services/deliveryOutbox';
import { ClientPickup, MAX_PICKUP_PHOTOS, PICKUP_REASONS, PickupFormValues, PickupReason, validatePickup } from '../../utils/pickups';
import { notify } from '../../utils/feedback';
import PhotoInput from '../logistics/PhotoInput';
import { useFieldGps } from '../logistics/useFieldGps';
import { fieldClass, labelClass } from '../logistics/ui';
import ClientPicker from './ClientPicker';

type FormState = PickupFormValues & { openedPicker: boolean };

const initialValues = (scheduled: ClientPickup | null): FormState => ({
    clientId: scheduled?.client_id || null,
    clientName: scheduled?.client_name || '',
    clientRut: scheduled?.client_rut || '',
    clientAddress: scheduled?.client_address || '',
    deliveredByName: '',
    reason: scheduled?.reason || '',
    reasonDetail: scheduled?.reason_detail || '',
    productsDescription: scheduled?.products_description || '',
    documentReference: scheduled?.document_reference || '',
    openedPicker: false,
});

/** Formulario del repartidor: retiro nuevo, o el cierre en terreno de uno programado. */
const PickupForm = ({ scheduled, onDone, onCancel }: { scheduled: ClientPickup | null; onDone: () => void; onCancel: () => void }) => {
    const { profile } = useUser();
    const gps = useFieldGps();
    const [values, setValues, draft] = usePersistentFormState<FormState>(
        profile?.id ? `pickup_form:${profile.id}:${scheduled?.id || 'new'}` : null,
        () => initialValues(scheduled)
    );
    const [photos, setPhotos] = useState<File[]>([]);
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const update = (changes: Partial<FormState>) => setValues((prev) => ({ ...prev, ...changes }));

    const submit = async () => {
        const problem = gps.status === 'searching' ? 'Espera un momento: estamos obteniendo tu ubicación.' : validatePickup(values, photos.length);
        if (problem) {
            setError(problem);
            return;
        }
        setSubmitting(true);
        setError(null);
        try {
            const common = {
                p_delivered_by_name: values.deliveredByName.trim(),
                p_reason: values.reason,
                p_reason_detail: values.reasonDetail.trim() || null,
                p_products_description: values.productsDescription.trim() || null,
                p_lat: gps.point?.lat ?? null,
                p_lng: gps.point?.lng ?? null,
                p_accuracy_m: gps.point?.accuracy ?? null,
            };
            const result = await submitFieldRecord({
                kind: scheduled ? 'pickup_complete' : 'pickup_create',
                targetId: scheduled?.id || crypto.randomUUID(),
                label: `Retiro en ${values.clientName.trim()}`,
                photos,
                payload: scheduled ? common : {
                    ...common,
                    p_client_id: values.clientId,
                    p_client_name: values.clientName.trim(),
                    p_client_rut: values.clientRut.trim() || null,
                    p_client_address: values.clientAddress.trim() || null,
                    p_document_reference: values.documentReference.trim() || null,
                },
            });
            draft.clear();
            if (result === 'queued') notify.warning('Sin señal: el retiro quedó guardado en el teléfono y se enviará solo.');
            else notify.success('Retiro registrado. Facturación confirmará la recepción.');
            onDone();
        } catch (submitError: any) {
            setError(submitError?.message || 'No se pudo registrar el retiro. Intenta de nuevo.');
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <div translate="no" className="notranslate mx-auto max-w-2xl space-y-4 pb-24">
            <button type="button" onClick={onCancel} className="inline-flex items-center gap-2 rounded-2xl border border-gray-200 bg-white px-4 py-3 text-sm font-bold text-gray-700"><ArrowLeft size={16} /> Volver</button>
            <div className="space-y-5 rounded-[2rem] border border-gray-100 bg-white p-5 shadow-sm sm:p-6">
                <h1 className="text-xl font-black text-gray-900">{scheduled ? 'Completar retiro' : 'Registrar retiro'}</h1>
                {scheduled?.schedule_note && <p className="whitespace-pre-line break-words rounded-xl bg-amber-50 px-4 py-3 text-sm font-bold text-amber-900">{scheduled.schedule_note}</p>}

                <ClientPicker value={values} onChange={update} disabled={Boolean(scheduled) || submitting} />
                {!values.clientId && !scheduled && (
                    <div className="grid gap-4 sm:grid-cols-2">
                        <label className={labelClass}>RUT <span className="font-medium text-gray-500">(opcional)</span>
                            <input value={values.clientRut} onChange={(event) => update({ clientRut: event.target.value })} autoComplete="off" className={fieldClass} />
                        </label>
                        <label className={labelClass}>Dirección <span className="font-medium text-gray-500">(opcional)</span>
                            <input value={values.clientAddress} onChange={(event) => update({ clientAddress: event.target.value })} autoComplete="off" className={fieldClass} />
                        </label>
                    </div>
                )}

                <label className={labelClass}>Nombre de quien entrega
                    <input value={values.deliveredByName} onChange={(event) => update({ deliveredByName: event.target.value })} autoComplete="off" placeholder="Nombre y apellido" className={fieldClass} />
                </label>
                <label className={labelClass}>Motivo de la devolución
                    <select value={values.reason} onChange={(event) => update({ reason: event.target.value as PickupReason })} className={fieldClass}>
                        <option value="">Elige un motivo</option>
                        {PICKUP_REASONS.map((reason) => <option key={reason.value} value={reason.value}>{reason.label}</option>)}
                    </select>
                </label>
                <label className={labelClass}>Detalle del motivo {values.reason !== 'other' && <span className="font-medium text-gray-500">(opcional)</span>}
                    <textarea rows={2} value={values.reasonDetail} onChange={(event) => update({ reasonDetail: event.target.value })} className={`${fieldClass} resize-none`} />
                </label>
                <label className={labelClass}>Productos retirados <span className="font-medium text-gray-500">(opcional)</span>
                    <textarea rows={2} value={values.productsDescription} onChange={(event) => update({ productsDescription: event.target.value })} placeholder="Ej: 2 implantes 4.0 x 10" className={`${fieldClass} resize-none`} />
                </label>
                {!scheduled && (
                    <label className={labelClass}>Factura o pedido <span className="font-medium text-gray-500">(opcional)</span>
                        <input value={values.documentReference} onChange={(event) => update({ documentReference: event.target.value })} autoComplete="off" className={fieldClass} />
                    </label>
                )}

                <div>
                    <p className={`${labelClass} mb-2`}>Fotos de los productos <span className="font-medium text-gray-500">({photos.length} de {MAX_PICKUP_PHOTOS})</span></p>
                    {values.openedPicker && photos.length === 0 && draft.hasRestoredDraft && <p className="mb-2 text-xs font-bold text-amber-700">El teléfono reinició la app al abrir la cámara. Vuelve a tomar la foto.</p>}
                    <PhotoInput photos={photos} max={MAX_PICKUP_PHOTOS} disabled={submitting} onBeforeOpen={() => update({ openedPicker: true })} onChange={(next) => { setPhotos(next); update({ openedPicker: false }); }} />
                </div>

                <div aria-live="polite" className={`flex items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-sm font-bold ${gps.status === 'ready' ? 'border-emerald-100 bg-emerald-50 text-emerald-800' : 'border-amber-200 bg-amber-50 text-amber-900'}`}>
                    <span>{gps.status === 'searching' ? 'Obteniendo tu ubicación...' : gps.status === 'ready' ? 'Ubicación registrada.' : 'Sin ubicación. Puedes registrar el retiro igual.'}</span>
                    {gps.status !== 'searching' && <button type="button" onClick={gps.retry} aria-label="Actualizar ubicación" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/70"><RefreshCw size={16} /></button>}
                </div>

                {error && <p role="alert" className="rounded-2xl border border-red-100 bg-red-50 px-4 py-3 text-sm font-bold text-red-700">{error}</p>}
                <button type="button" onClick={submit} disabled={submitting} className="w-full rounded-2xl bg-violet-600 py-4 text-base font-black text-white disabled:opacity-60">{submitting ? 'Guardando...' : 'Confirmar retiro'}</button>
            </div>
        </div>
    );
};

export default PickupForm;
