import { describe, expect, it } from 'vitest';
import {
    buildRotationPlanRow,
    formatCurrency,
    getMovementOriginLabel,
    getMovementUserLabel,
    getRotationAlertClass,
    getValueByAliases,
    getValueByExactAliases,
    isMissingBackendFeatureError,
    normalizeHeader,
    normalizeSku,
    parseImportedPrice,
    parseSupplierPlanDays,
    buildStockImportFilePath,
    dateTimeLocalToIso,
    getStockAfterImport,
    isStockImportMovement,
    toDateTimeLocalValue,
} from './inventoryHelpers';

describe('parseImportedPrice', () => {
    it('acepta numeros de Excel tal cual', () => {
        expect(parseImportedPrice(45990)).toBe(45990);
        expect(parseImportedPrice(12.5)).toBe(12.5);
    });

    it('interpreta precios chilenos con puntos de miles y signo peso', () => {
        expect(parseImportedPrice('$45.990')).toBe(45990);
        expect(parseImportedPrice('1.234.567')).toBe(1234567);
        expect(parseImportedPrice(' 45 990 ')).toBe(45990);
    });

    it('distingue decimales con coma o con punto', () => {
        expect(parseImportedPrice('12.345,67')).toBe(12345.67);
        expect(parseImportedPrice('1234,5')).toBe(1234.5);
        expect(parseImportedPrice('1234.56')).toBe(1234.56);
        expect(parseImportedPrice('1,234,567.5')).toBe(1234567.5);
    });

    it('nunca devuelve precios negativos', () => {
        expect(parseImportedPrice(-100)).toBe(0);
        expect(parseImportedPrice('-500')).toBe(0);
    });

    it('un valor vacio o sin numeros no es un precio', () => {
        expect(parseImportedPrice('')).toBeNaN();
        expect(parseImportedPrice(null)).toBeNaN();
        expect(parseImportedPrice('sin precio')).toBeNaN();
        expect(parseImportedPrice(Number.POSITIVE_INFINITY)).toBeNaN();
    });
});

describe('lectura del Excel de inventario', () => {
    it('normaliza SKU quitando el apostrofo de Excel y espacios', () => {
        expect(normalizeSku("'imp-4010 ")).toBe('IMP-4010');
        expect(normalizeSku(4010)).toBe('4010');
        expect(normalizeSku(null)).toBe('');
    });

    it('normaliza encabezados a letras y numeros', () => {
        expect(normalizeHeader('Código SKU')).toBe('codigosku');
        expect(normalizeHeader('Precio Unit. ($)')).toBe('preciounit');
    });

    it('la busqueda por alias acepta encabezados que contienen el alias', () => {
        const row = { 'Código SKU': 'IMP-1', 'Precio Lista': 1000 };
        expect(getValueByAliases(row, ['sku'])).toBe('IMP-1');
        expect(getValueByAliases(row, ['precio'])).toBe(1000);
        expect(getValueByAliases(row, ['stock'])).toBeNull();
    });

    it('la busqueda exacta exige el encabezado completo', () => {
        const row = { 'Stock Actual': 5, Stock: 7 };
        expect(getValueByExactAliases(row, ['stock'])).toBe(7);
        expect(getValueByExactAliases(row, ['cantidad'])).toBeNull();
    });
});

describe('movimientos de inventario', () => {
    const movement = (fields: Record<string, unknown>) => fields as any;

    it('identifica el origen del movimiento', () => {
        expect(getMovementOriginLabel(movement({ shipment_id: 's1' }))).toBe('Embarque');
        expect(getMovementOriginLabel(movement({ order_id: 'o1' }))).toBe('Venta');
        expect(getMovementOriginLabel(movement({ source_table: 'inventory_stock_import' }))).toBe('Importación masiva');
        expect(getMovementOriginLabel(movement({ source_table: 'inventory_manual_receipt' }))).toBe('Ingreso manual');
        expect(getMovementOriginLabel(movement({}))).toBe('Ajuste');
    });

    it('muestra quien lo hizo', () => {
        expect(getMovementUserLabel(movement({ profile: { full_name: ' Ana Bodega ' } }))).toBe('Ana Bodega');
        expect(getMovementUserLabel(movement({ profile: { email: 'jperez@megagen.cl' } }))).toBe('jperez');
        expect(getMovementUserLabel(movement({}))).toBe('Sistema');
    });
});

