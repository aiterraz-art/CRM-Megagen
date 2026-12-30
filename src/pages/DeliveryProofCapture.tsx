import React, { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, CheckCircle2, MapPin, RefreshCw } from 'lucide-react';
import { useUser } from '../contexts/UserContext';
import { fetchDriverRoutes } from '../services/driverRoute';
import { submitFieldRecord } from '../services/deliveryOutbox';
import { usePersistentFormState } from '../hooks/usePersistentFormState';
import PhotoInput from '../components/logistics/PhotoInput';
import { useFieldGps } from '../components/logistics/useFieldGps';
import { checkDeliveryLocation, DriverRoute, FAILURE_REASONS, FailureReason, formatDistance, fullAddress, RouteStop } from '../utils/dispatch';
import { notify } from '../utils/feedback';

type FormValues = {
    outcome: 'delivered' | 'failed';
    receivedByName: string;
    receivedByRut: string;
    locationNote: string;
    failureReason: FailureReason | '';
    failureDetail: string;
    openedPicker: boolean;
};

const emptyForm = (): FormValues => ({
    outcome: 'delivered', receivedByName: '', receivedByRut: '', locationNote: '', failureReason: '', failureDetail: '', openedPicker: false,
});

const inputClass = 'mt-2 w-full rounded-2xl border border-gray-200 bg-white px-4 py-3 text-base font-medium text-gray-900 outline-none focus:border-indigo-400';
const labelClass = 'block text-sm font-black text-gray-800';

