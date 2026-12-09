import { describe, expect, it, vi } from 'vitest';
import {
    buildDiscountApprovalRequestedItems,
    getApprovalReason,
    getApprovalRequestedItems,
    readDiscountApprovalPayload,
} from './discountApproval';
import {
    ensureDiscountApprovalBeforeOrderConversion,
    getQuotationMaxDiscountPct,
    isDiscountApprovalCurrent,
} from './quotationDiscountApprovalFlow';
import { formatOrderConversionErrorMessage } from './orderConversionErrors';

describe('getQuotationMaxDiscountPct', () => {
    it('toma el mayor descuento de los items', () => {
        expect(getQuotationMaxDiscountPct([
            { price: 1000, net_price: 1000, discount: 0 },
            { price: 1000, net_price: 900, discount: 10 },
            { price: 1000, net_price: 970, discount: 3 },
        ])).toBe(10);
    });

    it('deduce el descuento del precio neto aunque el porcentaje no venga informado', () => {
        // Un precio neto rebajado a mano sin tocar el porcentaje no puede saltarse la autorizacion.
        expect(getQuotationMaxDiscountPct([{ price: 1000, net_price: 800, discount: 0 }])).toBe(20);
    });

    it('acepta los nombres de campo del formulario', () => {
        expect(getQuotationMaxDiscountPct([{ price: 2000, netPrice: 1800, discountPct: 10 }])).toBe(10);
    });

    it('sin items es cero', () => {
        expect(getQuotationMaxDiscountPct([])).toBe(0);
        expect(getQuotationMaxDiscountPct(null as any)).toBe(0);
    });
});

describe('isDiscountApprovalCurrent', () => {
    it('vale si se pidio despues del ultimo cambio de items', () => {
        expect(isDiscountApprovalCurrent(
            { requested_at: '2026-12-09T12:00:00Z' },
            { items_updated_at: '2026-12-09T11:00:00Z' },
        )).toBe(true);
    });

    it('deja de valer si los items cambiaron despues de pedirla', () => {
        expect(isDiscountApprovalCurrent(
            { requested_at: '2026-12-09T12:00:00Z' },
            { items_updated_at: '2026-12-09T12:05:00Z' },
        )).toBe(false);
    });

    it('cotizaciones antiguas sin fecha de cambio de items se consideran vigentes', () => {
        expect(isDiscountApprovalCurrent({ requested_at: '2026-01-01T00:00:00Z' }, { items_updated_at: null })).toBe(true);
    });

    it('una solicitud sin fecha no vale si la cotizacion si registra cambios', () => {
        expect(isDiscountApprovalCurrent({}, { items_updated_at: '2026-12-09T12:00:00Z' })).toBe(false);
    });
});

describe('buildDiscountApprovalRequestedItems', () => {
    it('solo incluye los items que superan el limite', () => {
        const items = buildDiscountApprovalRequestedItems([
            { productId: 'p1', code: ' IMP-1 ', detail: ' Implante ', price: 1000, netPrice: 900, discountPct: 10, qty: 2 },
            { productId: 'p2', code: 'TOR', detail: 'Torque', price: 500, netPrice: 490, discountPct: 2, qty: 1 },
        ], 5);

        expect(items).toEqual([
            { product_id: 'p1', code: 'IMP-1', detail: 'Implante', price: 1000, net_price: 900, discount_pct: 10, qty: 2 },
        ]);
    });

    it('un descuento igual al limite no requiere autorizacion', () => {
        expect(buildDiscountApprovalRequestedItems([{ detail: 'X', price: 100, discount: 5, qty: 1 }], 5)).toEqual([]);
    });

    it('la cantidad minima es 1 y descarta items sin descripcion', () => {
        const items = buildDiscountApprovalRequestedItems([
            { detail: 'X', price: 100, discount: 20, qty: 0 },
            { detail: '', price: 100, discount: 20, qty: 3 },
        ], 5);
        expect(items).toHaveLength(1);
        expect(items[0].qty).toBe(1);
    });
});

describe('lectura de la solicitud guardada', () => {
    it('acepta el payload como objeto o como JSON en texto', () => {
        expect(readDiscountApprovalPayload({ folio: 10 })).toEqual({ folio: 10 });
        expect(readDiscountApprovalPayload('{"folio":10}')).toEqual({ folio: 10 });
    });

    it('ignora payloads invalidos', () => {
        expect(readDiscountApprovalPayload('no es json')).toEqual({});
        expect(readDiscountApprovalPayload('[1,2]')).toEqual({});
        expect(readDiscountApprovalPayload(null)).toEqual({});
    });

    it('lee el motivo sin espacios sobrantes', () => {
        expect(getApprovalReason({ payload: { request_reason: '  Cliente frecuente ' } })).toBe('Cliente frecuente');
        expect(getApprovalReason({})).toBe('');
    });

    it('usa los items guardados en la solicitud', () => {
        const approval = { payload: { requested_items: [{ detail: 'Implante', discount_pct: 12.345, qty: 2, price: 1000, net_price: 876 }] } };
        expect(getApprovalRequestedItems(approval)).toEqual([
            { product_id: null, code: '', detail: 'Implante', price: 1000, net_price: 876, discount_pct: 12.35, qty: 2 },
        ]);
    });

    it('si la solicitud no guardo items, los deduce de la cotizacion con el limite pedido', () => {
        const approval = { payload: { limit_pct: 10 } };
        const quotation = { items: [
            { detail: 'A', price: 100, discount: 8, qty: 1 },
            { detail: 'B', price: 100, discount: 15, qty: 1 },
        ] };
        expect(getApprovalRequestedItems(approval, quotation).map((item) => item.detail)).toEqual(['B']);
    });
});

