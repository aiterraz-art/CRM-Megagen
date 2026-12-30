import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { supabase } from './supabase';
import { PICKUP_PHOTOS_BUCKET } from '../utils/pickups';
import { createOutbox, OutboxEntry, OutboxPhoto, OutboxStore } from './outboxCore';

const DB_NAME = 'crm_delivery_outbox';
const STORE_NAME = 'entries';
const FLUSH_INTERVAL_MS = 60_000;
const DELIVERY_PROOFS_BUCKET = import.meta.env.VITE_DELIVERY_PROOFS_BUCKET || 'evidence-photos';

const openDatabase = () =>
    new Promise<IDBDatabase>((resolve, reject) => {
        if (typeof indexedDB === 'undefined') {
            reject(new Error('Este navegador no permite guardar registros sin señal.'));
            return;
        }
        const request = indexedDB.open(DB_NAME, 1);
        request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME, { keyPath: 'id' });
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });

const withStore = async <T,>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const database = await openDatabase();
    try {
        return await new Promise<T>((resolve, reject) => {
            const transaction = database.transaction(STORE_NAME, mode);
            const request = action(transaction.objectStore(STORE_NAME));
            // Se espera el fin de la transaccion: antes de eso la foto aun no esta en disco.
            transaction.oncomplete = () => resolve(request.result);
            transaction.onerror = () => reject(transaction.error);
            transaction.onabort = () => reject(transaction.error);
        });
    } finally {
        database.close();
    }
};

const indexedDbStore: OutboxStore = {
    list: () => withStore<OutboxEntry[]>('readonly', (store) => store.getAll()),
    put: async (entry) => {
        await withStore('readwrite', (store) => store.put(entry));
    },
    remove: async (id) => {
        await withStore('readwrite', (store) => store.delete(id) as IDBRequest<undefined>);
    },
};

const extensionFor = (type: string) => {
    if (type.includes('png')) return 'png';
    if (type.includes('webp')) return 'webp';
    if (type.includes('heic') || type.includes('heif')) return 'heic';
    return 'jpg';
};

/** Sube con nombre fijo: si un intento anterior alcanzo a subirla, "ya existe" es un exito. */
const uploadPhoto = async (bucket: string, path: string, photo: OutboxPhoto) => {
    const { error } = await supabase.storage
        .from(bucket)
        .upload(path, new Uint8Array(photo.bytes), { contentType: photo.type || 'image/jpeg', cacheControl: '3600', upsert: false });
    if (!error) return;
    const status = String((error as any).statusCode ?? (error as any).status ?? '');
    if (status === '409' || /already exists|duplicate/i.test(error.message || '')) return;
    throw error;
};

const callRpc = async (name: string, params: Record<string, unknown>) => {
    const { data, error, status } = await supabase.rpc(name, params);
    // Sin respuesta del servidor, supabase-js entrega status 0 y un codigo vacio.
    if (error) throw Object.assign(new Error(error.message), { code: error.code, status });
    return data;
};

export const sendDeliveryEmail = async (orderId: string): Promise<{ status: string; error?: string }> => {
    const { data, error } = await supabase.functions.invoke('send-delivery-notification', { body: { order_id: orderId } });
    if (error) return { status: 'failed', error: error.message };
    return data as { status: string; error?: string };
};