/** Registro del resultado de una entrega: entregado o no se pudo entregar. */
const DeliveryProofCapture: React.FC = () => {
    const navigate = useNavigate();
    const { orderId } = useParams<{ orderId: string }>();
    const { profile, hasPermission } = useUser();
    const canDeliver = hasPermission('EXECUTE_DELIVERY');

    const [stop, setStop] = useState<RouteStop | null>(null);
    const [routeStatus, setRouteStatus] = useState<DriverRoute['status'] | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [photos, setPhotos] = useState<File[]>([]);
    const [submitting, setSubmitting] = useState(false);
    const gps = useFieldGps();
    // Android puede recargar la app mientras la camara esta abierta: el texto se conserva.
    const [form, setForm, draft] = usePersistentFormState<FormValues>(
        profile?.id && orderId ? `delivery_form:${profile.id}:${orderId}` : null,
        emptyForm
    );
    const update = (changes: Partial<FormValues>) => setForm((prev) => ({ ...prev, ...changes }));

    useEffect(() => {
        if (!profile?.id || !orderId || !canDeliver) {
            setLoading(false);
            return;
        }
        let cancelled = false;
        fetchDriverRoutes(profile.id)
            .then(({ routes }) => {
                if (cancelled) return;
                for (const route of routes) {
                    const match = route.items.find((item) => item.order_id === orderId && item.status === 'pending');
                    if (match) {
                        setStop(match);
                        setRouteStatus(route.status);
                        return;
                    }
                }
                setError('Este pedido ya no está pendiente en tu ruta.');
            })
            .catch((loadError) => !cancelled && setError(loadError?.message || 'No se pudo cargar el pedido.'))
            .finally(() => !cancelled && setLoading(false));
        return () => {
            cancelled = true;
        };
    }, [canDeliver, orderId, profile?.id]);

    if (!canDeliver) return <div className="p-8 text-center font-bold text-gray-500">Acceso denegado. Este módulo es solo para repartidores.</div>;
    if (loading) return <div className="p-8 text-center font-bold text-gray-500">Cargando pedido...</div>;

    const isDelivery = form.outcome === 'delivered';
    const location = stop ? checkDeliveryLocation(stop, gps.point) : { needsNote: false, distance: null };
    const askLocationNote = isDelivery && gps.status !== 'searching' && location.needsNote;

    const validationError = (): string | null => {
        if (routeStatus !== 'in_progress') return 'Inicia la ruta antes de registrar entregas.';
        if (gps.status === 'searching') return 'Espera un momento: estamos obteniendo tu ubicación.';
        if (isDelivery && !form.receivedByName.trim()) return 'Indica quién recibe el pedido.';
        if (isDelivery && askLocationNote && !form.locationNote.trim()) return 'Explica por qué registras la entrega fuera de la dirección.';
        if (!isDelivery && !form.failureReason) return 'Elige por qué no se pudo entregar.';
        if (!isDelivery && form.failureReason === 'other' && !form.failureDetail.trim()) return 'Describe qué pasó.';
        if (photos.length === 0) return isDelivery ? 'Toma una foto de la entrega.' : 'Toma una foto del lugar.';
        return null;
    };

    const submit = async () => {
        if (!stop) return;
        const problem = validationError();
        if (problem) {
            setError(problem);
            return;
        }
        setSubmitting(true);
        setError(null);
        const position = { p_lat: gps.point?.lat ?? null, p_lng: gps.point?.lng ?? null, p_accuracy_m: gps.point?.accuracy ?? null };
        try {
            const result = await submitFieldRecord({
                kind: isDelivery ? 'delivery' : 'failed_delivery',
                targetId: stop.id,
                label: `${stop.client_name} (pedido #${stop.folio || '—'})`,
                photos,
                payload: isDelivery
                    ? { ...position, p_received_by_name: form.receivedByName.trim(), p_received_by_rut: form.receivedByRut.trim() || null, p_location_note: askLocationNote ? form.locationNote.trim() : null }
                    : { ...position, p_reason: form.failureReason, p_detail: form.failureDetail.trim() || null },
            });
            draft.clear();
            if (result === 'queued') notify.warning('Sin señal: quedó guardado en el teléfono y se enviará solo.');
            else notify.success(isDelivery ? 'Entrega registrada.' : 'Intento registrado. El pedido volvió a la oficina.');
            navigate('/delivery', { replace: true });
        } catch (submitError: any) {
            setError(String(submitError?.message || 'No se pudo registrar. Intenta de nuevo.').replace(/^MOTIVO_UBICACION: /, ''));
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <div translate="no" className="notranslate mx-auto max-w-2xl space-y-4 pb-24">
            <button type="button" onClick={() => navigate('/delivery')} className="inline-flex items-center gap-2 rounded-2xl border border-gray-200 bg-white px-4 py-3 text-sm font-bold text-gray-700">
                <ArrowLeft size={16} /> Volver a la ruta
            </button>

            {!stop ? (
                <div role="alert" className="rounded-3xl border border-amber-200 bg-amber-50 p-6 text-center font-bold text-amber-900">{error}</div>
            ) : (
                <div className="space-y-5 rounded-[2rem] border border-gray-100 bg-white p-5 shadow-sm sm:p-6">
                    <div>
                        <h1 className="break-words text-xl font-black text-gray-900">{stop.client_name}</h1>
                        <p className="mt-1 text-xs font-bold text-gray-500">Factura {stop.invoice_number || '—'} · Pedido #{stop.folio || '—'}</p>
                        <p className="mt-2 flex items-start gap-2 text-sm font-medium text-gray-600"><MapPin size={16} className="mt-0.5 shrink-0" /><span className="min-w-0 break-words">{fullAddress(stop) || 'Sin dirección'}{stop.client_office ? ` · ${stop.client_office}` : ''}</span></p>
                    </div>

                    <div role="radiogroup" aria-label="Resultado" className="grid grid-cols-2 gap-2">
                        {([['delivered', 'Entregado', CheckCircle2, 'border-emerald-500 bg-emerald-50 text-emerald-800'], ['failed', 'No se pudo entregar', AlertTriangle, 'border-rose-500 bg-rose-50 text-rose-800']] as const).map(([value, label, Icon, active]) => (
                            <button key={value} type="button" role="radio" aria-checked={form.outcome === value} onClick={() => { update({ outcome: value }); setError(null); }} className={`flex min-h-[56px] items-center justify-center gap-2 rounded-2xl border-2 px-3 text-sm font-black ${form.outcome === value ? active : 'border-gray-200 bg-white text-gray-500'}`}>
                                <Icon size={18} className="shrink-0" /> {label}
                            </button>
                        ))}
                    </div>

                    {isDelivery ? (
                        <div className="grid gap-4 sm:grid-cols-2">
                            <label className={labelClass}>Quién recibe
                                <input value={form.receivedByName} onChange={(event) => update({ receivedByName: event.target.value })} autoComplete="off" placeholder="Nombre y apellido" className={inputClass} />
                            </label>
                            <label className={labelClass}>RUT <span className="font-medium text-gray-400">(opcional)</span>
                                <input value={form.receivedByRut} onChange={(event) => update({ receivedByRut: event.target.value })} autoComplete="off" className={inputClass} />
                            </label>
                        </div>
                    ) : (
                        <div className="space-y-4">
                            <label className={labelClass}>Motivo
                                <select value={form.failureReason} onChange={(event) => update({ failureReason: event.target.value as FailureReason })} className={inputClass}>
                                    <option value="">Elige un motivo</option>
                                    {FAILURE_REASONS.map((reason) => <option key={reason.value} value={reason.value}>{reason.label}</option>)}
                                </select>
                            </label>
                            <label className={labelClass}>Detalle {form.failureReason !== 'other' && <span className="font-medium text-gray-400">(opcional)</span>}
                                <textarea rows={2} value={form.failureDetail} onChange={(event) => update({ failureDetail: event.target.value })} className={`${inputClass} resize-none`} />
                            </label>
                        </div>
                    )}

                    <div>
                        <p className={`${labelClass} mb-2`}>{isDelivery ? 'Foto de la entrega' : 'Foto del lugar'}</p>
                        {form.openedPicker && photos.length === 0 && draft.hasRestoredDraft && (
                            <p className="mb-2 text-xs font-bold text-amber-700">El teléfono reinició la app al abrir la cámara. Vuelve a tomar la foto.</p>
                        )}
                        <PhotoInput photos={photos} onChange={(next) => { setPhotos(next); update({ openedPicker: false }); }} disabled={submitting} onBeforeOpen={() => update({ openedPicker: true })} />
                    </div>

                    <div aria-live="polite" className={`flex items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-sm font-bold ${gps.status === 'ready' && !askLocationNote ? 'border-emerald-100 bg-emerald-50 text-emerald-800' : 'border-amber-200 bg-amber-50 text-amber-900'}`}>
                        <span>
                            {gps.status === 'searching' && 'Obteniendo tu ubicación...'}
                            {gps.status === 'error' && 'No se pudo obtener tu ubicación.'}
                            {gps.status === 'ready' && (location.distance === null ? 'Ubicación registrada.' : location.needsNote ? `Estás a ${formatDistance(location.distance)} de la dirección.` : 'Estás en la dirección del cliente.')}
                        </span>
                        {gps.status !== 'searching' && (
                            <button type="button" onClick={gps.retry} aria-label="Actualizar ubicación" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/70"><RefreshCw size={16} /></button>
                        )}
                    </div>

                    {askLocationNote && (
                        <label className={labelClass}>{gps.point ? '¿Por qué registras la entrega aquí?' : '¿Por qué registras la entrega sin ubicación?'}
                            <input value={form.locationNote} onChange={(event) => update({ locationNote: event.target.value })} placeholder={gps.point ? 'Ej: el cliente recibió en otra sucursal' : 'Ej: subterráneo sin señal GPS'} className={inputClass} />
                        </label>
                    )}

                    {error && <p role="alert" className="rounded-2xl border border-red-100 bg-red-50 px-4 py-3 text-sm font-bold text-red-700">{error}</p>}

                    <button type="button" onClick={submit} disabled={submitting} className={`flex w-full items-center justify-center gap-2 rounded-2xl py-4 text-base font-black text-white disabled:opacity-60 ${isDelivery ? 'bg-emerald-600' : 'bg-rose-600'}`}>
                        {submitting ? 'Guardando...' : isDelivery ? 'Confirmar entrega' : 'Registrar intento fallido'}
                    </button>
                </div>
            )}
        </div>
    );
};

export default DeliveryProofCapture;
