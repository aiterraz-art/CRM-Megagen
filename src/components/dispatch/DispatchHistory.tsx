import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, Image as ImageIcon, RotateCcw } from 'lucide-react';
import { supabase } from '../../services/supabase';
import { emailStatusLabel, failureReasonLabel, formatDateTime, locationStatusLabel } from '../../utils/dispatch';
import { notify } from '../../utils/feedback';
import { loadXlsx } from '../../utils/lazyLibs';
import { badgeClass, fieldClass, secondaryButton } from '../logistics/ui';
import PhotoViewer from './PhotoViewer';
import { Driver, errorText } from './shared';

type HistoryRow = {
    id: string;
    route_item_id: string | null;
    cancelled_queue_id: string | null;
    status: 'delivered' | 'failed' | 'cancelled';
    happened_at: string;
    folio: number | null;
    invoice_number: string | null;
    client_name: string;
    client_address: string | null;
    seller_name: string | null;
    driver_name: string | null;
    route_name: string | null;
    proof_photo_url: string | null;
    received_by_name: string | null;
    received_by_rut: string | null;
    failure_reason: string | null;
    failure_detail: string | null;
    location_status: string | null;
    location_note: string | null;
    distance_m: number | null;
    email_status: string | null;
    notes: string | null;
};
export type HistoryStatus = '' | 'delivered' | 'failed' | 'cancelled' | 'out_of_zone';
export type HistoryFilters = { from: string; to: string; driverId: string; status: HistoryStatus };

const PAGE_SIZE = 50;
const EXPORT_CHUNK = 1000;
const STATUS = {
    delivered: { label: 'Entregado', className: 'border-emerald-100 bg-emerald-50 text-emerald-800' },
    failed: { label: 'No entregado', className: 'border-rose-100 bg-rose-50 text-rose-800' },
    cancelled: { label: 'Cancelado', className: 'border-slate-200 bg-slate-50 text-slate-700' },
};

