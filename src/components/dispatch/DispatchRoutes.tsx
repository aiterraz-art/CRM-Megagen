import { ChevronRight } from 'lucide-react';
import { formatDateOnly, isLateRoute } from '../../utils/dispatch';
import { badgeClass, secondaryButton } from '../logistics/ui';
import { Driver, RouteSummary } from './shared';

export const routeBadge = (route: Pick<RouteSummary, 'status' | 'dispatch_date'>) => {
    if (route.status === 'completed') return { label: 'Terminada', className: 'border-emerald-100 bg-emerald-50 text-emerald-800' };
    if (isLateRoute(route)) return { label: route.status === 'draft' ? 'Atrasada, sin iniciar' : 'Atrasada, en curso', className: 'border-rose-100 bg-rose-50 text-rose-800' };
    if (route.status === 'draft') return { label: 'Por iniciar', className: 'border-amber-100 bg-amber-50 text-amber-800' };
    return { label: 'En curso', className: 'border-indigo-100 bg-indigo-50 text-indigo-800' };
};

type DispatchRoutesProps = {
    open: RouteSummary[];
    completed: RouteSummary[];
    hasMore: boolean;
    drivers: Driver[];
    onOpen: (route: RouteSummary) => void;
    onShowMore: () => void;
};

const DispatchRoutes = ({ open, completed, hasMore, drivers, onOpen, onShowMore }: DispatchRoutesProps) => {
    const sortedOpen = [...open].sort((a, b) => Number(isLateRoute(b)) - Number(isLateRoute(a)) || a.dispatch_date.localeCompare(b.dispatch_date));
    const card = (route: RouteSummary) => {
        const badge = routeBadge(route);
        const done = route.delivered + route.failed;
        return (
            <button key={route.id} type="button" onClick={() => onOpen(route)} className="min-w-0 space-y-3 rounded-[2rem] border border-gray-100 bg-white p-5 text-left shadow-sm hover:border-indigo-200">
                <span className="flex items-start justify-between gap-3">
                    <span className="min-w-0">
                        <span className="block break-words text-lg font-black text-gray-900">{route.name}</span>
                        <span className="block break-words text-sm font-bold text-gray-600">{drivers.find((driver) => driver.id === route.driver_id)?.name || 'Sin repartidor'} · {formatDateOnly(route.dispatch_date)}</span>
                    </span>
                    <ChevronRight size={18} className="mt-1 shrink-0 text-gray-400" />
                </span>
                <span className="block h-2 overflow-hidden rounded-full bg-gray-100"><span className="block h-full rounded-full bg-emerald-500" style={{ width: `${route.total ? (done / route.total) * 100 : 0}%` }} /></span>
                <span className="flex flex-wrap items-center justify-between gap-2 text-sm font-medium text-gray-700">
                    <span>{route.delivered} entregados · {route.pending} pendientes{route.failed > 0 && ` · ${route.failed} no entregados`}</span>
                    <span className={`${badgeClass} ${badge.className}`}>{badge.label}</span>
                </span>
            </button>
        );
    };

    return (
        <div className="space-y-8">
            <section className="space-y-3">
                <h2 className="text-lg font-black text-gray-900">Abiertas</h2>
                {open.length === 0 ? <p className="rounded-[2rem] border border-gray-100 bg-white p-8 text-center font-bold text-gray-600">No hay rutas abiertas. Créalas desde la cola.</p> : <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{sortedOpen.map(card)}</div>}
            </section>
            {completed.length > 0 && (
                <section className="space-y-3">
                    <h2 className="text-lg font-black text-gray-900">Terminadas</h2>
                    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{completed.map(card)}</div>
                    {hasMore && <button type="button" onClick={onShowMore} className={`${secondaryButton} w-full`}>Mostrar más</button>}
                </section>
            )}
        </div>
    );
};

export default DispatchRoutes;
