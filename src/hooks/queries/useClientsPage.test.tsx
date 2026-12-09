// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';

const { rpcMock, state } = vi.hoisted(() => {
    const state = { delayBySearch: {} as Record<string, number>, error: null as unknown };
    const rpcMock = vi.fn((name: string, args: any) => {
        if (name === 'search_clients_readonly') {
            return Promise.resolve({ data: [{ id: 'x', name: `Ajeno ${args.p_search}` }], error: null });
        }
        const delay = state.delayBySearch[args.p_search] ?? 0;
        const rows = [
            { client: { id: `${args.p_search || 'todos'}-p${args.p_offset / args.p_limit + 1}-a`, name: 'A' }, last_activity_days: 40, total_count: 60, in_risk_count: 7, with_coordinates_count: 50, mine_count: 12 },
            { client: { id: `${args.p_search || 'todos'}-p${args.p_offset / args.p_limit + 1}-b`, name: 'B' }, last_activity_days: 3, total_count: 60, in_risk_count: 7, with_coordinates_count: 50, mine_count: 12 },
        ];
        return new Promise((resolve) => setTimeout(() => resolve({ data: state.error ? null : rows, error: state.error }), delay));
    });
    return { rpcMock, state };
});

vi.mock('../../services/supabase', () => ({
    supabase: { rpc: rpcMock, auth: { onAuthStateChange: () => undefined } },
}));

import { createQueryClient } from '../../services/queryClient';
import { fetchClientPage, useClientsPage, useReadonlyClientSearch, type ClientSearchParams } from './useClientsPage';

const params = (overrides: Partial<ClientSearchParams> = {}): ClientSearchParams => ({
    p_actor_id: 'u1',
    p_can_view_all: false,
    p_portfolio_tab: 'portfolio',
    p_view_mode: 'all',
    p_search: '',
    p_client_type: 'all',
    p_neglect: 'all',
    p_seller: 'all',
    p_limit: 25,
    p_offset: 0,
    ...overrides,
});

const wrapper = () => {
    const client = createQueryClient();
    return ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
};

beforeEach(() => {
    rpcMock.mockClear();
    state.delayBySearch = {};
    state.error = null;
});

afterEach(cleanup);

describe('fetchClientPage', () => {
    it('separa clientes, dias sin actividad y totales del conjunto filtrado', async () => {
        const page = await fetchClientPage(params());
        expect(page.clients.map((client) => client.id)).toEqual(['todos-p1-a', 'todos-p1-b']);
        expect(page.daysById).toEqual({ 'todos-p1-a': 40, 'todos-p1-b': 3 });
        expect(page.totals).toEqual({ total: 60, inRisk: 7, withCoordinates: 50, mine: 12 });
    });

    it('envia los filtros y la pagina tal cual a la base', async () => {
        await fetchClientPage(params({ p_search: 'sonrisa', p_offset: 50 }));
        expect(rpcMock).toHaveBeenCalledWith('search_clients_paged', expect.objectContaining({ p_search: 'sonrisa', p_offset: 50, p_actor_id: 'u1' }));
    });

    it('propaga los errores de la base', async () => {
        state.error = { message: 'statement timeout' };
        await expect(fetchClientPage(params())).rejects.toMatchObject({ message: 'statement timeout' });
    });
});

describe('useClientsPage', () => {
    it('sin usuario no consulta', async () => {
        renderHook(() => useClientsPage(params({ p_actor_id: null })), { wrapper: wrapper() });
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(rpcMock).not.toHaveBeenCalled();
    });

    it('al cambiar de pagina mantiene la lista anterior atenuada hasta que llega la nueva', async () => {
        const { result, rerender } = renderHook(({ p }) => useClientsPage(p), { wrapper: wrapper(), initialProps: { p: params() } });
        await waitFor(() => expect(result.current.isSuccess).toBe(true));

        state.delayBySearch[''] = 40;
        act(() => rerender({ p: params({ p_offset: 25 }) }));
        expect(result.current.isPending).toBe(false);
        expect(result.current.isPlaceholderData).toBe(true);
        expect(result.current.data?.clients[0].id).toBe('todos-p1-a');

        await waitFor(() => expect(result.current.isPlaceholderData).toBe(false));
        expect(result.current.data?.clients[0].id).toBe('todos-p2-a');
    });

    it('una busqueda anterior que responde tarde no reemplaza a la actual', async () => {
        state.delayBySearch.son = 120;
        const { result, rerender } = renderHook(({ p }) => useClientsPage(p), { wrapper: wrapper(), initialProps: { p: params({ p_search: 'son' }) } });
        act(() => rerender({ p: params({ p_search: 'sonrisa' }) }));
        await waitFor(() => expect(result.current.isSuccess).toBe(true));
        await waitFor(() => expect(result.current.isPlaceholderData).toBe(false));
        expect(result.current.data?.clients[0].id).toBe('sonrisa-p1-a');

        await new Promise((resolve) => setTimeout(resolve, 200));
        expect(result.current.data?.clients[0].id).toBe('sonrisa-p1-a');
    });
});

describe('useReadonlyClientSearch', () => {
    it('busca en otras carteras solo con 2 o mas caracteres', async () => {
        renderHook(() => useReadonlyClientSearch('s', true), { wrapper: wrapper() });
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(rpcMock).not.toHaveBeenCalled();

        const { result } = renderHook(() => useReadonlyClientSearch('so', true), { wrapper: wrapper() });
        await waitFor(() => expect(result.current.isSuccess).toBe(true));
        expect(result.current.data?.[0]).toMatchObject({ name: 'Ajeno so' });
    });

    it('quien ve todas las carteras no la usa', async () => {
        renderHook(() => useReadonlyClientSearch('sonrisa', false), { wrapper: wrapper() });
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(rpcMock).not.toHaveBeenCalled();
    });
});
