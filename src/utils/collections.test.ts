import { describe, expect, it } from 'vitest';
import { utils, write } from 'xlsx';
import {
    buildCollectionsDebtSnapshotFromRows,
    buildCollectionsRutVariants,
    normalizeCollectionsRut,
} from './collectionsLinking';
import { buildCollectionsRpcRows, normalizeHeader, parseCollectionsImportFile } from './collectionsImport';

/** Arma un .xlsx en memoria a partir de una matriz de celdas. */
const workbookFrom = (rows: unknown[][]): ArrayBuffer => {
    const workbook = utils.book_new();
    utils.book_append_sheet(workbook, utils.aoa_to_sheet(rows), 'Hoja1');
    return write(workbook, { type: 'array', bookType: 'xlsx' });
};

describe('RUT en cobranzas', () => {
    it('normaliza quitando puntos, guion y espacios', () => {
        expect(normalizeCollectionsRut('12.345.678-k')).toBe('12345678K');
        expect(normalizeCollectionsRut(' 7.654.321-0 ')).toBe('76543210');
        expect(normalizeCollectionsRut(null)).toBe('');
    });

    it('genera las variantes con que el ERP puede haber guardado el RUT', () => {
        const variants = buildCollectionsRutVariants('12345678-k');
        expect(variants).toEqual(expect.arrayContaining([
            '12345678K', '12345678k',
            '12345678-K', '12345678-k',
            '12.345.678-K', '12.345.678-k',
        ]));
    });

    it('sin RUT no hay variantes', () => {
        expect(buildCollectionsRutVariants('')).toEqual([]);
    });
});

describe('buildCollectionsDebtSnapshotFromRows', () => {
    const rows = [
        { id: '1', client_rut: '12.345.678-5', document_number: 'F-2', due_date: '2026-11-30', amount: 200000, outstanding_amount: 150000, aging_days: 9 },
        { id: '2', client_rut: '12.345.678-5', document_number: 'F-1', due_date: '2026-10-15', amount: 100000, outstanding_amount: 100000, aging_days: 55 },
        { id: '3', client_rut: '12.345.678-5', document_number: 'F-3', due_date: '2026-12-30', amount: 50000, outstanding_amount: 50000, aging_days: 0 },
    ];

    it('suma la deuda total y la vencida', () => {
        const snapshot = buildCollectionsDebtSnapshotFromRows(rows);
        expect(snapshot.documents).toBe(3);
        expect(snapshot.outstanding_total).toBe(300000);
        expect(snapshot.overdue_documents).toBe(2);
        expect(snapshot.overdue_total).toBe(250000);
        expect(snapshot.max_aging_days).toBe(55);
    });

    it('ordena por vencimiento e identifica el documento vencido mas antiguo', () => {
        const snapshot = buildCollectionsDebtSnapshotFromRows(rows);
        expect(snapshot.invoices.map((invoice) => invoice.document_number)).toEqual(['F-1', 'F-2', 'F-3']);
        expect(snapshot.oldest_overdue_document_number).toBe('F-1');
        expect(snapshot.latest_due_date).toBe('2026-12-30');
        expect(snapshot.normalized_rut).toBe('123456785');
    });

    it('un saldo en cero no se reemplaza por el monto original', () => {
        const snapshot = buildCollectionsDebtSnapshotFromRows([
            { id: '1', client_rut: '1-9', document_number: 'F-9', due_date: '2026-11-01', amount: 80000, outstanding_amount: 0, aging_days: 30 },
        ]);
        expect(snapshot.outstanding_total).toBe(0);
    });

    it('si no viene saldo usa el monto del documento', () => {
        const snapshot = buildCollectionsDebtSnapshotFromRows([
            { id: '1', client_rut: '1-9', document_number: 'F-9', due_date: '2026-11-01', amount: 80000, outstanding_amount: null, aging_days: 0 },
        ]);
        expect(snapshot.outstanding_total).toBe(80000);
    });

    it('sin filas entrega un resumen vacio', () => {
        expect(buildCollectionsDebtSnapshotFromRows([])).toMatchObject({ documents: 0, outstanding_total: 0, oldest_overdue_due_date: null });
    });
});

describe('normalizeHeader', () => {
    it('quita tildes, mayusculas y simbolos', () => {
        expect(normalizeHeader('Fecha Vencimiento')).toBe('fecha_vencimiento');
        expect(normalizeHeader(' Razón Social ')).toBe('razon_social');
        expect(normalizeHeader('0-30 días')).toBe('0_30_dias');
    });
});

