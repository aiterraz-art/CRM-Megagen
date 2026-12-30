import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { supabase } from '../../services/supabase';
import { fieldClass, labelClass } from '../logistics/ui';

export type PickedClient = { clientId: string | null; clientName: string; clientRut: string; clientAddress: string; clientPhone?: string };
type SearchResult = { id: string; name: string; rut: string | null; address: string | null; phone: string | null };

/** Razon social: se elige de los clientes del CRM o, si no aparece, se escribe a mano. */
const ClientPicker = ({ value, onChange, disabled = false }: { value: PickedClient; onChange: (client: PickedClient) => void; disabled?: boolean }) => {
    const [results, setResults] = useState<SearchResult[]>([]);
    const [state, setState] = useState<'idle' | 'searching' | 'done' | 'error'>('idle');
    const term = value.clientName.trim();

    useEffect(() => {
        setResults([]);
        if (value.clientId || disabled || term.length < 3) {
            setState('idle');
            return;
        }
        let cancelled = false;
        setState('searching');
        const timer = window.setTimeout(async () => {
            const { data, error } = await supabase.rpc('search_clients_for_pickup', { p_term: term });
            if (cancelled) return;
            setResults((data || []) as SearchResult[]);
            setState(error ? 'error' : 'done');
        }, 350);
        return () => {
            cancelled = true;
            window.clearTimeout(timer);
        };
    }, [term, value.clientId, disabled]);

    if (value.clientId) {
        return (
            <div>
                <p className={labelClass}>Razón social del cliente</p>
                <div className="mt-1.5 flex items-start justify-between gap-3 rounded-xl border border-indigo-100 bg-indigo-50 px-4 py-3">
                    <div className="min-w-0">
                        <p className="break-words font-black text-gray-900">{value.clientName}</p>
                        <p className="break-words text-xs font-medium text-gray-600">{[value.clientRut, value.clientAddress].filter(Boolean).join(' · ') || 'Sin RUT ni dirección'}</p>
                    </div>
                    {!disabled && (
                        <button type="button" aria-label="Cambiar cliente" onClick={() => onChange({ clientId: null, clientName: '', clientRut: '', clientAddress: '', clientPhone: '' })} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white text-gray-600"><X size={16} /></button>
                    )}
                </div>
            </div>
        );
    }

    return (
        <div>
            <label className={labelClass}>Razón social del cliente
                <input value={value.clientName} disabled={disabled} onChange={(event) => onChange({ ...value, clientName: event.target.value })} autoComplete="off" placeholder="Busca por nombre o RUT" className={fieldClass} />
            </label>
            {results.length > 0 && (
                <ul className="mt-2 max-h-64 divide-y divide-gray-100 overflow-y-auto rounded-xl border border-gray-200">
                    {results.map((client) => (
                        <li key={client.id}>
                            <button
                                type="button"
                                onClick={() => onChange({ clientId: client.id, clientName: client.name, clientRut: client.rut || '', clientAddress: client.address || '', clientPhone: client.phone || '' })}
                                className="w-full px-4 py-3 text-left hover:bg-gray-50"
                            >
                                <span className="block break-words text-sm font-black text-gray-900">{client.name}</span>
                                <span className="block break-words text-xs font-medium text-gray-500">{[client.rut, client.address].filter(Boolean).join(' · ')}</span>
                            </button>
                        </li>
                    ))}
                </ul>
            )}
            <p role="status" className="mt-1.5 text-xs font-medium text-gray-500">
                {state === 'searching' && 'Buscando...'}
                {state === 'done' && results.length === 0 && 'No está en el CRM. Se guardará con el nombre que escribiste.'}
                {state === 'error' && 'No se pudo buscar. Puedes escribir la razón social completa y continuar.'}
            </p>
        </div>
    );
};

export default ClientPicker;
