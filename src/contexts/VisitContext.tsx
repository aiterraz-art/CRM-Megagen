import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { supabase } from '../services/supabase';
import { Database } from '../types/supabase';
import { useUser } from './UserContext';
import { queueVisitCheckinLocation, queueVisitCheckoutLocation } from '../services/locationQueue';
import { AUTO_REFRESH_ENABLED } from '../utils/runtimeFlags';
import { getVirtualChannelLabel, getVirtualOutcomeLabel, isVirtualVisit, VIRTUAL_VISIT_TYPE, VirtualChannel, VirtualCheckoutDetails } from '../utils/virtualVisits';

import { notify } from '../utils/feedback';
type Visit = Database['public']['Tables']['visits']['Row'];

interface VisitContextType {
    activeVisit: Visit | null;
    loading: boolean;
    startVisit: (clientId: string, options?: { type?: string; channel?: VirtualChannel }) => Promise<Visit | null>;
    endVisit: (options?: { notes?: string; virtual?: VirtualCheckoutDetails }) => Promise<boolean>;
}

const VisitContext = createContext<VisitContextType | undefined>(undefined);

export const VisitProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const { profile } = useUser();
    const [activeVisit, setActiveVisit] = useState<Visit | null>(null);
    const [loading, setLoading] = useState(true);
    // A slow phone invites a second tap: both calls share the first one's promise
    // instead of creating (or closing) the visit twice.
    const startInFlight = useRef<Promise<Visit | null> | null>(null);
    const endInFlight = useRef<Promise<boolean> | null>(null);

    useEffect(() => {
        const fetchActiveVisit = async () => {
            if (!profile?.id) {
                setLoading(false);
                return;
            }

            try {
                // Find most recent in_progress visit for this sales rep
                const { data, error } = await supabase
                    .from('visits')
                    .select('*')
                    .eq('sales_rep_id', profile.id)
                    .eq('status', 'in_progress')
                    .order('check_in_time', { ascending: false })
                    .limit(1)
                    // Sin visita abierta (lo normal) no hay fila: maybeSingle devuelve null en
                    // vez de un error 406 en cada apertura de la app.
                    .maybeSingle();

                if (data) {
                    setActiveVisit(data);
                } else if (error) {
                    console.error("Error fetching active visit:", error);
                    setActiveVisit(null);
                } else {
                    setActiveVisit(null);
                }
            } catch (err) {
                console.error("Unexpected error fetching active visit:", err);
                setActiveVisit(null);
            } finally {
                setLoading(false);
            }
        };

        fetchActiveVisit();

        // REALTIME SYNC: Listen for changes in the visits table for this rep
        if (!profile?.id || !AUTO_REFRESH_ENABLED) return;

        const channel = supabase
            .channel(`active-visit-${profile.id}`)
            .on(
                'postgres_changes',
                {
                    event: '*',
                    schema: 'public',
                    table: 'visits',
                    filter: `sales_rep_id=eq.${profile.id}`
                },
                (payload) => {
                    console.log("Visit Realtime Change:", payload);

                    // If a visit was updated/deleted and it matches our active visit, or status changed
                    if (payload.eventType === 'UPDATE') {
                        const updatedVisit = payload.new as Visit;
                        if (updatedVisit.status === 'completed' || updatedVisit.status === 'cancelled') {
                            // If the visit we're tracking was just closed, clear it
                            setActiveVisit(prev => (prev?.id === updatedVisit.id ? null : prev));
                        } else if (updatedVisit.status === 'in_progress') {
                            // If an in_progress visit was updated, or a new one appeared (unlikely on update but safe)
                            setActiveVisit(updatedVisit);
                        }
                    } else if (payload.eventType === 'INSERT') {
                        const newVisit = payload.new as Visit;
                        if (newVisit.status === 'in_progress') {
                            setActiveVisit(newVisit);
                        }
                    } else if (payload.eventType === 'DELETE') {
                        const deletedId = payload.old.id;
                        setActiveVisit(prev => (prev?.id === deletedId ? null : prev));
                    }
                }
            )
            .subscribe();

        return () => {
            supabase.removeChannel(channel);
        };
    }, [profile]);

    const fetchOpenVisit = async (): Promise<Visit | null> => {
        if (!profile?.id) return null;
        const { data } = await supabase
            .from('visits')
            .select('*')
            .eq('sales_rep_id', profile.id)
            .eq('status', 'in_progress')
            .order('check_in_time', { ascending: false })
            .limit(1);
        return data?.[0] ?? null;
    };

    const startVisit = (clientId: string, options?: { type?: string; channel?: VirtualChannel }) => {
        if (!startInFlight.current) {
            startInFlight.current = doStartVisit(clientId, options).finally(() => {
                startInFlight.current = null;
            });
        }
        return startInFlight.current;
    };

    const doStartVisit = async (clientId: string, options?: { type?: string; channel?: VirtualChannel }): Promise<Visit | null> => {
        if (!profile?.id) return null;

        if (activeVisit) {
            console.warn("Cannot start new visit, one is already active");
            return null;
        }

        // A visit left open in the database (lost local state, another device) is resumed
        // so the seller closes it instead of stacking a second one.
        const existing = await fetchOpenVisit();
        if (existing) {
            console.log("Found existing open visit, resuming:", existing);
            setActiveVisit(existing);
            return existing;
        }

        const isVirtual = options?.type === VIRTUAL_VISIT_TYPE;

        try {
            // The visit is saved first and its location is filled in afterwards: waiting for
            // the GPS here left the check-in hanging for up to ~25 seconds on phones.
            const { data, error } = await supabase.from('visits').insert({
                client_id: clientId,
                check_in_time: new Date().toISOString(),
                sales_rep_id: profile.id,
                status: 'in_progress',
                type: options?.type || null,
                channel: isVirtual ? options?.channel || null : null,
                scheduled_at: new Date().toISOString() // Required by DB constraint
            }).select().single();

            if (error) {
                // The database allows one open visit per seller: another tab or device won.
                if (error.code === '23505') {
                    const open = await fetchOpenVisit();
                    if (open) {
                        setActiveVisit(open);
                        return open;
                    }
                }
                throw error;
            }

            if (data) {
                setActiveVisit(data);
                // Cold visits record the location they already captured themselves.
                if (!isVirtual && options?.type !== 'cold_visit') {
                    void queueVisitCheckinLocation({ visit_id: data.id, seller_id: profile.id });
                }
                return data;
            }
        } catch (error: any) {
            console.error("Error starting visit:", error);
            notify.error(`Error trying to start visit:\n${error.message}\n${error.details || ''}\n${error.hint || ''}`);
        }
        return null;
    };

    const endVisit = (options?: { notes?: string; virtual?: VirtualCheckoutDetails }) => {
        if (!endInFlight.current) {
            endInFlight.current = doEndVisit(options).finally(() => {
                endInFlight.current = null;
            });
        }
        return endInFlight.current;
    };

    const doEndVisit = async (options?: { notes?: string; virtual?: VirtualCheckoutDetails }) => {
        if (!activeVisit) return false;

        const closingVisit = activeVisit;
        const isVirtual = isVirtualVisit(closingVisit);
        const virtual = isVirtual ? options?.virtual : undefined;

        try {
            // Close first, locate afterwards: waiting for the GPS before saving made the
            // checkout look stuck on phones, and sellers left the app with the visit still open.
            const { error } = await supabase.from('visits').update({
                check_out_time: new Date().toISOString(),
                status: 'completed',
                notes: options?.notes || null,
                ...(virtual ? {
                    outcome: virtual.outcome,
                    duration_minutes: virtual.durationMinutes,
                    next_action_at: virtual.nextActionAt
                } : {})
            } as any).eq('id', closingVisit.id);

            if (error) {
                console.error("Error closing visit in DB:", error);
                notify.error(`Error al guardar término de visita: ${error.message}\n\nAvisa a soporte si esto persiste.`);
                // Do NOT clear activeVisit so user can try again
                return false;
            }

            setActiveVisit(null);

            if (!isVirtual) {
                void queueVisitCheckoutLocation({
                    visit_id: closingVisit.id,
                    seller_id: profile?.id || closingVisit.sales_rep_id || ''
                });
            }
            if (virtual?.nextActionAt) {
                await createFollowUpTask(closingVisit, virtual, options?.notes || '');
            }
            return true;
        } catch (error: any) {
            console.error("Error in endVisit process:", error);
            notify.error(`Error inesperado al terminar visita: ${error.message || 'Error desconocido'}`);
            return false;
        }
    };

    // The follow-up task is created after the visit is closed: if it fails the visit stays
    // recorded and the seller is told to create the task by hand.
    const createFollowUpTask = async (visit: Visit, virtual: VirtualCheckoutDetails, notes: string) => {
        if (!profile?.id || !virtual.nextActionAt) return;

        const outcomeLabel = getVirtualOutcomeLabel(virtual.outcome);
        const { data, error } = await supabase.from('tasks').insert({
            user_id: profile.id,
            client_id: visit.client_id,
            title: `Seguimiento gestión ${getVirtualChannelLabel(visit.channel).toLowerCase()}${outcomeLabel ? ` · ${outcomeLabel}` : ''}`,
            description: notes || null,
            due_date: virtual.nextActionAt,
            priority: 'medium',
            status: 'pending'
        } as any).select('id').single();

        if (error || !data) {
            console.error("Error creating follow-up task:", error);
            notify.error('La gestión quedó registrada, pero no se pudo crear la tarea de seguimiento. Créala manualmente desde la agenda.');
            return;
        }

        const { error: linkError } = await supabase.from('visits')
            .update({ follow_up_task_id: (data as { id: string }).id })
            .eq('id', visit.id);
        if (linkError) console.warn("Could not link follow-up task to visit:", linkError);
    };

    return (
        <VisitContext.Provider value={{ activeVisit, loading, startVisit, endVisit }}>
            {children}
        </VisitContext.Provider>
    );
};

export const useVisit = () => {
    const context = useContext(VisitContext);
    if (context === undefined) {
        throw new Error('useVisit must be used within a VisitProvider');
    }
    return context;
};
