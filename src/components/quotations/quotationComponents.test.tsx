// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

// El mapa de Google no corre en el entorno de pruebas: se reemplaza por un boton que
// simula un clic en un punto fijo.
vi.mock('@vis.gl/react-google-maps', () => ({
    APIProvider: ({ children }: any) => <div>{children}</div>,
    Map: ({ children, onClick }: any) => (
        <div>
            <button onClick={() => onClick?.({ detail: { latLng: { lat: -33.5, lng: -70.7 } } })}>clic en el mapa</button>
            {children}
        </div>
    ),
    AdvancedMarker: ({ children }: any) => <div data-testid="marker">{children}</div>,
    Pin: () => null,
}));

import QuotationCard from './QuotationCard';
import ProductSuggestionList from './ProductSuggestionList';
import InteractionTypeModal from './InteractionTypeModal';
import ExternalSellerModal from './ExternalSellerModal';
import QuotationFormSummary from './QuotationFormSummary';
import OverdueDebtWarning from './OverdueDebtWarning';
import LocationPickerModal from './LocationPickerModal';
import QuotationLocationModal from './QuotationLocationModal';

afterEach(cleanup);

const quotation: any = {
    id: 'q1',
    folio: 1520,
    client_name: 'Clinica Sonrisa',
    client_phone: '912345678',
    client_email: 'contacto@sonrisa.cl',
    client_contact: 'Dra. Rojas',
    seller_id: 'u1',
    seller_name: 'Ana Vendedora',
    total_amount: 1190000,
    status: 'sent',
    created_at: '2026-12-09T13:00:00Z',
    location: { lat: -33.4, lng: -70.6 },
};

const renderCard = (overrides: Record<string, unknown> = {}, q: any = quotation) => {
    const handlers = {
        onView: vi.fn(),
        onShareWhatsApp: vi.fn(),
        onShareEmail: vi.fn(),
        onConvertToOrder: vi.fn(),
        onShowLocation: vi.fn(),
        onShowConversionHistory: vi.fn(),
        onEdit: vi.fn(),
        onDelete: vi.fn(),
    };
    render(
        <QuotationCard
            q={q}
            actorId="u1"
            canConvertAnyQuotation={false}
            canViewConversionTrace
            canEdit
            submitting={false}
            isDeleting={false}
            {...handlers}
            {...overrides}
        />,
    );
    return handlers;
};

const button = (label: string) => screen.getByText(label).closest('button') as HTMLButtonElement;

describe('QuotationCard', () => {
    it('muestra cliente, folio, vendedor, total y estado', () => {
        renderCard();
        expect(screen.getByText('Clinica Sonrisa')).toBeTruthy();
        expect(screen.getByText('Folio 1520')).toBeTruthy();
        expect(screen.getByText('Ana Vendedora')).toBeTruthy();
        expect(screen.getByText('$1.190.000')).toBeTruthy();
        expect(screen.getByText('Enviada')).toBeTruthy();
        expect(screen.getByText('Dra. Rojas | 912345678')).toBeTruthy();
    });

    it('cada boton llama a su accion con la cotizacion', () => {
        const handlers = renderCard();
        fireEvent.click(button('Ver Documento'));
        fireEvent.click(button('WSP'));
        fireEvent.click(button('Compartir'));
        fireEvent.click(button('Cerrar Venta'));
        fireEvent.click(screen.getByTitle('Ver Ubicación'));
        fireEvent.click(screen.getByTitle('Ver trazabilidad de conversión'));
        fireEvent.click(screen.getByTitle('Editar'));
        fireEvent.click(screen.getByTitle('Eliminar'));

        expect(handlers.onView).toHaveBeenCalledWith(quotation);
        expect(handlers.onShareWhatsApp).toHaveBeenCalledWith(quotation);
        expect(handlers.onShareEmail).toHaveBeenCalledWith(quotation);
        expect(handlers.onConvertToOrder).toHaveBeenCalledWith(quotation);
        expect(handlers.onShowLocation).toHaveBeenCalledWith(quotation);
        expect(handlers.onShowConversionHistory).toHaveBeenCalledWith(quotation);
        expect(handlers.onEdit).toHaveBeenCalledWith(quotation);
        expect(handlers.onDelete).toHaveBeenCalledWith('q1');
    });

    it('un borrador se ofrece como "Vender"', () => {
        renderCard({}, { ...quotation, status: 'draft' });
        expect(screen.getByText('Vender')).toBeTruthy();
        expect(screen.getByText('Borrador')).toBeTruthy();
    });

    it('sin celular valido o sin correo deshabilita compartir por ese canal', () => {
        renderCard({}, { ...quotation, client_phone: '123', client_email: '' });
        expect(button('WSP').disabled).toBe(true);
        expect(button('Compartir').disabled).toBe(true);
    });

    it('una cotizacion convertida no se puede compartir, vender ni editar', () => {
        renderCard({}, { ...quotation, status: 'approved', has_order: true, linked_order_folio: 88 });
        expect(button('WSP').disabled).toBe(true);
        expect(button('Compartir').disabled).toBe(true);
        expect(button('Pedido generado').disabled).toBe(true);
        expect((screen.getByTitle(/ya no se puede editar/) as HTMLButtonElement).disabled).toBe(true);
    });

    it('otro vendedor no puede cerrar la venta salvo que tenga permiso general', () => {
        renderCard({ actorId: 'u2' });
        expect(button('Cerrar Venta').disabled).toBe(true);
        cleanup();
        renderCard({ actorId: 'u2', canConvertAnyQuotation: true });
        expect(button('Cerrar Venta').disabled).toBe(false);
    });

    it('sin permisos oculta editar, eliminar y trazabilidad', () => {
        renderCard({ canEdit: false, canViewConversionTrace: false });
        expect(screen.queryByTitle('Editar')).toBeNull();
        expect(screen.queryByTitle('Eliminar')).toBeNull();
        expect(screen.queryByTitle('Ver trazabilidad de conversión')).toBeNull();
    });

    it('muestra el estado de la autorizacion de descuento', () => {
        renderCard({}, { ...quotation, discount_approval: { status: 'pending', requested_at: '2026-12-09T14:00:00Z' } });
        expect(screen.getByText('Desc. Pendiente')).toBeTruthy();
        cleanup();
        renderCard({}, {
            ...quotation,
            items_updated_at: '2026-12-09T15:00:00Z',
            discount_approval: { status: 'approved', requested_at: '2026-12-09T14:00:00Z' },
        });
        expect(screen.getByText('Desc. por renovar')).toBeTruthy();
    });

    it('mientras se elimina deshabilita el boton', () => {
        renderCard({ isDeleting: true });
        expect((screen.getByTitle('Eliminar') as HTMLButtonElement).disabled).toBe(true);
    });
});

