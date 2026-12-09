// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { navigateMock, checkGPSConnectionMock, sendGmailMessageMock, confirmActionMock, notifyMock } = vi.hoisted(() => ({
    navigateMock: vi.fn(),
    checkGPSConnectionMock: vi.fn(),
    sendGmailMessageMock: vi.fn(),
    confirmActionMock: vi.fn(),
    notifyMock: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

vi.mock('react-router-dom', () => ({ useNavigate: () => navigateMock }));
vi.mock('../../utils/gps', () => ({ checkGPSConnection: checkGPSConnectionMock }));
vi.mock('../../utils/gmail', () => ({ sendGmailMessage: sendGmailMessageMock }));
vi.mock('../../utils/feedback', () => ({ confirmAction: confirmActionMock, notify: notifyMock }));

import ClientCard from './ClientCard';
import ClientEmailModal from './ClientEmailModal';
import DuplicateGroupsPanel from './DuplicateGroupsPanel';
import ReadonlyClientMatches from './ReadonlyClientMatches';

const baseClient: any = {
    id: 'c1',
    name: 'Clinica Sonrisa',
    rut: '12.345.678-k',
    phone: '+56912345678',
    email: 'contacto@sonrisa.cl',
    address: 'Av. Providencia 1234',
    office: '501',
    comuna: 'Providencia',
    lat: -33.4263,
    lng: -70.617,
    created_by: 'u1',
};

const renderCard = (overrides: Record<string, unknown> = {}) => {
    const handlers = {
        onOpen: vi.fn(),
        onEdit: vi.fn(),
        onEditCredit: vi.fn(),
        onDelete: vi.fn(),
        onCalled: vi.fn(),
        onEmail: vi.fn(),
        onReassign: vi.fn(),
    };
    render(
        <ClientCard
            client={baseClient}
            followupSeverity="normal"
            collapsedDuplicates={0}
            canEdit
            canDelete
            canEditCreditOnly={false}
            canReassign={false}
            {...handlers}
            {...overrides}
        />,
    );
    return handlers;
};

beforeEach(() => {
    vi.clearAllMocks();
});

afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('ClientCard', () => {
    it('muestra los datos principales del cliente', () => {
        renderCard();
        expect(screen.getByText('Clinica Sonrisa')).toBeTruthy();
        expect(screen.getByText('12345678-K')).toBeTruthy();
        expect(screen.getByText('Av. Providencia 1234, Of: 501, Providencia')).toBeTruthy();
        expect(screen.getByText('+56912345678')).toBeTruthy();
        expect(screen.getByText('contacto@sonrisa.cl')).toBeTruthy();
    });

    it('el responsable solo aparece si se entrega (vista de jefatura)', () => {
        renderCard();
        expect(screen.queryByText('Ana Vendedora')).toBeNull();
        cleanup();
        renderCard({ ownerLabel: 'Ana Vendedora' });
        expect(screen.getByText('Ana Vendedora')).toBeTruthy();
    });

    it('marca el riesgo de seguimiento', () => {
        renderCard({ followupSeverity: 'critical' });
        expect(screen.getByText('CRÍTICO')).toBeTruthy();
        cleanup();
        renderCard({ followupSeverity: 'warning' });
        expect(screen.getByText('RIESGO')).toBeTruthy();
    });

    it('avisa cuando hay fichas duplicadas agrupadas', () => {
        renderCard({ collapsedDuplicates: 2 });
        expect(screen.getByText(/3 fichas detectadas/)).toBeTruthy();
    });

    it('al tocar la tarjeta abre la ficha', () => {
        const handlers = renderCard();
        fireEvent.click(screen.getByText('Clinica Sonrisa'));
        expect(handlers.onOpen).toHaveBeenCalledWith(baseClient);
    });

    it('editar y eliminar no abren la ficha', () => {
        const handlers = renderCard();
        fireEvent.click(screen.getByTitle('Editar Cliente'));
        fireEvent.click(screen.getByTitle('Eliminar Cliente'));
        expect(handlers.onEdit).toHaveBeenCalledWith(baseClient);
        expect(handlers.onDelete).toHaveBeenCalledWith(baseClient);
        expect(handlers.onOpen).not.toHaveBeenCalled();
    });

    it('sin permisos de edicion ni borrado no muestra esos botones', () => {
        renderCard({ canEdit: false, canDelete: false });
        expect(screen.queryByTitle('Editar Cliente')).toBeNull();
        expect(screen.queryByTitle('Eliminar Cliente')).toBeNull();
        expect(screen.queryByTitle('Editar días de crédito')).toBeNull();
    });

    it('facturacion sin otros permisos solo edita los dias de credito', () => {
        const handlers = renderCard({ canEdit: false, canDelete: false, canEditCreditOnly: true });
        fireEvent.click(screen.getByTitle('Editar días de crédito'));
        expect(handlers.onEditCredit).toHaveBeenCalledWith(baseClient);
    });

    it('el correo abre la redaccion', () => {
        const handlers = renderCard();
        fireEvent.click(screen.getByText('contacto@sonrisa.cl'));
        expect(handlers.onEmail).toHaveBeenCalledWith(baseClient);
        expect(handlers.onOpen).not.toHaveBeenCalled();
    });

    it('al llamar pide el resultado despues de marcar', () => {
        vi.useFakeTimers();
        const handlers = renderCard();
        fireEvent.click(screen.getByText('+56912345678'));
        expect(handlers.onCalled).not.toHaveBeenCalled();
        act(() => { vi.advanceTimersByTime(1500); });
        expect(handlers.onCalled).toHaveBeenCalledWith(baseClient);
    });

    it('cotizar lleva a Cotizaciones con el cliente', () => {
        renderCard();
        fireEvent.click(screen.getByTitle('Crear Cotización'));
        expect(navigateMock).toHaveBeenCalledWith('/quotations', { state: { client: baseClient } });
    });

    it('reasignar solo aparece en la bolsa de leads con permiso', () => {
        renderCard();
        expect(screen.queryByTitle('Reasignar lead')).toBeNull();
        cleanup();
        const handlers = renderCard({ canReassign: true });
        fireEvent.click(screen.getByTitle('Reasignar lead'));
        expect(handlers.onReassign).toHaveBeenCalledWith(baseClient);
    });

    describe('registrar visita', () => {
        const atDistance = (lat: number, lng: number) => checkGPSConnectionMock.mockResolvedValue({ coords: { latitude: lat, longitude: lng } });

        it('cerca del cliente entra directo a la visita', async () => {
            atDistance(-33.4265, -70.6172);
            renderCard();
            fireEvent.click(screen.getByText('Registrar Visita'));
            await waitFor(() => expect(navigateMock).toHaveBeenCalledWith('/visit/c1'));
            expect(confirmActionMock).not.toHaveBeenCalled();
        });

        it('a mas de 2 km pide confirmacion y respeta un "no"', async () => {
            atDistance(-33.0472, -71.6127);
            confirmActionMock.mockResolvedValue(false);
            renderCard();
            fireEvent.click(screen.getByText('Registrar Visita'));
            await waitFor(() => expect(confirmActionMock).toHaveBeenCalled());
            expect(confirmActionMock.mock.calls[0][0]).toContain('fuera del rango permitido');
            expect(navigateMock).not.toHaveBeenCalled();
        });

        it('a mas de 2 km entra si el usuario confirma', async () => {
            atDistance(-33.0472, -71.6127);
            confirmActionMock.mockResolvedValue(true);
            renderCard();
            fireEvent.click(screen.getByText('Registrar Visita'));
            await waitFor(() => expect(navigateMock).toHaveBeenCalledWith('/visit/c1'));
        });

        it('si el cliente no tiene coordenadas no bloquea la visita', async () => {
            atDistance(-33.0472, -71.6127);
            render(
                <ClientCard
                    client={{ ...baseClient, lat: null, lng: null }}
                    followupSeverity="normal"
                    collapsedDuplicates={0}
                    canEdit
                    canDelete
                    canEditCreditOnly={false}
                    canReassign={false}
                    onOpen={vi.fn()} onEdit={vi.fn()} onEditCredit={vi.fn()} onDelete={vi.fn()}
                    onCalled={vi.fn()} onEmail={vi.fn()} onReassign={vi.fn()}
                />,
            );
            fireEvent.click(screen.getByText('Registrar Visita'));
            await waitFor(() => expect(navigateMock).toHaveBeenCalledWith('/visit/c1'));
            expect(confirmActionMock).not.toHaveBeenCalled();
        });
    });
});

