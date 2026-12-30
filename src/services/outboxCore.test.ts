import { describe, expect, it } from 'vitest';
import { createOutbox, isTransientError, OutboxEntry, OutboxStore } from './outboxCore';

const memoryStore = () => {
    const rows = new Map<string, OutboxEntry>();
    const store: OutboxStore = {
        list: async () => [...rows.values()],
        put: async (entry) => void rows.set(entry.id, entry),
        remove: async (id) => void rows.delete(id),
    };
    return { rows, store };
};

const entry = (id: string, extra: Partial<OutboxEntry> = {}): OutboxEntry => ({
    id, actorId: 'driver', kind: 'delivery', targetId: `item-${id}`, label: id, payload: {},
    photos: [], capturedAt: `2026-12-30T10:0${id}:00Z`, rejection: null, ...extra,
});

const offline = () => new TypeError('Failed to fetch');
const rejected = (message: string) => Object.assign(new Error(message), { code: 'P0001', status: 400 });

describe('isTransientError', () => {
    it('distingue falta de red de un rechazo de la base', () => {
        expect(isTransientError(offline())).toBe(true);
        expect(isTransientError(Object.assign(new Error('TypeError: Load failed'), { code: '', status: 0 }))).toBe(true);
        expect(isTransientError({ message: 'x', status: 503 })).toBe(true);
        expect(isTransientError({ message: 'JWT expired', code: 'PGRST301', status: 401 })).toBe(true);
        expect(isTransientError(rejected('El pedido fue cancelado'))).toBe(false);
        // Un rechazo cuyo texto menciona la red sigue siendo un rechazo.
        expect(isTransientError(rejected('timeout de la visita'))).toBe(false);
    });
});

describe('createOutbox', () => {
    it('envia y no deja nada guardado', async () => {
        const { rows, store } = memoryStore();
        const outbox = createOutbox(store, async () => undefined);
        expect(await outbox.submit(entry('1'))).toBe('sent');
        expect(rows.size).toBe(0);
    });

    it('sin red guarda el registro y lo envia despues, en orden', async () => {
        const { rows, store } = memoryStore();
        let online = false;
        const sent: string[] = [];
        const outbox = createOutbox(store, async (item) => {
            if (!online) throw offline();
            sent.push(item.id);
        });
        expect(await outbox.submit(entry('2'))).toBe('queued');
        expect(await outbox.submit(entry('1'))).toBe('queued');
        expect(outbox.getSnapshot().map((item) => item.id)).toEqual(['1', '2']);
        expect(await outbox.flush('driver')).toBe(0);
        expect(rows.size).toBe(2);
        online = true;
        expect(await outbox.flush('driver')).toBe(2);
        expect(sent).toEqual(['1', '2']);
        expect(rows.size).toBe(0);
    });

    it('un rechazo inmediato se informa y no queda guardado', async () => {
        const { rows, store } = memoryStore();
        const outbox = createOutbox(store, async () => { throw rejected('Pedido cancelado'); });
        await expect(outbox.submit(entry('1'))).rejects.toThrow('Pedido cancelado');
        expect(rows.size).toBe(0);
    });

    it('un rechazo tardio se conserva, no frena a los demas y se puede corregir', async () => {
        const { rows, store } = memoryStore();
        rows.set('1', entry('1'));
        rows.set('2', entry('2'));
        const outbox = createOutbox(store, async (item) => {
            if (item.id === '1' && !item.payload.p_location_note) throw rejected('MOTIVO_UBICACION: indica');
        });
        expect(await outbox.flush('driver')).toBe(1);
        expect(rows.get('1')?.rejection).toContain('MOTIVO_UBICACION');
        expect(await outbox.flush('driver')).toBe(0);
        await outbox.retry('1', { p_location_note: 'recibió en otra sucursal' });
        expect(await outbox.flush('driver')).toBe(1);
        expect(rows.size).toBe(0);
    });

    it('no envia registros de otro usuario del mismo telefono', async () => {
        const { rows, store } = memoryStore();
        rows.set('1', entry('1', { actorId: 'otro' }));
        const outbox = createOutbox(store, async () => undefined);
        expect(await outbox.flush('driver')).toBe(0);
        expect(rows.size).toBe(1);
    });

    it('nunca envia dos registros a la vez', async () => {
        const { store } = memoryStore();
        let active = 0;
        let maxActive = 0;
        const outbox = createOutbox(store, async () => {
            active += 1;
            maxActive = Math.max(maxActive, active);
            await new Promise((resolve) => setTimeout(resolve, 5));
            active -= 1;
        });
        await Promise.all([outbox.submit(entry('1')), outbox.submit(entry('2')), outbox.flush('driver')]);
        expect(maxActive).toBe(1);
    });

    it('sin almacenamiento avisa que no hay red en vez de decir que quedo guardado', async () => {
        const store: OutboxStore = { list: async () => [], put: async () => { throw new Error('quota'); }, remove: async () => undefined };
        const outbox = createOutbox(store, async () => { throw offline(); });
        await expect(outbox.submit(entry('1'))).rejects.toThrow('Failed to fetch');
    });
});