describe('ensureDiscountApprovalBeforeOrderConversion', () => {
    const baseQuotation = {
        id: 'q1',
        items: [{ detail: 'Implante', price: 1000, net_price: 800, discount: 20, qty: 1 }],
        items_updated_at: '2026-12-09T10:00:00Z',
        client: { requires_discount_approval: true },
    };

    const run = (overrides: Record<string, unknown> = {}) => {
        const requestReasonProvider = vi.fn().mockResolvedValue(null);
        const promise = ensureDiscountApprovalBeforeOrderConversion({
            quotation: baseQuotation,
            requesterId: 'u1',
            sellerName: 'Vendedor',
            sellerEmail: 'vendedor@example.com',
            requestReasonProvider,
            latestApproval: null,
            ...overrides,
        });
        return { promise, requestReasonProvider };
    };

    it('no pide autorizacion si el cliente no la exige', async () => {
        const { promise } = run({ quotation: { ...baseQuotation, client: { requires_discount_approval: false } } });
        await expect(promise).resolves.toMatchObject({ allowed: true, action: 'not_required' });
    });

    it('no pide autorizacion si el descuento no supera el limite', async () => {
        const { promise } = run({ quotation: { ...baseQuotation, items: [{ detail: 'X', price: 1000, net_price: 950, discount: 5 }] } });
        await expect(promise).resolves.toMatchObject({ allowed: true, action: 'not_required' });
    });

    it('permite convertir con una autorizacion aprobada y vigente', async () => {
        const approval = { id: 'a1', status: 'approved', requested_at: '2026-12-09T11:00:00Z' };
        const { promise } = run({ latestApproval: approval });
        await expect(promise).resolves.toMatchObject({ allowed: true, action: 'approved' });
    });

    it('bloquea mientras hay una solicitud pendiente y vigente', async () => {
        const approval = { id: 'a1', status: 'pending', requested_at: '2026-12-09T11:00:00Z' };
        const { promise, requestReasonProvider } = run({ latestApproval: approval });
        await expect(promise).resolves.toMatchObject({ allowed: false, action: 'pending' });
        expect(requestReasonProvider).not.toHaveBeenCalled();
    });

    it('una aprobacion anterior al cambio de items obliga a pedir una nueva', async () => {
        const approval = { id: 'a1', status: 'approved', requested_at: '2026-12-09T09:00:00Z' };
        const { promise, requestReasonProvider } = run({ latestApproval: approval });
        // Sin motivo el usuario cancela, pero se le debe haber preguntado como solicitud desactualizada.
        await expect(promise).resolves.toMatchObject({ allowed: false, action: 'cancelled' });
        expect(requestReasonProvider).toHaveBeenCalledWith(expect.objectContaining({ status: 'outdated', maxDiscountPct: 20, limitPct: 5 }));
    });

    it('tras un rechazo vuelve a preguntar el motivo', async () => {
        const approval = { id: 'a1', status: 'rejected', requested_at: '2026-12-09T11:00:00Z' };
        const { promise, requestReasonProvider } = run({ latestApproval: approval });
        await expect(promise).resolves.toMatchObject({ action: 'cancelled' });
        expect(requestReasonProvider).toHaveBeenCalledWith(expect.objectContaining({ status: 'rejected' }));
    });
});

describe('formatOrderConversionErrorMessage', () => {
    const productId = '2f1d4c3a-1b2c-4d5e-8f90-123456789abc';
    const items = [{ product_id: productId, code: 'IMP-410', detail: 'Implante AnyRidge 4.0' }];

    it('traduce el error de stock al SKU y nombre del producto', () => {
        expect(formatOrderConversionErrorMessage(
            `Stock insuficiente para producto ${productId} (stock 2, solicitado 5)`,
            items,
        )).toBe('Stock insuficiente para IMP-410 - Implante AnyRidge 4.0 (stock 2, solicitado 5)');
    });

    it('encuentra el producto aunque el id venga en mayusculas', () => {
        expect(formatOrderConversionErrorMessage(
            `Producto ${productId.toUpperCase()} no existe en inventario`,
            items,
        )).toBe('El producto IMP-410 - Implante AnyRidge 4.0 no existe en inventario.');
    });

    it('si el producto no esta en la cotizacion muestra el id', () => {
        expect(formatOrderConversionErrorMessage(`Stock insuficiente para producto ${productId}`, [])).toBe(
            `Stock insuficiente para ${productId}`,
        );
    });

    it('deja pasar otros errores y da un mensaje generico si viene vacio', () => {
        expect(formatOrderConversionErrorMessage('Cliente bloqueado', items)).toBe('Cliente bloqueado');
        expect(formatOrderConversionErrorMessage('', items)).toBe('Ocurrió un error al generar el pedido.');
    });
});
