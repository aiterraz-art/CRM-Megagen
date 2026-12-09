// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
    CoverageTargetModal,
    MinStockModal,
    StockAdjustmentModal,
    StockPolicyModal,
    StockReceiptModal,
    SupplierAssignmentModal,
} from './InventoryItemModals';
import NewProductModal from './NewProductModal';
import ProductHistoryModal from './ProductHistoryModal';
import { createEmptyNewProduct } from './inventoryHelpers';

afterEach(cleanup);

const item: any = { id: 'i1', sku: 'IMP-40', name: 'Implante 4.0', stock_qty: 12, price: 50000 };
const suppliers: any[] = [{ id: 's1', name: 'MegaGen Corea', status: 'active' }];
const button = (label: string) => screen.getByText(label).closest('button') as HTMLButtonElement;
const handlers = () => ({ onClose: vi.fn(), onSave: vi.fn() });

describe('ventanas de edicion de producto', () => {
    it('proveedor: elige, guarda y cancela', () => {
        const h = handlers();
        const onChange = vi.fn();
        render(<SupplierAssignmentModal item={item} value="" onChange={onChange} suppliers={suppliers} saving={false} {...h} />);
        expect(screen.getByText('Implante 4.0')).toBeTruthy();
        expect(screen.getByText('SKU: IMP-40')).toBeTruthy();
        fireEvent.change(screen.getByRole('combobox'), { target: { value: 's1' } });
        fireEvent.click(button('Guardar proveedor'));
        fireEvent.click(button('Cancelar'));
        fireEvent.click(screen.getByLabelText('Cerrar'));
        expect(onChange).toHaveBeenCalledWith('s1');
        expect(h.onSave).toHaveBeenCalledTimes(1);
        expect(h.onClose).toHaveBeenCalledTimes(2);
    });

    it('politica de stock: marca vender sin stock', () => {
        const onChange = vi.fn();
        render(<StockPolicyModal item={item} allowWithoutStock={false} onChange={onChange} saving={false} {...handlers()} />);
        fireEvent.click(screen.getByRole('checkbox'));
        expect(onChange).toHaveBeenCalledWith(true);
    });

    it('ajuste: muestra la diferencia con el stock actual y los motivos', () => {
        const h = handlers();
        const props = {
            item,
            onStockChange: vi.fn(),
            reasonCode: 'stock_count',
            onReasonCodeChange: vi.fn(),
            reasonNote: '',
            onReasonNoteChange: vi.fn(),
            saving: false,
            ...h,
        };
        const { rerender } = render(<StockAdjustmentModal {...props} stockValue="9" />);
        expect(screen.getByText('Stock actual: 12 uds')).toBeTruthy();
        expect(screen.getByText('Diferencia: -3 uds')).toBeTruthy();
        rerender(<StockAdjustmentModal {...props} stockValue="20" />);
        expect(screen.getByText('Diferencia: 8 uds')).toBeTruthy();

        fireEvent.change(screen.getByRole('combobox'), { target: { value: 'damage' } });
        expect(props.onReasonCodeChange).toHaveBeenCalledWith('damage');
        expect(screen.getByText('Merma / daño')).toBeTruthy();
        fireEvent.click(button('Guardar ajuste'));
        expect(h.onSave).toHaveBeenCalled();
    });

    it('minimo y cobertura: editan el valor y bloquean mientras guardan', () => {
        const onChange = vi.fn();
        render(<MinStockModal item={item} value="5" onChange={onChange} saving {...handlers()} />);
        fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '8' } });
        expect(onChange).toHaveBeenCalledWith('8');
        expect(button('Guardando...').disabled).toBe(true);
        cleanup();

        const onCoverage = vi.fn();
        const h = handlers();
        render(<CoverageTargetModal item={item} value="30" onChange={onCoverage} saving={false} {...h} />);
        fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '45' } });
        fireEvent.click(button('Guardar cobertura'));
        expect(onCoverage).toHaveBeenCalledWith('45');
        expect(h.onSave).toHaveBeenCalled();
    });

    describe('ingreso manual', () => {
        const baseProps = () => ({
            item,
            qty: '5',
            onQtyChange: vi.fn(),
            shipmentId: '',
            onShipmentChange: vi.fn(),
            shipmentItemId: '',
            onShipmentItemChange: vi.fn(),
            note: '',
            onNoteChange: vi.fn(),
            shipments: [{ id: 'sh1', supplier_name: 'MegaGen Corea', status: 'in_transit', eta_date: '2026-12-20' }] as any[],
            shipmentItems: [{ id: 'l1', shipment_id: 'sh1', product_id: 'i1', product_name_snapshot: 'Implante 4.0', sku_snapshot: 'IMP-40', qty: 50 }] as any[],
            loadingSources: false,
            saving: false,
            ...handlers(),
        });

        it('sin embarque se puede registrar directo', () => {
            const props = baseProps();
            render(<StockReceiptModal {...props} />);
            expect(screen.queryByText('Línea del embarque')).toBeNull();
            fireEvent.click(button('Registrar ingreso'));
            expect(props.onSave).toHaveBeenCalled();
        });

        it('con embarque exige elegir la linea antes de registrar', () => {
            const props = baseProps();
            const { rerender } = render(<StockReceiptModal {...props} shipmentId="sh1" />);
            expect(screen.getByText('Línea del embarque')).toBeTruthy();
            expect(button('Registrar ingreso').disabled).toBe(true);
            rerender(<StockReceiptModal {...props} shipmentId="sh1" shipmentItemId="l1" />);
            expect(button('Registrar ingreso').disabled).toBe(false);
        });

        it('avisa al cambiar de embarque', () => {
            const props = baseProps();
            render(<StockReceiptModal {...props} />);
            fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: 'sh1' } });
            expect(props.onShipmentChange).toHaveBeenCalledWith('sh1');
        });

        it('mientras carga los embarques no deja registrar', () => {
            render(<StockReceiptModal {...baseProps()} loadingSources />);
            expect(button('Registrar ingreso').disabled).toBe(true);
        });
    });
});

