// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';

const { db, rpcMock, fromMock } = vi.hoisted(() => {
    const db = {
        tables: {} as Record<string, any[]>,
        pageRows: [] as any[],
        pageError: null as unknown,
        delayBySearch: {} as Record<string, number>,
    };
    const rpcMock = vi.fn((name: string, args: any) => {
        if (name === 'search_quotations_paged') {
            const delay = db.delayBySearch[args.p_search] ?? 0;
            const rows = db.pageRows.map((row) => ({
                ...row,
                quotation: { ...row.quotation, id: args.p_search ? `${args.p_search}-${row.quotation.id}` : row.quotation.id },
            }));
            return new Promise((resolve) => setTimeout(() => resolve({ data: db.pageError ? null : rows, error: db.pageError }), delay));
        }
        return Promise.resolve({ data: null, error: null });
    });
    const fromMock = vi.fn((table: string) => {
        let rows = [...(db.tables[table] || [])];
        const chain: any = {
            select: () => chain,
            eq: (column: string, value: unknown) => { rows = rows.filter((row) => row[column] === value); return chain; },
            in: (column: string, values: unknown[]) => { rows = rows.filter((row) => values.includes(row[column])); return chain; },
            order: () => chain,
            then: (onFulfilled: any, onRejected: any) => Promise.resolve({ data: rows, error: null }).then(onFulfilled, onRejected),
        };
        return chain;
    });
    return { db, rpcMock, fromMock };
});

vi.mock('../../services/supabase', () => ({
    supabase: { rpc: rpcMock, from: fromMock, auth: { onAuthStateChange: () => undefined } },
}));

import { createQueryClient } from '../../services/queryClient';
import { fetchQuotationPage, useQuotationsPage, type QuotationPageParams } from './useQuotationsPage';

const params = (overrides: Partial<QuotationPageParams> = {}): QuotationPageParams => ({
    actorId: 'u1',
    canViewAll: false,
    status: 'All',
    search: '',
    page: 1,
    pageSize: 25,
    ...overrides,
});

const scope = { total_count: 2, scope_total: 40, scope_drafts: 5, scope_sent: 10, scope_approved: 25, scope_total_amount: 9000000, pending_mine_count: 1 };

beforeEach(() => {
    rpcMock.mockClear();
    fromMock.mockClear();
    db.pageError = null;
    db.delayBySearch = {};
    db.pageRows = [
        {
            ...scope,
            quotation: {
                id: 'q1', status: 'sent', seller_id: 'u1', seller_catalog_id: null,
                seller_name_snapshot: null, seller_email_snapshot: null,
                clients: [{ name: 'Clinica Sonrisa', phone: '912345678', email: null, comuna: 'Providencia' }],
                items: '[{"detail":"Implante","qty":2}]',
            },
        },
        {
            ...scope,
            quotation: {
                id: 'q2', status: 'draft', seller_id: null, seller_catalog_id: 'd1',
                seller_name_snapshot: null, seller_email_snapshot: null,
                clients: { name: 'Clinica Norte', address: 'Av. Siempre Viva 1' },
                items: 'no es json',
            },
        },
    ];
    db.tables = {
        profiles: [{ id: 'u1', email: 'ana@megagen.cl', full_name: 'Ana Vendedora', role: 'seller' }],
        quotation_sellers: [{ id: 'd1', name: 'Luis Externo', email: 'luis@externo.cl' }],
        seller_locations: [{ quotation_id: 'q1', lat: -33.4, lng: -70.6 }],
        approval_requests: [
            { id: 'a-new', entity_id: 'q1', status: 'pending', approval_type: 'extra_discount', requested_at: '2026-12-09T12:00:00Z' },
            { id: 'a-old', entity_id: 'q1', status: 'rejected', approval_type: 'extra_discount', requested_at: '2026-12-01T12:00:00Z' },
        ],
        orders: [
            { id: 'o-cancelled', folio: 10, quotation_id: 'q2', status: 'cancelled' },
            { id: 'o1', folio: 11, quotation_id: 'q1', status: 'pending' },
        ],
    };
});

afterEach(cleanup);

