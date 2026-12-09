import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../services/supabase';
import { Calendar, Crown, Trophy, Medal } from 'lucide-react';

import { notify } from '../utils/feedback';
type RankingRow = {
    sellerId: string;
    sellerName: string;
    conversions: number;
    conversionPct: number;
    coldVisits: number;
};

const toInputDate = (d: Date) => {
    const y = d.getFullYear();
    const m = `${d.getMonth() + 1}`.padStart(2, '0');
    const day = `${d.getDate()}`.padStart(2, '0');
    return `${y}-${m}-${day}`;
};

const ConversionsRanking = () => {
    const [loading, setLoading] = useState(true);
    const [preset, setPreset] = useState<'month' | '30d' | 'custom'>('month');
    const [fromDate, setFromDate] = useState(() => {
        const now = new Date();
        return toInputDate(new Date(now.getFullYear(), now.getMonth(), 1));
    });
    const [toDate, setToDate] = useState(() => toInputDate(new Date()));
    const [ranking, setRanking] = useState<RankingRow[]>([]);

    useEffect(() => {
        if (preset === 'month') {
            const now = new Date();
            setFromDate(toInputDate(new Date(now.getFullYear(), now.getMonth(), 1)));
            setToDate(toInputDate(now));
        }
        if (preset === '30d') {
            const now = new Date();
            const start = new Date();
            start.setDate(now.getDate() - 29);
            setFromDate(toInputDate(start));
            setToDate(toInputDate(now));
        }
    }, [preset]);

    useEffect(() => {
        fetchRanking();
    }, [fromDate, toDate]);

    const fetchRanking = async () => {
        setLoading(true);
        try {
            const fromIso = new Date(`${fromDate}T00:00:00`).toISOString();
            const toIso = new Date(`${toDate}T23:59:59.999`).toISOString();

            const { data: sellers, error: sellersError } = await supabase
                .from('profiles')
                .select('id, full_name, email, role')
                .in('role', ['seller']);

            if (sellersError) throw sellersError;

            const sellerRows = (sellers || []) as Array<{ id: string; full_name: string | null; email: string | null }>;
            if (sellerRows.length === 0) {
                setRanking([]);
                return;
            }

            const sellerIds = sellerRows.map((s) => s.id);

            const { data: visits, error: visitsError } = await supabase
                .from('visits')
                .select('id, sales_rep_id, check_in_time, status, type')
                .in('sales_rep_id', sellerIds)
                .eq('type', 'cold_visit')
                .gte('check_in_time', fromIso)
                .lte('check_in_time', toIso);

            if (visitsError) throw visitsError;

            const coldVisits = (visits || []) as Array<{
                id: string;
                sales_rep_id: string | null;
                check_in_time: string | null;
                status: string | null;
            }>;

            const bySeller = new Map<string, { coldVisits: number; convertedVisitIds: Set<string> }>();
            sellerIds.forEach((id) => bySeller.set(id, { coldVisits: 0, convertedVisitIds: new Set() }));

            coldVisits.forEach((row) => {
                if (!row.sales_rep_id || !bySeller.has(row.sales_rep_id)) return;
                if ((row.status || '').toLowerCase() === 'cancelled') return;
                const sellerData = bySeller.get(row.sales_rep_id)!;
                sellerData.coldVisits += 1;
            });

            const visitIds = coldVisits.map((visit) => visit.id);
            if (visitIds.length > 0) {
                const { data: orders, error: ordersError } = await supabase
                    .from('orders')
                    .select('id, visit_id, client_id, created_at')
                    .in('visit_id', visitIds);

                if (ordersError) throw ordersError;

                const visitSellerMap = new Map<string, string>();
                coldVisits.forEach((visit) => {
                    if (visit.sales_rep_id) {
                        visitSellerMap.set(visit.id, visit.sales_rep_id);
                    }
                });

                const candidateOrders = (orders || []).filter((order: any) => order?.client_id && order?.visit_id);
                const candidateClientIds = Array.from(new Set(candidateOrders.map((order: any) => order.client_id)));

                const firstOrderIdByClient = new Map<string, string>();
                if (candidateClientIds.length > 0) {
                    const { data: allClientOrders, error: allClientOrdersError } = await supabase
                        .from('orders')
                        .select('id, client_id, created_at')
                        .in('client_id', candidateClientIds)
                        .order('created_at', { ascending: true })
                        .order('id', { ascending: true });

                    if (allClientOrdersError) throw allClientOrdersError;

                    (allClientOrders || []).forEach((order: any) => {
                        if (!order?.client_id || firstOrderIdByClient.has(order.client_id)) return;
                        firstOrderIdByClient.set(order.client_id, order.id);
                    });
                }

                candidateOrders.forEach((order: any) => {
                    const visitId = order?.visit_id;
                    const clientId = order?.client_id;
                    const sellerId = visitSellerMap.get(visitId);
                    if (!visitId || !clientId || !sellerId || !bySeller.has(sellerId)) return;
                    if (firstOrderIdByClient.get(clientId) !== order.id) return;
                    bySeller.get(sellerId)!.convertedVisitIds.add(visitId);
                });
            }

            const result: RankingRow[] = sellerRows.map((seller) => {
                const stats = bySeller.get(seller.id) || { coldVisits: 0, convertedVisitIds: new Set<string>() };
                const conversions = stats.convertedVisitIds.size;

                const conversionPct = stats.coldVisits > 0 ? Math.round((conversions / stats.coldVisits) * 100) : 0;

                return {
                    sellerId: seller.id,
                    sellerName: seller.full_name || seller.email || seller.id,
                    conversions,
                    conversionPct,
                    coldVisits: stats.coldVisits
                };
            });

            result.sort((a, b) => {
                if (b.conversions !== a.conversions) return b.conversions - a.conversions;
                if (b.conversionPct !== a.conversionPct) return b.conversionPct - a.conversionPct;
                return a.sellerName.localeCompare(b.sellerName);
            });

            setRanking(result);
        } catch (error: any) {
            console.error('Error loading conversions ranking:', error);
            notify.error(`Error cargando ranking de conversiones: ${error.message || 'desconocido'}`);
        } finally {
            setLoading(false);
        }
    };

    const leader = useMemo(() => ranking[0] || null, [ranking]);

    if (loading) {
        return (
            <div className="min-h-[50vh] flex items-center justify-center">
                <div className="w-12 h-12 border-4 border-indigo-600 border-t-transparent animate-spin rounded-full"></div>
            </div>
        );
    }

    return (
        <div className="space-y-6 sm:space-y-8 max-w-6xl mx-auto pb-12">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div>
                    <h1 className="text-2xl sm:text-4xl font-black text-gray-900 tracking-tight flex items-center gap-3">
                        <Trophy className="text-amber-500 shrink-0" /> Ranking de Conversiones
                    </h1>
                    <p className="text-gray-500 font-medium mt-1">Competencia comercial por conversiones de visitas en frío.</p>
                </div>
                <div className="grid grid-cols-3 sm:flex sm:flex-wrap items-center gap-2">
                    <button onClick={() => setPreset('month')} className={`px-2 sm:px-4 py-2.5 sm:py-2 rounded-xl text-[11px] sm:text-xs font-black uppercase ${preset === 'month' ? 'bg-indigo-600 text-white' : 'bg-white border border-gray-100 text-gray-500'}`}>Mes actual</button>
                    <button onClick={() => setPreset('30d')} className={`px-2 sm:px-4 py-2.5 sm:py-2 rounded-xl text-[11px] sm:text-xs font-black uppercase ${preset === '30d' ? 'bg-indigo-600 text-white' : 'bg-white border border-gray-100 text-gray-500'}`}>30 días</button>
                    <button onClick={() => setPreset('custom')} className={`px-2 sm:px-4 py-2.5 sm:py-2 rounded-xl text-[11px] sm:text-xs font-black uppercase ${preset === 'custom' ? 'bg-indigo-600 text-white' : 'bg-white border border-gray-100 text-gray-500'}`}>Personalizado</button>
                </div>
            </div>

            <div className="premium-card p-5 border border-gray-100">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div className="relative">
                        <Calendar size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                        <input type="date" value={fromDate} onChange={(e) => { setPreset('custom'); setFromDate(e.target.value); }} className="w-full pl-9 pr-3 py-2 rounded-xl border border-gray-100 bg-white font-bold text-base sm:text-sm" />
                    </div>
                    <div className="relative">
                        <Calendar size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                        <input type="date" value={toDate} onChange={(e) => { setPreset('custom'); setToDate(e.target.value); }} className="w-full pl-9 pr-3 py-2 rounded-xl border border-gray-100 bg-white font-bold text-base sm:text-sm" />
                    </div>
                </div>
            </div>

            {leader ? (
                <div className="premium-card p-4 sm:p-6 border border-amber-200 bg-amber-50/60">
                    <p className="text-[10px] font-black text-amber-700 uppercase tracking-widest mb-2">Líder actual</p>
                    <div className="flex items-center justify-between gap-4">
                        <div className="flex items-center gap-3 min-w-0">
                            <div className="w-12 h-12 shrink-0 rounded-2xl bg-amber-100 text-amber-600 flex items-center justify-center">
                                <Crown size={22} />
                            </div>
                            <div className="min-w-0">
                                <p className="text-lg font-black text-gray-900 break-words">{leader.sellerName}</p>
                                <p className="text-xs font-bold text-gray-500 uppercase">{leader.conversionPct}% efectividad</p>
                            </div>
                        </div>
                        <div className="text-right shrink-0">
                            <p className="text-[10px] font-black text-gray-500 uppercase tracking-widest">Conversiones</p>
                            <p className="text-3xl font-black text-amber-600">{leader.conversions}</p>
                        </div>
                    </div>
                </div>
            ) : (
                <div className="premium-card p-6 text-center text-gray-500 font-bold">No hay datos de conversión en el rango seleccionado.</div>
            )}

            <div className="premium-card overflow-hidden">
                <div className="grid grid-cols-12 gap-2 px-4 sm:px-6 py-4 border-b border-gray-100 bg-gray-50">
                    <p className="col-span-2 text-[10px] font-black text-gray-400 uppercase tracking-widest"><span className="sm:hidden">#</span><span className="hidden sm:inline">Posición</span></p>
                    <p className="col-span-5 sm:col-span-6 text-[10px] font-black text-gray-400 uppercase tracking-widest">Vendedor</p>
                    <p className="col-span-3 sm:col-span-2 text-[10px] font-black text-gray-400 uppercase tracking-widest text-right"><span className="sm:hidden">Conv.</span><span className="hidden sm:inline">Conversiones</span></p>
                    <p className="col-span-2 text-[10px] font-black text-gray-400 uppercase tracking-widest text-right"><span className="sm:hidden">%</span><span className="hidden sm:inline">Efectividad</span></p>
                </div>

                {ranking.length === 0 ? (
                    <div className="p-8 text-center text-gray-400 font-bold">Sin conversiones registradas.</div>
                ) : ranking.map((row, index) => {
                    const rank = index + 1;
                    const rankBadge = rank === 1
                        ? 'bg-yellow-100 text-yellow-700'
                        : rank === 2
                            ? 'bg-slate-200 text-slate-700'
                            : rank === 3
                                ? 'bg-orange-100 text-orange-700'
                                : 'bg-gray-100 text-gray-600';

                    return (
                        <div key={row.sellerId} className="grid grid-cols-12 gap-2 px-4 sm:px-6 py-4 border-b border-gray-50 items-center">
                            <div className="col-span-2">
                                <span className={`inline-flex sm:min-w-10 justify-center px-1.5 sm:px-3 py-1 rounded-lg text-xs font-black ${rankBadge}`}>#{rank}</span>
                            </div>
                            <p className="col-span-5 sm:col-span-6 font-black text-gray-900 truncate min-w-0">{row.sellerName}</p>
                            <p className="col-span-3 sm:col-span-2 text-right font-black text-indigo-600">{row.conversions}</p>
                            <p className="col-span-2 text-right text-sm font-bold text-gray-600">{row.conversionPct}%</p>
                        </div>
                    );
                })}
            </div>

            <div className="text-center text-[10px] text-gray-400 font-bold uppercase tracking-widest">
                Ranking calculado con el primer pedido real de cada cliente captado en visita en frío
            </div>
        </div>
    );
};

export default ConversionsRanking;
