import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Download, PackageOpen, Plus, RefreshCw } from 'lucide-react';
import { supabase } from '../services/supabase';
import { useUser } from '../contexts/UserContext';
import { useDeliveryOutbox } from '../services/deliveryOutbox';
import OutboxBanner from '../components/logistics/OutboxBanner';
import { badgeClass, fieldClass, primaryButton, secondaryButton } from '../components/logistics/ui';
import PickupDetail from '../components/pickups/PickupDetail';
import PickupForm from '../components/pickups/PickupForm';
import PickupSchedule, { DriverOption } from '../components/pickups/PickupSchedule';
import { chileDayBounds, formatDateOnly, formatDateTime } from '../utils/dispatch';
import { ClientPickup, PICKUP_STATUS, pickupReasonLabel, PickupStatus } from '../utils/pickups';
import { buildIlikeOrFilter } from '../utils/postgrestSearch';
import { loadXlsx } from '../utils/lazyLibs';
import { notify } from '../utils/feedback';

const PAGE_SIZE = 50;
const EXPORT_CHUNK = 1000;
type Filters = { status: PickupStatus | ''; driverId: string; from: string; to: string; search: string };
const NO_FILTERS: Filters = { status: '', driverId: '', from: '', to: '', search: '' };

const Pickups = () => {
    const { profile, hasPermission } = useUser();
    const canDeliver = hasPermission('EXECUTE_DELIVERY');
    const canManage = hasPermission('MANAGE_PICKUPS');
    const canReceive = hasPermission('CONFIRM_PICKUP_RECEPTION');
    const isOffice = canManage || canReceive;
    const userId = profile?.id;

    const [params, setParams] = useSearchParams();
    const completingId = params.get('completar');
    const isNew = params.get('nuevo') === '1';

    const [rows, setRows] = useState<ClientPickup[]>([]);
    const [total, setTotal] = useState(0);
    const [limit, setLimit] = useState(PAGE_SIZE);
    const [awaiting, setAwaiting] = useState<number | null>(null);
    const [filters, setFilters] = useState<Filters>(NO_FILTERS);
    const [search, setSearch] = useState('');
    const [people, setPeople] = useState<{ id: string; full_name: string | null; email: string | null; role: string | null }[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [selected, setSelected] = useState<ClientPickup | null>(null);
    const [scheduling, setScheduling] = useState<{ pickup: ClientPickup | null } | null>(null);
    const [exporting, setExporting] = useState(false);
    const requestId = useRef(0);

    useEffect(() => {
        const timer = window.setTimeout(() => {
            setFilters((prev) => (prev.search === search ? prev : { ...prev, search }));
            setLimit(PAGE_SIZE);
        }, 350);
        return () => window.clearTimeout(timer);
    }, [search]);

    const buildQuery = useCallback((columns: string, withCount = false) => {
        let query = supabase.from('client_pickups').select(columns, withCount ? { count: 'exact' } : undefined);
        if (!isOffice && userId) query = query.eq('driver_id', userId);
        if (filters.status) query = query.eq('status', filters.status);
        if (filters.driverId) query = query.eq('driver_id', filters.driverId);
        if (filters.from) query = query.gte('created_at', chileDayBounds(filters.from).start);
        if (filters.to) query = query.lt('created_at', chileDayBounds(filters.to).end);
        const folio = /^#?(\d{1,9})$/.exec(filters.search.trim());
        const text = buildIlikeOrFilter(['client_name', 'client_rut', 'document_reference', 'delivered_by_name'], filters.search);
        if (text) query = query.or(folio ? `${text},folio.eq.${folio[1]}` : text);
        return query.order('created_at', { ascending: false }).order('id');
    }, [filters, isOffice, userId]);

    const load = useCallback(async () => {
        if (!userId) return;
        const current = ++requestId.current;
        const [list, waiting] = await Promise.all([
            buildQuery('*', true).range(0, limit - 1),
            isOffice ? supabase.from('client_pickups').select('id', { count: 'exact', head: true }).eq('status', 'in_transit') : Promise.resolve({ count: null }),
        ]);
        if (current !== requestId.current) return;
        if (list.error) setError(list.error.message);
        else {
            setRows((list.data || []) as unknown as ClientPickup[]);
            setTotal(list.count || 0);
            setError(null);
        }
        setAwaiting(waiting.count);
        setLoading(false);
    }, [buildQuery, isOffice, limit, userId]);

    const outbox = useDeliveryOutbox(userId, () => void load());
    useEffect(() => {
        void load();
    }, [load]);

    useEffect(() => {
        if (!isOffice) return;
        supabase.from('profiles').select('id, full_name, email, role').then(({ data }) => setPeople(data || []));
    }, [isOffice]);

    const nameOf = useCallback((id: string | null) => {
        const person = people.find((item) => item.id === id) || (id === userId ? profile : null);
        return person?.full_name || person?.email || 'Sin registro';
    }, [people, profile, userId]);
    const drivers = useMemo<DriverOption[]>(() => people.filter((person) => person.role === 'driver').map((person) => ({ id: person.id, name: person.full_name || person.email || 'Repartidor' })), [people]);

    // El retiro a completar puede no estar en la pagina cargada (se llega desde la ruta).
    const [completing, setCompleting] = useState<ClientPickup | null>(null);
    useEffect(() => {
        setCompleting(null);
        if (!completingId) return;
        const known = rows.find((row) => row.id === completingId);
        if (known) {
            setCompleting(known);
            return;
        }
        let cancelled = false;
        supabase.from('client_pickups').select('*').eq('id', completingId).maybeSingle().then(({ data }) => {
            if (!cancelled && data) setCompleting(data as ClientPickup);
        });
        return () => {
            cancelled = true;
        };
        // Se busca una vez por retiro; recargar la lista no debe cambiar el formulario abierto.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [completingId]);

    const updateFilters = (changes: Partial<Filters>) => {
        setFilters((prev) => ({ ...prev, ...changes }));
        setLimit(PAGE_SIZE);
    };

    const exportExcel = async () => {
        setExporting(true);
        try {
            const all: ClientPickup[] = [];
            for (let from = 0; ; from += EXPORT_CHUNK) {
                const { data, error: exportError } = await buildQuery('*').range(from, from + EXPORT_CHUNK - 1);
                if (exportError) throw exportError;
                all.push(...((data || []) as unknown as ClientPickup[]));
                if ((data || []).length < EXPORT_CHUNK) break;
            }
            const { utils, writeFile } = await loadXlsx();
            const sheet = utils.json_to_sheet(all.map((row) => ({
                Retiro: row.folio,
                Estado: PICKUP_STATUS[row.status].label,
                'Razón social': row.client_name,
                RUT: row.client_rut || '',
                Dirección: row.client_address || '',
                Motivo: pickupReasonLabel(row.reason),
                Detalle: row.reason_detail || '',
                Productos: row.products_description || '',
                'Factura o pedido': row.document_reference || '',
                Repartidor: nameOf(row.driver_id),
                'Quien entregó': row.delivered_by_name || '',
                Programado: row.scheduled_for ? formatDateOnly(row.scheduled_for) : '',
                Retirado: row.picked_up_at ? formatDateTime(row.picked_up_at) : '',
                Recibido: row.received_at ? formatDateTime(row.received_at) : '',
                'Recibido por': row.received_by ? nameOf(row.received_by) : '',
                Observación: row.reception_note || row.cancellation_reason || '',
            })));
            const book = utils.book_new();
            utils.book_append_sheet(book, sheet, 'Retiros');
            writeFile(book, 'retiros.xlsx');
        } catch (exportError: any) {
            notify.error(exportError?.message || 'No se pudo exportar.');
        } finally {
            setExporting(false);
        }
    };

    const closeForm = () => setParams({}, { replace: true });
    if (canDeliver && isNew) return <PickupForm key="new" scheduled={null} onCancel={closeForm} onDone={() => { closeForm(); void load(); }} />;
    if (canDeliver && completingId) {
        if (completing?.status === 'scheduled') return <PickupForm key={completing.id} scheduled={completing} onCancel={closeForm} onDone={() => { closeForm(); void load(); }} />;
        return (
            <div className="mx-auto max-w-md space-y-4 rounded-[2rem] border border-gray-100 bg-white p-8 text-center">
                <p className="font-bold text-gray-700">{completing ? 'Este retiro ya no está pendiente.' : 'Buscando el retiro. Si no aparece, revisa tu conexión.'}</p>
                <button type="button" onClick={closeForm} className={secondaryButton}>Ver mis retiros</button>
            </div>
        );
    }

    const waitingIds = new Set(outbox.filter((entry) => !entry.rejection).map((entry) => entry.targetId));
    const hasFilters = Object.values(filters).some(Boolean);

    return (
        <div className="space-y-5 pb-20">
            <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
                <div>
                    <h1 className="text-2xl font-black text-gray-900 sm:text-4xl">Retiros</h1>
                    <p className="mt-1 font-medium text-gray-500">{isOffice ? 'Productos que devuelven los clientes' : 'Productos que retiras donde los clientes'}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                    <button type="button" onClick={() => void load()} aria-label="Actualizar" className={secondaryButton}><RefreshCw size={16} /></button>
                    {isOffice && <button type="button" onClick={exportExcel} disabled={exporting || total === 0} className={secondaryButton}><Download size={16} /> {exporting ? 'Exportando...' : 'Exportar'}</button>}
                    {canManage
                        ? <button type="button" onClick={() => setScheduling({ pickup: null })} className={primaryButton}><Plus size={16} /> Programar retiro</button>
                        : canDeliver && <button type="button" onClick={() => setParams({ nuevo: '1' })} className={`${primaryButton} flex-1 sm:flex-none`}><Plus size={16} /> Registrar retiro</button>}
                </div>
            </div>

            <OutboxBanner entries={outbox} />

            {canReceive && Boolean(awaiting) && filters.status !== 'in_transit' && (
                <button type="button" onClick={() => updateFilters({ status: 'in_transit' })} className="flex w-full items-center justify-between gap-3 rounded-2xl border border-indigo-100 bg-indigo-50 px-5 py-4 text-left text-sm font-black text-indigo-900">
                    <span>{awaiting === 1 ? '1 retiro espera confirmación de recepción' : `${awaiting} retiros esperan confirmación de recepción`}</span>
                    <span className="shrink-0 underline">Ver</span>
                </button>
            )}

            {isOffice && (
                <div className="grid grid-cols-2 gap-3 rounded-[2rem] border border-gray-100 bg-white p-4 shadow-sm lg:grid-cols-6 2xl:grid-cols-5">
                    <input value={search} onChange={(event) => setSearch(event.target.value)} aria-label="Buscar" placeholder="Cliente, RUT, folio o factura" className={`${fieldClass} col-span-2 !mt-0 2xl:col-span-1`} />
                    <select aria-label="Estado" value={filters.status} onChange={(event) => updateFilters({ status: event.target.value as PickupStatus | '' })} className={`${fieldClass} !mt-0`}>
                        <option value="">Todos los estados</option>
                        {Object.entries(PICKUP_STATUS).map(([value, item]) => <option key={value} value={value}>{item.label}</option>)}
                    </select>
                    <select aria-label="Repartidor" value={filters.driverId} onChange={(event) => updateFilters({ driverId: event.target.value })} className={`${fieldClass} !mt-0`}>
                        <option value="">Todos los repartidores</option>
                        {drivers.map((driver) => <option key={driver.id} value={driver.id}>{driver.name}</option>)}
                    </select>
                    <input type="date" aria-label="Creado desde" title="Creado desde" value={filters.from} onChange={(event) => updateFilters({ from: event.target.value })} className={`${fieldClass} !mt-0`} />
                    <input type="date" aria-label="Creado hasta" title="Creado hasta" value={filters.to} onChange={(event) => updateFilters({ to: event.target.value })} className={`${fieldClass} !mt-0`} />
                </div>
            )}

            {error && <div role="alert" className="flex items-center justify-between gap-3 rounded-2xl border border-red-100 bg-red-50 px-4 py-3 text-sm font-bold text-red-700"><span>{error}</span><button type="button" onClick={() => void load()} className="underline">Reintentar</button></div>}

            {loading ? <p className="p-10 text-center font-bold text-gray-500">Cargando retiros...</p> : rows.length === 0 && !error ? (
                <div className="rounded-[2rem] border border-gray-100 bg-white p-10 text-center">
                    <PackageOpen size={36} className="mx-auto text-gray-300" />
                    <p className="mt-3 font-bold text-gray-600">{hasFilters ? 'Ningún retiro coincide con los filtros.' : 'Aún no hay retiros.'}</p>
                </div>
            ) : (
                <ul className="space-y-3">
                    {rows.map((row) => {
                        const status = PICKUP_STATUS[row.status];
                        const canComplete = canDeliver && row.status === 'scheduled' && row.driver_id === userId && !waitingIds.has(row.id);
                        return (
                            <li key={row.id} className="rounded-3xl border border-gray-100 bg-white p-4 shadow-sm sm:p-5">
                                <button type="button" onClick={() => setSelected(row)} className="flex w-full items-start justify-between gap-3 text-left">
                                    <span className="min-w-0">
                                        <span className="block break-words font-black text-gray-900">{row.client_name}</span>
                                        <span className="mt-1 block text-sm font-medium text-gray-600">{pickupReasonLabel(row.reason)}{isOffice && ` · ${nameOf(row.driver_id)}`}</span>
                                        <span className="mt-1 block text-xs font-medium text-gray-500">Retiro #{row.folio} · {row.picked_up_at ? `Retirado ${formatDateTime(row.picked_up_at)}` : row.scheduled_for ? `Programado para el ${formatDateOnly(row.scheduled_for)}` : formatDateTime(row.created_at)}</span>
                                    </span>
                                    <span className={`${badgeClass} shrink-0 ${status.className}`}>{waitingIds.has(row.id) ? 'Por enviar' : status.label}</span>
                                </button>
                                {canComplete && <button type="button" onClick={() => setParams({ completar: row.id })} className="mt-3 w-full rounded-xl bg-violet-600 py-3 text-sm font-black text-white sm:w-auto sm:px-6">Completar retiro</button>}
                            </li>
                        );
                    })}
                </ul>
            )}

            {rows.length < total && <button type="button" onClick={() => setLimit((prev) => prev + PAGE_SIZE)} className={`${secondaryButton} w-full`}>Mostrar más ({rows.length} de {total})</button>}

            {selected && <PickupDetail pickup={selected} nameOf={nameOf} canManage={canManage} canReceive={canReceive} onClose={() => setSelected(null)} onEdit={() => { setScheduling({ pickup: selected }); setSelected(null); }} onChanged={() => { setSelected(null); void load(); }} />}
            {scheduling && <PickupSchedule pickup={scheduling.pickup} drivers={drivers} onClose={() => setScheduling(null)} onSaved={() => { setScheduling(null); void load(); }} />}
        </div>
    );
};

export default Pickups;