describe('ClientEmailModal', () => {
    const renderModal = () => {
        const onClose = vi.fn();
        render(<ClientEmailModal client={baseClient} senderName="Ana Vendedora" profileId="u1" onClose={onClose} />);
        return { onClose };
    };

    it('viene prellenado con el cliente y el remitente', () => {
        renderModal();
        expect(screen.getByText('Enviando como Ana Vendedora')).toBeTruthy();
        expect((screen.getByDisplayValue('contacto@sonrisa.cl') as HTMLInputElement).disabled).toBe(true);
        expect(screen.getByDisplayValue('Cotización Dental - Clinica Sonrisa')).toBeTruthy();
        expect((document.querySelector('textarea') as HTMLTextAreaElement).value).toBe('Estimados Clinica Sonrisa,\n\nAdjunto lo solicitado.\n\nSaludos cordiales,\nAna Vendedora');
    });

    it('envia lo escrito, con adjunto, y se cierra', async () => {
        sendGmailMessageMock.mockResolvedValue(undefined);
        const { onClose } = renderModal();

        fireEvent.change(screen.getByPlaceholderText('correo@ejemplo.com, jefe@dental.cl'), { target: { value: 'jefe@megagen.cl' } });
        const file = new File(['pdf'], 'cotizacion.pdf', { type: 'application/pdf' });
        const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
        fireEvent.change(fileInput, { target: { files: [file] } });
        expect(screen.getByText('cotizacion.pdf')).toBeTruthy();

        fireEvent.click(screen.getByText('Enviar Correo'));
        await waitFor(() => expect(onClose).toHaveBeenCalled());
        expect(sendGmailMessageMock).toHaveBeenCalledWith(expect.objectContaining({
            to: 'contacto@sonrisa.cl',
            cc: 'jefe@megagen.cl',
            subject: 'Cotización Dental - Clinica Sonrisa',
            attachment: file,
            clientId: 'c1',
            profileId: 'u1',
        }));
        expect(notifyMock.success).toHaveBeenCalled();
    });

    it('si falla el envio avisa y no se cierra', async () => {
        sendGmailMessageMock.mockRejectedValue(new Error('Sesión de Google vencida'));
        const { onClose } = renderModal();
        fireEvent.click(screen.getByText('Enviar Correo'));
        await waitFor(() => expect(notifyMock.error).toHaveBeenCalledWith(expect.stringContaining('Sesión de Google vencida')));
        expect(onClose).not.toHaveBeenCalled();
        expect(screen.getByText('Enviar Correo')).toBeTruthy();
    });

    it('rechaza adjuntos de mas de 20 MB', () => {
        renderModal();
        const bigFile = new File(['x'], 'enorme.pdf');
        Object.defineProperty(bigFile, 'size', { value: 21 * 1024 * 1024 });
        fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [bigFile] } });
        expect(notifyMock.warning).toHaveBeenCalled();
        expect(screen.queryByText('enorme.pdf')).toBeNull();
    });

    it('la X cierra la ventana', () => {
        const { onClose } = renderModal();
        fireEvent.click(document.querySelector('button.rounded-full') as HTMLButtonElement);
        expect(onClose).toHaveBeenCalled();
    });
});

describe('DuplicateGroupsPanel', () => {
    const group: any = {
        id: 'g1',
        primary: { id: 'a', name: 'Clinica Uno', email: 'uno@clinica.cl' },
        duplicates: [{ id: 'b', name: 'CLINICA UNO', phone: '912345678' }],
        reasonsByClientId: { b: ['rut', 'name', 'phone_name'] },
    };

    it('muestra el grupo con los motivos en español y permite fusionar', () => {
        const onMerge = vi.fn();
        render(<DuplicateGroupsPanel duplicateGroups={[group]} canMerge mergingGroupId={null} onMerge={onMerge} />);
        expect(screen.getByText(/Coincide por: RUT, nombre, nombre y teléfono/)).toBeTruthy();
        fireEvent.click(screen.getByText('Fusionar Grupo'));
        expect(onMerge).toHaveBeenCalledWith('g1');
    });

    it('sin permiso explica quien puede fusionar', () => {
        render(<DuplicateGroupsPanel duplicateGroups={[group]} canMerge={false} mergingGroupId={null} onMerge={vi.fn()} />);
        expect(screen.queryByText('Fusionar Grupo')).toBeNull();
        expect(screen.getByText(/pueden fusionar/)).toBeTruthy();
    });

    it('mientras fusiona deshabilita el boton', () => {
        render(<DuplicateGroupsPanel duplicateGroups={[group]} canMerge mergingGroupId="g1" onMerge={vi.fn()} />);
        expect((screen.getByText('Fusionando...') as HTMLButtonElement).disabled).toBe(true);
    });
});

describe('ReadonlyClientMatches', () => {
    it('muestra los clientes de otras carteras con su vendedor', () => {
        render(
            <ReadonlyClientMatches
                loading={false}
                error={null}
                clients={[{ id: 'x', name: 'Clinica Ajena', rut: '7654321-0', seller_name: 'Luis', address: null, office: null, comuna: 'Ñuñoa', phone: null, email: null } as any]}
            />,
        );
        expect(screen.getByText('Clinica Ajena')).toBeTruthy();
        expect(screen.getByText('7654321-0')).toBeTruthy();
        expect(screen.getByText(/Vendedor: Luis/)).toBeTruthy();
    });

    it('muestra la carga y los errores', () => {
        render(<ReadonlyClientMatches loading error={null} clients={[]} />);
        expect(screen.getByText('Buscando coincidencias...')).toBeTruthy();
        cleanup();
        render(<ReadonlyClientMatches loading={false} error="Sin permiso" clients={[]} />);
        expect(screen.getByText('Sin permiso')).toBeTruthy();
    });
});
