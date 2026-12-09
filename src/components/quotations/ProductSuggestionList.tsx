import { formatMoney, getSuggestionMatchLabel } from './quotationHelpers';

type ProductSuggestionListProps = {
    /** Campo que se esta escribiendo: el SKU o la descripcion. */
    field: 'code' | 'detail';
    query: string;
    suggestions: any[];
    loading: boolean;
    onPick: (product: any) => void;
};

/** Lista desplegable de productos que coinciden con lo escrito en un item de la cotizacion. */
const ProductSuggestionList = ({ field, query, suggestions, loading, onPick }: ProductSuggestionListProps) => (
    <div
        className={`absolute z-50 w-full ${field === 'code' ? 'sm:w-64 ' : ''}max-h-72 overflow-y-auto overscroll-contain bg-white border border-gray-100 rounded-xl shadow-2xl mt-1`}
        // Evita que el input pierda el foco (y cierre la lista) antes de registrar el clic.
        onMouseDown={(e) => e.preventDefault()}
    >
        {loading && suggestions.length === 0 && (
            <div className="px-4 py-3 text-[11px] font-bold text-gray-500">
                Buscando stock en tiempo real...
            </div>
        )}
        {suggestions.map((p, i) => field === 'code' ? (
            <button
                key={i}
                className="w-full text-left px-4 py-3 hover:bg-gray-50 flex flex-col border-b border-gray-50 last:border-0"
                onClick={() => onPick(p)}
            >
                <span className="text-xs font-bold text-gray-900">{p.sku}</span>
                <div className="mt-1 flex items-center justify-between gap-2">
                    <span className="text-[10px] text-gray-500 truncate">{p.name}</span>
                    <span className="shrink-0 rounded-full bg-amber-50 px-2 py-0.5 text-[9px] font-black uppercase tracking-wide text-amber-700">
                        {getSuggestionMatchLabel(p, query, 'code')}
                    </span>
                </div>
                <span className="mt-1 text-[9px] font-black text-indigo-500">Stock: {p.stock_qty}</span>
            </button>
        ) : (
            <button
                key={i}
                className="w-full text-left px-4 py-3 hover:bg-gray-50 border-b border-gray-50 last:border-0"
                onClick={() => onPick(p)}
            >
                <div className="flex justify-between items-center gap-2">
                    <span className="min-w-0 text-xs font-bold text-gray-900 break-words">{p.name}</span>
                    <div className="flex shrink-0 items-center gap-2">
                        <span className="text-[10px] bg-gray-100 px-2 py-0.5 rounded font-mono">{p.sku}</span>
                        <span className="shrink-0 rounded-full bg-amber-50 px-2 py-0.5 text-[9px] font-black uppercase tracking-wide text-amber-700">
                            {getSuggestionMatchLabel(p, query, 'detail')}
                        </span>
                    </div>
                </div>
                <div className="flex justify-between mt-1">
                    <span className="text-[10px] text-gray-400">Precio: {formatMoney(p.price || 0)}</span>
                    <span className="text-[10px] font-black text-indigo-500">Stock: {p.stock_qty}</span>
                </div>
            </button>
        ))}
    </div>
);

export default ProductSuggestionList;
