import { useCallback, useEffect, useMemo, useState } from 'react';
import { APIProvider } from '@vis.gl/react-google-maps';
import { RefreshCw } from 'lucide-react';
import { supabase } from '../services/supabase';
import { useUser } from '../contexts/UserContext';
import DispatchHistory, { HistoryFilters } from '../components/dispatch/DispatchHistory';
import DispatchQueue from '../components/dispatch/DispatchQueue';
import DispatchRoutes from '../components/dispatch/DispatchRoutes';
import DispatchUpload, { Batch } from '../components/dispatch/DispatchUpload';
import RouteDetail from '../components/dispatch/RouteDetail';
import { Driver, errorText, fetchQueue, QueueItem, RouteSummary } from '../components/dispatch/shared';
import { Locatable, useQueueLocations } from '../components/dispatch/useQueueLocations';
import { secondaryButton } from '../components/logistics/ui';
import { chileToday, fullAddress, isFailedStop } from '../utils/dispatch';

type Tab = 'upload' | 'queue' | 'routes' | 'history';
type Summary = { queued: number; routed: number; delivered_today: number; failed_today: number; out_of_zone_today: number; late_routes: number };
const TABS: [Tab, string][] = [['upload', 'Carga'], ['queue', 'Cola'], ['routes', 'Rutas'], ['history', 'Historial']];
const COMPLETED_PAGE = 30;
const NO_FILTERS: HistoryFilters = { from: '', to: '', driverId: '', status: '' };

const toSummary = ({ route_items: items = [], ...route }: any): RouteSummary => {
    // Lo devuelto a la cola ya no es parte de la ruta.
    const own = items.filter((item: any) => item.status !== 'rescheduled');
    return {
        ...route,
        total: own.length,
        pending: own.filter((item: any) => item.status === 'pending').length,
        delivered: own.filter((item: any) => item.status === 'delivered').length,
        failed: own.filter((item: any) => isFailedStop(item.status)).length,
    };
};

