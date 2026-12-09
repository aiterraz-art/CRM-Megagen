// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';

/**
 * Supabase simulado: cada consulta registra los filtros que recibe y responde segun la
 * tabla y el estado pedido, para comprobar que los filtros de la pantalla llegan a la base.
 */
const { calls, responses, rpcMock, fromMock } = vi.hoisted(() => {
    const calls: Array<{ table: string; ops: Array<[string, unknown[]]> }> = [];
    const responses: { open: any[]; won: any[]; lost: any[]; profiles: any[]; catalog: any[]; summary: any; summaryError: any; delayMs: number; slowFirstFilter: boolean } = {
        open: [], won: [], lost: [], profiles: [], catalog: [], summary: null, summaryError: null, delayMs: 0, slowFirstFilter: false,
    };
    const fromMock = vi.fn((table: string) => {
        const call = { table, ops: [] as Array<[string, unknown[]]> };
        calls.push(call);
        const resolve = () => {
            const has = (op: string) => call.ops.some(([name]) => name === op);
            const inArg = call.ops.find(([name]) => name === 'in')?.[1];
            let data: any[] = [];
            if (table === 'profiles') data = responses.profiles;
            else if (table === 'quotation_sellers') data = responses.catalog;
            else if (has('or')) data = responses.open;
            else if (inArg && (inArg[1] as string[]).includes('approved')) data = responses.won;
            else data = responses.lost;
            // En la prueba de carrera, la consulta con monto minimo 1 responde tarde y marcada.
            const minAmount = call.ops.find(([name, args]) => name === 'gte' && args[0] === 'total_amount')?.[1][1];
            if (minAmount === 1 && responses.slowFirstFilter) {
                return new Promise((r) => setTimeout(() => r({ data: data.map((row: any) => ({ ...row, id: `viejo-${row.id}` })), error: null }), 120));
            }
            return new Promise((r) => setTimeout(() => r({ data, error: null }), responses.delayMs));
        };
        const chain: any = {};
        ['select', 'eq', 'gte', 'lte', 'or', 'in', 'order', 'limit'].forEach((op) => {
            chain[op] = (...args: unknown[]) => { call.ops.push([op, args]); return chain; };
        });
        chain.then = (onFulfilled: any, onRejected: any) => resolve().then(onFulfilled, onRejected);
        return chain;
    });
    const rpcMock = vi.fn((name: string, _args?: unknown) => {
        if (name === 'get_pipeline_summary') {
            return Promise.resolve({ data: responses.summary, error: responses.summaryError });
        }
        return Promise.resolve({ data: null, error: null });
    });
    return { calls, responses, rpcMock, fromMock };
});

vi.mock('../../services/supabase', () => ({
    supabase: { from: fromMock, rpc: rpcMock, auth: { onAuthStateChange: () => undefined } },
}));

import { createQueryClient } from '../../services/queryClient';
import {
    CLOSED_PAGE_SIZE,
    fetchPipelineData,
    hasAutoLostNoResponse,
    stageFromStatus,
    statusFromStage,
    usePipelineData,
    type PipelineParams,
} from './usePipelineData';

const params = (overrides: Partial<PipelineParams> = {}): PipelineParams => ({
    scopeSellerId: null,
    filterSellerId: null,
    dateFrom: '',
    dateTo: '',
    minAmount: 0,
    closedLimits: { won: CLOSED_PAGE_SIZE, lost: CLOSED_PAGE_SIZE },
    pendingSellerId: null,
    ...overrides,
});

const quotationCalls = () => calls.filter((call) => call.table === 'quotations');
const opsOf = (call: { ops: Array<[string, unknown[]]> }, op: string) => call.ops.filter(([name]) => name === op).map(([, args]) => args);

beforeEach(() => {
    calls.length = 0;
    fromMock.mockClear();
    rpcMock.mockClear();
    Object.assign(responses, {
        open: [{ id: 'q1', status: 'sent', seller_id: 'u1', seller_name_snapshot: null, comments: null }],
        won: [{ id: 'q2', status: 'approved', seller_id: null, seller_catalog_id: 'd1', seller_name_snapshot: null }],
        lost: [{ id: 'q3', status: 'rejected', seller_id: 'u1', seller_name_snapshot: 'Ana (guardado)', comments: '(3 dias sin respuesta negociacion perdida)' }],
        profiles: [{ id: 'u1', full_name: 'Ana Vendedora' }],
        catalog: [{ id: 'd1', name: 'Luis Externo' }],
        summary: { stages: { new: { count: 0, total: 0 } }, won_month: 0, pending_lost_reasons: 0, sellers: [] },
        summaryError: null,
        delayMs: 0,
        slowFirstFilter: false,
    });
});

afterEach(cleanup);

describe('etapas', () => {
    it('la etapa se deriva del estado y vuelve a convertirse en estado', () => {
        expect(stageFromStatus(null)).toBe('new');
        expect(stageFromStatus('draft')).toBe('new');
        expect(stageFromStatus('SENT')).toBe('sent');
        expect(stageFromStatus('approved')).toBe('won');
        expect(stageFromStatus('cancelled')).toBe('lost');
        expect(statusFromStage('won')).toBe('approved');
        expect(statusFromStage('lost')).toBe('rejected');
        expect(statusFromStage('new')).toBe('draft');
    });

    it('reconoce el cierre automatico por falta de respuesta', () => {
        expect(hasAutoLostNoResponse('Nota (3 dias sin respuesta negociacion perdida)')).toBe(true);
        expect(hasAutoLostNoResponse('Cliente eligio otra marca')).toBe(false);
    });
});

