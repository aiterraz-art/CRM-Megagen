import { useCallback, useEffect, useMemo, useState } from 'react';
import { DragDropContext, Draggable, Droppable, DropResult } from '@hello-pangea/dnd';
import { GripVertical, Image as ImageIcon, Mail, Plus, Sparkles } from 'lucide-react';
import { useMapsLibrary } from '@vis.gl/react-google-maps';
import { supabase } from '../../services/supabase';
import { sendDeliveryEmail } from '../../services/deliveryOutbox';
import {
    emailStatusLabel, failureReasonLabel, formatDateTime, fullAddress, isFailedStop, locationStatusLabel, RouteStop, stopStatus,
} from '../../utils/dispatch';
import { confirmAction, notify } from '../../utils/feedback';
import { geocodeAddress } from '../../utils/geocode';
import Modal from '../logistics/Modal';
import RouteMap, { MapStop, MAX_WAYPOINTS } from '../logistics/RouteMap';
import { badgeClass, dangerButton, fieldClass, labelClass, primaryButton, secondaryButton } from '../logistics/ui';
import OfficeResultForm from './OfficeResultForm';
import PhotoViewer from './PhotoViewer';
import { routeBadge } from './DispatchRoutes';
import { Driver, errorText, QueueItem, RouteSummary } from './shared';
import { Locatable, useQueueLocations } from './useQueueLocations';

const OFFICE_ADDRESS = String(import.meta.env.VITE_COMPANY_ADDRESS || '').replace(/^"|"$/g, '').trim() || 'Avenida Americo Vespucio 2880, Conchalí';

type RouteDetailProps = {
    route: RouteSummary;
    drivers: Driver[];
    queue: QueueItem[];
    mapsReady: boolean;
    onClose: () => void;
    /** Recarga rutas y cola; la ventana sigue abierta. */
    onChanged: () => void;
};

