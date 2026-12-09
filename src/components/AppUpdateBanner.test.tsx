// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const { fetchLatestBuildIdMock, reloadToBuildMock } = vi.hoisted(() => ({
    fetchLatestBuildIdMock: vi.fn(),
    reloadToBuildMock: vi.fn(),
}));

vi.mock('../utils/appVersion', () => ({
    fetchLatestBuildId: fetchLatestBuildIdMock,
    isNewerBuild: (latest: string | null) => Boolean(latest) && latest !== 'actual',
    reloadToBuild: reloadToBuildMock,
}));

import AppUpdateBanner from './AppUpdateBanner';

const flush = async () => {
    await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
    });
};

beforeEach(() => {
    vi.useFakeTimers();
    fetchLatestBuildIdMock.mockReset();
    reloadToBuildMock.mockReset();
});

afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('AppUpdateBanner', () => {
    it('no muestra nada si la version es la misma o no se pudo consultar', async () => {
        fetchLatestBuildIdMock.mockResolvedValue('actual');
        render(<AppUpdateBanner />);
        await flush();
        expect(screen.queryByText('Hay una versión nueva del CRM')).toBeNull();

        cleanup();
        fetchLatestBuildIdMock.mockResolvedValue(null);
        render(<AppUpdateBanner />);
        await flush();
        expect(screen.queryByText('Hay una versión nueva del CRM')).toBeNull();
    });

    it('avisa de una version nueva sin recargar sola', async () => {
        fetchLatestBuildIdMock.mockResolvedValue('nueva');
        render(<AppUpdateBanner />);
        await flush();
        expect(screen.getByText('Hay una versión nueva del CRM')).toBeTruthy();
        expect(reloadToBuildMock).not.toHaveBeenCalled();
    });

    it('actualiza solo cuando el usuario lo pide', async () => {
        fetchLatestBuildIdMock.mockResolvedValue('nueva');
        render(<AppUpdateBanner />);
        await flush();
        fireEvent.click(screen.getByText('Actualizar'));
        expect(reloadToBuildMock).toHaveBeenCalledWith('nueva');
    });

    it('se puede posponer, y vuelve a avisar si sale otra version', async () => {
        fetchLatestBuildIdMock.mockResolvedValue('nueva');
        render(<AppUpdateBanner />);
        await flush();
        fireEvent.click(screen.getByLabelText('Recordar más tarde'));
        expect(screen.queryByText('Hay una versión nueva del CRM')).toBeNull();

        fetchLatestBuildIdMock.mockResolvedValue('otra-mas');
        await act(async () => {
            vi.advanceTimersByTime(15 * 60 * 1000);
        });
        await flush();
        expect(screen.getByText('Hay una versión nueva del CRM')).toBeTruthy();
    });

    it('revisa periodicamente y al volver a la pestana, sin repetir en menos de 5 minutos', async () => {
        fetchLatestBuildIdMock.mockResolvedValue('actual');
        render(<AppUpdateBanner />);
        await flush();
        expect(fetchLatestBuildIdMock).toHaveBeenCalledTimes(1);

        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
        document.dispatchEvent(new Event('visibilitychange'));
        expect(fetchLatestBuildIdMock).toHaveBeenCalledTimes(1);

        await act(async () => {
            vi.advanceTimersByTime(6 * 60 * 1000);
        });
        document.dispatchEvent(new Event('visibilitychange'));
        expect(fetchLatestBuildIdMock).toHaveBeenCalledTimes(2);

        await act(async () => {
            vi.advanceTimersByTime(15 * 60 * 1000);
        });
        expect(fetchLatestBuildIdMock).toHaveBeenCalledTimes(3);
    });
});