const DispatchHistory = ({ drivers, filters, onFiltersChange, onRequeued }: { drivers: Driver[]; filters: HistoryFilters; onFiltersChange: (filters: HistoryFilters) => void; onRequeued: () => void }) => {
    const [searchInput, setSearchInput] = useState('');
    const [search, setSearch] = useState('');
    const [limit, setLimit] = useState(PAGE_SIZE);
    const [result, setResult] = useState<{ total: number; rows: HistoryRow[] } | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [exporting, setExporting] = useState(false);
    const [photo, setPhoto] = useState<{ url: string; title: string } | null>(null);
    const requestId = useRef(0);

    useEffect(() => {
        const timer = window.setTimeout(() => setSearch(searchInput.trim()), 350);
        return () => window.clearTimeout(timer);
    }, [searchInput]);
    useEffect(() => setLimit(PAGE_SIZE), [filters, search]);

    const fetchRows = useCallback(async (count: number, offset: number) => {
        const { data, error: fetchError } = await supabase.rpc('get_dispatch_history', {
            p_from: filters.from || null,
            p_to: filters.to || null,
            p_driver_id: filters.driverId || null,
            p_status: filters.status || null,
            p_search: search || null,
            p_limit: count,
            p_offset: offset,
        });
        if (fetchError) throw fetchError;
        return data as { total: number; rows: HistoryRow[] };
    }, [filters, search]);

    const load = useCallback(async () => {
        const current = ++requestId.current;
        try {
            const data = await fetchRows(limit, 0);
            if (current !== requestId.current) return;
            setResult(data);
            setError(null);
        } catch (loadError) {
            if (current === requestId.current) setError(errorText(loadError, 'No se pudo cargar el historial.'));
        }
    }, [fetchRows, limit]);
    useEffect(() => {
        void load();
    }, [load]);

    const requeue = async (row: HistoryRow) => {
        const { error: requeueError } = await supabase.rpc('requeue_dispatch_item', { p_queue_item_id: row.cancelled_queue_id });
        if (requeueError) {
            notify.error(requeueError.message);
            return;
        }
        notify.success(`El pedido #${row.folio} volvió a la cola.`);
        void load();
        onRequeued();
    };

    const exportExcel = async () => {
        setExporting(true);
        try {
            const rows: HistoryRow[] = [];
            for (;;) {
                const page = await fetchRows(EXPORT_CHUNK, rows.length);
                rows.push(...page.rows);
                if (page.rows.length < EXPORT_CHUNK) break;
            }
            const { utils, writeFile } = await loadXlsx();
            const book = utils.book_new();
            utils.book_append_sheet(book, utils.json_to_sheet(rows.map((row) => ({
                Fecha: formatDateTime(row.happened_at),
                Resultado: STATUS[row.status].label,
                Factura: row.invoice_number || '',
                Pedido: row.folio || '',
                Cliente: row.client_name,
                Dirección: row.client_address || '',
                Vendedor: row.seller_name || '',
                Repartidor: row.driver_name || '',
                Ruta: row.route_name || '',
                'Quién recibió': row.received_by_name || '',
                'RUT de quien recibió': row.received_by_rut || '',
                'Motivo de no entrega': row.status === 'failed' ? failureReasonLabel(row.failure_reason) : '',
                Detalle: row.failure_detail || row.location_note || row.notes || '',
                Ubicación: locationStatusLabel(row.location_status, row.distance_m) || '',
                Correo: emailStatusLabel(row.email_status) || '',
                Foto: row.proof_photo_url || '',
            }))), 'Historial');
            writeFile(book, 'historial_despacho.xlsx');
        } catch (exportError) {
            notify.error(errorText(exportError, 'No se pudo exportar.'));
        } finally {
            setExporting(false);
        }
    };

    const update = (changes: Partial<HistoryFilters>) => onFiltersChange({ ...filters, ...changes });

    return (
        <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 rounded-[2rem] border border-gray-100 bg-white p-4 shadow-sm lg:grid-cols-3 2xl:grid-cols-[2fr_1.2fr_1.2fr_1fr_1fr_auto]">
                <input value={searchInput} onChange={(event) => setSearchInput(event.target.value)} aria-label="Buscar en el historial" placeholder="Factura, pedido, cliente, RUT o quien recibió" className={`${fieldClass} col-span-2 !mt-0 lg:col-span-1`} />
                <select aria-label="Resultado" value={filters.status} onChange={(event) => update({ status: event.target.value as HistoryStatus })} className={`${fieldClass} !mt-0`}>
                    <option value="">Todos los resultados</option>
                    <option value="delivered">Entregados</option>
                    <option value="out_of_zone">Fuera de zona o sin GPS</option>
                    <option value="failed">No entregados</option>
                    <option value="cancelled">Cancelados</option>
                </select>
                <select aria-label="Repartidor" value={filters.driverId} onChange={(event) => update({ driverId: event.target.value })} className={`${fieldClass} !mt-0`}>
                    <option value="">Todos los repartidores</option>
                    {drivers.map((driver) => <option key={driver.id} value={driver.id}>{driver.name}</option>)}
                </select>
                <input type="date" aria-label="Desde" title="Desde" value={filters.from} onChange={(event) => update({ from: event.target.value })} className={`${fieldClass} !mt-0`} />
                <input type="date" aria-label="Hasta" title="Hasta" value={filters.to} onChange={(event) => update({ to: event.target.value })} className={`${fieldClass} !mt-0`} />
                <button type="button" onClick={exportExcel} disabled={exporting || !result?.total} className={`${secondaryButton} col-span-2 lg:col-span-1`}><Download size={16} /> {exporting ? 'Exportando...' : 'Exportar'}</button>
            </div>

            {error && <p role="alert" className="rounded-2xl border border-red-100 bg-red-50 px-4 py-3 text-sm font-bold text-red-700">{error} <button type="button" onClick={load} className="underline">Reintentar</button></p>}
            {!result && !error && <p className="p-8 text-center font-bold text-gray-500">Cargando historial...</p>}
            {result?.total === 0 && <p className="rounded-[2rem] border border-gray-100 bg-white p-10 text-center font-bold text-gray-600">No hay registros con estos filtros.</p>}

            {result && result.total > 0 && (
                <>
                    <p className="px-2 text-sm font-medium text-gray-600">{result.total === 1 ? '1 registro' : `${result.total} registros`}</p>
                    <ul className="space-y-3">
                        {result.rows.map((row) => {
                            const location = locationStatusLabel(row.location_status, row.distance_m);
                            return (
                                <li key={row.id} className="flex flex-col gap-3 rounded-3xl border border-gray-100 bg-white p-4 shadow-sm sm:flex-row sm:items-start sm:justify-between sm:p-5">
                                    <div className="min-w-0 space-y-1">
                                        <p className="break-words font-black text-gray-900">{row.client_name}</p>
                                        <p className="text-sm font-medium text-gray-600">Factura {row.invoice_number || '—'} · Pedido #{row.folio || '—'} · {formatDateTime(row.happened_at)}{row.driver_name && ` · ${row.driver_name}`}</p>
                                        <p className="break-words text-sm font-medium text-gray-700">
                                            {row.status === 'delivered' && (row.received_by_name ? `Recibió ${row.received_by_name}` : 'Sin registro de quién recibió')}
                                            {row.status === 'failed' && `${failureReasonLabel(row.failure_reason)}${row.failure_detail ? `: ${row.failure_detail}` : ''}`}
                                            {row.status === 'cancelled' && (row.notes || 'Despacho cancelado')}
                                        </p>
                                        {location && <p className={`text-sm font-medium ${['out_of_zone', 'no_gps'].includes(row.location_status || '') ? 'text-amber-800' : 'text-gray-600'}`}>{location}{row.location_note && `: ${row.location_note}`}</p>}
                                    </div>
                                    <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">
                                        <span className={`${badgeClass} ${STATUS[row.status].className}`}>{STATUS[row.status].label}</span>
                                        {row.proof_photo_url && <button type="button" onClick={() => setPhoto({ url: row.proof_photo_url!, title: `Pedido ${row.folio || ''}` })} className={secondaryButton}><ImageIcon size={16} /> Ver foto</button>}
                                        {row.cancelled_queue_id && <button type="button" onClick={() => requeue(row)} className={secondaryButton}><RotateCcw size={16} /> Reactivar</button>}
                                    </div>
                                </li>
                            );
                        })}
                    </ul>
                    {result.rows.length < result.total && limit < 1000 && <button type="button" onClick={() => setLimit((value) => Math.min(value + PAGE_SIZE, 1000))} className={`${secondaryButton} w-full`}>Mostrar más ({result.rows.length} de {result.total})</button>}
                    {limit >= 1000 && result.total > 1000 && <p className="text-center text-sm font-medium text-gray-600">Se muestran los 1.000 más recientes. Usa los filtros o exporta para ver el resto.</p>}
                </>
            )}
            {photo && <PhotoViewer {...photo} onClose={() => setPhoto(null)} />}
        </div>
    );
};

export default DispatchHistory;