describe('isMissingBackendFeatureError', () => {
    it('reconoce errores de columnas o funciones que aun no existen en la base', () => {
        expect(isMissingBackendFeatureError({ message: 'column inventory.target_coverage_days does not exist' })).toBe(true);
        expect(isMissingBackendFeatureError({ message: 'Could not find the function public.get_inventory_rotation_metrics' })).toBe(true);
    });

    it('no confunde errores de permisos o red', () => {
        expect(isMissingBackendFeatureError({ message: 'permission denied for table orders' })).toBe(false);
        expect(isMissingBackendFeatureError('Failed to fetch')).toBe(false);
    });
});

describe('formatos', () => {
    it('formatea pesos chilenos sin decimales', () => {
        expect(formatCurrency(1234567).replace(/\s/g, ' ')).toMatch(/1\.234\.567/);
        expect(formatCurrency(null)).toMatch(/0/);
    });

    it('cada nivel de alerta tiene su color', () => {
        expect(getRotationAlertClass('critical')).toContain('rose');
        expect(getRotationAlertClass('low')).toContain('amber');
        expect(getRotationAlertClass('warning')).toContain('indigo');
        expect(getRotationAlertClass('healthy')).toContain('emerald');
    });
});

describe('plan de compra', () => {
    const metric = (fields: Record<string, unknown> = {}): any => ({
        inventory_id: 'i1',
        avg_daily_sales: 2,
        target_coverage_days: 30,
        min_stock_alert: 10,
        stock_qty: 25,
        suggested_reorder_qty: 35,
        ...fields,
    });
    const item: any = { id: 'i1', price: 1000 };
    const supplier: any = { id: 's1', name: 'MegaGen Corea' };

    it('convierte lo escrito en dias validos', () => {
        expect(parseSupplierPlanDays('45', '15', '7')).toEqual({ coverageDays: 45, leadTimeDays: 15, safetyDays: 7 });
        expect(parseSupplierPlanDays('', '', '')).toEqual({ coverageDays: 30, leadTimeDays: 0, safetyDays: 0 });
        expect(parseSupplierPlanDays('0', '-3', 'abc')).toEqual({ coverageDays: 30, leadTimeDays: 0, safetyDays: 0 });
        expect(parseSupplierPlanDays('10.8', '2.9', '1')).toEqual({ coverageDays: 10, leadTimeDays: 2, safetyDays: 1 });
    });

    it('sin plan de proveedor muestra la sugerencia calculada por la base', () => {
        const row = buildRotationPlanRow(metric(), item, supplier, { enabled: false, coverageDays: 90, leadTimeDays: 30, safetyDays: 10 });
        expect(row.displayedSuggestedQty).toBe(35);
        expect(row.displayedObjectiveDays).toBe(30);
        expect(row.planningLeadTimeDays).toBe(0);
        expect(row.estimatedLineCost).toBe(35000);
        expect(row.supplierName).toBe('MegaGen Corea');
    });

    it('con plan suma cobertura, lead time y seguridad para el stock objetivo', () => {
        // 2 por dia x (45 + 15 + 5) = 130 objetivo; con 25 en stock se sugieren 105.
        const row = buildRotationPlanRow(metric(), item, supplier, { enabled: true, coverageDays: 45, leadTimeDays: 15, safetyDays: 5 });
        expect(row.planningTargetDays).toBe(65);
        expect(row.planningTargetStock).toBe(130);
        expect(row.displayedSuggestedQty).toBe(105);
        expect(row.displayedObjectiveDays).toBe(45);
        expect(row.estimatedLineCost).toBe(105000);
    });

    it('el objetivo nunca baja del minimo configurado', () => {
        const row = buildRotationPlanRow(metric({ avg_daily_sales: 0, min_stock_alert: 40, stock_qty: 25 }), item, supplier,
            { enabled: true, coverageDays: 30, leadTimeDays: 0, safetyDays: 0 });
        expect(row.planningTargetStock).toBe(40);
        expect(row.displayedSuggestedQty).toBe(15);
    });

    it('con stock suficiente no sugiere comprar', () => {
        const row = buildRotationPlanRow(metric({ stock_qty: 500 }), item, supplier, { enabled: true, coverageDays: 30, leadTimeDays: 0, safetyDays: 0 });
        expect(row.displayedSuggestedQty).toBe(0);
        expect(row.estimatedLineCost).toBe(0);
    });

    it('redondea hacia arriba la venta diaria fraccionada', () => {
        const row = buildRotationPlanRow(metric({ avg_daily_sales: 0.35, min_stock_alert: 0, stock_qty: 0 }), item, null,
            { enabled: true, coverageDays: 30, leadTimeDays: 0, safetyDays: 0 });
        expect(row.planningTargetStock).toBe(11);
        expect(row.supplierName).toBe('Sin proveedor');
    });

    it('un producto sin precio no suma monto estimado', () => {
        const row = buildRotationPlanRow(metric(), null, null, { enabled: false, coverageDays: 30, leadTimeDays: 0, safetyDays: 0 });
        expect(row.estimatedLineCost).toBe(0);
    });
});

