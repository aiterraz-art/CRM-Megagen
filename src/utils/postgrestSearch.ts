/**
 * Arma un filtro `or` de PostgREST que busca `term` (contiene, sin distinguir mayusculas)
 * en varias columnas, p. ej. `name.ilike."*abc*",rut.ilike."*abc*"`.
 *
 * Los valores van entre comillas porque comas, puntos y parentesis son reservados en el
 * filtro `or`; se quitan comillas, barras y comodines del texto para que no alteren la
 * consulta. Devuelve null si no queda nada que buscar.
 */
export const buildIlikeOrFilter = (columns: string[], term: string): string | null => {
    const safeTerm = term.replace(/["\\%*]/g, ' ').trim();
    if (!safeTerm || columns.length === 0) return null;
    return columns.map((column) => `${column}.ilike."*${safeTerm}*"`).join(',');
};
