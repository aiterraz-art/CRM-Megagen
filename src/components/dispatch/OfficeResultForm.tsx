import { useState } from 'react';
import { supabase } from '../../services/supabase';
import { sendDeliveryEmail } from '../../services/deliveryOutbox';
import { FAILURE_REASONS, RouteStop } from '../../utils/dispatch';
import { notify } from '../../utils/feedback';
import { uploadFileToStorage } from '../../utils/storageUpload';
import Modal from '../logistics/Modal';
import PhotoInput from '../logistics/PhotoInput';
import { fieldClass, labelClass, primaryButton, secondaryButton } from '../logistics/ui';
import { DELIVERY_PROOFS_BUCKET, errorText } from './shared';

/** La oficina registra un resultado que el repartidor no pudo registrar, o cambia una foto. */
const OfficeResultForm = ({ stop, mode, onClose, onSaved }: { stop: RouteStop; mode: 'result' | 'photo'; onClose: () => void; onSaved: () => void }) => {
    const [outcome, setOutcome] = useState<'delivered' | 'failed'>('delivered');
    const [name, setName] = useState('');
    const [reason, setReason] = useState('');
    const [detail, setDetail] = useState('');
    const [photos, setPhotos] = useState<File[]>([]);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const save = async () => {
        const problem = mode === 'result' && outcome === 'delivered' && !name.trim() ? 'Indica quién recibió el pedido.'
            : mode === 'result' && outcome === 'failed' && !reason ? 'Elige por qué no se entregó.'
                : mode === 'result' && outcome === 'failed' && reason === 'other' && !detail.trim() ? 'Describe qué pasó.'
                    : photos.length === 0 ? 'Agrega la foto.' : null;
        if (problem) {
            setError(problem);
            return;
        }
        setSaving(true);
        setError(null);
        try {
            const path = `office/${stop.id}/${crypto.randomUUID()}.${photos[0].type.includes('png') ? 'png' : 'jpg'}`;
            await uploadFileToStorage({ bucket: DELIVERY_PROOFS_BUCKET, path, file: photos[0] });
            const photoUrl = supabase.storage.from(DELIVERY_PROOFS_BUCKET).getPublicUrl(path).data.publicUrl;
            const { error: saveError } = mode === 'photo'
                ? await supabase.rpc('replace_delivery_photo', { p_route_item_id: stop.id, p_photo_url: photoUrl })
                : outcome === 'delivered'
                    ? await supabase.rpc('complete_delivery', { p_route_item_id: stop.id, p_photo_url: photoUrl, p_received_by_name: name.trim() })
                    : await supabase.rpc('record_failed_delivery', { p_route_item_id: stop.id, p_reason: reason, p_photo_url: photoUrl, p_detail: detail.trim() || null });
            if (saveError) throw saveError;
            if (mode === 'result' && outcome === 'delivered') {
                const email = await sendDeliveryEmail(stop.order_id);
                if (email.status === 'failed') notify.warning('La entrega quedó registrada, pero no se pudo enviar el correo al cliente.');
            }
            notify.success(mode === 'photo' ? 'Foto reemplazada.' : outcome === 'delivered' ? 'Entrega registrada.' : 'Intento registrado. El pedido volvió a la cola.');
            onSaved();
        } catch (saveError) {
            setError(errorText(saveError, 'No se pudo guardar.'));
        } finally {
            setSaving(false);
        }
    };

    return (
        <Modal
            title={mode === 'photo' ? 'Reemplazar foto' : 'Registrar resultado'}
            subtitle={`${stop.client_name}, pedido #${stop.folio || '—'}`}
            onClose={onClose}
            footer={<>
                <button type="button" onClick={onClose} className={secondaryButton}>Volver</button>
                <button type="button" onClick={save} disabled={saving} className={primaryButton}>{saving ? 'Guardando...' : 'Guardar'}</button>
            </>}
        >
            <div className="space-y-4">
                {mode === 'result' && (
                    <>
                        <label className={labelClass}>Resultado
                            <select value={outcome} onChange={(event) => setOutcome(event.target.value as 'delivered' | 'failed')} className={fieldClass}>
                                <option value="delivered">Entregado</option>
                                <option value="failed">No se pudo entregar</option>
                            </select>
                        </label>
                        {outcome === 'delivered' ? (
                            <label className={labelClass}>Quién recibió<input value={name} onChange={(event) => setName(event.target.value)} className={fieldClass} /></label>
                        ) : (
                            <>
                                <label className={labelClass}>Motivo
                                    <select value={reason} onChange={(event) => setReason(event.target.value)} className={fieldClass}>
                                        <option value="">Elige un motivo</option>
                                        {FAILURE_REASONS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
                                    </select>
                                </label>
                                <label className={labelClass}>Detalle {reason !== 'other' && <span className="font-medium text-gray-500">(opcional)</span>}<input value={detail} onChange={(event) => setDetail(event.target.value)} className={fieldClass} /></label>
                            </>
                        )}
                    </>
                )}
                <div>
                    <p className={`${labelClass} mb-2`}>Foto</p>
                    <PhotoInput photos={photos} onChange={setPhotos} disabled={saving} />
                </div>
                {error && <p role="alert" className="rounded-xl border border-red-100 bg-red-50 px-4 py-3 text-sm font-bold text-red-700">{error}</p>}
            </div>
        </Modal>
    );
};

export default OfficeResultForm;
