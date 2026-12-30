/**
 * Cola de registros hechos en terreno (entregas, intentos fallidos y retiros).
 *
 * Todo registro se guarda primero en el telefono y luego se envia; si no hay senal queda
 * esperando. El envio se puede repetir sin duplicar: las funciones de la base responden lo
 * mismo ante un reintento y la foto usa siempre la misma ruta.
 *
 * Este archivo no conoce ni IndexedDB ni Supabase para poder probarlo.
 */

export type OutboxPhoto = { bytes: ArrayBuffer; type: string };

export type OutboxEntry = {
    id: string;
    actorId: string;
    kind: 'delivery' | 'failed_delivery' | 'pickup_create' | 'pickup_complete';
    /** route_item o retiro al que corresponde; una pantalla lo usa para no mostrarlo como pendiente. */
    targetId: string;
    label: string;
    payload: Record<string, unknown>;
    photos: OutboxPhoto[];
    capturedAt: string;
    /** Mensaje de la base cuando rechaza el registro. Sin senal queda en null. */
    rejection: string | null;
};

export type OutboxStore = {
    list(): Promise<OutboxEntry[]>;
    put(entry: OutboxEntry): Promise<void>;
    remove(id: string): Promise<void>;
};

export type SubmitResult = 'sent' | 'queued';

/** Falta de red, servidor caido o sesion vencida: el registro es valido y hay que reintentar. */
export const isTransientError = (error: any): boolean => {
    const status = Number(error?.status ?? error?.statusCode ?? 0);
    if (status === 401 || status === 408 || status === 429 || status >= 500) return true;
    const code = String(error?.code || '');
    if (/^PGRST30[0-9]$/.test(code) || /^(08|53|57|40)/.test(code)) return true;
    if (code) return false;
    const message = String(error?.message || error || '').toLowerCase();
    return /failed to fetch|load failed|networkerror|network request failed|network error|timeout|timed out|aborted|jwt expired|bad gateway|service unavailable|gateway/.test(message);
};

export const createOutbox = (store: OutboxStore, send: (entry: OutboxEntry) => Promise<void>) => {
    let entries: OutboxEntry[] = [];
    const listeners = new Set<() => void>();
    let chain: Promise<unknown> = Promise.resolve();

    const refresh = async () => {
        const next = await store.list();
        next.sort((a, b) => a.capturedAt.localeCompare(b.capturedAt));
        entries = next;
        listeners.forEach((listener) => listener());
    };

    /** Un envio a la vez: dos en paralelo subirian la misma foto. */
    const exclusive = <T,>(task: () => Promise<T>): Promise<T> => {
        const run = chain.then(task, task);
        chain = run.catch(() => undefined);
        return run;
    };

    return {
        subscribe(listener: () => void) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        getSnapshot: () => entries,
        refresh,

        /** Envia un registro recien hecho. Si la base lo rechaza, no se guarda y se informa. */
        async submit(entry: OutboxEntry): Promise<SubmitResult> {
            let stored = true;
            try {
                await store.put(entry);
                await refresh();
            } catch {
                // Sin almacenamiento (navegacion privada, disco lleno) solo queda enviar ahora.
                stored = false;
            }

            return exclusive(async () => {
                try {
                    await send(entry);
                } catch (error) {
                    if (stored && isTransientError(error)) return 'queued' as const;
                    if (stored) {
                        await store.remove(entry.id);
                        await refresh();
                    }
                    throw error;
                }
                if (stored) {
                    await store.remove(entry.id);
                    await refresh();
                }
                return 'sent' as const;
            });
        },

        /** Reintenta lo pendiente de un usuario. Se detiene al primer corte de red. */
        flush: (actorId: string) => exclusive(async () => {
            let sent = 0;
            const pending = (await store.list())
                .filter((entry) => entry.actorId === actorId && !entry.rejection)
                .sort((a, b) => a.capturedAt.localeCompare(b.capturedAt));

            for (const entry of pending) {
                try {
                    await send(entry);
                    await store.remove(entry.id);
                    sent += 1;
                } catch (error: any) {
                    if (isTransientError(error)) break;
                    await store.put({ ...entry, rejection: String(error?.message || 'El servidor rechazó el registro.') });
                }
            }
            await refresh();
            return sent;
        }),

        /** Vuelve a dejar pendiente un registro rechazado, con los datos corregidos. */
        async retry(id: string, changes: Record<string, unknown> = {}) {
            const entry = (await store.list()).find((item) => item.id === id);
            if (!entry) return;
            await store.put({ ...entry, rejection: null, payload: { ...entry.payload, ...changes } });
            await refresh();
        },

        async discard(id: string) {
            await store.remove(id);
            await refresh();
        },
    };
};
