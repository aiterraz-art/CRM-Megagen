import { describe, expect, it } from 'vitest';
import { checkDeliveryLocation, chileDayBounds, chileToday, formatDateOnly, fullAddress, isLateRoute, whatsappUrl } from './dispatch';
import { fitWithin } from './imageCompress';
import { PickupFormValues, validatePickup } from './pickups';

describe('ubicacion de la entrega', () => {
    const stop = { lat: -33.4291, lng: -70.6141 };
    it('pide motivo lejos o sin GPS, y no si el destino no tiene coordenada', () => {
        expect(checkDeliveryLocation(stop, { lat: -33.4295, lng: -70.6143, accuracy: 10 }).needsNote).toBe(false);
        expect(checkDeliveryLocation(stop, { lat: -33.367, lng: -70.697, accuracy: 10 }).needsNote).toBe(true);
        expect(checkDeliveryLocation(stop, null).needsNote).toBe(true);
        expect(checkDeliveryLocation({ lat: null, lng: null }, { lat: -33.4, lng: -70.6, accuracy: 1 }).needsNote).toBe(false);
    });
});

describe('formatos', () => {
    it('normaliza telefonos para WhatsApp', () => {
        expect(whatsappUrl('+56 9 1234 5678')).toBe('https://wa.me/56912345678');
        expect(whatsappUrl('912345678')).toBe('https://wa.me/56912345678');
        expect(whatsappUrl('12345678')).toBe('https://wa.me/56912345678');
        expect(whatsappUrl('s/n')).toBeNull();
    });
    it('usa la fecha de Chile y no corre un dia', () => {
        expect(chileToday(new Date('2026-12-31T02:00:00Z'))).toBe('2026-12-30');
        expect(formatDateOnly('2026-12-30')).toBe('30/12/2026');
    });
    it('no repite la comuna', () => {
        expect(fullAddress({ client_address: 'Los Leones 10, Providencia', client_comuna: 'Providencia' })).toBe('Los Leones 10, Providencia');
        expect(fullAddress({ client_address: 'Los Leones 10', client_comuna: 'Providencia' })).toBe('Los Leones 10, Providencia');
    });
    it('reconoce rutas atrasadas', () => {
        expect(isLateRoute({ status: 'draft', dispatch_date: '2026-12-29' }, '2026-12-30')).toBe(true);
        expect(isLateRoute({ status: 'draft', dispatch_date: '2026-12-30' }, '2026-12-30')).toBe(false);
        expect(isLateRoute({ status: 'completed', dispatch_date: '2026-12-01' }, '2026-12-30')).toBe(false);
    });
    it('reduce la foto sin agrandarla ni deformarla', () => {
        expect(fitWithin(4000, 3000)).toEqual({ width: 1600, height: 1200 });
        expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 });
    });
});

describe('validatePickup', () => {
    const values: PickupFormValues = {
        clientId: null, clientName: 'Clínica', clientRut: '', clientAddress: '', deliveredByName: 'Ana',
        reason: 'defective', reasonDetail: '', productsDescription: '', documentReference: '',
    };
    it('exige razon social, quien entrega, motivo y foto', () => {
        expect(validatePickup(values, 1)).toBeNull();
        expect(validatePickup({ ...values, clientName: ' ' }, 1)).toContain('razón social');
        expect(validatePickup({ ...values, deliveredByName: '' }, 1)).toContain('entrega');
        expect(validatePickup({ ...values, reason: '' }, 1)).toContain('motivo');
        expect(validatePickup({ ...values, reason: 'other' }, 1)).toContain('Describe');
        expect(validatePickup(values, 0)).toContain('foto');
        expect(validatePickup(values, 6)).toContain('5');
    });
});

describe('limites del dia en Chile', () => {
    it('usa el desfase de invierno y de verano', () => {
        expect(chileDayBounds('2026-07-10')).toEqual({ start: '2026-07-10T04:00:00.000Z', end: '2026-07-11T04:00:00.000Z' });
        expect(chileDayBounds('2026-12-31')).toEqual({ start: '2026-12-31T03:00:00.000Z', end: '2027-01-01T03:00:00.000Z' });
    });
});
