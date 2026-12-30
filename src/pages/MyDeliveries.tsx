import { useCallback, useEffect, useMemo, useState } from 'react';
import { Image as ImageIcon, MapPin, RefreshCw } from 'lucide-react';
import { supabase } from '../services/supabase';
import { useUser } from '../contexts/UserContext';
import PhotoViewer from '../components/dispatch/PhotoViewer';
import { badgeClass, fieldClass, secondaryButton } from '../components/logistics/ui';
import { failureReasonLabel, formatDateOnly, formatDateTime } from '../utils/dispatch';
import { AUTO_REFRESH_ENABLED } from '../utils/runtimeFlags';

type DeliveryRow = {
    order_id: string;
    folio: number | null;
    created_at: string;
    delivery_status: string | null;
    shipment_method: string | null;
    courier_name: string | null;
    tracking_number: string | null;
    client_name: string | null;
    client_address: string | null;
    driver_name: string | null;
    dispatch_date: string | null;
    stops_before: number | null;
    delivered_at: string | null;
    received_by_name: string | null;
    delivery_photo_url: string | null;
    in_queue: boolean;
    attempt_count: number;
    last_failure_reason: string | null;
    last_failure_at: string | null;
};
type Stage = 'delivered' | 'courier' | 'on_route' | 'assigned' | 'retry' | 'queued' | 'waiting';

const STAGES: Record<Stage, { label: string; className: string }> = {
    delivered: { label: 'Entregado', className: 'border-emerald-100 bg-emerald-50 text-emerald-800' },
    courier: { label: 'Enviado por encomienda', className: 'border-sky-100 bg-sky-50 text-sky-800' },
    on_route: { label: 'En reparto', className: 'border-indigo-100 bg-indigo-50 text-indigo-800' },
    assigned: { label: 'Asignado a una ruta', className: 'border-amber-100 bg-amber-50 text-amber-800' },
    retry: { label: 'No se pudo entregar', className: 'border-rose-100 bg-rose-50 text-rose-800' },
    queued: { label: 'En cola de despacho', className: 'border-amber-100 bg-amber-50 text-amber-800' },
    waiting: { label: 'Sin despachar', className: 'border-slate-200 bg-slate-50 text-slate-700' },
};

const stageOf = (row: DeliveryRow): Stage => {
    if (row.delivery_status === 'delivered') return 'delivered';
    if (row.shipment_method === 'courier' || row.delivery_status === 'courier_shipped') return 'courier';
    if (row.delivery_status === 'out_for_delivery') return 'on_route';
    if (row.delivery_status === 'assigned') return 'assigned';
    if (row.in_queue) return row.attempt_count > 0 ? 'retry' : 'queued';
    return 'waiting';
};

const progress = (row: DeliveryRow, stage: Stage) => {
    switch (stage) {
        case 'delivered': return `${row.delivered_at ? formatDateTime(row.delivered_at) : 'Sin fecha registrada'}${row.received_by_name ? `, recibió ${row.received_by_name}` : ''}`;
        case 'courier': return [row.courier_name, row.tracking_number && `seguimiento ${row.tracking_number}`].filter(Boolean).join(', ') || 'Sin número de seguimiento';
        case 'on_route': return row.stops_before === null ? 'En camino' : row.stops_before === 0 ? 'Es la próxima entrega' : row.stops_before === 1 ? 'Hay 1 entrega antes' : `Hay ${row.stops_before} entregas antes`;
        case 'assigned': return `Sale el ${formatDateOnly(row.dispatch_date)}`;
        case 'retry': return `${failureReasonLabel(row.last_failure_reason)}, ${formatDateTime(row.last_failure_at)}. La oficina lo volverá a programar.`;
        case 'queued': return 'La oficina le asignará una ruta';
        default: return 'La oficina aún no lo carga para despacho';
    }
};