const sendEntry = async (entry: OutboxEntry) => {
    const isPickup = entry.kind === 'pickup_create' || entry.kind === 'pickup_complete';

    if (isPickup) {
        const paths: string[] = [];
        for (const [index, photo] of entry.photos.entries()) {
            const path = `${entry.targetId}/${entry.id}_${index + 1}.${extensionFor(photo.type)}`;
            await uploadPhoto(PICKUP_PHOTOS_BUCKET, path, photo);
            paths.push(path);
        }
        await callRpc(entry.kind === 'pickup_create' ? 'create_client_pickup' : 'complete_scheduled_pickup', {
            ...entry.payload,
            p_id: entry.targetId,
            p_photo_paths: paths,
            p_captured_at: entry.capturedAt,
        });
        return;
    }

    const photo = entry.photos[0];
    if (!photo) throw new Error('Falta la foto.');
    const folder = entry.kind === 'delivery' ? 'deliveries' : 'failed-attempts';
    const path = `${folder}/${entry.targetId}/${entry.id}.${extensionFor(photo.type)}`;
    await uploadPhoto(DELIVERY_PROOFS_BUCKET, path, photo);
    const { data } = supabase.storage.from(DELIVERY_PROOFS_BUCKET).getPublicUrl(path);

    const result = await callRpc(entry.kind === 'delivery' ? 'complete_delivery' : 'record_failed_delivery', {
        ...entry.payload,
        p_route_item_id: entry.targetId,
        p_photo_url: data.publicUrl,
        p_captured_at: entry.capturedAt,
    });

    if (entry.kind === 'delivery' && result?.order_id) {
        // La entrega ya quedo registrada; si el correo falla, la oficina lo ve y lo reenvia.
        void sendDeliveryEmail(result.order_id).catch(() => undefined);
    }
};

export const deliveryOutbox = createOutbox(indexedDbStore, sendEntry);

export const fileToOutboxPhoto = async (file: File): Promise<OutboxPhoto> => ({
    bytes: await file.arrayBuffer(),
    type: file.type || 'image/jpeg',
});

/** Registra algo hecho en terreno. `queued` significa guardado en el telefono, a la espera de senal. */
export const submitFieldRecord = async (input: {
    kind: OutboxEntry['kind'];
    targetId: string;
    label: string;
    payload: Record<string, unknown>;
    photos: File[];
}) => {
    const { data } = await supabase.auth.getSession();
    const actorId = data.session?.user.id;
    if (!actorId) throw new Error('Tu sesión expiró. Vuelve a iniciar sesión.');

    return deliveryOutbox.submit({
        id: crypto.randomUUID(),
        actorId,
        kind: input.kind,
        targetId: input.targetId,
        label: input.label,
        payload: input.payload,
        photos: await Promise.all(input.photos.map(fileToOutboxPhoto)),
        capturedAt: new Date().toISOString(),
        rejection: null,
    });
};

export const flushDeliveryOutbox = async () => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return 0;
    if (deliveryOutbox.getSnapshot().length === 0) return 0;
    const { data } = await supabase.auth.getSession();
    const actorId = data.session?.user.id;
    return actorId ? deliveryOutbox.flush(actorId) : 0;
};

/** Reintenta al recuperar senal, al volver a la app y cada minuto. */
export const startDeliveryOutboxWorker = () => {
    const flush = () => {
        void flushDeliveryOutbox().catch((error) => console.warn('No se pudo enviar lo pendiente:', error));
    };
    const onVisible = () => {
        if (document.visibilityState === 'visible') flush();
    };

    void deliveryOutbox.refresh().then(flush).catch(() => undefined);
    const intervalId = window.setInterval(flush, FLUSH_INTERVAL_MS);
    window.addEventListener('online', flush);
    document.addEventListener('visibilitychange', onVisible);

    return () => {
        window.clearInterval(intervalId);
        window.removeEventListener('online', flush);
        document.removeEventListener('visibilitychange', onVisible);
    };
};

/** Registros del usuario que aun no llegan al servidor. */
export const useDeliveryOutbox = (actorId: string | null | undefined, onChange?: () => void) => {
    const all = useSyncExternalStore(deliveryOutbox.subscribe, deliveryOutbox.getSnapshot);
    const entries = useMemo(() => all.filter((entry) => entry.actorId === actorId), [all, actorId]);

    useEffect(() => {
        void deliveryOutbox.refresh().catch(() => undefined);
    }, []);

    const count = entries.length;
    useEffect(() => {
        onChange?.();
        // Solo interesa cuando entra o sale un registro.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [count]);

    return entries;
};
