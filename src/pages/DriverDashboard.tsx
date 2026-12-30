import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, ChevronRight, MapPin, Package, PackageOpen, Truck } from 'lucide-react';
import { supabase } from '../services/supabase';
import { fetchDriverRoutes } from '../services/driverRoute';
import { useDeliveryOutbox } from '../services/deliveryOutbox';
import OutboxBanner from '../components/logistics/OutboxBanner';
import { useUser } from '../contexts/UserContext';

const DriverDashboard: React.FC = () => {
    const { profile } = useUser();
    const [stats, setStats] = useState<{ pending: number; resolved: number; pickups: number; inProgress: boolean } | null>(null);
    const [error, setError] = useState<string | null>(null);

    const load = useCallback(async () => {
        if (!profile?.id) return;
        try {
            const [{ routes }, pickups] = await Promise.all([
                fetchDriverRoutes(profile.id),
                supabase.from('client_pickups').select('id', { count: 'exact', head: true }).eq('driver_id', profile.id).eq('status', 'scheduled'),
            ]);
            const items = routes.flatMap((route) => route.items);
            setStats({
                pending: items.filter((item) => item.status === 'pending').length,
                resolved: items.filter((item) => ['delivered', 'closed', 'failed'].includes(item.status)).length,
                pickups: pickups.count || 0,
                inProgress: routes.some((route) => route.status === 'in_progress'),
            });
            setError(null);
        } catch (loadError: any) {
            setError(loadError?.message || 'No se pudo cargar tu resumen.');
        }
    }, [profile?.id]);

    const outbox = useDeliveryOutbox(profile?.id, () => void load());
    useEffect(() => {
        void load();
    }, [load]);

    const tiles = [
        { label: 'Por entregar', value: stats?.pending, icon: Package, className: 'border-amber-100 bg-amber-50 text-amber-700' },
        { label: 'Resueltos', value: stats?.resolved, icon: CheckCircle2, className: 'border-emerald-100 bg-emerald-50 text-emerald-700' },
        { label: 'Retiros', value: stats?.pickups, icon: PackageOpen, className: 'border-violet-100 bg-violet-50 text-violet-700' },
    ];

    return (
        <div className="mx-auto max-w-lg space-y-5 pb-20">
            <header>
                <h1 className="break-words text-2xl font-black text-gray-900">Hola, {profile?.full_name?.split(' ')[0] || profile?.email?.split('@')[0] || 'repartidor'}</h1>
                <p className="font-medium text-gray-500">Tus entregas y retiros</p>
            </header>

            <OutboxBanner entries={outbox} />
            {error && <p role="alert" className="rounded-2xl border border-red-100 bg-red-50 px-4 py-3 text-sm font-bold text-red-700">{error}</p>}

            <div className="grid grid-cols-3 gap-3">
                {tiles.map(({ label, value, icon: Icon, className }) => (
                    <div key={label} className={`rounded-3xl border p-4 text-center ${className}`}>
                        <Icon size={20} className="mx-auto" />
                        <p className="mt-1 text-3xl font-black">{value ?? '—'}</p>
                        <p className="text-xs font-bold">{label}</p>
                    </div>
                ))}
            </div>

            <Link to="/delivery" className="flex items-center gap-4 rounded-3xl bg-slate-900 p-5 text-white shadow-xl">
                <Truck size={28} className="shrink-0" />
                <div className="min-w-0 flex-1">
                    <h2 className="text-lg font-black">{stats?.inProgress ? 'Continuar ruta' : 'Ver mi ruta'}</h2>
                    <p className="flex items-center gap-1 text-sm text-slate-300"><MapPin size={14} /> Mapa y entregas</p>
                </div>
                <ChevronRight size={20} />
            </Link>
            <Link to="/pickups?nuevo=1" className="flex items-center gap-4 rounded-3xl border border-violet-200 bg-white p-5 text-gray-900">
                <PackageOpen size={28} className="shrink-0 text-violet-600" />
                <div className="min-w-0 flex-1">
                    <h2 className="text-lg font-black">Registrar retiro</h2>
                    <p className="text-sm text-gray-500">Productos que devuelve un cliente</p>
                </div>
                <ChevronRight size={20} />
            </Link>
        </div>
    );
};

export default DriverDashboard;