describe('importación de stock', () => {
    it('arma la ruta del archivo con usuario, fecha y un nombre seguro', () => {
        const path = buildStockImportFilePath('user-1', 'Stock Bodega 18-dic (versión 2).xlsx', new Date('2026-12-18T15:15:08.123Z'));
        expect(path).toBe('stock/user-1/20261218T151508Z_Stock_Bodega_18-dic_version_2_.xlsx');
    });

    it('usa un nombre por defecto si el archivo no tiene caracteres válidos', () => {
        expect(buildStockImportFilePath('u', '###', new Date('2026-01-01T00:00:00Z'))).toBe('stock/u/20260101T000000Z_archivo');
    });

    it('convierte entre datetime-local y ISO sin perder la hora local', () => {
        const local = toDateTimeLocalValue(new Date(2026, 11, 18, 10, 5));
        expect(local).toBe('2026-12-18T10:05');
        expect(new Date(dateTimeLocalToIso(local) as string).getTime()).toBe(new Date(2026, 11, 18, 10, 5).getTime());
        expect(dateTimeLocalToIso('')).toBeNull();
        expect(dateTimeLocalToIso('no-es-fecha')).toBeNull();
    });

    it('descuenta las ventas posteriores solo si se pide, sin bajar de 0', () => {
        expect(getStockAfterImport({ file_qty: 17, net_qty: 13 }, false)).toBe(17);
        expect(getStockAfterImport({ file_qty: 17, net_qty: 13 }, true)).toBe(4);
        expect(getStockAfterImport({ file_qty: 17, net_qty: 20 }, true)).toBe(0);
        expect(getStockAfterImport({ file_qty: 5, net_qty: -2 }, true)).toBe(7);
    });

    it('reconoce los movimientos enlazados a un lote de importación', () => {
        expect(isStockImportMovement({ source_table: 'inventory_stock_import', source_id: 'b1' })).toBe(true);
        expect(isStockImportMovement({ source_table: 'inventory_stock_import', source_id: null })).toBe(false);
        expect(isStockImportMovement({ source_table: 'order_items', source_id: 'x' })).toBe(false);
    });
});