describe('parseCollectionsImportFile: formato ERP', () => {
    const header = ['Código Cliente', 'Nombre', 'Docto', 'Número', 'Vencimiento', 'Mayor 90', '61-90', '31-60', '0-30'];

    it('detecta la cabecera aunque haya filas de titulo antes y suma los tramos', async () => {
        const result = await parseCollectionsImportFile(workbookFrom([
            ['Informe de cuentas por cobrar'],
            [],
            header,
            ['12345678-5', 'Clinica Uno', 'FAV', '1001', '15/10/2026', 0, 0, 100000, 20000],
            ['Saldo Cliente', '', '', '', '', 0, 0, 100000, 20000],
            ['7654321-0', 'Clinica Dos', 'FAV', '1002', '01-12-2026', 0, 0, 0, '45.500'],
        ]));

        expect(result.detectedFormat).toBe('erp');
        expect(result.rejected).toEqual([]);
        expect(result.valid).toHaveLength(2);
        expect(result.valid[0]).toMatchObject({ client_rut: '12345678-5', document_number: '1001', due_date: '2026-10-15', amount: 120000, outstanding_amount: 120000 });
        expect(result.valid[1]).toMatchObject({ due_date: '2026-12-01', amount: 45500 });
    });

    it('rechaza la carga si falta un tramo de antiguedad', async () => {
        const sinTramo = header.filter((column) => column !== '0-30');
        await expect(parseCollectionsImportFile(workbookFrom([sinTramo, ['1-9', 'X', 'FAV', '1', '01/01/2026', 0, 0, 1000]]))).rejects.toThrow(/0 a 30 días/);
    });

    it('rechaza filas sin monto o con fecha imposible, indicando la fila de Excel', async () => {
        const result = await parseCollectionsImportFile(workbookFrom([
            header,
            ['1-9', 'Clinica', 'FAV', '2001', '31/02/2026', 0, 0, 0, 5000],
            ['1-9', 'Clinica', 'FAV', '2002', '10/03/2026', 0, 0, 0, 0],
        ]));
        expect(result.valid).toEqual([]);
        expect(result.rejected.map((row) => [row.row_number, row.reason])).toEqual([
            [2, 'fecha_vencimiento inválida'],
            [3, 'monto inválido'],
        ]);
    });

    it('informa los documentos repetidos con la fila real de Excel', async () => {
        const result = await parseCollectionsImportFile(workbookFrom([
            ['Informe'],
            header,
            ['1-9', 'Clinica', 'FAV', '3001', '10/03/2026', 0, 0, 0, 5000],
            ['1-9', 'Clinica', 'FAV', '3002', '10/03/2026', 0, 0, 0, 6000],
            ['1-9', 'Clinica', 'FAV', '3001', '10/03/2026', 0, 0, 0, 7000],
        ]));
        expect(result.valid.map((row) => row.document_number)).toEqual(['3001', '3002']);
        expect(result.rejected).toHaveLength(1);
        expect(result.rejected[0].row_number).toBe(5);
        expect(result.rejected[0].reason).toContain('fila 3');
    });
});

describe('parseCollectionsImportFile: formato completo', () => {
    const header = ['Cliente', 'RUT', 'Documento', 'Vencimiento', 'Monto', 'Saldo', 'Estado', 'Email vendedor'];

    it('interpreta montos con distintas convenciones y normaliza el email', async () => {
        const result = await parseCollectionsImportFile(workbookFrom([
            header,
            ['Clinica A', '1-9', 'F1', '2026-11-30', '$1.234.567', '', 'pending', ' Vendedor@Clinica.CL '],
            ['Clinica B', '1-9', 'F2', '2026-11-30', '1234.56', '', '', ''],
            ['Clinica C', '1-9', 'F3', '2026-11-30', '1.234,5', '', '', ''],
            ['Clinica D', '1-9', 'F4', '2026-11-30', 98000, '', '', ''],
        ]));

        expect(result.detectedFormat).toBe('legacy');
        expect(result.valid.map((row) => row.amount)).toEqual([1234567, 1234.56, 1234.5, 98000]);
        expect(result.valid[0].seller_email).toBe('vendedor@clinica.cl');
    });

    it('un saldo en cero se respeta y uno vacio toma el monto', async () => {
        const result = await parseCollectionsImportFile(workbookFrom([
            header,
            ['Clinica A', '1-9', 'F1', '2026-11-30', 50000, 0, 'paid', ''],
            ['Clinica B', '1-9', 'F2', '2026-11-30', 50000, '', '', ''],
        ]));
        expect(result.valid.map((row) => [row.outstanding_amount, row.status])).toEqual([[0, 'paid'], [50000, 'pending']]);
    });

    it('rechaza estados desconocidos y saldos negativos', async () => {
        const result = await parseCollectionsImportFile(workbookFrom([
            header,
            ['Clinica A', '1-9', 'F1', '2026-11-30', 50000, '', 'cobrado', ''],
            ['Clinica B', '1-9', 'F2', '2026-11-30', 50000, -10, '', ''],
        ]));
        expect(result.valid).toEqual([]);
        expect(result.rejected.map((row) => [row.row_number, row.reason])).toEqual([
            [2, 'status inválido'],
            [3, 'outstanding_amount negativo'],
        ]);
    });

    it('un archivo sin filas se rechaza', async () => {
        await expect(parseCollectionsImportFile(workbookFrom([header]))).rejects.toThrow('El archivo no contiene datos.');
    });
});

describe('buildCollectionsRpcRows', () => {
    it('quita caracteres de control que rompen la carga en la base', () => {
        const [row] = buildCollectionsRpcRows([{
            seller_email: null,
            seller_name: null,
            client_name: 'Clinica\u0000 Uno\u0007',
            client_rut: '1-9',
            document_number: 'F1',
            document_type: 'FAV',
            issue_date: null,
            due_date: '2026-11-30',
            amount: 1000,
            outstanding_amount: 1000,
            status: 'pending',
            notes: 'linea 1\nlinea 2',
        }], 'erp');
        expect(row).toEqual(['Clinica Uno', '1-9', 'F1', 'FAV', '2026-11-30', 1000]);
    });
});

describe('documentos repetidos en formato completo', () => {
    it('indica las filas de Excel aunque haya filas rechazadas entre medio', async () => {
        const result = await parseCollectionsImportFile(workbookFrom([
            ['Cliente', 'RUT', 'Documento', 'Vencimiento', 'Monto'],
            ['Clinica A', '1-9', 'F1', '2026-11-30', 1000],
            ['', '1-9', 'F2', '2026-11-30', 1000],
            ['Clinica A', '1-9', 'F1', '2026-11-30', 2000],
        ]));
        expect(result.valid).toHaveLength(1);
        const repeated = result.rejected.find((row) => row.reason.includes('repetido'));
        expect(repeated?.row_number).toBe(4);
        expect(repeated?.reason).toContain('fila 2');
    });
});
