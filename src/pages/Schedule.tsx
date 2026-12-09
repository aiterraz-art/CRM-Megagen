import { useEffect, useMemo, useState } from 'react';
import { Calendar as CalendarIcon, Clock, RefreshCw, Plus, ChevronLeft, ChevronRight, Bell, Users } from 'lucide-react';
import { supabase } from '../services/supabase';
import { useUser } from '../contexts/UserContext';
import ScheduleActivityModal from '../components/modals/ScheduleActivityModal';
import ScheduleEventDetailsModal from '../components/modals/ScheduleEventDetailsModal';
import ScheduleVisitModal from '../components/modals/ScheduleVisitModal';
import { googleService } from '../services/googleService';
import { CalendarEvent, GoogleCalendarAttendee } from '../types/calendar';

import { notify, confirmAction } from '../utils/feedback';
const DAY_START_HOUR = 8;
const DAY_END_HOUR = 20;
const SLOT_MINUTES = 30;

type ViewMode = 'month' | 'day';
type TimeRangeSeed = {
    date: string;
    startTime: string;
    endTime: string;
};

const mapGoogleAttendees = (attendees: any[] | undefined): GoogleCalendarAttendee[] =>
    Array.isArray(attendees)
        ? attendees.map((attendee) => ({
            email: attendee.email,
            displayName: attendee.displayName,
            responseStatus: attendee.responseStatus,
            self: attendee.self,
            organizer: attendee.organizer,
        }))
        : [];

const mapGoogleEvent = (item: any, calendarId: string): CalendarEvent => {
    const attendees = mapGoogleAttendees(item.attendees);
    return {
        id: `google:${calendarId}:${item.id}`,
        summary: item.summary || 'Evento Google',
        description: item.description || '',
        start: item.start || {},
        end: item.end || undefined,
        location: item.location || '',
        source: 'google',
        linkedEntityType: 'google',
        googleBacked: true,
        googleEventId: item.id,
        calendarId,
        htmlLink: item.htmlLink,
        meetLink: item.hangoutLink || item.conferenceData?.entryPoints?.find((entry: any) => entry.entryPointType === 'video')?.uri,
        attendees,
        organizerName: item.organizer?.displayName,
        organizerEmail: item.organizer?.email,
        creatorName: item.creator?.displayName,
        creatorEmail: item.creator?.email,
        selfResponseStatus: attendees.find((attendee) => attendee.self)?.responseStatus,
    };
};

const toDateKey = (date: Date) => {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
};

const addDays = (date: Date, days: number) => {
    const next = new Date(date);
    next.setDate(next.getDate() + days);
    return next;
};

const timeToMinutes = (time: string) => {
    const [hours, minutes] = time.split(':').map(Number);
    return (hours * 60) + minutes;
};

const minutesToTime = (minutes: number) => {
    const safeMinutes = Math.max(0, minutes);
    const hours = Math.floor(safeMinutes / 60);
    const remainder = safeMinutes % 60;
    return `${String(hours).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`;
};

const formatMinutesLabel = (minutes: number) =>
    new Date(2000, 0, 1, Math.floor(minutes / 60), minutes % 60).toLocaleTimeString('es-CL', {
        hour: '2-digit',
        minute: '2-digit'
    });