const RouteDetail = ({ route, drivers, queue, mapsReady, onClose, onChanged }: RouteDetailProps) => {
    const [stops, setStops] = useState<RouteStop[] | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [meta, setMeta] = useState({ name: route.name, driverId: route.driver_id || '', date: route.dispatch_date });
    const [busy, setBusy] = useState<string | null>(null);
    const [adding, setAdding] = useState(false);
    const [toAdd, setToAdd] = useState<Set<string>>(new Set());
    const [notes, setNotes] = useState<Record<string, string>>({});
    const [resultFor, setResultFor] = useState<{ stop: RouteStop; mode: 'result' | 'photo' } | null>(null);
    const [photo, setPhoto] = useState<{ url: string; title: string } | null>(null);
    const [office, setOffice] = useState<{ lat: number; lng: number } | null>(null);
    const routesLibrary = useMapsLibrary('routes');

    const isOpen = route.status !== 'completed';
    const badge = routeBadge(route);

    const load = useCallback(async () => {
        const { data, error } = await supabase.rpc('get_dispatch_route', { p_route_id: route.id });
        if (error) {
            setLoadError(error.message);
            return;
        }
        setLoadError(null);
        setStops((data || []) as RouteStop[]);
        setNotes({});
    }, [route.id]);
    useEffect(() => {
        void load();
    }, [load]);

    useEffect(() => {
        if (!mapsReady) return;
        void geocodeAddress(OFFICE_ADDRESS).then((result) => result.ok && setOffice({ lat: result.lat, lng: result.lng }));
    }, [mapsReady]);

    const pending = useMemo(() => (stops || []).filter((stop) => stop.status === 'pending'), [stops]);
    const resolved = useMemo(() => (stops || []).filter((stop) => stop.status !== 'pending'), [stops]);

    const locatable = useMemo<Locatable[]>(() => (isOpen ? pending : []).filter((stop) => stop.queue_item_id).map((stop) => ({
        id: stop.queue_item_id!, savedAddress: stop.client_address, address: fullAddress(stop), lat: stop.lat, lng: stop.lng,
    })), [pending, isOpen]);
    const issues = useQueueLocations(locatable, mapsReady, (id, lat, lng) =>
        setStops((prev) => prev && prev.map((stop) => (stop.queue_item_id === id ? { ...stop, lat, lng } : stop))));

    const mapStops = useMemo<MapStop[]>(() => [
        ...pending.map((stop, index) => ({ stop, label: String(index + 1), tone: 'pending' as const })),
        ...resolved.filter((stop) => stop.status !== 'rescheduled').map((stop) => ({ stop, label: '', tone: stop.status === 'delivered' ? 'done' as const : 'failed' as const })),
    ].flatMap(({ stop, label, tone }) => (stop.lat !== null && stop.lng !== null ? [{ id: stop.id, lat: Number(stop.lat), lng: Number(stop.lng), label, tone }] : [])), [pending, resolved]);

    /** Ejecuta un cambio; si falla recarga, porque otra persona pudo modificar la ruta. */
    const run = async (key: string, action: () => Promise<void>, success?: string) => {
        setBusy(key);
        try {
            await action();
            if (success) notify.success(success);
            onChanged();
            return true;
        } catch (error) {
            notify.error(errorText(error, 'No se pudo guardar el cambio.'));
            return false;
        } finally {
            await load();
            setBusy(null);
        }
    };
    const rpc = async (name: string, params: Record<string, unknown>) => {
        const { data, error } = await supabase.rpc(name, params);
        if (error) throw error;
        return data;
    };

    const saveOrder = async (ordered: RouteStop[], success?: string) => {
        setStops([...resolved, ...ordered]);
        await run('order', () => rpc('reorder_route_items', { p_route_id: route.id, p_item_ids: [...resolved, ...ordered].map((stop) => stop.id) }).then(() => undefined), success);
    };

    const onDragEnd = ({ source, destination }: DropResult) => {
        if (!destination || destination.index === source.index) return;
        const next = [...pending];
        const [moved] = next.splice(source.index, 1);
        next.splice(destination.index, 0, moved);
        void saveOrder(next);
    };

    const optimize = async () => {
        const located = pending.filter((stop) => stop.lat !== null && stop.lng !== null);
        const others = pending.filter((stop) => stop.lat === null || stop.lng === null);
        if (!routesLibrary || !office) {
            notify.error('El mapa no está disponible. Actualiza la página e intenta de nuevo.');
            return;
        }
        if (located.length < 3) {
            notify.warning('Se necesitan al menos 3 direcciones ubicadas en el mapa.');
            return;
        }
        if (located.length > MAX_WAYPOINTS) {
            notify.warning(`Google ordena hasta ${MAX_WAYPOINTS} paradas y esta ruta tiene ${located.length}. Divídela en dos.`);
            return;
        }
        setBusy('optimize');
        let order: number[];
        try {
            const response = await new routesLibrary.DirectionsService().route({
                origin: office,
                destination: office,
                waypoints: located.map((stop) => ({ location: { lat: Number(stop.lat), lng: Number(stop.lng) }, stopover: true })),
                optimizeWaypoints: true,
                travelMode: google.maps.TravelMode.DRIVING,
            });
            order = response.routes[0].waypoint_order;
        } catch {
            setBusy(null);
            notify.error('Google no pudo calcular el recorrido. Intenta de nuevo.');
            return;
        }
        await saveOrder([...order.map((index) => located[index]), ...others], others.length > 0 ? `Orden optimizado. ${others.length} sin ubicación ${others.length === 1 ? 'quedó' : 'quedaron'} al final.` : 'Orden optimizado, con salida y regreso a la oficina.');
    };

    const closeRoute = async () => {
        const accepted = await confirmAction({
            title: 'Cerrar ruta',
            message: pending.length === 0
                ? 'La ruta quedará terminada.'
                : `La ruta quedará terminada y ${pending.length === 1 ? 'el pedido pendiente volverá' : `los ${pending.length} pedidos pendientes volverán`} a la cola. Si alguno ya se entregó, regístralo antes de cerrar.`,
            confirmLabel: pending.length === 0 ? 'Terminar ruta' : 'Cerrar y devolver',
        });
        if (accepted && await run('close', () => rpc('close_delivery_route', { p_route_id: route.id }).then(() => undefined), 'Ruta cerrada.')) onClose();
    };

    const deleteRoute = async () => {
        const accepted = await confirmAction({ title: 'Eliminar ruta', message: `Se eliminará "${route.name}" y sus pedidos volverán a la cola.`, confirmLabel: 'Eliminar ruta', destructive: true });
        if (!accepted) return;
        setBusy('delete');
        const { error } = await supabase.rpc('delete_delivery_route', { p_route_id: route.id });
        setBusy(null);
        if (error) {
            notify.error(error.message);
            return;
        }
        notify.success('Ruta eliminada.');
        onChanged();
        onClose();
    };

    const removeStop = async (stop: RouteStop) => {
        if (await confirmAction({ message: `${stop.client_name} saldrá de esta ruta y volverá a la cola.`, title: 'Quitar pedido', confirmLabel: 'Quitar de la ruta' })) {
            await run(stop.id, () => rpc('remove_route_item', { p_route_item_id: stop.id }).then(() => undefined), 'El pedido volvió a la cola.');
        }
    };

    const saveNote = (stop: RouteStop) => run(stop.id, async () => {
        const { error } = await supabase.from('route_items').update({ notes: (notes[stop.id] || '').trim() || null }).eq('id', stop.id);
        if (error) throw error;
    }, 'Indicación guardada.');

    const resendEmail = async (stop: RouteStop) => {
        setBusy(stop.id);
        const result = await sendDeliveryEmail(stop.order_id);
        if (result.status === 'sent') notify.success('Correo enviado al cliente.');
        else if (result.status === 'no_email') notify.warning('El cliente no tiene correo registrado.');
        else if (result.status === 'skipped') notify.warning('El correo ya se envió o se está enviando.');
        else notify.error(`No se pudo enviar el correo${result.error ? `: ${result.error}` : '.'}`);
        await load();
        setBusy(null);
    };

    const metaChanged = meta.name !== route.name || meta.driverId !== (route.driver_id || '') || meta.date !== route.dispatch_date;

    return (
        <Modal
            wide
            title={route.name}
            subtitle={<span className={`${badgeClass} ${badge.className}`}>{badge.label}</span>}
            onClose={onClose}
            footer={isOpen && stops ? (
                <>
                    {!resolved.some((stop) => stop.status !== 'rescheduled') && <button type="button" onClick={deleteRoute} disabled={Boolean(busy)} className={dangerButton}>Eliminar ruta</button>}
                    <button type="button" onClick={closeRoute} disabled={Boolean(busy)} className={secondaryButton}>{pending.length === 0 ? 'Terminar ruta' : 'Cerrar y devolver pendientes'}</button>
                </>
            ) : undefined}
        >
            <div className="space-y-6">
                {isOpen && (
                    <form
                        onSubmit={(event) => {
                            event.preventDefault();
                            void run('meta', () => rpc('update_delivery_route', { p_route_id: route.id, p_name: meta.name, p_driver_id: meta.driverId || null, p_dispatch_date: meta.date || null }).then(() => undefined), 'Ruta actualizada.');
                        }}
                        className="grid gap-3 sm:grid-cols-[2fr_1.5fr_1fr_auto] sm:items-end"
                    >
                        <label className={labelClass}>Nombre<input value={meta.name} onChange={(event) => setMeta({ ...meta, name: event.target.value })} className={fieldClass} /></label>
                        <label className={labelClass}>Repartidor
                            <select value={meta.driverId} onChange={(event) => setMeta({ ...meta, driverId: event.target.value })} className={fieldClass}>
                                <option value="">Elige un repartidor</option>
                                {drivers.map((driver) => <option key={driver.id} value={driver.id}>{driver.name}</option>)}
                            </select>
                        </label>
                        <label className={labelClass}>Fecha<input type="date" value={meta.date} onChange={(event) => setMeta({ ...meta, date: event.target.value })} className={fieldClass} /></label>
                        <button type="submit" disabled={!metaChanged || Boolean(busy)} className={primaryButton}>Guardar</button>
                    </form>
                )}

                {loadError && <p role="alert" className="rounded-xl border border-red-100 bg-red-50 px-4 py-3 text-sm font-bold text-red-700">{loadError} <button type="button" onClick={load} className="underline">Reintentar</button></p>}
                {!stops && !loadError && <p className="p-8 text-center font-bold text-gray-500">Cargando pedidos...</p>}

                {stops && (
                    <div className="grid gap-6 lg:grid-cols-[1.2fr_1fr]">
                        <div className="min-w-0 space-y-6">
                            {isOpen && (
                                <section className="space-y-3">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                        <h3 className="font-black text-gray-900">Por entregar ({pending.length})</h3>
                                        <div className="flex flex-wrap gap-2">
                                            <button type="button" onClick={() => setAdding((value) => !value)} aria-expanded={adding} className={secondaryButton}><Plus size={16} /> Agregar pedidos</button>
                                            <button type="button" onClick={optimize} disabled={Boolean(busy) || pending.length < 3} className={secondaryButton}><Sparkles size={16} /> {busy === 'optimize' ? 'Calculando...' : 'Optimizar orden'}</button>
                                        </div>
                                    </div>

                                    {adding && (
                                        <div className="space-y-3 rounded-2xl bg-gray-50 p-4">
                                            {queue.length === 0 ? <p className="text-sm font-bold text-gray-600">No hay pedidos en la cola.</p> : (
                                                <>
                                                    <ul className="max-h-64 space-y-1 overflow-y-auto">
                                                        {queue.map((item) => (
                                                            <li key={item.id}>
                                                                <label className="flex cursor-pointer items-start gap-3 rounded-xl px-2 py-2 hover:bg-white">
                                                                    <input type="checkbox" checked={toAdd.has(item.id)} onChange={(event) => setToAdd((prev) => {
                                                                        const next = new Set(prev);
                                                                        if (event.target.checked) next.add(item.id);
                                                                        else next.delete(item.id);
                                                                        return next;
                                                                    })} className="mt-0.5 h-5 w-5 shrink-0 rounded border-gray-300 text-indigo-600" />
                                                                    <span className="min-w-0 text-sm"><strong className="block break-words text-gray-900">{item.client_name_snapshot}</strong><span className="break-words text-gray-600">Factura {item.invoice_number} · {item.client_address_snapshot || 'Sin dirección'}</span></span>
                                                                </label>
                                                            </li>
                                                        ))}
                                                    </ul>
                                                    <button type="button" disabled={toAdd.size === 0 || Boolean(busy)} className={primaryButton} onClick={async () => {
                                                        const added = await run('add', () => rpc('add_orders_to_route', { p_route_id: route.id, p_queue_item_ids: Array.from(toAdd) }).then(() => undefined), 'Pedidos agregados al final de la ruta.');
                                                        setToAdd(new Set());
                                                        if (added) setAdding(false);
                                                    }}>Agregar {toAdd.size || ''}</button>
                                                </>
                                            )}
                                        </div>
                                    )}

                                    {pending.length === 0 ? <p className="rounded-2xl bg-gray-50 p-5 text-center text-sm font-bold text-gray-600">No quedan pedidos por entregar.</p> : (
                                        <DragDropContext onDragEnd={onDragEnd}>
                                            <Droppable droppableId="stops">
                                                {(droppable) => (
                                                    <ol ref={droppable.innerRef} {...droppable.droppableProps}>
                                                        {pending.map((stop, index) => (
                                                            <Draggable key={stop.id} draggableId={stop.id} index={index} isDragDisabled={Boolean(busy)}>
                                                                {(draggable, snapshot) => (
                                                                    <li ref={draggable.innerRef} {...draggable.draggableProps} className={`mb-2 flex gap-2 rounded-2xl border bg-white p-3 ${snapshot.isDragging ? 'border-indigo-300 shadow-xl' : 'border-gray-200'}`}>
                                                                        <span {...draggable.dragHandleProps} aria-label={`Mover ${stop.client_name}`} className="flex w-11 shrink-0 cursor-grab flex-col items-center gap-1 pt-1 text-gray-400">
                                                                            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-600 text-xs font-black text-white">{index + 1}</span>
                                                                            <GripVertical size={16} />
                                                                        </span>
                                                                        <div className="min-w-0 flex-1 space-y-2">
                                                                            <div>
                                                                                <p className="break-words font-black text-gray-900">{stop.client_name}</p>
                                                                                <p className="text-xs font-bold text-gray-500">Factura {stop.invoice_number || '—'} · Pedido #{stop.folio || '—'}{stop.attempt_count > 0 && ` · ${stop.attempt_count === 1 ? '1 intento previo' : `${stop.attempt_count} intentos previos`}`}</p>
                                                                                <p className="mt-1 break-words text-sm text-gray-700">{fullAddress(stop) || 'Sin dirección'}</p>
                                                                                {stop.queue_item_id && issues[stop.queue_item_id] && <p className="mt-1 text-xs font-bold text-amber-800">No se pudo ubicar en el mapa. Para corregir la dirección, quítalo de la ruta y edítalo en la cola.</p>}
                                                                            </div>
                                                                            <div className="flex gap-2">
                                                                                <input value={notes[stop.id] ?? stop.notes ?? ''} onChange={(event) => setNotes((prev) => ({ ...prev, [stop.id]: event.target.value }))} aria-label="Indicación para el repartidor" placeholder="Indicación para el repartidor" className={`${fieldClass} !mt-0 !py-2`} />
                                                                                {notes[stop.id] !== undefined && notes[stop.id] !== (stop.notes ?? '') && <button type="button" onClick={() => saveNote(stop)} disabled={Boolean(busy)} className={secondaryButton}>Guardar</button>}
                                                                            </div>
                                                                            <div className="flex flex-wrap gap-x-5 text-sm font-bold">
                                                                                <button type="button" onClick={() => setResultFor({ stop, mode: 'result' })} disabled={Boolean(busy)} className="py-2 text-indigo-700 hover:underline">Registrar resultado</button>
                                                                                <button type="button" onClick={() => removeStop(stop)} disabled={Boolean(busy)} className="py-2 text-red-700 hover:underline">Quitar de la ruta</button>
                                                                            </div>
                                                                        </div>
                                                                    </li>
                                                                )}
                                                            </Draggable>
                                                        ))}
                                                        {droppable.placeholder}
                                                    </ol>
                                                )}
                                            </Droppable>
                                        </DragDropContext>
                                    )}
                                </section>
                            )}

                            {resolved.length > 0 && (
                                <section className="space-y-3">
                                    <h3 className="font-black text-gray-900">Resueltos ({resolved.length})</h3>
                                    <ul className="space-y-2">
                                        {resolved.map((stop) => {
                                            const status = stopStatus(stop.status);
                                            const location = locationStatusLabel(stop.location_status, stop.distance_m);
                                            const email = emailStatusLabel(stop.email_status);
                                            const canSendEmail = stop.status === 'delivered' && ['pending', 'failed', 'no_email', 'sending'].includes(stop.email_status || '');
                                            return (
                                                <li key={stop.id} className="space-y-2 rounded-2xl border border-gray-200 p-4">
                                                    <div className="flex items-start justify-between gap-3">
                                                        <div className="min-w-0">
                                                            <p className="break-words font-black text-gray-900">{stop.client_name}</p>
                                                            <p className="text-xs font-bold text-gray-500">Factura {stop.invoice_number || '—'} · Pedido #{stop.folio || '—'}</p>
                                                        </div>
                                                        <span className={`${badgeClass} shrink-0 ${status.className}`}>{status.label}</span>
                                                    </div>
                                                    {stop.status !== 'rescheduled' && (
                                                        <div className="space-y-1 text-sm font-medium text-gray-700">
                                                            <p>{formatDateTime(stop.delivered_at)}{stop.received_by_name && `, recibió ${stop.received_by_name}${stop.received_by_rut ? ` (${stop.received_by_rut})` : ''}`}</p>
                                                            {isFailedStop(stop.status) && <p>{failureReasonLabel(stop.failure_reason)}{stop.failure_detail && `: ${stop.failure_detail}`}</p>}
                                                            {location && <p className={['out_of_zone', 'no_gps'].includes(stop.location_status || '') ? 'font-bold text-amber-800' : ''}>{location}{stop.location_note && `: ${stop.location_note}`}</p>}
                                                            {email && <p className={stop.email_status === 'failed' ? 'font-bold text-red-700' : ''}>{email}</p>}
                                                        </div>
                                                    )}
                                                    {stop.status !== 'rescheduled' && (
                                                        <div className="flex flex-wrap gap-x-5 text-sm font-bold text-indigo-700">
                                                            {stop.proof_photo_url && <button type="button" onClick={() => setPhoto({ url: stop.proof_photo_url!, title: `Pedido ${stop.folio || ''}` })} className="inline-flex items-center gap-1 py-2 hover:underline"><ImageIcon size={14} /> Ver foto</button>}
                                                            <button type="button" onClick={() => setResultFor({ stop, mode: 'photo' })} className="py-2 hover:underline">{stop.proof_photo_url ? 'Reemplazar foto' : 'Agregar foto'}</button>
                                                            {canSendEmail && <button type="button" onClick={() => resendEmail(stop)} disabled={Boolean(busy)} className="inline-flex items-center gap-1 py-2 hover:underline"><Mail size={14} /> Enviar correo</button>}
                                                        </div>
                                                    )}
                                                </li>
                                            );
                                        })}
                                    </ul>
                                </section>
                            )}
                        </div>

                        <div className="min-w-0 lg:sticky lg:top-0 lg:self-start">
                            {mapStops.length > 0 && mapsReady
                                ? <RouteMap stops={mapStops} origin={office} className="h-[45dvh] lg:h-[60dvh]" />
                                : <p className="rounded-2xl bg-gray-50 p-8 text-center text-sm font-bold text-gray-600">{mapsReady ? 'Ninguna dirección de esta ruta está ubicada en el mapa.' : 'Cargando mapa...'}</p>}
                        </div>
                    </div>
                )}
            </div>

            {resultFor && <OfficeResultForm stop={resultFor.stop} mode={resultFor.mode} onClose={() => setResultFor(null)} onSaved={() => { setResultFor(null); void load(); onChanged(); }} />}
            {photo && <PhotoViewer {...photo} onClose={() => setPhoto(null)} />}
        </Modal>
    );
};

export default RouteDetail;
