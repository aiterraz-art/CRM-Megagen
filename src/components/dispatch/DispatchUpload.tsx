import { useRef, useState } from 'react';
import { Download, Upload } from 'lucide-react';
import { supabase } from '../../services/supabase';
import { loadXlsx } from '../../utils/lazyLibs';
import { formatDateTime } from '../../utils/dispatch';
import { notify } from '../../utils/feedback';
import { primaryButton, secondaryButton } from '../logistics/ui';
import { cleanText, errorText } from './shared';

export type Batch = { id: string; file_name: string; row_count: number; created_at: string };
type ImportError = { row_number: number; invoice_number: string; crm_order_number: string; delivery_address: string; reason: string };

const text = (value: unknown) => String(value ?? '').trim();
const orderNumber = (value: unknown) => {
    const raw = text(value);
    return /^\d+(\.0+)?$/.test(raw) ? String(Math.trunc(Number(raw))) : raw.replace(/\s+/g, '');
};
const pick = (row: Record<string, unknown>, aliases: string[]) => {
    const key = Object.keys(row).find((name) => aliases.includes(cleanText(name)));
    return key ? row[key] : undefined;
};

/** La base rechaza el archivo completo y devuelve la lista de filas con problemas en el mensaje. */
const parseValidationErrors = (error: any): ImportError[] | null => {
    const message = String(error?.message || '');
    try {
        const parsed = JSON.parse(message.slice(message.indexOf('{'), message.lastIndexOf('}') + 1));
        return parsed?.type === 'validation' && Array.isArray(parsed.errors) ? parsed.errors : null;
    } catch {
        return null;
    }
};

const DispatchUpload = ({ latestBatch, onImported }: { latestBatch: Batch | null; onImported: () => void }) => {
    const inputRef = useRef<HTMLInputElement>(null);
    const [uploading, setUploading] = useState(false);
    const [errors, setErrors] = useState<ImportError[]>([]);

    const saveSheet = async (rows: unknown[][], sheetName: string, fileName: string) => {
        const { utils, writeFile } = await loadXlsx();
        const book = utils.book_new();
        utils.book_append_sheet(book, utils.aoa_to_sheet(rows), sheetName);
        writeFile(book, fileName);
    };

    const handleFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (!file) return;
        setUploading(true);
        setErrors([]);
        try {
            const { read, utils } = await loadXlsx();
            const book = read(await file.arrayBuffer());
            const rawRows: Record<string, unknown>[] = utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { defval: '' });
            const rows = rawRows.map((row, index) => ({
                row_number: index + 2,
                invoice_number: text(pick(row, ['numero_factura', 'factura', 'nro_factura', 'folio_factura'])),
                client_rut: text(pick(row, ['rut_cliente', 'rut'])),
                crm_order_number: orderNumber(pick(row, ['numero_pedido_crm', 'pedido', 'pedido_crm', 'folio_pedido'])),
                delivery_address: text(pick(row, ['direccion', 'direccion_entrega', 'direccion_google', 'direccion_normalizada'])),
            })).filter((row) => row.invoice_number || row.client_rut || row.crm_order_number || row.delivery_address);
            if (rows.length === 0) throw new Error('El archivo no tiene filas con numero_factura y numero_pedido_crm.');

            const { error } = await supabase.rpc('import_dispatch_invoice_batch', { p_rows: rows, p_file_name: file.name });
            const validation = error && parseValidationErrors(error);
            if (validation) {
                setErrors(validation);
                return;
            }
            if (error) throw error;
            notify.success(rows.length === 1 ? 'Se agregó 1 pedido a la cola.' : `Se agregaron ${rows.length} pedidos a la cola.`);
            onImported();
        } catch (error) {
            notify.error(errorText(error, 'No se pudo cargar el archivo.'));
        } finally {
            setUploading(false);
        }
    };

    return (
        <div className="space-y-5">
            <div className="flex flex-col justify-between gap-5 rounded-[2rem] border border-gray-100 bg-white p-5 shadow-sm sm:p-6 lg:flex-row lg:items-center">
                <div className="min-w-0">
                    <h2 className="text-xl font-black text-gray-900">Cargar facturas desde Excel</h2>
                    <p className="mt-2 text-sm font-medium text-gray-600">Columnas: <strong>numero_factura</strong>, <strong>numero_pedido_crm</strong> y <strong>direccion</strong> (opcional). Sin dirección se usa la de la ficha del cliente.</p>
                    <p className="mt-1 text-sm font-medium text-gray-600">Si una fila tiene un error, no se carga ninguna.</p>
                </div>
                <div className="flex shrink-0 flex-wrap gap-2">
                    <button type="button" onClick={() => saveSheet([['numero_factura', 'numero_pedido_crm', 'direccion'], ['100234', '100234', 'Av. Apoquindo 3000, Las Condes'], ['100235', '100235', '']], 'despacho', 'plantilla_rutas_despacho.xlsx')} className={secondaryButton}><Download size={16} /> Plantilla</button>
                    <button type="button" onClick={() => inputRef.current?.click()} disabled={uploading} className={primaryButton}><Upload size={16} /> {uploading ? 'Revisando...' : 'Subir Excel'}</button>
                    <input ref={inputRef} type="file" accept=".xlsx,.xls,.csv" onChange={handleFile} className="hidden" />
                </div>
            </div>

            {latestBatch && <p className="px-2 text-sm font-medium text-gray-600">Última carga: <strong className="break-all">{latestBatch.file_name}</strong>, {latestBatch.row_count} {latestBatch.row_count === 1 ? 'fila' : 'filas'}, {formatDateTime(latestBatch.created_at)}.</p>}

            {errors.length > 0 && (
                <div role="alert" className="space-y-4 rounded-[2rem] border border-red-100 bg-red-50 p-5 sm:p-6">
                    <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
                        <div>
                            <h3 className="font-black text-red-800">No se cargó el archivo</h3>
                            <p className="text-sm font-medium text-red-700">Corrige estas filas y vuelve a subirlo.</p>
                        </div>
                        <button type="button" onClick={() => saveSheet([['fila', 'numero_factura', 'numero_pedido_crm', 'direccion', 'error'], ...errors.map((row) => [row.row_number, row.invoice_number, row.crm_order_number, row.delivery_address, row.reason])], 'errores', 'errores_importacion_despacho.xlsx')} className={secondaryButton}><Download size={16} /> Descargar errores</button>
                    </div>
                    <div className="overflow-x-auto rounded-2xl border border-red-100 bg-white">
                        <table className="w-full min-w-[560px] text-left text-sm">
                            <thead className="bg-red-50 text-xs font-black text-red-800"><tr>{['Fila', 'Factura', 'Pedido', 'Motivo'].map((title) => <th key={title} className="px-4 py-3">{title}</th>)}</tr></thead>
                            <tbody>
                                {errors.map((row, index) => (
                                    <tr key={index} className="border-t border-red-50 text-gray-800">
                                        <td className="px-4 py-3 font-black">{row.row_number}</td>
                                        <td className="px-4 py-3">{row.invoice_number || '—'}</td>
                                        <td className="px-4 py-3">{row.crm_order_number || '—'}</td>
                                        <td className="px-4 py-3 font-bold text-red-700">{row.reason}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}
        </div>
    );
};

export default DispatchUpload;
