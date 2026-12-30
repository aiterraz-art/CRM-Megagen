import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { APIProvider } from '@vis.gl/react-google-maps';
import { CheckCircle2, ChevronDown, List, Map as MapIcon, MapPin, MessageCircle, Navigation, PackageOpen, Phone, RefreshCw } from 'lucide-react';
import { supabase } from '../services/supabase';
import { fetchDriverRoutes } from '../services/driverRoute';
import { useDeliveryOutbox } from '../services/deliveryOutbox';
import { useUser } from '../contexts/UserContext';
import OutboxBanner from '../components/logistics/OutboxBanner';
import RouteMap, { MapStop } from '../components/logistics/RouteMap';
import { watchCurrentLocation } from '../utils/gps';
import { geocodeAddress } from '../utils/geocode';
import {
    DriverRoute, failureReasonLabel, formatDateOnly, formatDateTime, fullAddress, googleMapsUrl,
    isFailedStop, isLateRoute, RouteStop, stopStatus, wazeUrl, whatsappUrl,
} from '../utils/dispatch';
import { ClientPickup, pickupReasonLabel } from '../utils/pickups';
import { notify } from '../utils/feedback';

const DeliveryRoute: React.FC = () => {
    const { profile, hasPermission } = useUser();
    const navigate = useNavigate();
    const canDeliver = hasPermission('EXECUTE_DELIVERY');
    const driverId = profile?.id || null;

    const [routes, setRoutes] = useState<DriverRoute[]>([]);
    const [selectedRouteId, setSelectedRouteId] = useState<string | null>(null);
    const [scheduledPickups, setScheduledPickups] = useState<ClientPickup[]>([]);
    const [fromCache, setFromCache] = useState(false);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [isMapMode, setIsMapMode] = useState(false);
    const [mapsReady, setMapsReady] = useState(false);
    const [userLocation, setUserLocation] = useState<{ lat: number; lng: number } | null>(null);
    const [resolvedCoords, setResolvedCoords] = useState<Record<string, { lat: number; lng: number }>>({});
    const [working, setWorking] = useState(false);
    const requestId = useRef(0);

    const load = useCallback(async () => {
        if (!driverId || !canDeliver) {
            setLoading(false);
            return;
        }
        const current = ++requestId.current;
        try {
            const [routeResult, pickupResult] = await Promise.all([
                fetchDriverRoutes(driverId),
                supabase.from('client_pickups').select('*').eq('driver_id', driverId).eq('status', 'scheduled').order('scheduled_for'),
            ]);
            if (current !== requestId.current) return;
            setRoutes(routeResult.routes);
            setFromCache(routeResult.fromCache);
            if (!pickupResult.error) setScheduledPickups((pickupResult.data || []) as ClientPickup[]);
            setLoadError(null);
        } catch (error: any) {
            if (current === requestId.current) setLoadError(error?.message || 'No se pudo cargar la ruta.');
        } finally {
            if (current === requestId.current) setLoading(false);
        }
    }, [canDeliver, driverId]);

    const outbox = useDeliveryOutbox(driverId, () => void load());

    useEffect(() => {
        void load();
        // Se descargan de antemano: sin senal ya no se podrian abrir.
        void import('./DeliveryProofCapture').catch(() => undefined);
        void import('./Pickups').catch(() => undefined);
    }, [load]);

    useEffect(() => {
        if (!isMapMode) return;
        const watchId = watchCurrentLocation(
            (position) => setUserLocation({ lat: position.coords.latitude, lng: position.coords.longitude }),
            () => undefined,
            { maximumAgeMs: 15000, minAccuracyMeters: 700 }
        );
        return () => {
            if (watchId !== null) navigator.geolocation.clearWatch(watchId);
        };
    }, [isMapMode]);

    const inProgress = routes.find((route) => route.status === 'in_progress') || null;
    const route = routes.find((item) => item.id === selectedRouteId) || inProgress || routes[0] || null;
    const isStarted = route?.status === 'in_progress';

    const waitingIds = useMemo(() => new Set(outbox.filter((entry) => !entry.rejection).map((entry) => entry.targetId)), [outbox]);
    const pending = useMemo(() => (route?.items || []).filter((stop) => stop.status === 'pending' && !waitingIds.has(stop.id)), [route, waitingIds]);
    const waiting = useMemo(() => (route?.items || []).filter((stop) => stop.status === 'pending' && waitingIds.has(stop.id)), [route, waitingIds]);
    const resolved = useMemo(() => (route?.items || []).filter((stop) => stop.status === 'delivered' || isFailedStop(stop.status)), [route]);
    const total = pending.length + waiting.length + resolved.length;

    // Las direcciones que la oficina no alcanzo a ubicar se buscan aqui, solo para el mapa.
    useEffect(() => {
        if (!mapsReady || !isMapMode) return;
        let cancelled = false;
        (async () => {
            for (const stop of pending.filter((item) => item.lat === null && !resolvedCoords[item.id])) {
                const result = await geocodeAddress(fullAddress(stop));
                if (cancelled) return;
                if (result.ok) setResolvedCoords((prev) => ({ ...prev, [stop.id]: { lat: result.lat, lng: result.lng } }));
            }
        })();
        return () => {
            cancelled = true;
        };
        // resolvedCoords se omite: cada hallazgo reiniciaria la busqueda.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [mapsReady, isMapMode, pending]);

    const mapStops = useMemo<MapStop[]>(() => pending.flatMap((stop, index) => {
        const coords = stop.lat !== null && stop.lng !== null ? { lat: Number(stop.lat), lng: Number(stop.lng) } : resolvedCoords[stop.id];
        return coords ? [{ id: stop.id, ...coords, label: String(index + 1) }] : [];
    }), [pending, resolvedCoords]);

    const runRouteAction = async (action: 'start' | 'finish') => {
        if (!route) return;
        setWorking(true);
        try {
            const { error } = action === 'start'
                ? await supabase.rpc('start_delivery_routes', { p_route_ids: [route.id] })
                : await supabase.rpc('finish_delivery_route', { p_route_id: route.id });
            if (error) throw error;
            notify.success(action === 'start' ? 'Ruta iniciada.' : 'Ruta terminada.');
            setSelectedRouteId(null);
            await load();
        } catch (error: any) {
            notify.error(error?.message || 'No se pudo actualizar la ruta. Revisa tu conexión.');
        } finally {
            setWorking(false);
        }
    };

    const openStop = (stop: RouteStop) => {
        if (!isStarted) {
            notify.warning('Inicia la ruta antes de registrar entregas.');
            return;
        }
        navigate(`/delivery/${stop.order_id}/proof`);
    };

    if (!canDeliver) return <div className="p-8 text-center font-bold text-gray-500">Acceso denegado. Este módulo es solo para repartidores.</div>;
    if (loading) return <div className="p-8 text-center font-bold text-gray-500">Cargando ruta...</div>;

    return (
        <APIProvider apiKey={import.meta.env.VITE_GOOGLE_MAPS_API_KEY || ''} onLoad={() => setMapsReady(true)}>
            <div translate="no" className="notranslate mx-auto max-w-3xl space-y-4 pb-20">
                <OutboxBanner entries={outbox} />

                {fromCache && (
                    <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-bold text-amber-900">
                        Sin conexión: ves la última copia de tu ruta. Puedes seguir registrando entregas.
                    </div>
                )}
                {loadError && (
                    <div role="alert" className="flex items-center justify-between gap-3 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-bold text-red-800">
                        <span className="min-w-0 break-words">{loadError}</span>
                        <button type="button" onClick={load} className="shrink-0 rounded-xl bg-red-600 px-4 py-3 text-xs font-black text-white">Reintentar</button>
                    </div>
                )}

                {routes.length > 1 && (
                    <div className="flex gap-2 overflow-x-auto pb-1" role="tablist" aria-label="Rutas asignadas">
                        {routes.map((item) => (
                            <button
                                key={item.id}
                                type="button"
                                role="tab"
                                aria-selected={item.id === route?.id}
                                onClick={() => setSelectedRouteId(item.id)}
                                className={`shrink-0 rounded-2xl border px-4 py-3 text-left text-xs font-black ${item.id === route?.id ? 'border-slate-900 bg-slate-900 text-white' : 'border-gray-200 bg-white text-gray-600'}`}
                            >
                                {formatDateOnly(item.dispatch_date)} · {item.items.filter((stop) => stop.status === 'pending').length} por entregar
                                <span className={`mt-0.5 block text-[11px] font-bold ${item.status === 'in_progress' ? 'text-emerald-500' : isLateRoute(item) ? 'text-red-500' : 'text-amber-500'}`}>
                                    {item.status === 'in_progress' ? 'En curso' : isLateRoute(item) ? 'Atrasada' : 'Por iniciar'}
                                </span>
                            </button>
                        ))}
                    </div>
                )}

                {route ? (
                    <div className="space-y-4 rounded-[2rem] bg-slate-900 p-5 text-white shadow-xl">
                        <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                                <h1 className="break-words text-xl font-black">{route.name}</h1>
                                <p className="mt-1 text-sm font-bold text-slate-300">{resolved.length + waiting.length} de {total} resueltos</p>
                            </div>
                            <button type="button" onClick={load} aria-label="Actualizar ruta" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/10"><RefreshCw size={18} /></button>
                        </div>
                        <div className="h-2 overflow-hidden rounded-full bg-white/15">
                            <div className="h-full rounded-full bg-emerald-400" style={{ width: `${total ? ((resolved.length + waiting.length) / total) * 100 : 0}%` }} />
                        </div>

                        {!isStarted && (inProgress ? (
                            <p className="rounded-2xl bg-amber-400/15 px-4 py-3 text-sm font-bold text-amber-100">Termina tu ruta en curso antes de iniciar esta.</p>
                        ) : (
                            <button type="button" onClick={() => runRouteAction('start')} disabled={working || total === 0} className="w-full rounded-2xl bg-amber-400 py-4 text-sm font-black text-slate-900 disabled:opacity-60">
                                {working ? 'Iniciando...' : 'Iniciar ruta'}
                            </button>
                        ))}
                        {isStarted && pending.length === 0 && (
                            waiting.length > 0
                                ? <p className="rounded-2xl bg-amber-400/15 px-4 py-3 text-sm font-bold text-amber-100">Podrás terminar la ruta cuando se envíen los registros guardados.</p>
                                : <button type="button" onClick={() => runRouteAction('finish')} disabled={working} className="w-full rounded-2xl bg-emerald-500 py-4 text-sm font-black text-white disabled:opacity-60">{working ? 'Terminando...' : 'Terminar ruta'}</button>
                        )}

                        <div className="grid grid-cols-2 gap-2">
                            {([[false, 'Lista', List], [true, 'Mapa', MapIcon]] as const).map(([mode, label, Icon]) => (
                                <button key={label} type="button" aria-pressed={isMapMode === mode} onClick={() => setIsMapMode(mode)} className={`flex items-center justify-center gap-2 rounded-xl py-3 text-xs font-black ${isMapMode === mode ? 'bg-white text-slate-900' : 'bg-slate-800 text-slate-300'}`}>
                                    <Icon size={14} /> {label}
                                </button>
                            ))}
                        </div>
                    </div>
                ) : !loadError && (
                    <div className="rounded-[2rem] border border-gray-100 bg-white p-8 text-center shadow-sm">
                        <CheckCircle2 size={40} className="mx-auto text-emerald-300" />
                        <h1 className="mt-3 text-lg font-black text-gray-900">No tienes rutas asignadas</h1>
                        <p className="mt-1 text-sm font-medium text-gray-500">Cuando la oficina te asigne una, aparecerá aquí.</p>
                        <button type="button" onClick={load} className="mt-4 rounded-xl border border-gray-200 px-5 py-3 text-sm font-bold text-gray-700">Actualizar</button>
                    </div>
                )}

                {scheduledPickups.filter((pickup) => !waitingIds.has(pickup.id)).length > 0 && (
                    <section className="space-y-3">
                        <h2 className="px-1 text-sm font-black text-gray-900">Retiros programados</h2>
                        {scheduledPickups.filter((pickup) => !waitingIds.has(pickup.id)).map((pickup) => (
                            <Link key={pickup.id} to={`/pickups?completar=${pickup.id}`} className="flex items-start gap-3 rounded-3xl border border-violet-100 bg-violet-50 p-4">
                                <PackageOpen size={20} className="mt-0.5 shrink-0 text-violet-600" />
                                <div className="min-w-0 flex-1">
                                    <p className="break-words font-black text-gray-900">{pickup.client_name}</p>
                                    <p className="break-words text-sm font-medium text-gray-600">{pickup.client_address}</p>
                                    <p className="mt-1 text-xs font-bold text-violet-700">{formatDateOnly(pickup.scheduled_for)} · {pickupReasonLabel(pickup.reason)}</p>
                                </div>
                            </Link>
                        ))}
                    </section>
                )}

                {route && isMapMode && (
                    <>
                        <RouteMap stops={mapStops} userLocation={userLocation} onSelect={(id) => {
                            const stop = pending.find((item) => item.id === id);
                            if (stop) openStop(stop);
                        }} />
                        {mapStops.length < pending.length && (
                            <p className="px-1 text-xs font-bold text-amber-700">{pending.length - mapStops.length} {pending.length - mapStops.length === 1 ? 'dirección no aparece' : 'direcciones no aparecen'} en el mapa. Revísalas en la lista.</p>
                        )}
                    </>
                )}

                {route && !isMapMode && (
                    <div className="space-y-3">
                        {pending.map((stop, index) => {
                            const address = fullAddress(stop);
                            const whatsapp = whatsappUrl(stop.client_phone);
                            const actionClass = 'flex min-h-[48px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-gray-200 bg-white text-xs font-black text-gray-700';
                            return (
                                <article key={stop.id} className="space-y-3 rounded-3xl border border-gray-100 bg-white p-4 shadow-sm sm:p-5">
                                    <div className="flex items-start gap-3">
                                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-600 text-sm font-black text-white">{index + 1}</span>
                                        <div className="min-w-0 flex-1">
                                            <h3 className="break-words text-lg font-black leading-tight text-gray-900">{stop.client_name}</h3>
                                            <p className="mt-1 text-xs font-bold text-gray-500">Factura {stop.invoice_number || '—'} · Pedido #{stop.folio || '—'}</p>
                                        </div>
                                    </div>
                                    <p className="flex items-start gap-2 text-sm font-medium text-gray-700">
                                        <MapPin size={16} className="mt-0.5 shrink-0 text-gray-400" />
                                        <span className="min-w-0 break-words">{address || 'Sin dirección'}{stop.client_office && <strong className="text-indigo-700"> · {stop.client_office}</strong>}</span>
                                    </p>
                                    {stop.notes && <p className="whitespace-pre-line break-words rounded-xl bg-amber-50 px-3 py-2 text-sm font-bold text-amber-900">{stop.notes}</p>}
                                    {stop.attempt_count > 0 && <p className="text-xs font-black text-rose-700">{stop.attempt_count === 1 ? 'Tuvo 1 intento fallido' : `Tuvo ${stop.attempt_count} intentos fallidos`}</p>}
                                    {stop.products.length > 0 && (
                                        <details className="group rounded-xl bg-gray-50 px-3">
                                            <summary className="flex cursor-pointer list-none items-center justify-between py-3 text-xs font-black text-gray-700">
                                                {stop.products.length} {stop.products.length === 1 ? 'producto' : 'productos'} <ChevronDown size={14} className="transition-transform group-open:rotate-180" />
                                            </summary>
                                            <ul className="space-y-1 pb-3 text-sm font-medium text-gray-700">
                                                {stop.products.map((product, position) => <li key={position} className="flex gap-2"><strong className="shrink-0">{product.quantity} ×</strong><span className="min-w-0 break-words">{product.name}</span></li>)}
                                            </ul>
                                        </details>
                                    )}
                                    <div className="flex gap-2">
                                        <a className={actionClass} href={wazeUrl({ address, lat: stop.lat, lng: stop.lng })} target="_blank" rel="noopener noreferrer"><Navigation size={14} /> Waze</a>
                                        <a className={actionClass} href={googleMapsUrl({ address })} target="_blank" rel="noopener noreferrer"><MapPin size={14} /> Maps</a>
                                        {stop.client_phone && <a className={actionClass} href={`tel:${stop.client_phone}`}><Phone size={14} /> Llamar</a>}
                                        {whatsapp && <a className={actionClass} href={whatsapp} target="_blank" rel="noopener noreferrer" aria-label="WhatsApp"><MessageCircle size={16} className="text-emerald-600" /></a>}
                                    </div>
                                    <button type="button" onClick={() => openStop(stop)} disabled={!isStarted} className="w-full rounded-xl bg-slate-900 py-4 text-sm font-black text-white disabled:bg-gray-200 disabled:text-gray-500">
                                        {isStarted ? 'Registrar entrega' : 'Inicia la ruta para entregar'}
                                    </button>
                                </article>
                            );
                        })}

                        {(resolved.length > 0 || waiting.length > 0) && (
                            <section className="space-y-2 pt-2">
                                <h2 className="px-1 text-sm font-black text-gray-900">Resueltos</h2>
                                {[...waiting, ...resolved].map((stop) => {
                                    const isWaiting = stop.status === 'pending';
                                    const status = stopStatus(stop.status);
                                    return (
                                        <div key={stop.id} className="flex items-center justify-between gap-3 rounded-2xl border border-gray-100 bg-white px-4 py-3">
                                            <div className="min-w-0">
                                                <p className="break-words text-sm font-bold text-gray-900">{stop.client_name}</p>
                                                <p className="text-xs font-medium text-gray-500">
                                                    {isWaiting ? 'Guardado en el teléfono' : `${formatDateTime(stop.delivered_at)}${isFailedStop(stop.status) ? ` · ${failureReasonLabel(stop.failure_reason)}` : ''}`}
                                                </p>
                                            </div>
                                            <span className={`shrink-0 rounded-lg border px-2 py-1 text-[11px] font-black ${isWaiting ? 'border-amber-100 bg-amber-50 text-amber-700' : status.className}`}>{isWaiting ? 'Por enviar' : status.label}</span>
                                        </div>
                                    );
                                })}
                            </section>
                        )}
                    </div>
                )}
            </div>
        </APIProvider>
    );
};

export default DeliveryRoute;
