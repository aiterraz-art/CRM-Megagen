type ShowMoreButtonProps = {
    shown: number;
    total: number;
    onShowMore: () => void;
};

/**
 * Pie de lista larga: cuantos se muestran y boton para ver mas.
 *
 * Inventario y Cobranzas tienen listas de miles de filas. Dibujarlas todas de una vez
 * (como tarjeta y como fila, dos veces) hacia lenta la pantalla y cada tecla del buscador.
 * La busqueda y los filtros siguen trabajando sobre todas; solo se dibujan por tramos.
 */
const ShowMoreButton = ({ shown, total, onShowMore }: ShowMoreButtonProps) => {
    if (total <= shown) return null;
    return (
        <div className="flex flex-col items-center gap-2 py-4">
            <p className="text-xs font-bold uppercase tracking-widest text-gray-400">
                Mostrando {shown.toLocaleString('es-CL')} de {total.toLocaleString('es-CL')}
            </p>
            <button
                type="button"
                onClick={onShowMore}
                className="rounded-2xl border border-indigo-200 bg-white px-5 py-2.5 text-sm font-bold text-indigo-700 hover:bg-indigo-50"
            >
                Mostrar más
            </button>
        </div>
    );
};

export default ShowMoreButton;
