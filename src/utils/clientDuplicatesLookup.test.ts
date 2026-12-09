import { beforeEach, describe, expect, it, vi } from 'vitest';

const { queries, clientsTable } = vi.hoisted(() => ({
    queries: [] as Array<{ op: string; column: string; value: unknown }>,
    clientsTable: [] as any[],
}));

vi.mock('../services/supabase', () => ({
    supabase: {
        from: () => {
            let rows = [...clientsTable];
            const chain: any = {
                select: () => chain,
                in: (column: string, values: string[]) => {
                    queries.push({ op: 'in', column, value: values });
                    rows = rows.filter((row) => values.includes(row[column]));
                    return chain;
                },
                ilike: (column: string, pattern: string) => {
                    queries.push({ op: 'ilike', column, value: pattern });
                    const needle = pattern.replace(/%/g, '').toLowerCase();
                    rows = rows.filter((row) => String(row[column] || '').toLowerCase().includes(needle));
                    return chain;
                },
                limit: () => chain,
                then: (onFulfilled: any, onRejected: any) => Promise.resolve({ data: rows, error: null }).then(onFulfilled, onRejected),
            };
            return chain;
        },
    },
}));

import { findPotentialDuplicateClient } from './clientDuplicates';

const incoming = (fields: Record<string, unknown>): any => ({
    rut: null, name: '', email: null, phone: null, address: null, purchase_contact: null, comuna: null, office: null, lat: null, lng: null,
    ...fields,
});

beforeEach(() => {
    queries.length = 0;
    clientsTable.length = 0;
});

describe('findPotentialDuplicateClient', () => {
    it('busca por RUT en sus distintas formas de escritura', async () => {
        clientsTable.push({ id: 'c1', name: 'Centro Odontologico Norte', rut: '12.345.678-K' });
        const match = await findPotentialDuplicateClient(incoming({ name: 'Clinica Sonrisa', rut: '12345678k' }));

        const rutQuery = queries.find((query) => query.op === 'in' && query.column === 'rut');
        expect(rutQuery?.value).toEqual(expect.arrayContaining(['12345678-K', '12345678K', '12.345.678-K', '12.345.678-k']));
        // Aunque el nombre no se parezca, el RUT identifica al cliente.
        expect(match?.client.id).toBe('c1');
        expect(match?.reasons).toEqual(['rut']);
    });

    it('con RUT distinto no fusiona aunque el nombre sea igual', async () => {
        clientsTable.push({ id: 'c1', name: 'Clinica Sonrisa', rut: '7.654.321-0', phone: '912345678' });
        const match = await findPotentialDuplicateClient(incoming({ name: 'Clinica Sonrisa', rut: '12.345.678-5', phone: '912345678' }));
        expect(match).toBeNull();
    });

    it('un lead sin RUT solo se une a una ficha con el mismo nombre y otro dato', async () => {
        clientsTable.push({ id: 'c1', name: 'Clinica Sonrisa', rut: '12.345.678-5', phone: '912345678' });
        expect(await findPotentialDuplicateClient(incoming({ name: 'Clinica Sonrisa' }))).toBeNull();
        expect((await findPotentialDuplicateClient(incoming({ name: 'Clinica Sonrisa', phone: '+56 9 1234 5678' })))?.client.id).toBe('c1');
    });
});
