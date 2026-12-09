import { describe, expect, it } from 'vitest';
import {
    buildClientConsolidationUpdate,
    compareClientsForDuplicate,
    computeDuplicateClientGroups,
    findDuplicateClientInList,
} from './clientDuplicates';

let nextId = 1;
const client = (fields: Record<string, unknown> = {}): any => ({
    id: `c${nextId++}`,
    name: 'Clinica Dental Sonrisa',
    rut: null,
    email: null,
    phone: null,
    address: null,
    purchase_contact: null,
    comuna: null,
    office: null,
    giro: null,
    notes: null,
    status: 'active',
    lat: null,
    lng: null,
    credit_days: 0,
    lead_score: null,
    requires_discount_approval: false,
    created_by: null,
    pending_seller_email: null,
    doctor_specialty: null,
    zone: null,
    last_visit_date: null,
    created_at: '2026-01-01T00:00:00Z',
    ...fields,
});

describe('compareClientsForDuplicate: el RUT manda', () => {
    it('mismo RUT es el mismo cliente, aunque el nombre y el formato difieran', () => {
        expect(compareClientsForDuplicate(
            client({ name: 'Clinica Sonrisa SpA', rut: '12.345.678-k' }),
            client({ name: 'Sonrisa Dental', rut: '012345678K' }),
        )).toEqual(['rut']);
    });

    it('RUT distintos son clientes distintos, aunque coincidan nombre, telefono y direccion', () => {
        expect(compareClientsForDuplicate(
            client({ rut: '12.345.678-5', phone: '912345678', address: 'Av. Providencia 1234', comuna: 'Providencia' }),
            client({ rut: '7.654.321-0', phone: '912345678', address: 'Av. Providencia 1234', comuna: 'Providencia' }),
        )).toEqual([]);
    });

    it('dos clinicas con el mismo nombre en comunas distintas no son duplicadas', () => {
        const a = client({ rut: '12.345.678-5', comuna: 'Providencia' });
        const b = client({ rut: '7.654.321-0', comuna: 'Maipú' });
        expect(findDuplicateClientInList(a, [b])).toBeNull();
        expect(computeDuplicateClientGroups([a, b])).toEqual([]);
    });

    it('sin RUT, el nombre solo no basta', () => {
        const a = client({ id: 'lead-1' });
        const b = client({ id: 'lead-2', rut: '12.345.678-5' });
        expect(findDuplicateClientInList(a, [b])).toBeNull();
        expect(computeDuplicateClientGroups([a, b])).toEqual([]);
    });

    it('sin RUT, mismo nombre y otro dato en comun si es duplicado', () => {
        const lead = client({ id: 'lead', phone: '+56 9 1234 5678' });
        const existing = client({ id: 'existing', rut: '12.345.678-5', phone: '912345678' });
        expect(findDuplicateClientInList(lead, [existing])?.client.id).toBe('existing');
    });
});

describe('compareClientsForDuplicate: fichas sin RUT', () => {
    it('sin el mismo nombre nunca es duplicado, aunque compartan telefono', () => {
        expect(compareClientsForDuplicate(
            client({ name: 'Clinica Norte', phone: '+56 9 1234 5678' }),
            client({ name: 'Clinica Sur', phone: '912345678' }),
        )).toEqual([]);
    });

    it('el nombre se compara sin tildes, mayusculas ni puntuacion', () => {
        expect(compareClientsForDuplicate(
            client({ name: 'Clínica Dental Sonrisa Ltda.', phone: '912345678' }),
            client({ name: 'clinica dental sonrisa ltda', phone: '912345678' }),
        )).toEqual(['name', 'phone_name']);
    });

    it('reconoce el mismo celular con y sin codigo de pais', () => {
        expect(compareClientsForDuplicate(
            client({ phone: '+56 9 1234 5678' }),
            client({ phone: '912345678' }),
        )).toContain('phone_name');
    });

    it('reconoce la misma direccion escrita con abreviaturas', () => {
        expect(compareClientsForDuplicate(
            client({ address: 'Avenida Providencia 1234, Oficina 5' }),
            client({ address: 'Av. Providencia 1234 of 5' }),
        )).toContain('name_address');
    });

    it('misma comuna y oficina cuenta como misma ubicacion', () => {
        expect(compareClientsForDuplicate(
            client({ comuna: 'Providencia', office: '501' }),
            client({ comuna: 'providencia', office: '501' }),
        )).toContain('name_location');
    });

    it('misma comuna y a menos de 250 m cuenta como cercania', () => {
        const reasons = compareClientsForDuplicate(
            client({ comuna: 'Providencia', lat: -33.4263, lng: -70.6170 }),
            client({ comuna: 'Providencia', lat: -33.4270, lng: -70.6175 }),
        );
        expect(reasons).toContain('name_geo');
    });

    it('coordenadas en cero no cuentan como ubicacion', () => {
        const reasons = compareClientsForDuplicate(
            client({ comuna: 'Providencia', lat: 0, lng: 0 }),
            client({ comuna: 'Providencia', lat: 0, lng: 0 }),
        );
        expect(reasons).not.toContain('name_geo');
    });
});

