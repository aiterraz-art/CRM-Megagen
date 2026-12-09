import { LockKeyhole, UserCircle2 } from 'lucide-react';
import { normalizeRut, type ReadonlyClientSearchResult } from './clientHelpers';

type ReadonlyClientMatchesProps = {
    loading: boolean;
    error: string | null;
    clients: ReadonlyClientSearchResult[];
};

/** Coincidencias de la busqueda en carteras ajenas: se pueden consultar pero no tomar. */
const ReadonlyClientMatches = ({ loading, error, clients }: ReadonlyClientMatchesProps) => (
    <section className="rounded-3xl border border-amber-200 bg-amber-50/70 p-5">
        <div className="flex items-start gap-3">
            <div className="mt-0.5 rounded-xl bg-amber-100 p-2 text-amber-700">
                <LockKeyhole size={18} />
            </div>
            <div>
                <h3 className="font-black text-amber-950">Coincidencias en otras carteras</h3>
                <p className="mt-1 text-sm text-amber-800">
                    Estos clientes pertenecen a otro vendedor. Puedes consultar sus datos y responsable, pero no seleccionarlos ni modificarlos.
                </p>
            </div>
        </div>

        {loading ? (
            <p className="mt-4 text-sm font-medium text-amber-800">Buscando coincidencias...</p>
        ) : error ? (
            <p className="mt-4 text-sm font-medium text-red-700">{error}</p>
        ) : (
            <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                {clients.map((client) => (
                    <article
                        key={client.id}
                        aria-disabled="true"
                        className="cursor-not-allowed rounded-2xl border border-amber-200 bg-white/80 p-4 opacity-80 grayscale-[0.15]"
                    >
                        <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                                <h4 className="truncate font-black text-gray-800">{client.name}</h4>
                                <p className="mt-1 text-xs font-bold uppercase tracking-wider text-gray-500">
                                    {normalizeRut(client.rut || '') || 'Sin RUT'}
                                </p>
                            </div>
                            <LockKeyhole size={16} className="shrink-0 text-amber-600" aria-label="Solo lectura" />
                        </div>
                        <div className="mt-3 space-y-1.5 text-xs text-gray-600">
                            {(client.address || client.comuna) && <p>{[client.address, client.office, client.comuna].filter(Boolean).join(', ')}</p>}
                            {client.phone && <p>{client.phone}</p>}
                            {client.email && <p className="truncate">{client.email}</p>}
                        </div>
                        <p className="mt-3 flex items-center gap-1.5 text-xs font-bold text-amber-800">
                            <UserCircle2 size={14} />
                            Vendedor: {client.seller_name || 'Sin vendedor asignado'}
                        </p>
                    </article>
                ))}
            </div>
        )}
    </section>
);

export default ReadonlyClientMatches;
