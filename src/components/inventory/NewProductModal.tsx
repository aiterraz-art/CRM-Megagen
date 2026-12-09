import type { FormEvent } from 'react';
import { Plus } from 'lucide-react';
import type { NewProductForm, SupplierRow } from './inventoryHelpers';

type NewProductModalProps = {
    product: NewProductForm;
    onChange: (product: NewProductForm) => void;
    suppliers: SupplierRow[];
    /** Puede marcar el producto para venderse sin stock. */
    canAllowWithoutStock: boolean;
    saving: boolean;
    onSubmit: (event: FormEvent) => void;
    onClose: () => void;
};

/** Formulario de alta de un producto en el inventario. */
const NewProductModal = ({ product, onChange, suppliers, canAllowWithoutStock, saving, onSubmit, onClose }: NewProductModalProps) => (
    <div className="fixed inset-0 z-[2000] flex items-end justify-center bg-black/60 backdrop-blur-sm sm:items-center sm:p-4">
        <div className="flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-[2rem] bg-white shadow-2xl sm:max-w-md sm:rounded-3xl">
            <div className="flex shrink-0 items-center justify-between gap-3 bg-indigo-600 p-5 text-white sm:p-6">
                <h3 className="text-lg font-bold">Nuevo Producto</h3>
                <button onClick={onClose} className="rounded-full p-2 transition-all hover:bg-white/20">
                    <Plus size={20} className="rotate-45" />
                </button>
            </div>
            <form onSubmit={onSubmit} className="space-y-4 overflow-y-auto overscroll-contain p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:p-6">
                <div>
                    <label className="mb-1 block text-xs font-bold uppercase text-gray-400">Código SKU</label>
                    <input
                        type="text"
                        required
                        className="w-full rounded-xl border border-gray-100 bg-gray-50 px-4 py-3 outline-none focus:ring-2 focus:ring-indigo-500"
                        value={product.sku}
                        onChange={(event) => onChange({ ...product, sku: event.target.value })}
                    />
                </div>
                <div>
                    <label className="mb-1 block text-xs font-bold uppercase text-gray-400">Nombre del Producto</label>
                    <input
                        type="text"
                        required
                        className="w-full rounded-xl border border-gray-100 bg-gray-50 px-4 py-3 outline-none focus:ring-2 focus:ring-indigo-500"
                        value={product.name}
                        onChange={(event) => onChange({ ...product, name: event.target.value })}
                    />
                </div>
                <div className="grid grid-cols-2 gap-4">
                    <div>
                        <label className="mb-1 block text-xs font-bold uppercase text-gray-400">Precio</label>
                        <input
                            type="number"
                            min="0"
                            step="1"
                            className="w-full rounded-xl border border-gray-100 bg-gray-50 px-4 py-3 outline-none focus:ring-2 focus:ring-indigo-500"
                            value={product.price}
                            onChange={(event) => onChange({ ...product, price: Number(event.target.value) })}
                        />
                    </div>
                    <div>
                        <label className="mb-1 block text-xs font-bold uppercase text-gray-400">Stock</label>
                        <input
                            type="number"
                            min="0"
                            step="1"
                            className="w-full rounded-xl border border-gray-100 bg-gray-50 px-4 py-3 outline-none focus:ring-2 focus:ring-indigo-500"
                            value={product.stock_qty}
                            onChange={(event) => onChange({ ...product, stock_qty: Number(event.target.value) })}
                        />
                    </div>
                </div>
                <div>
                    <label className="mb-1 block text-xs font-bold uppercase text-gray-400">Categoría</label>
                    <input
                        type="text"
                        className="w-full rounded-xl border border-gray-100 bg-gray-50 px-4 py-3 outline-none focus:ring-2 focus:ring-indigo-500"
                        value={product.category}
                        onChange={(event) => onChange({ ...product, category: event.target.value })}
                    />
                </div>
                <div>
                    <label className="mb-1 block text-xs font-bold uppercase text-gray-400">Proveedor</label>
                    <select
                        className="w-full rounded-xl border border-gray-100 bg-gray-50 px-4 py-3 outline-none focus:ring-2 focus:ring-indigo-500"
                        value={product.supplier_id}
                        onChange={(event) => onChange({ ...product, supplier_id: event.target.value })}
                    >
                        <option value="">Sin proveedor asignado</option>
                        {suppliers.map((supplier) => (
                            <option key={supplier.id} value={supplier.id}>
                                {supplier.name}
                            </option>
                        ))}
                    </select>
                </div>
                {canAllowWithoutStock && (
                    <label className="flex items-start gap-3 rounded-2xl border border-violet-100 bg-violet-50 px-4 py-4">
                        <input
                            type="checkbox"
                            checked={product.allow_sale_without_stock}
                            onChange={(event) => onChange({ ...product, allow_sale_without_stock: event.target.checked })}
                            className="mt-1 h-4 w-4 rounded border-violet-300 text-violet-600 focus:ring-violet-500"
                        />
                        <div>
                            <p className="text-sm font-black text-violet-900">Permitir convertir a pedido sin stock</p>
                            <p className="mt-1 text-xs font-medium text-violet-700">
                                Si lo marcas, este producto podrá generar pedidos aunque el stock disponible sea insuficiente. El stock podrá quedar negativo.
                            </p>
                        </div>
                    </label>
                )}
                <div className="flex flex-col-reverse gap-3 pt-2 sm:flex-row sm:justify-end">
                    <button type="button" onClick={onClose} className="rounded-2xl border border-gray-200 px-5 py-3 font-bold text-slate-700">
                        Cancelar
                    </button>
                    <button type="submit" disabled={saving} className="rounded-2xl bg-indigo-600 px-5 py-3 font-bold text-white shadow-lg shadow-indigo-100 disabled:opacity-60">
                        {saving ? 'Guardando...' : 'Crear Producto'}
                    </button>
                </div>
            </form>
        </div>
    </div>
);

export default NewProductModal;