const Schedule = () => {
    const { profile, isSupervisor, hasPermission } = useUser();
    const [currentDate, setCurrentDate] = useState(new Date());
    const [focusedDate, setFocusedDate] = useState(new Date());
    const [viewMode, setViewMode] = useState<ViewMode>('month');
    const [events, setEvents] = useState<CalendarEvent[]>([]);
    const [tasks, setTasks] = useState<any[]>([]);
    const [loading, setLoading] = useState(false);
    const [googleCalendarNotice, setGoogleCalendarNotice] = useState<string | null>(null);
    const [sellers, setSellers] = useState<any[]>([]);
    const [selectedSellerId, setSelectedSellerId] = useState<string>('');
    const [showAddModal, setShowAddModal] = useState(false);
    const [showVisitModal, setShowVisitModal] = useState(false);
    const [visitModalSeed, setVisitModalSeed] = useState<TimeRangeSeed | null>(null);
    const [selectedEvent, setSelectedEvent] = useState<CalendarEvent | null>(null);
    const [editingEvent, setEditingEvent] = useState<CalendarEvent | null>(null);
    const [slotAnchorMinutes, setSlotAnchorMinutes] = useState<number | null>(null);
    const [selectedRange, setSelectedRange] = useState<{ start: number; end: number } | null>(null);
    const isViewingOwnCalendar = selectedSellerId === profile?.id;

    const canViewSharedGoogleCalendars = hasPermission('VIEW_TEAM_CALENDARS');
    const canSelectOtherCalendars = isSupervisor || hasPermission('VIEW_ALL_TEAM_STATS') || canViewSharedGoogleCalendars;

    useEffect(() => {
        if (profile?.id && !selectedSellerId) {
            setSelectedSellerId(profile.id);
        }
    }, [profile?.id, selectedSellerId]);

    useEffect(() => {
        const fetchSellers = async () => {
            if (!canSelectOtherCalendars) return;
            const { data } = await supabase.from('profiles')
                .select('id, full_name, email, role')
                .order('full_name');
            if (data) setSellers(data);
        };
        void fetchSellers();
    }, [canSelectOtherCalendars]);

    useEffect(() => {
        setSlotAnchorMinutes(null);
        setSelectedRange(null);
    }, [focusedDate, selectedSellerId, viewMode]);

    const getDaysInMonth = (year: number, month: number) => new Date(year, month + 1, 0).getDate();
    const getFirstDayOfMonth = (year: number, month: number) => {
        const day = new Date(year, month, 1).getDay();
        return day === 0 ? 6 : day - 1;
    };

    const fetchTasksCompat = async (options?: {
        withClientJoin?: boolean;
        pendingOnly?: boolean;
        requireDueDate?: boolean;
        startDate?: string;
        endDate?: string;
    }) => {
        if (!selectedSellerId) return [];

        const { withClientJoin, pendingOnly, requireDueDate, startDate, endDate } = options || {};
        const taskTables: Array<'tasks' | 'crm_tasks'> = ['tasks', 'crm_tasks'];
        const ownerStrategies: Array<'or' | 'user_id' | 'assigned_to'> = ['or', 'user_id', 'assigned_to'];
        let lastError: any = null;

        for (const table of taskTables) {
            for (const strategy of ownerStrategies) {
                try {
                    let query: any = supabase
                        .from(table)
                        .select(withClientJoin ? '*, clients(name)' : '*');

                    if (strategy === 'or') {
                        query = query.or(`user_id.eq.${selectedSellerId},assigned_to.eq.${selectedSellerId}`);
                    } else {
                        query = query.eq(strategy, selectedSellerId);
                    }

                    if (pendingOnly) query = query.eq('status', 'pending');
                    if (requireDueDate) query = query.not('due_date', 'is', null);
                    if (startDate) query = query.gte('due_date', startDate);
                    if (endDate) query = query.lte('due_date', endDate);

                    const { data, error } = await query;
                    if (!error) return data || [];
                    lastError = error;
                } catch (error) {
                    lastError = error;
                }
            }
        }

        if (lastError) {
            console.error('Tasks compatibility query failed:', lastError);
        }
        return [];
    };

    const fetchAllEvents = async () => {
        if (!selectedSellerId) return;

        setLoading(true);
        setGoogleCalendarNotice(null);

        const isSelf = selectedSellerId === profile?.id;
        const selectedSeller = sellers.find((seller) => seller.id === selectedSellerId);
        const selectedSellerEmail = (selectedSeller?.email || (isSelf ? profile?.email : '') || '').trim().toLowerCase();
        const calendarId = isSelf ? 'primary' : selectedSellerEmail;
        const startOfMonth = new Date(currentDate.getFullYear(), currentDate.getMonth(), 1).toISOString();
        const endOfMonth = new Date(currentDate.getFullYear(), currentDate.getMonth() + 1, 0, 23, 59, 59).toISOString();

        const googleEvents: CalendarEvent[] = [];
        const googleEventsById = new Map<string, CalendarEvent>();
        const knownLinkedGoogleIds = new Set<string>();

        if (isSelf || (selectedSellerEmail && canViewSharedGoogleCalendars)) {
            try {
                const data = await googleService.fetchGoogleJson<any>(
                    `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events?timeMin=${encodeURIComponent(startOfMonth)}&timeMax=${encodeURIComponent(endOfMonth)}&singleEvents=true&orderBy=startTime&fields=items(id,summary,description,start,end,location,htmlLink,hangoutLink,conferenceData,attendees(email,displayName,responseStatus,self,organizer),organizer(email,displayName),creator(email,displayName))`
                );

                (data.items || []).forEach((item: any) => {
                    const event = mapGoogleEvent(item, calendarId);
                    googleEvents.push(event);
                    if (event.googleEventId) {
                        googleEventsById.set(event.googleEventId, event);
                    }
                });
            } catch (error: any) {
                console.warn('Google Calendar fetch failed', error);
                if (!isSelf && selectedSellerEmail) {
                    setGoogleCalendarNotice(`No se pudo leer Google Calendar de ${selectedSeller?.full_name || selectedSellerEmail}. Verifica acceso compartido en Google Workspace.`);
                } else if (isSelf) {
                    setGoogleCalendarNotice(error.message || 'No se pudo sincronizar Google Calendar.');
                }
            }
        } else if (!isSelf && selectedSellerEmail) {
            setGoogleCalendarNotice('Tu rol no tiene permiso para leer Google Calendar de otros vendedores.');
        } else if (!isSelf) {
            setGoogleCalendarNotice('El vendedor seleccionado no tiene correo corporativo para consultar Google Calendar.');
        }

        const mergedEvents: CalendarEvent[] = [];

        try {
            const { data: visits } = await supabase
                .from('visits')
                .select(`
                    *,
                    cold_visit_clinic_name,
                    cold_visit_address,
                    cold_visit_doctor_name,
                    cold_visit_doctor_specialty,
                    clients(name, address)
                `)
                .eq('sales_rep_id', selectedSellerId)
                .eq('status', 'scheduled')
                .gte('check_in_time', startOfMonth)
                .lte('check_in_time', endOfMonth);

            (visits || []).forEach((visit: any) => {
                const linkedGoogleEvent = visit.google_event_id ? googleEventsById.get(visit.google_event_id) : undefined;
                if (visit.google_event_id) knownLinkedGoogleIds.add(visit.google_event_id);

                const clientName = visit.clients?.name || visit.cold_visit_clinic_name || 'Cliente';
                const doctorLine = visit.cold_visit_doctor_name ? `Doctor: ${visit.cold_visit_doctor_name}` : '';
                const specialtyLine = visit.cold_visit_doctor_specialty ? `Especialidad: ${visit.cold_visit_doctor_specialty}` : '';

                mergedEvents.push({
                    id: `visit:${visit.id}`,
                    summary: visit.title || visit.purpose || linkedGoogleEvent?.summary || `Visita: ${clientName}`,
                    description: [
                        visit.notes || linkedGoogleEvent?.description || '',
                        doctorLine,
                        specialtyLine
                    ].filter(Boolean).join('\n'),
                    start: linkedGoogleEvent?.start || { dateTime: visit.check_in_time },
                    end: linkedGoogleEvent?.end || (visit.check_out_time ? { dateTime: visit.check_out_time } : undefined),
                    location: visit.clients?.address || visit.cold_visit_address || linkedGoogleEvent?.location || '',
                    source: 'crm',
                    clientId: visit.client_id,
                    linkedEntityType: 'visit',
                    linkedEntityId: visit.id,
                    googleBacked: Boolean(linkedGoogleEvent || visit.google_event_id),
                    googleEventId: visit.google_event_id || linkedGoogleEvent?.googleEventId,
                    calendarId: linkedGoogleEvent?.calendarId,
                    htmlLink: linkedGoogleEvent?.htmlLink,
                    meetLink: linkedGoogleEvent?.meetLink,
                    attendees: linkedGoogleEvent?.attendees,
                    organizerName: linkedGoogleEvent?.organizerName,
                    organizerEmail: linkedGoogleEvent?.organizerEmail,
                    creatorName: linkedGoogleEvent?.creatorName,
                    creatorEmail: linkedGoogleEvent?.creatorEmail,
                    selfResponseStatus: linkedGoogleEvent?.selfResponseStatus,
                });
            });
        } catch (err) {
            console.error('CRM Visits error:', err);
        }

        try {
            const internalTasks = await fetchTasksCompat({
                requireDueDate: true,
                startDate: startOfMonth,
                endDate: endOfMonth
            });

            (internalTasks || []).forEach((task: any) => {
                const linkedGoogleEvent = task.google_event_id ? googleEventsById.get(task.google_event_id) : undefined;
                if (task.google_event_id) knownLinkedGoogleIds.add(task.google_event_id);

                mergedEvents.push({
                    id: `task:${task.id}`,
                    summary: task.title || linkedGoogleEvent?.summary || 'Reunión Interna',
                    description: task.description || linkedGoogleEvent?.description || '',
                    start: linkedGoogleEvent?.start || { dateTime: task.due_date },
                    end: linkedGoogleEvent?.end || (task.end_date ? { dateTime: task.end_date } : undefined),
                    location: linkedGoogleEvent?.location || 'Interno / Oficina',
                    source: 'internal',
                    linkedEntityType: 'task',
                    linkedEntityId: task.id,
                    googleBacked: Boolean(linkedGoogleEvent || task.google_event_id),
                    googleEventId: task.google_event_id || linkedGoogleEvent?.googleEventId,
                    calendarId: linkedGoogleEvent?.calendarId || task.google_calendar_id || undefined,
                    htmlLink: linkedGoogleEvent?.htmlLink || task.google_html_link || undefined,
                    meetLink: linkedGoogleEvent?.meetLink,
                    attendees: linkedGoogleEvent?.attendees,
                    organizerName: linkedGoogleEvent?.organizerName,
                    organizerEmail: linkedGoogleEvent?.organizerEmail,
                    creatorName: linkedGoogleEvent?.creatorName,
                    creatorEmail: linkedGoogleEvent?.creatorEmail,
                    selfResponseStatus: linkedGoogleEvent?.selfResponseStatus,
                });
            });
        } catch (err) {
            console.error('Internal Tasks error:', err);
        }

        const uniqueGoogleEvents = googleEvents.filter((event) => !knownLinkedGoogleIds.has(event.googleEventId || ''));
        setEvents([...uniqueGoogleEvents, ...mergedEvents]);
        setLoading(false);
    };

    const fetchTasks = async () => {
        if (!selectedSellerId) return;
        const data = await fetchTasksCompat({
            withClientJoin: true,
            pendingOnly: true
        });
        setTasks(data || []);
    };

    const deleteVisit = async (visitId: string) => {
        if (!await confirmAction('¿Estás seguro de eliminar esta visita de la agenda? Esta acción es irreversible.')) return;

        try {
            const { data: visit, error: visitError } = await supabase
                .from('visits')
                .select('id, google_event_id')
                .eq('id', visitId)
                .maybeSingle();
            if (visitError) throw visitError;

            if (visit?.google_event_id && selectedSellerId === profile?.id) {
                try {
                    await googleService.fetchGoogle(
                        `https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(visit.google_event_id)}`,
                        { method: 'DELETE' }
                    );
                } catch (googleError) {
                    console.warn('No se pudo eliminar el evento Google asociado', googleError);
                }
            }

            const { error } = await supabase.from('visits').delete().eq('id', visitId);
            if (error) throw error;
            await fetchAllEvents();
        } catch (error: any) {
            console.error('Error deleting visit:', error);
            notify.error(`Error al eliminar la visita: ${error.message}. Verifica permisos.`);
        }
    };

    useEffect(() => {
        void fetchAllEvents();
        void fetchTasks();
    }, [currentDate, selectedSellerId]);

    const daysInMonth = getDaysInMonth(currentDate.getFullYear(), currentDate.getMonth());
    const firstDay = getFirstDayOfMonth(currentDate.getFullYear(), currentDate.getMonth());
    const emptySlots = Array(firstDay).fill(null);
    const daySlots = Array.from({ length: daysInMonth }, (_, index) => index + 1);
    const trailingSlots = Array((7 - ((emptySlots.length + daySlots.length) % 7 || 7)) % 7).fill(null);

    const isToday = (day: number) => {
        const today = new Date();
        return day === today.getDate() && currentDate.getMonth() === today.getMonth() && currentDate.getFullYear() === today.getFullYear();
    };

    const getEventsForDate = (date: Date) =>
        events.filter((event) => {
            const eventDate = new Date(event.start.dateTime || event.start.date || '');
            return toDateKey(eventDate) === toDateKey(date);
        });

    const getEventsForDay = (day: number) => getEventsForDate(new Date(currentDate.getFullYear(), currentDate.getMonth(), day));

    const formatEventTimeRange = (event: CalendarEvent) => {
        if (!event.start.dateTime) return 'Todo el día';
        const start = new Date(event.start.dateTime);
        const startLabel = start.toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' });
        if (!event.end?.dateTime) return startLabel;
        const end = new Date(event.end.dateTime);
        const endLabel = end.toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' });
        return `${startLabel} - ${endLabel}`;
    };

    const timeSlots = useMemo(
        () => Array.from(
            { length: ((DAY_END_HOUR - DAY_START_HOUR) * 60) / SLOT_MINUTES },
            (_, index) => (DAY_START_HOUR * 60) + (index * SLOT_MINUTES)
        ),
        []
    );

    const focusedDayEvents = useMemo(
        () => [...getEventsForDate(focusedDate)].sort((a, b) => new Date(a.start.dateTime || a.start.date || '').getTime() - new Date(b.start.dateTime || b.start.date || '').getTime()),
        [events, focusedDate]
    );

    const sortedUpcomingEvents = useMemo(
        () => [...events]
            .sort((a, b) => new Date(a.start.dateTime || a.start.date || '').getTime() - new Date(b.start.dateTime || b.start.date || '').getTime())
            .filter((event) => new Date(event.start.dateTime || event.start.date || '') >= new Date())
            .slice(0, 10),
        [events]
    );

    const mobileMonthRows = useMemo(
        () => daySlots.map((day) => {
            const date = new Date(currentDate.getFullYear(), currentDate.getMonth(), day);
            const dayEvents = getEventsForDay(day)
                .sort((a, b) => new Date(a.start.dateTime || a.start.date || '').getTime() - new Date(b.start.dateTime || b.start.date || '').getTime());

            return {
                day,
                date,
                dayEvents,
                isCurrentDay: isToday(day),
                isFocusedDay: toDateKey(date) === toDateKey(focusedDate)
            };
        }),
        [currentDate, daySlots, events, focusedDate]
    );

    const canEditSelectedEvent = Boolean(
        selectedEvent
        && selectedEvent.linkedEntityType === 'task'
        && selectedEvent.linkedEntityId
        && (isViewingOwnCalendar || isSupervisor)
    );

    const rangeLabel = selectedRange
        ? `${formatMinutesLabel(selectedRange.start)} - ${formatMinutesLabel(selectedRange.end)}`
        : null;

    const openVisitModalFromContext = (rangeOverride?: { start: number; end: number }) => {
        const effectiveRange = rangeOverride || selectedRange;
        const defaultDate = toDateKey(viewMode === 'day' ? focusedDate : currentDate);
        const startTime = effectiveRange ? minutesToTime(effectiveRange.start) : '10:00';
        const endTime = effectiveRange ? minutesToTime(effectiveRange.end) : '11:00';

        setVisitModalSeed({
            date: defaultDate,
            startTime,
            endTime
        });
        setShowVisitModal(true);
    };

    const handleSlotClick = (minutes: number) => {
        if (slotAnchorMinutes === null) {
            setSlotAnchorMinutes(minutes);
            setSelectedRange({ start: minutes, end: minutes + SLOT_MINUTES });
            return;
        }

        const start = Math.min(slotAnchorMinutes, minutes);
        const end = Math.max(slotAnchorMinutes, minutes) + SLOT_MINUTES;
        const completedRange = { start, end };
        setSelectedRange(completedRange);
        setSlotAnchorMinutes(null);
        openVisitModalFromContext(completedRange);
    };

    const handlePrevPeriod = () => {
        if (viewMode === 'month') {
            const prevMonth = new Date(currentDate.getFullYear(), currentDate.getMonth() - 1, 1);
            setCurrentDate(prevMonth);
            setFocusedDate(new Date(prevMonth.getFullYear(), prevMonth.getMonth(), 1));
            return;
        }

        const previousDay = addDays(focusedDate, -1);
        setFocusedDate(previousDay);
        setCurrentDate(new Date(previousDay.getFullYear(), previousDay.getMonth(), 1));
    };

    const handleNextPeriod = () => {
        if (viewMode === 'month') {
            const nextMonth = new Date(currentDate.getFullYear(), currentDate.getMonth() + 1, 1);
            setCurrentDate(nextMonth);
            setFocusedDate(new Date(nextMonth.getFullYear(), nextMonth.getMonth(), 1));
            return;
        }

        const nextDay = addDays(focusedDate, 1);
        setFocusedDate(nextDay);
        setCurrentDate(new Date(nextDay.getFullYear(), nextDay.getMonth(), 1));
    };

    const handleToday = () => {
        const today = new Date();
        setCurrentDate(today);
        setFocusedDate(today);
    };

    const headerPeriodLabel = viewMode === 'month'
        ? currentDate.toLocaleDateString('es-CL', { month: 'long', year: 'numeric' })
        : focusedDate.toLocaleDateString('es-CL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

    return (
        <div className="flex flex-col xl:flex-row h-full gap-4 md:gap-8">
            <div className="flex-1 space-y-4 md:space-y-6 flex flex-col min-w-0">
                <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4 shrink-0">
                    <div>
                        <h2 className="text-2xl sm:text-3xl md:text-4xl font-black text-gray-900">Agenda</h2>
                        {isSupervisor && <p className="text-xs text-gray-400 font-bold uppercase tracking-widest mt-1">Vista de Supervisor</p>}
                        {googleCalendarNotice && (
                            <div className="mt-2 flex flex-wrap items-center gap-3 max-w-2xl">
                                <p className="text-xs text-amber-600 font-bold">{googleCalendarNotice}</p>
                                {isViewingOwnCalendar && (
                                    <button
                                        onClick={() => void googleService.startReconnect()}
                                        className="text-[11px] font-black uppercase tracking-widest px-3 py-1.5 rounded-full border border-amber-300 text-amber-700 hover:bg-amber-50 transition-colors"
                                    >
                                        Reconectar Google
                                    </button>
                                )}
                            </div>
                        )}
                    </div>

                    <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-stretch sm:items-center gap-3">
                        {canSelectOtherCalendars && sellers.length > 0 && (
                            <div className="relative col-span-2 sm:col-span-1 bg-white rounded-2xl shadow-sm border border-gray-100 flex items-center px-4 py-2 group hover:border-indigo-200 transition-colors min-w-0">
                                <Users size={16} className="text-gray-400 mr-3" />
                                <div className="text-xs min-w-0">
                                    <p className="text-[9px] text-gray-400 font-black uppercase tracking-widest">Viendo Agenda de</p>
                                    <select
                                        value={selectedSellerId}
                                        onChange={(e) => setSelectedSellerId(e.target.value)}
                                        className="bg-transparent border-none text-gray-800 font-bold text-base sm:text-sm focus:ring-0 p-0 pr-6 w-full sm:w-40 cursor-pointer outline-none"
                                    >
                                        {sellers.map((seller) => (
                                            <option key={seller.id} value={seller.id}>{seller.full_name || seller.email}</option>
                                        ))}
                                    </select>
                                </div>
                            </div>
                        )}

                        <div className="flex items-center justify-center bg-white rounded-2xl border border-gray-100 p-1.5 shadow-sm col-span-2 sm:col-span-1">
                            <button
                                onClick={() => setViewMode('month')}
                                className={`flex-1 sm:flex-none px-4 py-2 rounded-xl text-sm font-black transition-colors ${viewMode === 'month' ? 'bg-dental-600 text-white shadow-sm' : 'text-gray-500 hover:bg-gray-50'}`}
                            >
                                Mensual
                            </button>
                            <button
                                onClick={() => setViewMode('day')}
                                className={`flex-1 sm:flex-none px-4 py-2 rounded-xl text-sm font-black transition-colors ${viewMode === 'day' ? 'bg-dental-600 text-white shadow-sm' : 'text-gray-500 hover:bg-gray-50'}`}
                            >
                                Diaria
                            </button>
                        </div>

                        <div className="flex items-center justify-between bg-white rounded-2xl border border-gray-100 p-1.5 shadow-sm col-span-2 sm:col-span-1 min-w-0">
                            <button onClick={handlePrevPeriod} className="p-2 hover:bg-gray-50 rounded-xl"><ChevronLeft size={18} /></button>
                            <button onClick={handleToday} className="px-3 md:px-6 py-2 text-xs sm:text-sm font-bold text-dental-600 bg-dental-50 rounded-xl mx-1 sm:mx-2 capitalize truncate min-w-0">
                                {headerPeriodLabel}
                            </button>
                            <button onClick={handleNextPeriod} className="p-2 hover:bg-gray-50 rounded-xl"><ChevronRight size={18} /></button>
                        </div>

                        <button
                            onClick={() => openVisitModalFromContext()}
                            className="bg-dental-600 text-white px-4 py-4 rounded-2xl shadow-lg hover:bg-dental-700 transition-all hover:scale-105 active:scale-95 flex items-center justify-center gap-2 font-bold col-span-1"
                            title="Agendar visita"
                        >
                            <CalendarIcon size={20} />
                            <span className="text-sm sm:text-base">Agendar</span>
                        </button>

                        <button
                            onClick={() => setShowAddModal(true)}
                            className="bg-orange-500 text-white px-4 py-4 rounded-2xl shadow-lg hover:bg-orange-600 transition-all hover:scale-105 active:scale-95 flex items-center justify-center gap-2 font-bold col-span-1"
                            title="Asignar Reunión/Actividad"
                        >
                            <Plus size={20} />
                            <span className="text-sm sm:text-base">Actividad</span>
                        </button>
                    </div>
                </div>

                {viewMode === 'day' && (
                    <div className="premium-card p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
                        <div>
                            <p className="text-[10px] font-black uppercase tracking-widest text-gray-400">Bloque horario seleccionado</p>
                            <h3 className="text-lg sm:text-xl font-black text-gray-900 mt-1 break-words">
                                {rangeLabel ? `${toDateKey(focusedDate)} · ${rangeLabel}` : 'Selecciona un rango en la agenda diaria'}
                            </h3>
                            <p className="text-sm text-gray-500 mt-1">
                                Haz clic en una hora para iniciar el bloque y en otra para extenderlo. Desde ahí podrás agendar con cliente existente o visita en frío.
                            </p>
                        </div>
                        <div className="flex flex-wrap gap-3">
                            {selectedRange && (
                                <button
                                    onClick={() => {
                                        setSelectedRange(null);
                                        setSlotAnchorMinutes(null);
                                    }}
                                    className="px-4 py-3 rounded-2xl border border-gray-200 text-gray-500 font-bold hover:bg-gray-50 transition-colors"
                                >
                                    Limpiar rango
                                </button>
                            )}
                            <button
                                onClick={() => openVisitModalFromContext()}
                                className="px-5 py-3 rounded-2xl bg-dental-600 text-white font-black shadow-lg shadow-dental-100 hover:bg-dental-700 transition-colors"
                            >
                                {selectedRange ? 'Agendar en este bloque' : 'Agendar visita'}
                            </button>
                        </div>
                    </div>
                )}

                <div className="premium-card flex-1 overflow-hidden flex flex-col p-0 min-h-0">
                    {viewMode === 'month' ? (
                        <>
                            <div className="hidden md:grid grid-cols-7 border-b border-gray-100 py-4 bg-gray-50/50">
                                {['LUN', 'MAR', 'MIE', 'JUE', 'VIE', 'SAB', 'DOM'].map((day) => (
                                    <div key={day} className="text-center text-[10px] font-black text-gray-400 tracking-widest">{day}</div>
                                ))}
                            </div>
                            <div className="hidden md:grid flex-1 grid-cols-7 auto-rows-fr min-h-[640px]">
                                {emptySlots.map((_, index) => (
                                    <div key={`empty-${index}`} className="border-r border-b border-gray-50 p-2 bg-gray-50/30" />
                                ))}
                                {daySlots.map((day) => {
                                    const dayEvents = getEventsForDay(day);
                                    const thisDate = new Date(currentDate.getFullYear(), currentDate.getMonth(), day);
                                    const isFocusedDay = toDateKey(thisDate) === toDateKey(focusedDate);

                                    return (
                                        <div key={day} className={`border-r border-b border-gray-50 p-2 flex flex-col gap-2 transition-colors hover:bg-gray-50/50 ${isToday(day) ? 'bg-dental-50/30' : ''}`}>
                                            <div className="flex items-center justify-between gap-2">
                                                <button
                                                    onClick={() => {
                                                        setFocusedDate(thisDate);
                                                        setViewMode('day');
                                                    }}
                                                    className={`text-xs font-bold w-8 h-8 flex items-center justify-center rounded-full transition-colors ${isToday(day) ? 'bg-dental-600 text-white shadow-lg shadow-dental-200' : isFocusedDay ? 'bg-dental-100 text-dental-700' : 'text-gray-400 hover:bg-gray-100'}`}
                                                >
                                                    {day}
                                                </button>
                                                <button
                                                    onClick={() => {
                                                        setFocusedDate(thisDate);
                                                        setViewMode('day');
                                                    }}
                                                    className="text-[10px] font-black uppercase tracking-widest text-dental-600 hover:text-dental-700"
                                                >
                                                    Ver día
                                                </button>
                                            </div>

                                            <div className="space-y-1 overflow-y-auto max-h-[120px] no-scrollbar">
                                                {dayEvents.map((event) => (
                                                    <button
                                                        key={event.id}
                                                        onClick={() => setSelectedEvent(event)}
                                                        className={`w-full text-left p-1.5 rounded-lg text-[10px] truncate cursor-pointer group relative font-bold transition-colors ${event.source === 'crm' ? 'bg-purple-50 text-purple-700 border border-purple-100 hover:bg-purple-100' : event.source === 'internal' ? 'bg-orange-50 text-orange-700 border border-orange-100 hover:bg-orange-100' : 'bg-blue-50 text-blue-700 border border-blue-100 hover:bg-blue-100'}`}
                                                    >
                                                        <div className="flex items-center gap-1">
                                                            <div className={`w-1.5 h-1.5 rounded-full ${event.source === 'crm' ? 'bg-purple-500' : event.source === 'internal' ? 'bg-orange-500' : 'bg-blue-500'}`} />
                                                            {formatEventTimeRange(event)}
                                                        </div>
                                                        <div className="truncate font-medium" title={event.summary}>{event.summary}</div>
                                                    </button>
                                                ))}
                                            </div>
                                        </div>
                                    );
                                })}
                                {trailingSlots.map((_, index) => (
                                    <div key={`trail-${index}`} className="border-r border-b border-gray-50 p-2 bg-gray-50/20" />
                                ))}
                            </div>

                            <div className="md:hidden divide-y divide-gray-100">
                                {mobileMonthRows.map(({ day, date, dayEvents, isCurrentDay, isFocusedDay }) => (
                                    <button
                                        key={day}
                                        type="button"
                                        onClick={() => {
                                            setFocusedDate(date);
                                            setViewMode('day');
                                        }}
                                        className={`w-full text-left px-4 py-4 transition-colors ${isFocusedDay ? 'bg-dental-50/50' : 'hover:bg-gray-50'} ${isCurrentDay ? 'border-l-4 border-dental-500' : 'border-l-4 border-transparent'}`}
                                    >
                                        <div className="flex items-start justify-between gap-3">
                                            <div className="min-w-0">
                                                <div className="flex items-center gap-2">
                                                    <span className={`w-9 h-9 rounded-full flex items-center justify-center text-sm font-black ${isCurrentDay ? 'bg-dental-600 text-white' : 'bg-gray-100 text-gray-700'}`}>
                                                        {day}
                                                    </span>
                                                    <div className="min-w-0">
                                                        <p className="text-sm font-black text-gray-900 capitalize">
                                                            {date.toLocaleDateString('es-CL', { weekday: 'long', day: 'numeric', month: 'short' })}
                                                        </p>
                                                        <p className="text-[10px] uppercase tracking-widest font-black text-gray-400">
                                                            {dayEvents.length} evento(s)
                                                        </p>
                                                    </div>
                                                </div>
                                            </div>
                                            <span className="text-[10px] font-black uppercase tracking-widest text-dental-600 shrink-0">
                                                Ver día
                                            </span>
                                        </div>

                                        <div className="mt-3 space-y-2">
                                            {dayEvents.length > 0 ? dayEvents.slice(0, 3).map((event) => (
                                                <div
                                                    key={event.id}
                                                    className={`rounded-2xl border px-3 py-2 ${event.source === 'crm' ? 'bg-purple-50 border-purple-100 text-purple-700' : event.source === 'internal' ? 'bg-orange-50 border-orange-100 text-orange-700' : 'bg-blue-50 border-blue-100 text-blue-700'}`}
                                                >
                                                    <div className="flex items-center justify-between gap-2">
                                                        <p className="text-xs font-black truncate">{event.summary}</p>
                                                        <span className="text-[10px] font-black shrink-0">{formatEventTimeRange(event)}</span>
                                                    </div>
                                                </div>
                                            )) : (
                                                <div className="rounded-2xl border border-dashed border-gray-200 px-3 py-3 text-xs text-gray-400 font-medium">
                                                    Sin eventos agendados.
                                                </div>
                                            )}
                                            {dayEvents.length > 3 && (
                                                <p className="text-[11px] text-gray-400 font-bold">
                                                    +{dayEvents.length - 3} evento(s) más
                                                </p>
                                            )}
                                        </div>
                                    </button>
                                ))}
                            </div>
                        </>
                    ) : (
                        <div className="flex-1 overflow-y-auto">
                            <div className="sticky top-0 z-10 flex items-center justify-between px-4 sm:px-6 py-4 border-b border-gray-100 bg-white/95 backdrop-blur">
                                <div>
                                    <p className="text-[10px] font-black uppercase tracking-widest text-gray-400">Vista diaria</p>
                                    <h3 className="text-base sm:text-lg font-black text-gray-900 capitalize">
                                        {focusedDate.toLocaleDateString('es-CL', { weekday: 'long', day: 'numeric', month: 'long' })}
                                    </h3>
                                </div>
                                <p className="text-xs font-bold text-gray-400">{focusedDayEvents.length} evento(s)</p>
                            </div>

                            <div className="divide-y divide-gray-100">
                                {timeSlots.map((minutes) => {
                                    const slotEvents = focusedDayEvents.filter((event) => {
                                        if (!event.start.dateTime) return false;
                                        const eventStart = new Date(event.start.dateTime);
                                        return (eventStart.getHours() * 60) + eventStart.getMinutes() >= minutes
                                            && (eventStart.getHours() * 60) + eventStart.getMinutes() < minutes + SLOT_MINUTES;
                                    });

                                    const isSelected = Boolean(selectedRange && minutes >= selectedRange.start && minutes < selectedRange.end);
                                    const isAnchor = slotAnchorMinutes === minutes;

                                    return (
                                        <div key={minutes} className={`grid grid-cols-[76px_minmax(0,1fr)] sm:grid-cols-[92px_minmax(0,1fr)] min-h-[88px] ${isSelected ? 'bg-dental-50/40' : ''}`}>
                                            <button
                                                type="button"
                                                onClick={() => handleSlotClick(minutes)}
                                                className={`border-r border-gray-100 px-2 sm:px-4 py-5 text-left transition-colors ${isAnchor ? 'bg-dental-100' : isSelected ? 'bg-dental-50/60' : 'hover:bg-gray-50'}`}
                                            >
                                                <p className="text-xs font-black text-gray-900">{formatMinutesLabel(minutes)}</p>
                                                <p className="text-[10px] uppercase tracking-widest text-gray-400 mt-1">
                                                    {isAnchor ? 'Inicio' : isSelected ? 'Rango' : 'Libre'}
                                                </p>
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => handleSlotClick(minutes)}
                                                className={`px-3 sm:px-4 py-4 text-left transition-colors ${isSelected ? 'bg-dental-50/20' : 'hover:bg-gray-50/70'}`}
                                            >
                                                <div className="space-y-2">
                                                    {slotEvents.length > 0 ? slotEvents.map((event) => (
                                                        <div
                                                            key={event.id}
                                                            onClick={(eventClick) => {
                                                                eventClick.stopPropagation();
                                                                setSelectedEvent(event);
                                                            }}
                                                            className={`rounded-2xl border px-3 py-3 cursor-pointer transition-colors ${event.source === 'crm' ? 'bg-purple-50 border-purple-100 hover:bg-purple-100' : event.source === 'internal' ? 'bg-orange-50 border-orange-100 hover:bg-orange-100' : 'bg-blue-50 border-blue-100 hover:bg-blue-100'}`}
                                                        >
                                                            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 sm:gap-3">
                                                                <p className={`text-sm font-black truncate ${event.source === 'crm' ? 'text-purple-700' : event.source === 'internal' ? 'text-orange-700' : 'text-blue-700'}`}>{event.summary}</p>
                                                                <span className="text-[10px] font-black uppercase tracking-widest text-gray-500 shrink-0">{formatEventTimeRange(event)}</span>
                                                            </div>
                                                            {(event.location || event.description) && (
                                                                <p className="text-xs text-gray-500 mt-1 truncate">{event.location || event.description}</p>
                                                            )}
                                                        </div>
                                                    )) : (
                                                        <div className="rounded-2xl border border-dashed border-gray-200 px-3 py-3 text-xs font-medium text-gray-400">
                                                            {isSelected ? 'Bloque seleccionado para agendar una visita.' : 'Sin eventos programados.'}
                                                        </div>
                                                    )}
                                                </div>
                                            </button>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}
                </div>
            </div>

            <div className="w-full xl:w-80 flex flex-col lg:grid lg:grid-cols-2 xl:flex space-y-4 md:space-y-6 lg:space-y-0 lg:gap-6 xl:gap-0 shrink-0">
                <div className="premium-card p-5 md:p-6 bg-gray-900 text-white space-y-4">
                    <div className="flex justify-between items-center text-white/40">
                        <span className="text-[10px] font-black uppercase tracking-widest">Actividades Pendientes</span>
                        <Bell size={14} className="animate-pulse" />
                    </div>
                    {tasks.length === 0 ? (
                        <p className="text-xs text-white/30 italic py-4">Sin actividades pendientes.</p>
                    ) : (
                        <div className="space-y-4">
                            {tasks.slice(0, 5).map((task) => (
                                <div key={task.id} className="bg-white/5 border border-white/10 p-4 rounded-2xl group hover:bg-white/10 transition-all cursor-pointer">
                                    <div className="flex justify-between items-start">
                                        <p className="text-xs font-black text-white break-words">{task.title}</p>
                                    </div>
                                    <p className="text-[9px] text-white/40 mt-1 uppercase font-bold">
                                        {task.clients?.name ? `Cliente: ${task.clients.name}` : 'Interno'}
                                    </p>
                                </div>
                            ))}
                        </div>
                    )}
                </div>

                <div className="bg-white rounded-3xl sm:rounded-[2.5rem] shadow-sm border border-gray-100 p-5 md:p-6 space-y-6 flex flex-col min-h-[320px] xl:flex-1">
                    <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                            <div className="w-2 h-8 rounded-full bg-indigo-500" />
                            <div>
                                <h3 className="font-bold text-gray-900 text-lg leading-none">{viewMode === 'day' ? 'Del Día' : 'Próximos'}</h3>
                                <p className="text-[10px] uppercase font-black text-gray-400 tracking-widest">
                                    {viewMode === 'day' ? 'Agenda seleccionada' : 'Eventos del Mes'}
                                </p>
                            </div>
                        </div>
                        <button onClick={() => void fetchAllEvents()} className={`text-dental-500 hover:rotate-180 transition-transform duration-500 ${loading ? 'animate-spin' : ''}`}><RefreshCw size={14} /></button>
                    </div>

                    <div className="space-y-3 overflow-y-auto flex-1 max-h-[420px] xl:max-h-none">
                        {(viewMode === 'day' ? focusedDayEvents : sortedUpcomingEvents).map((event) => {
                            const eventDate = new Date(event.start.dateTime || event.start.date || '');
                            return (
                                <button
                                    key={event.id}
                                    onClick={() => setSelectedEvent(event)}
                                    className="w-full text-left flex items-start space-x-3 p-3 hover:bg-gray-50 rounded-2xl transition-colors cursor-pointer group"
                                >
                                    <div className={`w-12 h-12 rounded-xl flex items-center justify-center shrink-0 shadow-sm ${event.source === 'crm' ? 'bg-purple-100 text-purple-600' : event.source === 'internal' ? 'bg-orange-100 text-orange-600' : 'bg-blue-100 text-blue-600'}`}>
                                        <div className="text-center">
                                            <p className="text-[9px] font-black uppercase leading-none opacity-60">{eventDate.toLocaleDateString('es-CL', { weekday: 'short' }).slice(0, 3)}</p>
                                            <p className="text-lg font-black leading-none mt-0.5">{eventDate.getDate()}</p>
                                        </div>
                                    </div>
                                    <div className="min-w-0 flex-1 py-1">
                                        <p className="text-xs font-bold text-gray-900 truncate group-hover:text-indigo-600 transition-colors">{event.summary}</p>
                                        <p className="text-[10px] text-gray-400 font-medium truncate mt-0.5">{event.description || 'Sin detalles'}</p>
                                        <div className="flex items-center gap-2 mt-1.5">
                                            <span className="text-[10px] font-bold text-gray-500 bg-white border border-gray-100 px-1.5 py-0.5 rounded-md shadow-sm">
                                                {formatEventTimeRange(event)}
                                            </span>
                                        </div>
                                    </div>
                                </button>
                            );
                        })}
                        {(viewMode === 'day' ? focusedDayEvents.length === 0 : events.length === 0) && !loading && (
                            <p className="text-xs text-gray-400 text-center py-4">
                                {viewMode === 'day' ? 'No hay eventos para este día.' : 'No hay eventos próximos.'}
                            </p>
                        )}
                    </div>
                </div>
            </div>

            <ScheduleVisitModal
                assigneeId={selectedSellerId}
                initialDate={visitModalSeed?.date}
                initialStartTime={visitModalSeed?.startTime}
                initialEndTime={visitModalSeed?.endTime}
                isOpen={showVisitModal}
                onClose={() => {
                    setShowVisitModal(false);
                    setVisitModalSeed(null);
                }}
                onSaved={() => {
                    void fetchAllEvents();
                    setShowVisitModal(false);
                    setVisitModalSeed(null);
                }}
            />

            <ScheduleActivityModal
                preSelectedAssigneeId={selectedSellerId}
                editingEvent={editingEvent ? {
                    linkedEntityId: editingEvent.linkedEntityId,
                    googleEventId: editingEvent.googleEventId,
                    calendarId: editingEvent.calendarId,
                    summary: editingEvent.summary,
                    description: editingEvent.description,
                    start: editingEvent.start,
                    end: editingEvent.end,
                } : null}
                isOpen={showAddModal || Boolean(editingEvent)}
                onClose={() => {
                    setShowAddModal(false);
                    setEditingEvent(null);
                }}
                onSaved={() => {
                    void fetchAllEvents();
                    void fetchTasks();
                    setEditingEvent(null);
                    setSelectedEvent(null);
                }}
            />

            <ScheduleEventDetailsModal
                event={selectedEvent}
                isOpen={Boolean(selectedEvent)}
                isOwnCalendar={selectedSellerId === profile?.id}
                canDeleteVisit={Boolean(selectedEvent?.linkedEntityType === 'visit' && (isSupervisor || selectedSellerId === profile?.id))}
                canEditEvent={canEditSelectedEvent}
                onClose={() => setSelectedEvent(null)}
                onRefresh={() => {
                    void fetchAllEvents();
                    void fetchTasks();
                }}
                onEditEvent={(event) => {
                    setSelectedEvent(null);
                    setEditingEvent(event);
                }}
                onDeleteVisit={deleteVisit}
            />
        </div>
    );
};

export default Schedule;
