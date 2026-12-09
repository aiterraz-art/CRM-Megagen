import { describe, expect, it } from 'vitest';
import {
    buildClientIndex,
    buildNormalizedSheetRow,
    formatDuplicateReasonLabel,
    getDistanceFromLatLonInKm,
    getErrorMessage,
    getSheetValue,
    hasClientCoordinates,
    hasSheetColumn,
    isBlankSpreadsheetValue,
    isMissingRutRpcError,
    isRutUniqueViolation,
    looksLikeRutValue,
    normalizeRut,
    normalizeSellerToken,
} from './clientHelpers';

describe('normalizeRut', () => {
    it('deja el RUT sin puntos, con guion y digito verificador en mayuscula', () => {
        expect(normalizeRut('12.345.678-k')).toBe('12345678-K');
        expect(normalizeRut('123456785')).toBe('12345678-5');
        expect(normalizeRut(' 7.654.321 - 0 ')).toBe('7654321-0');
    });

    it('no inventa un guion en valores demasiado cortos', () => {
        expect(normalizeRut('5')).toBe('5');
        expect(normalizeRut('')).toBe('');
    });
});

describe('looksLikeRutValue', () => {
    it('reconoce RUT en sus formatos habituales', () => {
        expect(looksLikeRutValue('12.345.678-5')).toBe(true);
        expect(looksLikeRutValue('12345678k')).toBe(true);
    });

    it('descarta nombres y valores sin forma de RUT', () => {
        expect(looksLikeRutValue('Clinica Dental')).toBe(false);
        expect(looksLikeRutValue('1')).toBe(false);
        expect(looksLikeRutValue('')).toBe(false);
    });
});

describe('lectura de planillas', () => {
    const row = buildNormalizedSheetRow({ 'Razón Social': 'Clinica Uno', 'dias_credito': 30, 'E-mail': '' });

    it('normaliza los encabezados sin tildes, guiones ni mayusculas', () => {
        expect(Object.keys(row)).toEqual(['razon social', 'dias credito', 'e mail']);
    });

    it('busca el valor por cualquiera de sus nombres posibles', () => {
        expect(getSheetValue(row, ['Nombre', 'Razon Social'])).toBe('Clinica Uno');
        expect(getSheetValue(row, ['Días de crédito', 'Dias Credito'])).toBe(30);
        expect(getSheetValue(row, ['Telefono'])).toBeUndefined();
    });

    it('distingue una columna vacia de una columna que no viene', () => {
        expect(hasSheetColumn(row, ['E-mail'])).toBe(true);
        expect(hasSheetColumn(row, ['Telefono'])).toBe(false);
    });

    it('considera en blanco los valores vacios o con solo espacios', () => {
        expect(isBlankSpreadsheetValue('  ')).toBe(true);
        expect(isBlankSpreadsheetValue(null)).toBe(true);
        expect(isBlankSpreadsheetValue(0)).toBe(false);
    });
});

describe('errores de base de datos', () => {
    it('detecta un RUT repetido', () => {
        expect(isRutUniqueViolation({ code: '23505' })).toBe(true);
        expect(isRutUniqueViolation({ message: 'duplicate key value violates unique constraint "clients_rut_key"' })).toBe(true);
        expect(isRutUniqueViolation({ code: '42501' })).toBe(false);
    });

    it('detecta que falta la funcion de busqueda de RUT', () => {
        expect(isMissingRutRpcError({ code: 'PGRST202' })).toBe(true);
        expect(isMissingRutRpcError({ message: 'Could not find check_rut_exists' })).toBe(true);
        expect(isMissingRutRpcError({ code: '23505' })).toBe(false);
    });

    it('extrae un mensaje legible de cualquier error', () => {
        expect(getErrorMessage(new Error('Sin conexión'))).toBe('Sin conexión');
        expect(getErrorMessage('texto')).toBe('texto');
        expect(getErrorMessage({ details: 'detalle de PostgREST' })).toBe('detalle de PostgREST');
        expect(getErrorMessage(null)).toBe('desconocido');
    });
});

describe('buildClientIndex', () => {
    it('encuentra clientes por id y por RUT escrito de cualquier forma', () => {
        const index = buildClientIndex([{ id: 'a', rut: '12.345.678-5' }]);
        expect(index.getById('a')?.rut).toBe('12.345.678-5');
        expect(index.getByRut('123456785')?.id).toBe('a');
        expect(index.getByRut('99.999.999-9')).toBeNull();
    });

    it('ante RUT repetidos conserva el cliente mas antiguo', () => {
        const index = buildClientIndex([{ id: 'antiguo', rut: '1-9' }, { id: 'nuevo', rut: '1-9' }]);
        expect(index.getByRut('1-9')?.id).toBe('antiguo');
    });

    it('al cambiar el RUT de un cliente deja de encontrarse por el anterior', () => {
        const index = buildClientIndex([{ id: 'a', rut: '1-9' }]);
        index.put({ id: 'a', rut: '2-7' });
        expect(index.getByRut('1-9')).toBeNull();
        expect(index.getByRut('2-7')?.id).toBe('a');
        expect(index.values()).toHaveLength(1);
    });
});

describe('coordenadas', () => {
    it('una ficha sin coordenadas o en (0,0) no tiene ubicacion', () => {
        expect(hasClientCoordinates({ lat: -33.4, lng: -70.6 })).toBe(true);
        expect(hasClientCoordinates({ lat: null, lng: -70.6 })).toBe(false);
        expect(hasClientCoordinates({ lat: 0, lng: 0 })).toBe(false);
    });

    it('calcula la distancia en kilometros', () => {
        expect(getDistanceFromLatLonInKm(-33.4489, -70.6693, -33.0472, -71.6127)).toBeCloseTo(98, -1);
    });
});

describe('textos', () => {
    it('compara vendedores sin tildes, mayusculas ni espacios extra', () => {
        expect(normalizeSellerToken('  José   PÉREZ ')).toBe('jose perez');
    });

    it('explica en español el motivo de un duplicado', () => {
        expect(formatDuplicateReasonLabel('phone_name')).toBe('nombre y teléfono');
        expect(formatDuplicateReasonLabel('name_geo')).toBe('nombre y GPS');
    });
});
