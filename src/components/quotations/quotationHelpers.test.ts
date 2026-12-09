import { describe, expect, it, vi } from 'vitest';
import {
    buildDirectorySellerOption,
    buildProfileSellerOption,
    canCloseQuotationSale,
    formatMoney,
    getFilteredSuggestionResults,
    getQuotationStatusLabel,
    getSellerDisplayName,
    getSuggestionMatchLabel,
    isQuotationConverted,
    normalizePhoneForWhatsapp,
    toWholeMoney,
    withTimeout,
} from './quotationHelpers';

describe('montos', () => {
    it('redondea a pesos enteros y no admite negativos', () => {
        expect(toWholeMoney(1234.6)).toBe(1235);
        expect(toWholeMoney('980')).toBe(980);
        expect(toWholeMoney(-50)).toBe(0);
        expect(toWholeMoney('abc')).toBe(0);
    });

    it('formatea con separador de miles chileno', () => {
        expect(formatMoney(1234567)).toBe('$1.234.567');
    });
});

describe('normalizePhoneForWhatsapp', () => {
    it('acepta celulares chilenos en sus formatos habituales', () => {
        expect(normalizePhoneForWhatsapp('+56 9 1234 5678')).toBe('56912345678');
        expect(normalizePhoneForWhatsapp('912345678')).toBe('56912345678');
        expect(normalizePhoneForWhatsapp('9 1234 5678')).toBe('56912345678');
    });

    it('rechaza numeros incompletos o vacios', () => {
        expect(normalizePhoneForWhatsapp('12345')).toBeNull();
        expect(normalizePhoneForWhatsapp('')).toBeNull();
        expect(normalizePhoneForWhatsapp(null)).toBeNull();
    });
});

describe('permisos y estado de la cotizacion', () => {
    it('el vendedor dueño o quien puede convertir cualquiera cierra la venta', () => {
        expect(canCloseQuotationSale(false, 'u1', 'u1')).toBe(true);
        expect(canCloseQuotationSale(false, 'u1', 'u2')).toBe(false);
        expect(canCloseQuotationSale(true, 'u1', 'u2')).toBe(true);
    });

    it('se considera convertida si tiene pedido o quedo aprobada', () => {
        expect(isQuotationConverted({ has_order: true })).toBe(true);
        expect(isQuotationConverted({ linked_order_id: 'o1' })).toBe(true);
        expect(isQuotationConverted({ status: 'approved' })).toBe(true);
        expect(isQuotationConverted({ status: 'sent' })).toBe(false);
    });

    it('traduce el estado', () => {
        expect(getQuotationStatusLabel('draft')).toBe('Borrador');
        expect(getQuotationStatusLabel('sent')).toBe('Enviada');
        expect(getQuotationStatusLabel('approved')).toBe('Aprobada');
        expect(getQuotationStatusLabel('rejected')).toBe('Rechazada');
    });
});

describe('vendedores', () => {
    it('muestra el nombre, o la parte del correo antes de la arroba', () => {
        expect(getSellerDisplayName({ full_name: ' Ana Pérez ' } as any)).toBe('Ana Pérez');
        expect(getSellerDisplayName({ full_name: '', email: 'jperez@megagen.cl' } as any)).toBe('JPEREZ');
        expect(getSellerDisplayName(null)).toBe('Vendedor');
    });

    it('distingue usuarios del CRM de vendedores externos', () => {
        const profile = buildProfileSellerOption({ id: 'p1', full_name: 'Ana', email: null, role: 'seller', status: 'active' });
        expect(profile).toMatchObject({ key: 'profile:p1', source: 'profile', active: true });

        const external = buildDirectorySellerOption({ id: 'd1', name: 'Luis', email: null, active: false, linked_profile_id: null } as any);
        expect(external).toMatchObject({ key: 'directory:d1', source: 'directory', role: 'external', status: 'inactive' });
    });
});

describe('sugerencias de productos', () => {
    const products = [
        { sku: 'IMP-4010', name: 'Implante AnyRidge 4.0 x 10' },
        { sku: 'IMP-40', name: 'Implante AnyRidge 4.0' },
        { sku: 'XIMP-40', name: 'Kit implante' },
    ];

    it('si hay coincidencia exacta muestra solo esa', () => {
        expect(getFilteredSuggestionResults(products, 'imp-40', 'code').map((p) => p.sku)).toEqual(['IMP-40']);
    });

    it('sin coincidencia exacta ordena: prefijo, mas corto y luego parcial', () => {
        expect(getFilteredSuggestionResults(products, 'IMP-4', 'code').map((p) => p.sku)).toEqual(['IMP-40', 'IMP-4010', 'XIMP-40']);
    });

    it('busca por nombre cuando se escribe en la descripcion', () => {
        expect(getFilteredSuggestionResults(products, 'implante anyridge', 'detail')[0].name).toBe('Implante AnyRidge 4.0');
    });

    it('etiqueta el tipo de coincidencia', () => {
        expect(getSuggestionMatchLabel(products[1], 'IMP-40', 'code')).toBe('Exacto');
        expect(getSuggestionMatchLabel(products[0], 'IMP-40', 'code')).toBe('Prefijo');
        expect(getSuggestionMatchLabel(products[2], 'IMP-40', 'code')).toBe('Parcial');
    });
});

describe('withTimeout', () => {
    it('devuelve el resultado si llega a tiempo', async () => {
        await expect(withTimeout(Promise.resolve('ok'), 1000, 'tarde')).resolves.toBe('ok');
    });

    it('falla con el mensaje indicado si se pasa del plazo', async () => {
        vi.useFakeTimers();
        const pending = withTimeout(new Promise(() => undefined), 60_000, 'La conversión tardó demasiado');
        const assertion = expect(pending).rejects.toThrow('La conversión tardó demasiado');
        await vi.advanceTimersByTimeAsync(60_000);
        await assertion;
        vi.useRealTimers();
    });
});
