import { describe, expect, it } from 'vitest';
import { grossToNet } from './amounts';
import { formatPaymentTermsFromCreditDays, getClientCreditDays, getPaymentTermsFromCreditDays } from './credit';
import { getPreviousBusinessDay } from './businessDate';
import { isProspectStatus, normalizeProspectStatus } from './prospect';
import { countPendingLostReasons, hasLostReason } from './lostReason';
import { calculateDistance } from './geo';
import { chunkArray } from './chunk';
import { buildIlikeOrFilter } from './postgrestSearch';

describe('grossToNet', () => {
    it('quita el IVA del 19% y redondea al peso', () => {
        expect(grossToNet(119000)).toBe(100000);
        expect(grossToNet(1000)).toBe(840);
    });

    it('acepta texto numerico', () => {
        expect(grossToNet('11900')).toBe(10000);
    });

    it('devuelve 0 para montos vacios, negativos o invalidos', () => {
        expect(grossToNet(null)).toBe(0);
        expect(grossToNet(-500)).toBe(0);
        expect(grossToNet('abc')).toBe(0);
    });
});

describe('dias de credito', () => {
    it('normaliza los dias del cliente a un entero no negativo', () => {
        expect(getClientCreditDays({ credit_days: 30 })).toBe(30);
        expect(getClientCreditDays({ credit_days: 45.9 })).toBe(45);
        expect(getClientCreditDays({ credit_days: -10 })).toBe(0);
        expect(getClientCreditDays({ credit_days: null })).toBe(0);
        expect(getClientCreditDays(null)).toBe(0);
    });

    it('sin dias de credito la condicion es contado', () => {
        expect(getPaymentTermsFromCreditDays(0)).toEqual({ type: 'Contado', days: 0 });
        expect(formatPaymentTermsFromCreditDays(0)).toBe('Contado');
    });

    it('con dias de credito la condicion es credito', () => {
        expect(getPaymentTermsFromCreditDays(30)).toEqual({ type: 'Crédito', days: 30 });
        expect(formatPaymentTermsFromCreditDays(60)).toBe('Crédito 60 Días');
    });
});

describe('getPreviousBusinessDay', () => {
    it('un martes devuelve el lunes', () => {
        const result = getPreviousBusinessDay(new Date(2026, 11, 8)); // martes 8 dic 2026
        expect(result.getDate()).toBe(7);
    });

    it('un lunes salta el fin de semana y devuelve el viernes', () => {
        const result = getPreviousBusinessDay(new Date(2026, 11, 7)); // lunes 7 dic 2026
        expect(result.getDay()).toBe(5);
        expect(result.getDate()).toBe(4);
    });

    it('no modifica la fecha recibida', () => {
        const input = new Date(2026, 11, 7);
        getPreviousBusinessDay(input);
        expect(input.getDate()).toBe(7);
    });
});

describe('estados de prospecto', () => {
    it('reconoce prospect y sus subestados sin importar mayusculas', () => {
        expect(isProspectStatus('prospect')).toBe(true);
        expect(isProspectStatus('prospect_contacted')).toBe(true);
        expect(isProspectStatus('PROSPECT_NEW')).toBe(true);
        expect(isProspectStatus('active')).toBe(false);
        expect(isProspectStatus(null)).toBe(false);
    });

    it('convierte el estado generico en prospect_new y deja el resto igual', () => {
        expect(normalizeProspectStatus('prospect')).toBe('prospect_new');
        expect(normalizeProspectStatus('Prospect')).toBe('prospect_new');
        expect(normalizeProspectStatus('prospect_evaluating')).toBe('prospect_evaluating');
        expect(normalizeProspectStatus('active')).toBe('active');
    });
});

describe('motivos de perdida', () => {
    it('un motivo en blanco no cuenta como motivo', () => {
        expect(hasLostReason('Precio')).toBe(true);
        expect(hasLostReason('   ')).toBe(false);
        expect(hasLostReason(null)).toBe(false);
    });

    it('cuenta las cotizaciones perdidas sin motivo', () => {
        expect(countPendingLostReasons([
            { lost_reason: 'Precio' },
            { lost_reason: '' },
            { lost_reason: null },
            {},
        ])).toBe(3);
    });
});

describe('calculateDistance', () => {
    it('es cero para el mismo punto', () => {
        expect(calculateDistance(-33.45, -70.66, -33.45, -70.66)).toBe(0);
    });

    it('Santiago a Valparaiso son unos 100 km', () => {
        const metres = calculateDistance(-33.4489, -70.6693, -33.0472, -71.6127);
        expect(metres).toBeGreaterThan(95_000);
        expect(metres).toBeLessThan(105_000);
    });
});

describe('chunkArray', () => {
    it('divide en bloques del tamano pedido', () => {
        expect(chunkArray([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    });

    it('una lista vacia no genera bloques', () => {
        expect(chunkArray([], 100)).toEqual([]);
    });

    it('un tamano invalido devuelve la lista completa en un solo bloque', () => {
        expect(chunkArray([1, 2], 0)).toEqual([[1, 2]]);
    });
});

describe('buildIlikeOrFilter', () => {
    it('arma un filtro or con el termino entre comillas', () => {
        expect(buildIlikeOrFilter(['name', 'rut'], 'Clinica Sonrisa')).toBe(
            'name.ilike."*Clinica Sonrisa*",rut.ilike."*Clinica Sonrisa*"',
        );
    });

    it('las comas y parentesis quedan protegidos por las comillas', () => {
        expect(buildIlikeOrFilter(['name'], 'Dental (Sur), Ltda')).toBe('name.ilike."*Dental (Sur), Ltda*"');
    });

    it('quita los caracteres que romperian el filtro', () => {
        expect(buildIlikeOrFilter(['name'], 'a"b\\c%d*e')).toBe('name.ilike."*a b c d e*"');
    });

    it('sin termino o sin columnas no hay filtro', () => {
        expect(buildIlikeOrFilter(['name'], '   ')).toBeNull();
        expect(buildIlikeOrFilter(['name'], '"*%')).toBeNull();
        expect(buildIlikeOrFilter([], 'algo')).toBeNull();
    });
});