describe('NewProductModal', () => {
    it('edita los campos y envia el formulario', () => {
        const onChange = vi.fn();
        const onSubmit = vi.fn((event) => event.preventDefault());
        const product = createEmptyNewProduct();
        render(
            <NewProductModal product={product} onChange={onChange} suppliers={suppliers} canAllowWithoutStock={false}
                saving={false} onSubmit={onSubmit} onClose={vi.fn()} />,
        );
        fireEvent.change(screen.getAllByRole('textbox')[0], { target: { value: 'IMP-50' } });
        expect(onChange).toHaveBeenCalledWith({ ...product, sku: 'IMP-50' });
        fireEvent.change(screen.getAllByRole('spinbutton')[0], { target: { value: '45990' } });
        expect(onChange).toHaveBeenCalledWith({ ...product, price: 45990 });
        expect(screen.queryByRole('checkbox')).toBeNull();
        fireEvent.submit(screen.getByText('Crear Producto').closest('form') as HTMLFormElement);
        expect(onSubmit).toHaveBeenCalled();
    });

    it('solo quien puede ve la opcion de vender sin stock', () => {
        const onChange = vi.fn();
        const product = createEmptyNewProduct();
        render(<NewProductModal product={product} onChange={onChange} suppliers={suppliers} canAllowWithoutStock
            saving={false} onSubmit={vi.fn()} onClose={vi.fn()} />);
        fireEvent.click(screen.getByRole('checkbox'));
        expect(onChange).toHaveBeenCalledWith({ ...product, allow_sale_without_stock: true });
    });

    it('cancelar cierra sin enviar', () => {
        const onClose = vi.fn();
        const onSubmit = vi.fn();
        render(<NewProductModal product={createEmptyNewProduct()} onChange={vi.fn()} suppliers={[]} canAllowWithoutStock={false}
            saving={false} onSubmit={onSubmit} onClose={onClose} />);
        fireEvent.click(button('Cancelar'));
        expect(onClose).toHaveBeenCalled();
        expect(onSubmit).not.toHaveBeenCalled();
    });
});

describe('ProductHistoryModal', () => {
    it('muestra ventas con su cotizacion y movimientos con antes y despues', () => {
        render(
            <ProductHistoryModal
                item={item}
                loading={false}
                sales={[{ created_at: '2026-12-01T15:00:00Z', quantity: 3, orders: { quotations: { folio: 1520 } } }]}
                movements={[{ id: 'm1', movement_type: 'adjustment', reason_code: 'damage', reason_note: 'Caja dañada', created_at: '2026-12-02T10:00:00Z', stock_before: 15, stock_after: 12, qty: 3, direction: 'out' } as any]}
                onClose={vi.fn()}
            />,
        );
        expect(screen.getByText('IMP-40 · Implante 4.0')).toBeTruthy();
        expect(screen.getByText('#1520')).toBeTruthy();
        expect(screen.getByText('-3')).toBeTruthy();
        expect(screen.getByText('Caja dañada')).toBeTruthy();
    });

    it('indica cuando no hay registros', () => {
        render(<ProductHistoryModal item={item} loading={false} sales={[]} movements={[]} onClose={vi.fn()} />);
        expect(screen.getByText('No hay ventas registradas para este producto.')).toBeTruthy();
        expect(screen.getByText(/No hay movimientos auditados/)).toBeTruthy();
    });
});

import ShowMoreButton from '../ShowMoreButton';

describe('ShowMoreButton', () => {
    it('muestra cuantos se ven y pide el siguiente tramo', () => {
        const onShowMore = vi.fn();
        render(<ShowMoreButton shown={100} total={4538} onShowMore={onShowMore} />);
        expect(screen.getByText('Mostrando 100 de 4.538')).toBeTruthy();
        fireEvent.click(screen.getByText('Mostrar más'));
        expect(onShowMore).toHaveBeenCalled();
    });

    it('desaparece cuando ya se ve todo', () => {
        const { container } = render(<ShowMoreButton shown={40} total={40} onShowMore={vi.fn()} />);
        expect(container.textContent).toBe('');
    });
});
