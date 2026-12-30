import { useMemo, useState } from 'react';
import { AlertTriangle, MapPin, Pencil } from 'lucide-react';
import { supabase } from '../../services/supabase';
import { chileToday, failureReasonLabel, formatDateOnly, formatDateTime, fullAddress } from '../../utils/dispatch';
import { confirmAction, notify } from '../../utils/feedback';
import { badgeClass, dangerButton, fieldClass, labelClass, primaryButton, secondaryButton } from '../logistics/ui';
import { cleanText, Driver, errorText, OrderFlowPills, QueueItem } from './shared';
import { LocationIssue } from './useQueueLocations';

type DispatchQueueProps = {
    items: QueueItem[];
    drivers: Driver[];
    issues: Record<string, LocationIssue>;
    onItemsChange: (update: (items: QueueItem[]) => QueueItem[]) => void;
    onReload: () => void;
    onRoutesCreated: () => void;
};

const ISSUE_TEXT: Record<LocationIssue, string> = {
    not_found: 'Google no encuentra esta dirección. Corrígela para que aparezca en el mapa.',
    imprecise: 'La dirección no tiene número o está incompleta. Corrígela para que aparezca en el mapa.',
    unavailable: 'No se pudo consultar el mapa. Actualiza la página para reintentar.',
};
const money = new Intl.NumberFormat('es-CL', { style: 'currency', currency: 'CLP', maximumFractionDigits: 0 });

const AddressEditor = ({ item, onSaved, onCancel }: { item: QueueItem; onSaved: (address: string, comuna: string | null) => void; onCancel: () => void }) => {
    const [address, setAddress] = useState(item.client_address_snapshot || '');
    const [comuna, setComuna] = useState(item.client_comuna_snapshot || '');
    const [saving, setSaving] = useState(false);

    const save = async (event: React.FormEvent) => {
        event.preventDefault();
        if (!address.trim()) {
            notify.warning('Escribe la dirección.');
            return;
        }
        setSaving(true);
        // La coordenada anterior correspondia a la direccion anterior.
        const { error } = await supabase.from('dispatch_queue_items').update({
            client_address_snapshot: address.trim(),
            client_comuna_snapshot: comuna.trim() || null,
            client_lat_snapshot: null,
            client_lng_snapshot: null,
            address_source: 'excel',
        }).eq('id', item.id);
        setSaving(false);
        if (error) notify.error(error.message);
        else onSaved(address.trim(), comuna.trim() || null);
    };

    return (
        <form onSubmit={save} className="grid gap-3 rounded-2xl bg-gray-50 p-4 sm:grid-cols-[2fr_1fr]">
            <label className={labelClass}>Dirección<input autoFocus value={address} onChange={(event) => setAddress(event.target.value)} className={fieldClass} /></label>
            <label className={labelClass}>Comuna<input value={comuna} onChange={(event) => setComuna(event.target.value)} className={fieldClass} /></label>
            <p className="text-xs font-medium text-gray-600 sm:col-span-2">Cambia solo este despacho, no la ficha del cliente.</p>
            <div className="flex gap-2 sm:col-span-2">
                <button type="submit" disabled={saving} className={primaryButton}>{saving ? 'Guardando...' : 'Guardar dirección'}</button>
                <button type="button" onClick={onCancel} className={secondaryButton}>Volver</button>
            </div>
        </form>
    );
};