describe('findDuplicateClientInList', () => {
    it('elige al candidato con mas coincidencias y ficha mas completa', () => {
        const weak = client({ id: 'weak' });
        const strong = client({ id: 'strong', phone: '912345678', email: 'a@b.cl', rut: '11.111.111-1' });
        const match = findDuplicateClientInList(client({ phone: '+56912345678' }), [weak, strong]);
        expect(match?.client.id).toBe('strong');
        expect(match?.reasons).toEqual(['name', 'phone_name']);
    });

    it('respeta los ids excluidos (el propio cliente al editar)', () => {
        const self = client({ id: 'self' });
        expect(findDuplicateClientInList(client(), [self], ['self'])).toBeNull();
    });

    it('sin coincidencias devuelve null', () => {
        expect(findDuplicateClientInList(client({ name: 'Otra Clinica' }), [client()])).toBeNull();
    });
});

describe('buildClientConsolidationUpdate', () => {
    it('completa los datos faltantes y no pisa los existentes con valores vacios', () => {
        const existing = client({ phone: '912345678', email: null, address: 'Av. Providencia 1234' });
        const update = buildClientConsolidationUpdate(existing, { name: existing.name, email: 'nuevo@clinica.cl', phone: '' });
        expect(update.email).toBe('nuevo@clinica.cl');
        expect(update).not.toHaveProperty('phone');
        expect(update).not.toHaveProperty('address');
    });

    it('conserva el mayor plazo de credito y la exigencia de autorizacion', () => {
        const existing = client({ credit_days: 30, requires_discount_approval: false });
        const update = buildClientConsolidationUpdate(existing, { name: existing.name, credit_days: 15, requires_discount_approval: true });
        expect(update).not.toHaveProperty('credit_days');
        expect(update.requires_discount_approval).toBe(true);
    });

    it('un cliente activo no retrocede a prospecto', () => {
        const existing = client({ status: 'active' });
        const update = buildClientConsolidationUpdate(existing, { name: existing.name, status: 'prospect_new' });
        expect(update).not.toHaveProperty('status');
    });

    it('un prospecto avanza al estado mas comercial', () => {
        const existing = client({ status: 'prospect_new' });
        const update = buildClientConsolidationUpdate(existing, { name: existing.name, status: 'active' });
        expect(update.status).toBe('active');
    });

    it('conserva las coordenadas existentes y solo toma las nuevas si faltaban', () => {
        const withCoords = client({ lat: -33.4, lng: -70.6 });
        expect(buildClientConsolidationUpdate(withCoords, { name: withCoords.name, lat: -33.5, lng: -70.7 })).not.toHaveProperty('lat');

        const withoutCoords = client({ lat: null, lng: null });
        const update = buildClientConsolidationUpdate(withoutCoords, { name: withoutCoords.name, lat: -33.5, lng: -70.7 });
        expect(update).toMatchObject({ lat: -33.5, lng: -70.7 });
    });

    it('une las notas sin repetirlas', () => {
        const existing = client({ notes: 'Atiende en la tarde' });
        expect(buildClientConsolidationUpdate(existing, { name: existing.name, notes: 'Atiende en la tarde' })).not.toHaveProperty('notes');
        expect(buildClientConsolidationUpdate(existing, { name: existing.name, notes: 'Prefiere WhatsApp' }).notes)
            .toBe('Atiende en la tarde | Prefiere WhatsApp');
    });
});

describe('computeDuplicateClientGroups', () => {
    it('agrupa las fichas con el mismo RUT aunque tengan nombres distintos', () => {
        const a = client({ id: 'a', name: 'Clinica Uno', rut: '12.345.678-5' });
        const b = client({ id: 'b', name: 'Centro Odontologico Uno', rut: '12345678-5' });
        const c = client({ id: 'c', name: 'Clinica Uno', rut: '7.654.321-0' });
        const groups = computeDuplicateClientGroups([a, b, c]);
        expect(groups).toHaveLength(1);
        expect([groups[0].primary.id, ...groups[0].duplicates.map((d) => d.id)].sort()).toEqual(['a', 'b']);
        expect(groups[0].reasonsByClientId[groups[0].duplicates[0].id]).toEqual(['rut']);
    });

    it('una ficha sin RUT nunca junta a dos clientes con RUT distinto', () => {
        // El lead se parece a ambos (mismo nombre y telefono), pero A y C son clientes distintos.
        const a = client({ id: 'a', name: 'Clinica Dos', rut: '12.345.678-5', phone: '912345678' });
        const lead = client({ id: 'lead', name: 'Clinica Dos', phone: '912345678' });
        const c = client({ id: 'c', name: 'Clinica Dos', rut: '7.654.321-0', phone: '912345678' });
        const groups = computeDuplicateClientGroups([a, lead, c]);
        for (const group of groups) {
            const ruts = [group.primary, ...group.duplicates].map((row) => row.rut).filter(Boolean);
            expect(new Set(ruts).size).toBeLessThanOrEqual(1);
        }
        expect(groups).toHaveLength(1);
    });

    it('cada duplicado informa sus motivos respecto del principal', () => {
        const groups = computeDuplicateClientGroups([
            client({ id: 'a', name: 'Clinica Tres', phone: '912345678' }),
            client({ id: 'b', name: 'Clinica Tres', phone: '+56 9 1234 5678' }),
        ]);
        const duplicateId = groups[0].duplicates[0].id;
        expect(groups[0].reasonsByClientId[duplicateId]).toEqual(expect.arrayContaining(['name', 'phone_name']));
    });

    it('con menos de dos clientes no hay grupos', () => {
        expect(computeDuplicateClientGroups([client()])).toEqual([]);
    });
});