describe('ProductSuggestionList', () => {
    const products = [{ id: 'p1', sku: 'IMP-40', name: 'Implante 4.0', price: 50000, stock_qty: 12 }];

    it('por SKU muestra codigo, nombre, coincidencia y stock', () => {
        const onPick = vi.fn();
        render(<ProductSuggestionList field="code" query="IMP-40" suggestions={products} loading={false} onPick={onPick} />);
        expect(screen.getByText('IMP-40')).toBeTruthy();
        expect(screen.getByText('Exacto')).toBeTruthy();
        expect(screen.getByText('Stock: 12')).toBeTruthy();
        fireEvent.click(screen.getByText('Implante 4.0'));
        expect(onPick).toHaveBeenCalledWith(products[0]);
    });

    it('por descripcion muestra tambien el precio', () => {
        render(<ProductSuggestionList field="detail" query="impl" suggestions={products} loading={false} onPick={vi.fn()} />);
        expect(screen.getByText('Precio: $50.000')).toBeTruthy();
        expect(screen.getByText('Prefijo')).toBeTruthy();
    });

    it('avisa mientras busca', () => {
        render(<ProductSuggestionList field="code" query="x" suggestions={[]} loading onPick={vi.fn()} />);
        expect(screen.getByText('Buscando stock en tiempo real...')).toBeTruthy();
    });

    it('no quita el foco del campo al hacer clic en la lista', () => {
        const { container } = render(<ProductSuggestionList field="code" query="x" suggestions={products} loading={false} onPick={vi.fn()} />);
        const notPrevented = fireEvent.mouseDown(container.firstChild as Element);
        expect(notPrevented).toBe(false);
    });
});

describe('InteractionTypeModal', () => {
    const renderModal = (overrides: Record<string, unknown> = {}) => {
        const handlers = { onSelect: vi.fn(), onBack: vi.fn(), onSubmit: vi.fn() };
        render(<InteractionTypeModal selected="WhatsApp" hasOnSiteVisit={false} submitting={false} error={null} {...handlers} {...overrides} />);
        return handlers;
    };

    it('sin visita en curso no permite marcar atencion presencial', () => {
        renderModal();
        expect(button('Presencial').disabled).toBe(true);
    });

    it('permite elegir canal, volver y generar', () => {
        const handlers = renderModal({ hasOnSiteVisit: true });
        fireEvent.click(button('Teléfono'));
        fireEvent.click(button('Presencial'));
        fireEvent.click(button('Volver'));
        fireEvent.click(button('Generar Ahora'));
        expect(handlers.onSelect.mock.calls).toEqual([['Teléfono'], ['Presencial']]);
        expect(handlers.onBack).toHaveBeenCalled();
        expect(handlers.onSubmit).toHaveBeenCalled();
    });

    it('muestra el error y el estado de guardado', () => {
        renderModal({ error: 'Falta el GPS', submitting: true });
        expect(screen.getByText('Falta el GPS')).toBeTruthy();
        expect(button('Guardando...').disabled).toBe(true);
    });
});

