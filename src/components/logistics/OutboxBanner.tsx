import { useState } from 'react';
import { CloudOff, RefreshCw } from 'lucide-react';
import { deliveryOutbox, flushDeliveryOutbox } from '../../services/deliveryOutbox';
import type { OutboxEntry } from '../../services/outboxCore';
import { confirmAction, notify } from '../../utils/feedback';

const needsLocationNote = (entry: OutboxEntry) => entry.rejection?.startsWith('MOTIVO_UBICACION');

/** Muestra lo que esta guardado en el telefono y aun no llega al servidor. */
const OutboxBanner = ({ entries }: { entries: OutboxEntry[] }) => {
    const [sending, setSending] = useState(false);
    const [notes, setNotes] = useState<Record<string, string>>({});
    if (entries.length === 0) return null;

    const waiting = entries.filter((entry) => !entry.rejection);
    const rejected = entries.filter((entry) => entry.rejection);

    const sendNow = async () => {
        setSending(true);
        try {
            const sent = await flushDeliveryOutbox();
            if (sent > 0) notify.success(sent === 1 ? 'Se envió 1 registro pendiente.' : `Se enviaron ${sent} registros pendientes.`);
            else notify.warning('Aún no hay conexión. Se enviará solo cuando vuelva la señal.');
        } catch (error: any) {
            notify.error(error?.message || 'No se pudo enviar. Intenta de nuevo.');
        } finally {
            setSending(false);
        }
    };

    const retry = async (entry: OutboxEntry) => {
        const note = (notes[entry.id] || '').trim();
        if (needsLocationNote(entry) && !note) {
            notify.warning('Escribe el motivo antes de reintentar.');
            return;
        }
        await deliveryOutbox.retry(entry.id, note ? { p_location_note: note } : {});
        await sendNow();
    };

    const discard = async (entry: OutboxEntry) => {
        const accepted = await confirmAction({
            title: 'Descartar registro',
            message: `Se eliminará del teléfono el registro de ${entry.label}, con su foto. La oficina no lo recibirá.`,
            confirmLabel: 'Descartar',
            destructive: true,
        });
        if (accepted) await deliveryOutbox.discard(entry.id);
    };

    return (
        <div className="space-y-3">
            {waiting.length > 0 && (
                <div role="status" className="flex items-center gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4">
                    <CloudOff size={20} className="shrink-0 text-amber-600" />
                    <div className="min-w-0 flex-1">
                        <p className="text-sm font-black text-amber-900">{waiting.length === 1 ? '1 registro por enviar' : `${waiting.length} registros por enviar`}</p>
                        <p className="text-xs font-medium text-amber-800">Están guardados en este teléfono y se enviarán al volver la señal.</p>
                    </div>
                    <button type="button" onClick={sendNow} disabled={sending} className="inline-flex shrink-0 items-center gap-2 rounded-xl bg-amber-600 px-3 py-3 text-xs font-black text-white disabled:opacity-60">
                        <RefreshCw size={14} className={sending ? 'animate-spin' : ''} /> Enviar
                    </button>
                </div>
            )}
            {rejected.map((entry) => (
                <div key={entry.id} role="alert" className="space-y-3 rounded-2xl border border-red-200 bg-red-50 p-4">
                    <div>
                        <p className="break-words text-sm font-black text-red-900">No se pudo registrar: {entry.label}</p>
                        <p className="mt-1 text-xs font-medium text-red-800">
                            {needsLocationNote(entry) ? 'El registro se hizo lejos de la dirección del cliente. Explica por qué.' : entry.rejection}
                        </p>
                    </div>
                    {needsLocationNote(entry) && (
                        <input
                            value={notes[entry.id] || ''}
                            onChange={(event) => setNotes((prev) => ({ ...prev, [entry.id]: event.target.value }))}
                            placeholder="Motivo"
                            aria-label="Motivo de la ubicación"
                            className="w-full rounded-xl border border-red-200 bg-white px-4 py-3 text-base outline-none focus:border-red-400"
                        />
                    )}
                    <div className="flex gap-2">
                        <button type="button" onClick={() => retry(entry)} disabled={sending} className="flex-1 rounded-xl bg-red-600 py-3 text-xs font-black text-white disabled:opacity-60">Reintentar</button>
                        <button type="button" onClick={() => discard(entry)} disabled={sending} className="flex-1 rounded-xl border border-red-200 bg-white py-3 text-xs font-black text-red-700">Descartar</button>
                    </div>
                </div>
            ))}
        </div>
    );
};

export default OutboxBanner;