const DispatchQueue = ({ items, drivers, issues, onItemsChange, onReload, onRoutesCreated }: DispatchQueueProps) => {
    const [search, setSearch] = useState('');
    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [bulkDriver, setBulkDriver] = useState('');
    const [date, setDate] = useState(chileToday());
    const [busy, setBusy] = useState(false);
    const [editingId, setEditingId] = useState<string | null>(null);

    const visible = useMemo(() => {
        const term = cleanText(search);
        if (!term) return items;
        return items.filter((item) => [
            item.invoice_number, item.order_folio_input, item.client_rut_input, item.client_name_snapshot, item.client_address_snapshot,
            item.client_comuna_snapshot, item.seller_name_snapshot, drivers.find((driver) => driver.id === item.assigned_driver_id)?.name,
        ].some((value) => cleanText(value).includes(term)));
    }, [items, search, drivers]);

    // Lo que el buscador oculta no se despacha sin que se vea.
    const chosen = visible.filter((item) => selected.has(item.id));
    const allChosen = visible.length > 0 && chosen.length === visible.length;

    const toggle = (ids: string[], checked: boolean) => setSelected((prev) => {
        const next = new Set(prev);
        ids.forEach((id) => (checked ? next.add(id) : next.delete(id)));
        return next;
    });

    const assignDriver = async (ids: string[], driverId: string) => {
        const { data, error } = await supabase.from('dispatch_queue_items').update({ assigned_driver_id: driverId || null }).in('id', ids).eq('status', 'queued').select('id');
        if (error) {
            notify.error(error.message);
            return;
        }
        const changed = new Set((data || []).map((row: any) => row.id));
        onItemsChange((prev) => prev.map((item) => (changed.has(item.id) ? { ...item, assigned_driver_id: driverId || null } : item)));
        if (changed.size < ids.length) {
            notify.warning('Algunos pedidos ya no están en la cola. Se actualizó la lista.');
            onReload();
        }
    };

    const applyBulkDriver = async () => {
        setBusy(true);
        for (let index = 0; index < chosen.length; index += 100) await assignDriver(chosen.slice(index, index + 100).map((item) => item.id), bulkDriver);
        setBulkDriver('');
        setBusy(false);
    };

    const createRoutes = async () => {
        const withoutDriver = chosen.filter((item) => !item.assigned_driver_id);
        if (withoutDriver.length > 0) {
            notify.warning(`Asigna repartidor a: ${withoutDriver.slice(0, 5).map((item) => `factura ${item.invoice_number}`).join(', ')}${withoutDriver.length > 5 ? ` y ${withoutDriver.length - 5} más` : ''}.`);
            return;
        }
        setBusy(true);
        try {
            const { error } = await supabase.rpc('create_dispatch_routes_from_queue', {
                p_items: chosen.map((item) => ({ queue_item_id: item.id, driver_id: item.assigned_driver_id })),
                p_dispatch_date: date || null,
            });
            if (error) throw error;
            const count = new Set(chosen.map((item) => item.assigned_driver_id)).size;
            notify.success(count === 1 ? 'Ruta creada.' : `Se crearon ${count} rutas.`);
            setSelected(new Set());
            onRoutesCreated();
        } catch (error) {
            notify.error(errorText(error, 'No se pudieron crear las rutas.'));
            onReload();
        } finally {
            setBusy(false);
        }
    };

    const cancelItem = async (item: QueueItem) => {
        const accepted = await confirmAction({
            title: 'Cancelar despacho',
            message: `La factura ${item.invoice_number} de ${item.client_name_snapshot} saldrá de la cola. Puedes reactivarla desde el historial.`,
            confirmLabel: 'Cancelar despacho',
            destructive: true,
        });
        if (!accepted) return;
        const { error } = await supabase.rpc('cancel_dispatch_item', { p_queue_item_id: item.id, p_reason: null });
        if (error) notify.error(error.message);
        else notify.success('Despacho cancelado.');
        onReload();
    };

    if (items.length === 0) return <div className="rounded-[2rem] border border-gray-100 bg-white p-10 text-center font-bold text-gray-600">No hay pedidos en la cola. Carga un Excel de facturas para empezar.</div>;

    return (
        <div className="space-y-4">
            <input value={search} onChange={(event) => setSearch(event.target.value)} aria-label="Buscar en la cola" placeholder="Buscar por factura, pedido, cliente, dirección, vendedor o repartidor" className={`${fieldClass} !mt-0`} />

            <div className="space-y-4">
                {visible.length === 0 && <p className="rounded-[2rem] border border-gray-100 bg-white p-10 text-center font-bold text-gray-600">Ningún pedido coincide con la búsqueda.</p>}
                {visible.map((item) => (
                    <article key={item.id} className="space-y-4 rounded-[2rem] border border-gray-100 bg-white p-4 shadow-sm sm:p-5">
                        <div className="flex flex-col gap-4 lg:flex-row lg:justify-between">
                            <div className="flex min-w-0 flex-1 gap-3">
                                <input type="checkbox" aria-label={`Seleccionar ${item.client_name_snapshot}`} checked={selected.has(item.id)} onChange={(event) => toggle([item.id], event.target.checked)} className="mt-1 h-5 w-5 shrink-0 rounded border-gray-300 text-indigo-600" />
                                <div className="min-w-0 flex-1 space-y-2">
                                    <h3 className="break-words text-lg font-black text-gray-900">{item.client_name_snapshot}</h3>
                                    <p className="text-sm font-bold text-gray-600">Factura {item.invoice_number} · Pedido #{item.order_folio_input}{typeof item.order_total_snapshot === 'number' && ` · ${money.format(item.order_total_snapshot)}`}</p>
                                    <p className="flex items-start gap-2 text-sm font-medium text-gray-700">
                                        <MapPin size={16} className="mt-0.5 shrink-0 text-gray-400" />
                                        <span className="min-w-0 break-words">
                                            {fullAddress({ client_address: item.client_address_snapshot, client_comuna: item.client_comuna_snapshot }) || 'Sin dirección'}{item.client_office_snapshot && ` · ${item.client_office_snapshot}`}
                                            {' '}<button type="button" onClick={() => setEditingId(item.id)} className="inline-flex items-center gap-1 font-bold text-indigo-700 underline"><Pencil size={12} /> Corregir</button>
                                        </span>
                                    </p>
                                    {issues[item.id] && editingId !== item.id && <p className="flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-sm font-bold text-amber-900"><AlertTriangle size={16} className="mt-0.5 shrink-0" />{ISSUE_TEXT[issues[item.id]]}</p>}
                                    {item.attempt_count > 0 && (
                                        <p className={`${badgeClass} border-rose-100 bg-rose-50 text-rose-800`}>
                                            {item.attempt_count === 1 ? '1 intento fallido' : `${item.attempt_count} intentos fallidos`}: {failureReasonLabel(item.last_failure_reason)}, {formatDateTime(item.last_failure_at)}
                                        </p>
                                    )}
                                    <p className="break-words text-xs font-medium text-gray-500">{[`RUT ${item.client_rut_input}`, item.client_phone_snapshot, `Vendedor: ${item.seller_name_snapshot || item.seller_email_snapshot || 'sin registro'}`, `Cargado ${formatDateTime(item.imported_at)}`].filter(Boolean).join(' · ')}</p>
                                    <OrderFlowPills row={item} />
                                </div>
                            </div>
                            <div className="flex shrink-0 flex-col gap-2 lg:w-64">
                                <select aria-label="Repartidor" value={item.assigned_driver_id || ''} onChange={(event) => void assignDriver([item.id], event.target.value)} className={`${fieldClass} !mt-0`}>
                                    <option value="">Sin repartidor</option>
                                    {drivers.map((driver) => <option key={driver.id} value={driver.id}>{driver.name}</option>)}
                                </select>
                                <button type="button" onClick={() => cancelItem(item)} className={dangerButton}>Cancelar despacho</button>
                            </div>
                        </div>
                        {editingId === item.id && (
                            <AddressEditor
                                item={item}
                                onCancel={() => setEditingId(null)}
                                onSaved={(address, comuna) => {
                                    setEditingId(null);
                                    onItemsChange((prev) => prev.map((row) => (row.id === item.id ? { ...row, client_address_snapshot: address, client_comuna_snapshot: comuna, client_lat_snapshot: null, client_lng_snapshot: null, address_source: 'excel' } : row)));
                                }}
                            />
                        )}
                    </article>
                ))}
            </div>

            <div className="sticky bottom-2 z-20 flex flex-col gap-3 rounded-[2rem] border border-gray-200 bg-white p-4 shadow-lg lg:flex-row lg:items-center lg:justify-between">
                <label className="flex items-center gap-3 text-sm font-bold text-gray-800">
                    <input type="checkbox" checked={allChosen} onChange={(event) => toggle(visible.map((item) => item.id), event.target.checked)} className="h-5 w-5 rounded border-gray-300 text-indigo-600" />
                    {chosen.length > 0 ? `${chosen.length} de ${visible.length} seleccionados` : `Seleccionar los ${visible.length} visibles`}
                </label>
                {chosen.length > 0 && (
                    <div className="grid grid-cols-2 gap-2 sm:flex">
                        <select aria-label="Repartidor para los seleccionados" value={bulkDriver} onChange={(event) => setBulkDriver(event.target.value)} className={`${fieldClass} !mt-0 sm:w-48`}>
                            <option value="">Repartidor...</option>
                            {drivers.map((driver) => <option key={driver.id} value={driver.id}>{driver.name}</option>)}
                        </select>
                        <button type="button" onClick={applyBulkDriver} disabled={!bulkDriver || busy} className={secondaryButton}>Asignar</button>
                        <input type="date" aria-label="Fecha de despacho" title={`Fecha de despacho: ${formatDateOnly(date)}`} value={date} min={chileToday()} onChange={(event) => setDate(event.target.value)} className={`${fieldClass} !mt-0 sm:w-40`} />
                        <button type="button" onClick={createRoutes} disabled={busy} className={primaryButton}>{busy ? 'Un momento...' : 'Crear rutas'}</button>
                    </div>
                )}
            </div>
        </div>
    );
};

export default DispatchQueue;