const MyDeliveries = () => {
    const { profile, hasPermission } = useUser();
    const [rows, setRows] = useState<DeliveryRow[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [search, setSearch] = useState('');
    const [stage, setStage] = useState<Stage | ''>('');
    const [photo, setPhoto] = useState<{ url: string; title: string } | null>(null);
    const allowed = hasPermission('VIEW_DELIVERY_STATUS');

    const load = useCallback(async () => {
        if (!profile?.id || !allowed) return;
        const { data, error: loadError } = await supabase.rpc('get_my_delivery_status', { p_user_id: profile.id });
        if (loadError) {
            setError(loadError.message);
            return;
        }
        setRows((data || []) as DeliveryRow[]);
        setError(null);
    }, [allowed, profile?.id]);
    useEffect(() => {
        void load();
        if (!AUTO_REFRESH_ENABLED) return;
        const id = window.setInterval(() => void load(), 60000);
        return () => window.clearInterval(id);
    }, [load]);

    const visible = useMemo(() => {
        const term = search.trim().toLowerCase();
        return (rows || []).filter((row) => (!stage || stageOf(row) === stage) && (!term || `${row.folio} ${row.client_name}`.toLowerCase().includes(term)));
    }, [rows, search, stage]);

    if (!allowed) return <div className="p-8 font-bold text-gray-600">No tienes acceso a este módulo.</div>;

    return (
        <div className="space-y-5">
            <div className="flex items-end justify-between gap-4">
                <div>
                    <h1 className="text-2xl font-black text-gray-900 sm:text-4xl">Estado de entregas</h1>
                    <p className="mt-1 font-medium text-gray-500">Seguimiento de tus pedidos</p>
                </div>
                <button type="button" onClick={() => void load()} aria-label="Actualizar" className={secondaryButton}><RefreshCw size={16} /></button>
            </div>
            <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
                <input value={search} onChange={(event) => setSearch(event.target.value)} aria-label="Buscar" placeholder="Buscar por cliente o folio" className={`${fieldClass} !mt-0`} />
                <select aria-label="Estado" value={stage} onChange={(event) => setStage(event.target.value as Stage | '')} className={`${fieldClass} !mt-0`}>
                    <option value="">Todos los estados</option>
                    {Object.entries(STAGES).map(([value, item]) => <option key={value} value={value}>{item.label}</option>)}
                </select>
            </div>
            {error && <p role="alert" className="rounded-2xl border border-red-100 bg-red-50 px-4 py-3 text-sm font-bold text-red-700">{error} <button type="button" onClick={() => void load()} className="underline">Reintentar</button></p>}
            {!rows && !error && <p className="p-8 text-center font-bold text-gray-500">Cargando entregas...</p>}
            {rows && visible.length === 0 && <p className="rounded-[2rem] border border-gray-100 bg-white p-10 text-center font-bold text-gray-600">{rows.length === 0 ? 'Aún no tienes pedidos.' : 'Ningún pedido coincide con la búsqueda.'}</p>}
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
                {visible.map((row) => {
                    const current = stageOf(row);
                    return (
                        <article key={row.order_id} className="space-y-3 rounded-3xl border border-gray-100 bg-white p-5 shadow-sm">
                            <div className="flex items-start justify-between gap-3">
                                <div className="min-w-0">
                                    <h2 className="break-words font-black text-gray-900">{row.client_name || 'Cliente'}</h2>
                                    <p className="text-xs font-bold text-gray-500">Pedido #{row.folio || '—'} · {formatDateOnly(row.created_at)}</p>
                                </div>
                                <span className={`${badgeClass} shrink-0 ${STAGES[current].className}`}>{STAGES[current].label}</span>
                            </div>
                            <p className="text-sm font-bold text-gray-800">{progress(row, current)}</p>
                            {row.driver_name && <p className="text-sm font-medium text-gray-600">Repartidor: {row.driver_name}</p>}
                            <p className="flex items-start gap-2 text-sm font-medium text-gray-600"><MapPin size={16} className="mt-0.5 shrink-0" /><span className="min-w-0 break-words">{row.client_address || 'Sin dirección'}</span></p>
                            {row.delivery_photo_url && <button type="button" onClick={() => setPhoto({ url: row.delivery_photo_url!, title: `Pedido ${row.folio || ''}` })} className={secondaryButton}><ImageIcon size={16} /> Ver foto</button>}
                        </article>
                    );
                })}
            </div>
            {photo && <PhotoViewer {...photo} onClose={() => setPhoto(null)} />}
        </div>
    );
};

export default MyDeliveries;
