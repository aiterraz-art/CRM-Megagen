// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';

const { tableResponses, fromMock, authListeners } = vi.hoisted(() => {
    const tableResponses: Record<string, { data: unknown; error: unknown }> = {};
    const builder = (table: string) => {
        const result = () => Promise.resolve(tableResponses[table]);
        const chain: any = {
            select: () => chain,
            order: () => chain,
            then: (resolve: any, reject: any) => result().then(resolve, reject),
        };
        return chain;
    };
    const authListeners: Array<(event: string) => void> = [];
    return { tableResponses, fromMock: vi.fn(builder), authListeners };
});

vi.mock('../../services/supabase', () => ({
    supabase: {
        from: fromMock,
        auth: { onAuthStateChange: (listener: (event: string) => void) => { authListeners.push(listener); } },
    },
}));

import { createQueryClient, queryClient as appQueryClient } from '../../services/queryClient';
import { fetchSizeChangeData, sizeChangeQueryKey, useSizeChangeData } from './useSizeChangeData';

const respondWith = (overrides: Partial<Record<'size_change_requests' | 'size_change_request_items' | 'profiles', { data: unknown; error: unknown }>> = {}) => {
    tableResponses.size_change_requests = { data: [{ id: 'r1', status: 'requested' }], error: null };
    tableResponses.size_change_request_items = { data: [{ id: 'l1', request_id: 'r1' }], error: null };
    tableResponses.profiles = { data: [{ id: 'u1', full_name: 'Ana' }], error: null };
    Object.assign(tableResponses, overrides);
};

const wrapperFor = (client = createQueryClient()) => ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
);

beforeEach(() => {
    fromMock.mockClear();
    respondWith();
});

afterEach(cleanup);

describe('fetchSizeChangeData', () => {
    it('reune solicitudes, lineas y perfiles', async () => {
        await expect(fetchSizeChangeData()).resolves.toEqual({
            requests: [{ id: 'r1', status: 'requested' }],
            items: [{ id: 'l1', request_id: 'r1' }],
            profiles: [{ id: 'u1', full_name: 'Ana' }],
        });
    });

    it('si una de las consultas falla, falla todo', async () => {
        respondWith({ profiles: { data: null, error: { message: 'permission denied', code: '42501' } } });
        await expect(fetchSizeChangeData()).rejects.toMatchObject({ code: '42501' });
    });

    it('tolera respuestas vacias', async () => {
        respondWith({ size_change_requests: { data: null, error: null } });
        await expect(fetchSizeChangeData()).resolves.toMatchObject({ requests: [] });
    });
});

describe('useSizeChangeData', () => {
    it('carga los datos del usuario', async () => {
        const { result } = renderHook(() => useSizeChangeData('u1', true), { wrapper: wrapperFor() });
        expect(result.current.isPending).toBe(true);
        await waitFor(() => expect(result.current.isSuccess).toBe(true));
        expect(result.current.data?.requests).toHaveLength(1);
    });

    it('no consulta sin permiso o sin usuario', async () => {
        renderHook(() => useSizeChangeData('u1', false), { wrapper: wrapperFor() });
        renderHook(() => useSizeChangeData(null, true), { wrapper: wrapperFor() });
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(fromMock).not.toHaveBeenCalled();
    });

    it('cada usuario tiene su propia entrada en memoria', () => {
        expect(sizeChangeQueryKey('u1')).not.toEqual(sizeChangeQueryKey('u2'));
    });

    it('al refrescar conserva los datos visibles en vez de volver a cargar', async () => {
        const client = createQueryClient();
        const { result } = renderHook(() => useSizeChangeData('u1', true), { wrapper: wrapperFor(client) });
        await waitFor(() => expect(result.current.isSuccess).toBe(true));
        respondWith({ size_change_requests: { data: [{ id: 'r1' }, { id: 'r2' }], error: null } });
        let refetch!: Promise<unknown>;
        act(() => { refetch = result.current.refetch(); });
        // Mientras refresca, sigue mostrando lo que ya tenia.
        expect(result.current.isPending).toBe(false);
        expect(result.current.data?.requests).toHaveLength(1);
        await act(async () => { await refetch; });
        await waitFor(() => expect(result.current.data?.requests).toHaveLength(2));
    });

    it('no reintenta errores de permisos', async () => {
        respondWith({ profiles: { data: null, error: { message: 'permission denied', code: '42501' } } });
        const { result } = renderHook(() => useSizeChangeData('u1', true), { wrapper: wrapperFor() });
        await waitFor(() => expect(result.current.isError).toBe(true));
        // Una sola ronda de 3 consultas: sin reintento.
        expect(fromMock).toHaveBeenCalledTimes(3);
    });

    it('reintenta una vez ante una falla de red', async () => {
        respondWith({ profiles: { data: null, error: { message: 'Failed to fetch' } } });
        const { result } = renderHook(() => useSizeChangeData('u1', true), { wrapper: wrapperFor() });
        await waitFor(() => expect(result.current.isError).toBe(true), { timeout: 4000 });
        expect(fromMock).toHaveBeenCalledTimes(6);
    });
});

describe('queryClient de la app', () => {
    it('borra todo lo guardado al cerrar sesion', () => {
        appQueryClient.setQueryData(['size-changes', 'u1'], { requests: [] });
        authListeners.forEach((listener) => listener('TOKEN_REFRESHED'));
        expect(appQueryClient.getQueryData(['size-changes', 'u1'])).toBeDefined();
        authListeners.forEach((listener) => listener('SIGNED_OUT'));
        expect(appQueryClient.getQueryData(['size-changes', 'u1'])).toBeUndefined();
    });
});