describe('ExternalSellerModal', () => {
    const sellers: any[] = [
        { key: 'directory:d1', source: 'directory', id: 'd1', full_name: 'Luis Externo', email: null },
    ];

    it('permite escribir, elegir un vendedor existente y guardar', () => {
        const handlers = { onNameChange: vi.fn(), onEmailChange: vi.fn(), onPick: vi.fn(), onClose: vi.fn(), onSave: vi.fn() };
        render(<ExternalSellerModal externalSellers={sellers} selectedKey={null} name="" email="" saving={false} {...handlers} />);
        fireEvent.change(screen.getByPlaceholderText('Ej. Daniela Carvajal'), { target: { value: 'Daniela' } });
        fireEvent.change(screen.getByPlaceholderText('Ej. dcarvajal@externo.cl'), { target: { value: 'd@x.cl' } });
        fireEvent.click(screen.getByText('Luis Externo'));
        fireEvent.click(screen.getByText('Guardar vendedor externo'));
        fireEvent.click(screen.getByText('Cerrar'));
        expect(handlers.onNameChange).toHaveBeenCalledWith('Daniela');
        expect(handlers.onEmailChange).toHaveBeenCalledWith('d@x.cl');
        expect(handlers.onPick).toHaveBeenCalledWith('directory:d1');
        expect(handlers.onSave).toHaveBeenCalled();
        expect(handlers.onClose).toHaveBeenCalled();
    });

    it('sin vendedores externos lo indica', () => {
        render(<ExternalSellerModal externalSellers={[]} selectedKey={null} name="" email="" saving={false}
            onNameChange={vi.fn()} onEmailChange={vi.fn()} onPick={vi.fn()} onClose={vi.fn()} onSave={vi.fn()} />);
        expect(screen.getByText('Todavía no hay vendedores externos creados.')).toBeTruthy();
    });

    it('mientras guarda bloquea los botones', () => {
        render(<ExternalSellerModal externalSellers={[]} selectedKey={null} name="" email="" saving
            onNameChange={vi.fn()} onEmailChange={vi.fn()} onPick={vi.fn()} onClose={vi.fn()} onSave={vi.fn()} />);
        expect(button('Guardando...').disabled).toBe(true);
        expect(button('Cerrar').disabled).toBe(true);
    });
});

describe('QuotationFormSummary', () => {
    it('muestra montos y si el descuento esta dentro del limite', () => {
        render(<QuotationFormSummary itemCount={3} subtotal={100000} tax={19000} total={119000} maxDiscountPct={4} sellerLimited />);
        expect(screen.getByText('$119.000')).toBeTruthy();
        expect(screen.getByText('Máximo aplicado: 4.00%')).toBeTruthy();
        expect(screen.getByText('Dentro del límite permitido para vendedor.')).toBeTruthy();
    });

    it('advierte cuando supera el limite del vendedor', () => {
        render(<QuotationFormSummary itemCount={1} subtotal={1} tax={0} total={1} maxDiscountPct={12} sellerLimited />);
        expect(screen.getByText(/La autorización se solicitará/)).toBeTruthy();
    });
});

describe('OverdueDebtWarning', () => {
    it('resume las facturas vencidas', () => {
        render(<OverdueDebtWarning debt={{
            overdue_documents: 2,
            overdue_total: 350000,
            oldest_overdue_document_number: 'F-1001',
            oldest_overdue_due_date: '2026-10-15T12:00:00',
        } as any} />);
        expect(screen.getByText(/2 factura\(s\) vencida\(s\) por \$350\.000/)).toBeTruthy();
        expect(screen.getByText(/F-1001/)).toBeTruthy();
    });
});

describe('mapas', () => {
    it('el selector fija el punto elegido y permite confirmarlo', () => {
        const onPick = vi.fn();
        const onClose = vi.fn();
        const { rerender } = render(<LocationPickerModal location={null} onPick={onPick} onClose={onClose} />);
        expect(screen.queryByText('Confirmar Ubicación')).toBeNull();
        fireEvent.click(screen.getByText('clic en el mapa'));
        expect(onPick).toHaveBeenCalledWith({ lat: -33.5, lng: -70.7 });

        rerender(<LocationPickerModal location={{ lat: -33.5, lng: -70.7 }} onPick={onPick} onClose={onClose} />);
        expect(screen.getByTestId('marker')).toBeTruthy();
        fireEvent.click(screen.getByText('Confirmar Ubicación'));
        expect(onClose).toHaveBeenCalled();
    });

    it('el mapa de ubicacion muestra el folio y se cierra', () => {
        const onClose = vi.fn();
        render(<QuotationLocationModal quotation={{ folio: 1520, location: { lat: -33.4, lng: -70.6 } }} onClose={onClose} />);
        expect(screen.getByText('Folio: 1520')).toBeTruthy();
        fireEvent.click(screen.getAllByRole('button').find((b) => b.textContent === '') as HTMLButtonElement);
        expect(onClose).toHaveBeenCalled();
    });
});