const Dispatch = () => {
    const { hasPermission } = useUser();
    const canManage = hasPermission('MANAGE_DISPATCH');
    const [tab, setTab] = useState<Tab>('queue');
    const [mapsReady, setMapsReady] = useState(false);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [summary, setSummary] = useState<Summary | null>(null);
    const [batch, setBatch] = useState<Batch | null>(null);
    const [drivers, setDrivers] = useState<Driver[]>([]);
    const [queue, setQueue] = useState<QueueItem[]>([]);
    const [openRoutes, setOpenRoutes] = useState<RouteSummary[]>([]);
    const [completedRoutes, setCompletedRoutes] = useState<RouteSummary[]>([]);
    const [completedLimit, setCompletedLimit] = useState(COMPLETED_PAGE);
    const [selected, setSelected] = useState<RouteSummary | null>(null);
    const [historyFilters, setHistoryFilters] = useState<HistoryFilters>(NO_FILTERS);

    const load = useCallback(async () => {
        if (!canManage) return;
        const routeColumns = 'id, name, driver_id, status, dispatch_date, created_at, route_items(status)';
        try {
            const [queueRows, ...results] = await Promise.all([
                fetchQueue(),
                supabase.rpc('get_dispatch_summary'),
                supabase.from('profiles').select('id, full_name, email').eq('role', 'driver').order('full_name'),
                supabase.from('dispatch_import_batches').select('id, file_name, row_count, created_at').order('created_at', { ascending: false }).limit(1),
                supabase.from('delivery_routes').select(routeColumns).neq('status', 'completed'),
                supabase.from('delivery_routes').select(routeColumns).eq('status', 'completed').order('dispatch_date', { ascending: false }).order('created_at', { ascending: false }).limit(completedLimit + 1),
            ]);
            const failed = results.find((result) => result.error);
            if (failed) throw failed.error;
            const [summaryResult, driverResult, batchResult, openResult, completedResult] = results as { data: any }[];
            const open = (openResult.data || []).map(toSummary) as RouteSummary[];
            const completed = (completedResult.data || []).map(toSummary) as RouteSummary[];
            setQueue(queueRows);
            setSummary(summaryResult.data);
            setDrivers((driverResult.data || []).map((row: any) => ({ id: row.id, name: row.full_name || row.email || 'Repartidor' })));
            setBatch(batchResult.data?.[0] || null);
            setOpenRoutes(open);
            setCompletedRoutes(completed);
            setSelected((prev) => prev && ([...open, ...completed].find((route) => route.id === prev.id) || prev));
            setError(null);
        } catch (loadError) {
            setError(errorText(loadError, 'No se pudo cargar el despacho.'));
        } finally {
            setLoading(false);
        }
    }, [canManage, completedLimit]);
    useEffect(() => {
        void load();
    }, [load]);

    const locatable = useMemo<Locatable[]>(() => queue.map((item) => ({
        id: item.id,
        savedAddress: item.client_address_snapshot,
        address: fullAddress({ client_address: item.client_address_snapshot, client_comuna: item.client_comuna_snapshot }),
        lat: item.client_lat_snapshot,
        lng: item.client_lng_snapshot,
    })), [queue]);
    const issues = useQueueLocations(locatable, mapsReady, (id, lat, lng) =>
        setQueue((prev) => prev.map((item) => (item.id === id ? { ...item, client_lat_snapshot: lat, client_lng_snapshot: lng } : item))));

    if (!canManage) return <div className="p-10 text-center font-bold text-gray-600">No tienes acceso a este módulo.</div>;

    const today = chileToday();
    const showHistory = (status: HistoryFilters['status']) => {
        setHistoryFilters({ ...NO_FILTERS, from: today, to: today, status });
        setTab('history');
    };
    const tiles: { label: string; value: number | undefined; tone: string; open: () => void }[] = [
        { label: 'En cola', value: summary?.queued, tone: 'text-gray-900', open: () => setTab('queue') },
        { label: 'En ruta', value: summary?.routed, tone: 'text-indigo-700', open: () => setTab('routes') },
        { label: 'Entregados hoy', value: summary?.delivered_today, tone: 'text-emerald-700', open: () => showHistory('delivered') },
        { label: 'No entregados hoy', value: summary?.failed_today, tone: summary?.failed_today ? 'text-rose-700' : 'text-gray-900', open: () => showHistory('failed') },
        { label: 'Fuera de zona hoy', value: summary?.out_of_zone_today, tone: summary?.out_of_zone_today ? 'text-amber-700' : 'text-gray-900', open: () => showHistory('out_of_zone') },
        { label: 'Rutas atrasadas', value: summary?.late_routes, tone: summary?.late_routes ? 'text-rose-700' : 'text-gray-900', open: () => setTab('routes') },
    ];

    return (
        <APIProvider apiKey={import.meta.env.VITE_GOOGLE_MAPS_API_KEY || ''} onLoad={() => setMapsReady(true)}>
            <div className="mx-auto w-full space-y-6">
                <div className="flex items-end justify-between gap-4">
                    <div className="min-w-0">
                        <h1 className="text-2xl font-black text-gray-900 sm:text-4xl">Despacho</h1>
                        <p className="mt-1 font-medium text-gray-500">Facturas, rutas y entregas</p>
                    </div>
                    <button type="button" onClick={() => void load()} className={secondaryButton}><RefreshCw size={16} /> Actualizar</button>
                </div>

                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
                    {tiles.map((tile) => (
                        <button key={tile.label} type="button" onClick={tile.open} className="rounded-3xl border border-gray-100 bg-white p-4 text-left shadow-sm hover:border-indigo-200">
                            <span className="block text-sm font-bold text-gray-600">{tile.label}</span>
                            <span className={`mt-1 block text-3xl font-black ${tile.tone}`}>{tile.value ?? '—'}</span>
                        </button>
                    ))}
                </div>

                <div role="tablist" aria-label="Despacho" className="flex gap-1 overflow-x-auto rounded-2xl bg-gray-100 p-1 sm:inline-flex">
                    {TABS.map(([id, label]) => (
                        <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={`flex-1 whitespace-nowrap rounded-xl px-4 py-3 text-sm font-black sm:flex-none ${tab === id ? 'bg-slate-900 text-white' : 'text-gray-600'}`}>{label}</button>
                    ))}
                </div>

                {error && <p role="alert" className="rounded-2xl border border-red-100 bg-red-50 px-4 py-3 text-sm font-bold text-red-700">{error} <button type="button" onClick={() => void load()} className="underline">Reintentar</button></p>}

                {loading ? <p className="p-10 text-center font-bold text-gray-500">Cargando despacho...</p> : (
                    <>
                        {tab === 'upload' && <DispatchUpload latestBatch={batch} onImported={() => { setTab('queue'); void load(); }} />}
                        {tab === 'queue' && <DispatchQueue items={queue} drivers={drivers} issues={issues} onItemsChange={setQueue} onReload={() => void load()} onRoutesCreated={() => { setTab('routes'); void load(); }} />}
                        {tab === 'routes' && <DispatchRoutes open={openRoutes} completed={completedRoutes.slice(0, completedLimit)} hasMore={completedRoutes.length > completedLimit} drivers={drivers} onOpen={setSelected} onShowMore={() => setCompletedLimit((value) => value + COMPLETED_PAGE)} />}
                        {tab === 'history' && <DispatchHistory drivers={drivers} filters={historyFilters} onFiltersChange={setHistoryFilters} onRequeued={() => void load()} />}
                    </>
                )}
            </div>
            {selected && <RouteDetail key={selected.id} route={selected} drivers={drivers} queue={queue} mapsReady={mapsReady} onClose={() => setSelected(null)} onChanged={() => void load()} />}
        </APIProvider>
    );
};

export default Dispatch;