describe('fetchPipelineData', () => {
    it('vence las enviadas sin respuesta antes de leer el embudo', async () => {
        await fetchPipelineData(params());
        expect(rpcMock.mock.calls[0][0]).toBe('expire_stale_sent_quotations');
    });

    it('junta las tres columnas y completa etapa y vendedor', async () => {
        const { quotations } = await fetchPipelineData(params());
        expect(quotations.map((q) => [q.id, q.stage, q.seller_name])).toEqual([
            ['q1', 'sent', 'Ana Vendedora'],
            ['q2', 'won', 'Luis Externo'],
            ['q3', 'lost', 'Ana (guardado)'],
        ]);
        expect(quotations[2].autoLostByNoResponse).toBe(true);
        expect(quotations[0].autoLostByNoResponse).toBe(false);
    });

    it('limita las columnas cerradas y no las abiertas', async () => {
        await fetchPipelineData(params({ closedLimits: { won: 100, lost: 50 } }));
        const [open, won, lost] = quotationCalls();
        expect(opsOf(open, 'limit')).toEqual([]);
        expect(opsOf(won, 'limit')).toEqual([[100]]);
        expect(opsOf(lost, 'limit')).toEqual([[50]]);
        expect(opsOf(lost, 'in')).toEqual([['status', ['rejected', 'cancelled']]]);
    });

    it('aplica en la base los filtros de vendedor, fechas y monto', async () => {
        await fetchPipelineData(params({ scopeSellerId: 'u1', dateFrom: '2026-12-01', dateTo: '2026-12-09', minAmount: 500000 }));
        for (const call of quotationCalls()) {
            expect(opsOf(call, 'eq')).toEqual([['seller_id', 'u1']]);
            expect(opsOf(call, 'gte')[0][0]).toBe('created_at');
            expect(opsOf(call, 'gte')[1]).toEqual(['total_amount', 500000]);
            expect(opsOf(call, 'lte')[0][0]).toBe('created_at');
        }
        const summaryArgs = rpcMock.mock.calls.find(([name]) => name === 'get_pipeline_summary')?.[1] as any;
        expect(summaryArgs).toMatchObject({ p_scope_seller_id: 'u1', p_min_amount: 500000 });
    });

    it('sin monto minimo no filtra por monto', async () => {
        await fetchPipelineData(params());
        const summaryArgs = rpcMock.mock.calls.find(([name]) => name === 'get_pipeline_summary')?.[1] as any;
        expect(summaryArgs.p_min_amount).toBeNull();
        expect(opsOf(quotationCalls()[0], 'gte')).toEqual([]);
    });

    it('si el resumen falla, falla la carga', async () => {
        responses.summaryError = { message: 'function get_pipeline_summary does not exist' };
        await expect(fetchPipelineData(params())).rejects.toMatchObject({ message: expect.stringContaining('get_pipeline_summary') });
    });
});

describe('usePipelineData', () => {
    const wrapperFor = (client = createQueryClient()) => ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );

    it('al cambiar un filtro mantiene el embudo anterior hasta que llega el nuevo', async () => {
        const { result, rerender } = renderHook(({ p }) => usePipelineData('u1', p), {
            wrapper: wrapperFor(),
            initialProps: { p: params() },
        });
        await waitFor(() => expect(result.current.isSuccess).toBe(true));
        expect(result.current.data?.quotations).toHaveLength(3);

        responses.delayMs = 50;
        responses.open = [];
        act(() => rerender({ p: params({ minAmount: 999999 }) }));
        // Mientras carga el filtro nuevo, se sigue viendo lo anterior y no la pantalla de espera.
        expect(result.current.isPending).toBe(false);
        expect(result.current.isPlaceholderData).toBe(true);
        expect(result.current.data?.quotations).toHaveLength(3);

        await waitFor(() => expect(result.current.isPlaceholderData).toBe(false));
        expect(result.current.data?.quotations).toHaveLength(2);
    });

    it('una respuesta lenta de un filtro anterior no reemplaza a la del filtro actual', async () => {
        responses.slowFirstFilter = true;
        const { result, rerender } = renderHook(({ p }) => usePipelineData('u1', p), {
            wrapper: wrapperFor(),
            initialProps: { p: params({ minAmount: 1 }) },
        });
        // Antes de que responda la consulta con monto 1, el usuario cambia a monto 2.
        act(() => rerender({ p: params({ minAmount: 2 }) }));
        await waitFor(() => expect(result.current.isSuccess).toBe(true));
        expect(result.current.data?.quotations.map((q) => q.id)).toEqual(['q1', 'q2', 'q3']);

        // Llega la respuesta atrasada del filtro anterior: no debe aparecer en pantalla.
        await new Promise((resolve) => setTimeout(resolve, 200));
        expect(result.current.data?.quotations.map((q) => q.id)).toEqual(['q1', 'q2', 'q3']);
    });

    it('sin usuario no consulta', async () => {
        renderHook(() => usePipelineData(null, params()), { wrapper: wrapperFor() });
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(fromMock).not.toHaveBeenCalled();
    });
});