describe('fetchQuotationPage', () => {
    it('vence las enviadas sin respuesta y luego pide la pagina con los filtros', async () => {
        await fetchQuotationPage(params({ status: 'sent', search: 'sonrisa', page: 3, canViewAll: true }));
        expect(rpcMock.mock.calls[0][0]).toBe('expire_stale_sent_quotations');
        expect(rpcMock.mock.calls[1]).toEqual(['search_quotations_paged', expect.objectContaining({
            p_status: 'sent', p_search: 'sonrisa', p_offset: 50, p_limit: 25, p_can_view_all: true, p_is_seller: false,
        })]);
    });

    it('los indicadores describen todo el ambito, no solo la pagina', async () => {
        const { totals } = await fetchQuotationPage(params());
        expect(totals).toEqual({ filtered: 2, total: 40, drafts: 5, sent: 10, approved: 25, totalAmount: 9000000, pendingMine: 1 });
    });

    it('completa cliente, vendedor, ubicacion, autorizacion y pedido de cada cotizacion', async () => {
        const { quotations } = await fetchQuotationPage(params());
        const [q1, q2] = quotations;

        expect(q1).toMatchObject({
            client_name: 'Clinica Sonrisa',
            client_phone: '912345678',
            client_email: 'Sin Correo',
            client_address: 'Providencia',
            seller_name: 'Ana Vendedora',
            seller_email: 'ana@megagen.cl',
            location: { lat: -33.4, lng: -70.6 },
            linked_order_id: 'o1',
            has_order: true,
            items: [{ detail: 'Implante', qty: 2 }],
        });
        // Se conserva la autorizacion mas reciente.
        expect(q1.discount_approval.id).toBe('a-new');

        expect(q2).toMatchObject({
            client_name: 'Clinica Norte',
            client_address: 'Av. Siempre Viva 1',
            seller_name: 'Luis Externo',
            seller_email: 'luis@externo.cl',
            location: null,
            discount_approval: null,
            items: [],
        });
    });

    it('un pedido cancelado no cuenta como conversion', async () => {
        const { quotations } = await fetchQuotationPage(params());
        expect(quotations[1]).toMatchObject({ linked_order_id: null, has_order: false });
    });

    it('una pagina vacia no consulta datos auxiliares', async () => {
        db.pageRows = [];
        const page = await fetchQuotationPage(params());
        expect(page.quotations).toEqual([]);
        expect(page.totals.filtered).toBe(0);
        expect(fromMock).not.toHaveBeenCalled();
    });

    it('propaga el error de la base', async () => {
        db.pageError = { message: 'statement timeout' };
        await expect(fetchQuotationPage(params())).rejects.toMatchObject({ message: 'statement timeout' });
    });
});

describe('useQuotationsPage', () => {
    const wrapper = () => {
        const client = createQueryClient();
        return ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    };

    it('una busqueda anterior que responde tarde no reemplaza a la actual', async () => {
        db.delayBySearch.son = 120;
        const { result, rerender } = renderHook(({ p }) => useQuotationsPage(p), {
            wrapper: wrapper(),
            initialProps: { p: params({ search: 'son' }) },
        });
        act(() => rerender({ p: params({ search: 'sonrisa' }) }));
        await waitFor(() => expect(result.current.isSuccess && !result.current.isPlaceholderData).toBe(true));
        expect(result.current.data?.quotations[0].id).toBe('sonrisa-q1');

        await new Promise((resolve) => setTimeout(resolve, 200));
        expect(result.current.data?.quotations[0].id).toBe('sonrisa-q1');
    });

    it('al cambiar de filtro mantiene la lista anterior hasta que llega la nueva', async () => {
        const { result, rerender } = renderHook(({ p }) => useQuotationsPage(p), {
            wrapper: wrapper(),
            initialProps: { p: params() },
        });
        await waitFor(() => expect(result.current.isSuccess).toBe(true));

        db.delayBySearch.norte = 40;
        act(() => rerender({ p: params({ search: 'norte' }) }));
        expect(result.current.isPending).toBe(false);
        expect(result.current.isPlaceholderData).toBe(true);
        expect(result.current.data?.quotations[0].id).toBe('q1');
        await waitFor(() => expect(result.current.isPlaceholderData).toBe(false));
        expect(result.current.data?.quotations[0].id).toBe('norte-q1');
    });

    it('sin usuario no consulta', async () => {
        renderHook(() => useQuotationsPage(params({ actorId: null })), { wrapper: wrapper() });
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(rpcMock).not.toHaveBeenCalled();
    });
});
