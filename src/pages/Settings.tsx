import React, { useEffect, useMemo, useState } from 'react';
import { supabase } from '../services/supabase';
import { useUser } from '../contexts/UserContext';
import { Shield, User, Search, CheckCircle, Ban, Edit, Save, AlertTriangle, Trash2, Mail } from 'lucide-react';
import { Profile } from '../contexts/UserContext';
import { googleService } from '../services/googleService';
import WooConnectionCard from '../components/WooConnectionCard';
import UserPermissionsModal from '../components/modals/UserPermissionsModal';
import { Database } from '../types/supabase';
import {
    ASSIGNABLE_ROLES,
    PERMISSION_CATALOG,
    PERMISSION_MODULES,
    buildRolePermissionMatrix,
    fetchRolePermissionRows,
    normalizeRole
} from '../utils/permissions';

import { notify, confirmAction } from '../utils/feedback';
type InvitePayload = {
    email: string;
    full_name?: string | null;
    role: string;
};

type OrderNotificationSettingsRow = Database['public']['Tables']['order_notification_settings']['Row'];
type ClientFollowupSettingsRow = Database['public']['Tables']['client_followup_settings']['Row'];
type QuotationSellerRow = Database['public']['Tables']['quotation_sellers']['Row'];

const Settings: React.FC = () => {
    const { profile, effectiveRole, hasPermission } = useUser();
    // El admin se evalua por rol porque siempre tiene todos los permisos y asi no depende
    // de que la carga asincrona de permisos haya terminado al elegir la pestana inicial.
    const isAdmin = effectiveRole === 'admin';
    const canAccessUserAdmin = isAdmin || hasPermission('MANAGE_USERS');
    const canAccessPermissionMatrix = isAdmin || hasPermission('MANAGE_PERMISSIONS');
    const canAccessIntegrations = isAdmin || hasPermission('MANAGE_INTEGRATIONS');
    const canAccessClientFollowupSettings = isAdmin || hasPermission('MANAGE_SALES_FLOW');
    const canManageWebStore = isAdmin || hasPermission('MANAGE_WEB_STORE');
    const canManageOrderNotifications = isAdmin || hasPermission('MANAGE_ORDER_NOTIFICATIONS');
    const canAccessSettings = canAccessUserAdmin || canAccessPermissionMatrix || canAccessIntegrations;
    const ownerEmail = import.meta.env.VITE_OWNER_EMAIL || 'owner@company.com';
    const [users, setUsers] = useState<Profile[]>([]);
    const [loading, setLoading] = useState(true);
    const [searchTerm, setSearchTerm] = useState('');
    const [editingId, setEditingId] = useState<string | null>(null);
    const [activeTab, setActiveTab] = useState<'users' | 'permissions' | 'integrations' | 'clients'>(
        canAccessUserAdmin ? 'users' : canAccessPermissionMatrix ? 'permissions' : 'integrations'
    );
    const [permissionsUser, setPermissionsUser] = useState<Profile | null>(null);
    const [testingSync, setTestingSync] = useState(false);
    const [googleStatus, setGoogleStatus] = useState<{
        googleEmail: string | null;
        hasRefreshToken: boolean;
        lastRefreshAt: string | null;
        lastError: string | null;
        updatedAt: string | null;
        needsReconnect: boolean;
    } | null>(null);
    const [loadingGoogleStatus, setLoadingGoogleStatus] = useState(false);
    const [orderNotificationSettings, setOrderNotificationSettings] = useState<OrderNotificationSettingsRow>({
        id: 'default',
        excluded_backoffice_emails: [],
        recipient_emails: [],
        include_backoffice_recipients: true,
        include_seller_cc: true,
        updated_at: new Date().toISOString(),
        updated_by: null
    });
    const [orderNotificationRecipientsInput, setOrderNotificationRecipientsInput] = useState('');
    const [loadingOrderNotificationSettings, setLoadingOrderNotificationSettings] = useState(false);
    const [savingOrderNotificationSettings, setSavingOrderNotificationSettings] = useState(false);
    const [clientFollowupSettings, setClientFollowupSettings] = useState<ClientFollowupSettingsRow>({
        id: 'default',
        active_warning_days: 30,
        active_critical_days: 45,
        prospect_warning_days: 30,
        prospect_critical_days: 45,
        pool_reassignment_days: 30,
        quotation_loss_days: 3,
        updated_at: new Date().toISOString(),
        updated_by: null
    });
    const [loadingClientFollowupSettings, setLoadingClientFollowupSettings] = useState(false);
    const [savingClientFollowupSettings, setSavingClientFollowupSettings] = useState(false);

    // RESTORED STATE
    const [tempRole, setTempRole] = useState<string>('');
    const [tempStatus, setTempStatus] = useState<string>('');
    const [tempSupervisor, setTempSupervisor] = useState<string | null>(null);
    // Tope de descuento que puede aprobar; vacio = libre.
    const [tempMaxDiscount, setTempMaxDiscount] = useState<string>('');
    const [rolePerms, setRolePerms] = useState<Record<string, string[]>>({});
    const [savingPerms, setSavingPerms] = useState(false);
    const [isInviteModalOpen, setIsInviteModalOpen] = useState(false);
    const [sendingInvite, setSendingInvite] = useState(false);
    const [inviteData, setInviteData] = useState({ email: '', full_name: '', role: 'seller' });
    const [inviteMode, setInviteMode] = useState<'user' | 'additional_seller'>('user');
    const [additionalSellerName, setAdditionalSellerName] = useState('');
    const [additionalSellerEmail, setAdditionalSellerEmail] = useState('');
    const [quotationSellers, setQuotationSellers] = useState<QuotationSellerRow[]>([]);
    const [loadingQuotationSellers, setLoadingQuotationSellers] = useState(false);
    const [savingQuotationSeller, setSavingQuotationSeller] = useState(false);
    const [togglingQuotationSellerId, setTogglingQuotationSellerId] = useState<string | null>(null);
    const [pendingInvites, setPendingInvites] = useState<any[]>([]); // New state for Pending Invites
    const [resendingInviteEmail, setResendingInviteEmail] = useState<string | null>(null);
    const [deletingUserId, setDeletingUserId] = useState<string | null>(null);
    const [showDisabledUsers, setShowDisabledUsers] = useState(false);

    const parseEmailList = (raw: string) =>
        Array.from(new Set(
            raw
                .split(/[\n,;]+/g)
                .map((email) => email.trim().toLowerCase())
                .filter(Boolean)
        ));
    const roles = ASSIGNABLE_ROLES;
    const permissionList = PERMISSION_CATALOG;

    useEffect(() => {
        fetchUsers();
        fetchRolePermissions();
        fetchPendingInvites(); // Fetch whitelisted users
        fetchQuotationSellers();
    }, []);

    const activeBackofficeRecipients = useMemo(
        () => users.filter((user) => user.status === 'active' && ['facturador', 'tesorero'].includes(normalizeRole(user.role))),
        [users]
    );
    const configuredManualRecipients = useMemo(
        () => parseEmailList(orderNotificationRecipientsInput),
        [orderNotificationRecipientsInput]
    );

    const fetchPendingInvites = async () => {
        // Fetch whitelist entries that DO NOT have a corresponding profile
        const { data: whitelist } = await supabase.from('user_whitelist').select('*');
        if (whitelist) {
            // Filter out those who already have a profile
            const { data: existingProfiles } = await supabase.from('profiles').select('email');
            const existingEmails = new Set((existingProfiles || []).map(p => p.email?.toLowerCase()));

            const pending = whitelist.filter(w => !existingEmails.has(w.email?.toLowerCase()));
            setPendingInvites(pending);
        }
    };

    const fetchQuotationSellers = async () => {
        setLoadingQuotationSellers(true);
        try {
            const { data, error } = await supabase
                .from('quotation_sellers')
                .select('*')
                .order('active', { ascending: false })
                .order('name');

            if (error) throw error;
            setQuotationSellers((data || []) as QuotationSellerRow[]);
        } catch (error: any) {
            console.error('Error fetching quotation sellers:', error);
        } finally {
            setLoadingQuotationSellers(false);
        }
    };

    const fetchRolePermissions = async () => {
        const rows = await fetchRolePermissionRows();

        // La matriz debe mostrar exactamente lo almacenado. Fusionar aqui los valores por
        // defecto haria que todo permiso revocado reapareciera marcado y se reescribiera
        // en el siguiente guardado, impidiendo revocar accesos de forma permanente.
        setRolePerms(buildRolePermissionMatrix(rows));
    };

    const fetchUsers = async (options?: { silent?: boolean }) => {
        if (!options?.silent) setLoading(true);
        try {
            // Solo consultamos public.profiles para evitar "usuarios fantasma" del esquema crm
            const { data, error } = await supabase.from('profiles').select('*').order('email');
            if (error) throw error;
            setUsers((data || []) as Profile[]);
        } catch (error: any) {
            console.error('Error fetching users:', error);
        } finally {
            setLoading(false);
        }
    };

    const handleSave = async (id: string) => {
        try {
            const statusToPersist = tempStatus === 'disabled' ? 'disabled' : tempStatus;
            const rawMaxDiscount = tempMaxDiscount.trim().replace(',', '.');
            const maxDiscountToPersist = rawMaxDiscount === '' ? null : Number(rawMaxDiscount);
            if (maxDiscountToPersist !== null && (!Number.isFinite(maxDiscountToPersist) || maxDiscountToPersist < 0 || maxDiscountToPersist > 100)) {
                notify.warning('El tope de descuento debe ser un número entre 0 y 100, o quedar vacío (libre).');
                return;
            }
            const noRowsUpdatedMessage = 'No se pudo actualizar el usuario. Revisa permisos de edición o políticas de seguridad.';
            let { data: updatedRows, error } = await supabase.from('profiles').update({
                role: tempRole,
                status: statusToPersist,
                supervisor_id: tempSupervisor || null,
                max_discount_approval_pct: maxDiscountToPersist
            } as any).eq('id', id).select('id');

            if (!error && (!updatedRows || updatedRows.length === 0)) {
                notify.error(noRowsUpdatedMessage);
                return;
            }

            // Algunas bases no tienen profiles.supervisor_id: se reintenta sin ese campo,
            // pero conservando el tope de descuento.
            if (error) {
                const retry = await supabase.from('profiles').update({
                    role: tempRole,
                    status: statusToPersist,
                    max_discount_approval_pct: maxDiscountToPersist
                } as any).eq('id', id).select('id');
                updatedRows = retry.data as any;
                error = retry.error;
                if (!error && (!updatedRows || updatedRows.length === 0)) {
                    notify.error(noRowsUpdatedMessage);
                    return;
                }
            }

            // Backward compatibility for instances that still enforce "suspended" instead of "disabled".
            if (error && statusToPersist === 'disabled') {
                const legacyRetry = await supabase.from('profiles').update({
                    role: tempRole,
                    status: 'suspended',
                    max_discount_approval_pct: maxDiscountToPersist
                } as any).eq('id', id).select('id');
                updatedRows = legacyRetry.data as any;
                error = legacyRetry.error;
                if (!error && (!updatedRows || updatedRows.length === 0)) {
                    notify.error(noRowsUpdatedMessage);
                    return;
                }
            }

            if (error) {
                notify.error('Error al actualizar en tabla principal: ' + error.message);
                return;
            }

            try {
                await (supabase.schema('crm').from('profiles') as any).update({ role: tempRole, status: statusToPersist }).eq('id', id);
            } catch (e) {
                console.warn("Silent failure updating crm schema profile:", e);
            }

            // Solo cambia la fila editada; la lista se refresca en segundo plano sin "Sincronizando...".
            setUsers((prev) => prev.map((u) => (u.id === id ? {
                ...u,
                role: tempRole,
                status: statusToPersist,
                max_discount_approval_pct: maxDiscountToPersist
            } : u)));
            notify.success('Usuario actualizado correctamente.');
            setEditingId(null);
            fetchUsers({ silent: true });
        } catch (error: any) {
            console.error("Save error:", error);
            notify.error('Error crítico: ' + error.message);
        }
    };

    const handleTogglePermission = (role: string, perm: string) => {
        if (role === 'admin') return; // Admin always has everything
        setRolePerms(prev => {
            const current = prev[role] || [];
            if (current.includes(perm)) {
                return { ...prev, [role]: current.filter(p => p !== perm) };
            } else {
                return { ...prev, [role]: [...current, perm] };
            }
        });
    };

    const handleSaveRolePermissions = async () => {
        setSavingPerms(true);
        try {
            const rows: any[] = [];
            permissionList.forEach(p => {
                rows.push({ role: 'admin', permission: p.key });
            });

            Object.entries(rolePerms).forEach(([role, perms]) => {
                if (role === 'admin') return;
                perms.forEach(p => {
                    rows.push({ role: normalizeRole(role), permission: p });
                });
            });

            const { error } = await supabase.rpc('sync_role_permissions', {
                p_rows: rows
            });

            if (error) throw error;
            await fetchRolePermissions();
            notify.success('Matriz de permisos actualizada correctamente y accesos de Administrador blindados.');
        } catch (error: any) {
            console.error('Error saving perms:', error);
            notify.error('Error al guardar: ' + error.message);
        } finally {
            setSavingPerms(false);
        }
    };

    const handleInviteUser = async (e: React.FormEvent) => {
        e.preventDefault();
        if (inviteMode === 'additional_seller') {
            await handleCreateQuotationSeller();
            return;
        }
        setSendingInvite(true);
        try {
            const normalizedEmail = inviteData.email.trim().toLowerCase();
            if (!normalizedEmail) {
                notify.warning('Debes indicar un email válido para invitar.');
                return;
            }

            // 1. Verify existence in Profiles or Whitelist
            const { data: existingProfile } = await supabase.from('profiles').select('id').eq('email', normalizedEmail).maybeSingle();
            if (existingProfile) {
                notify.warning("Este usuario ya está registrado en el sistema.");
                setSendingInvite(false);
                return;
            }

            const { data: existingWhitelist } = await supabase.from('user_whitelist').select('email').eq('email', normalizedEmail).maybeSingle();
            if (existingWhitelist) {
                if (!await confirmAction("Este usuario ya fue invitado previamente. ¿Deseas actualizar su rol y reenviar el correo?")) {
                    setSendingInvite(false);
                    return;
                }
            }

            // 2. Upsert to Whitelist
            const { error: whitelistError } = await supabase.from('user_whitelist').upsert({
                email: normalizedEmail,
                role: inviteData.role
            });

            if (whitelistError) throw whitelistError;

            // 3. Send Email (Best Effort via Gmail API)
            const mailResult = await sendInvitationEmail({
                email: normalizedEmail,
                full_name: inviteData.full_name,
                role: inviteData.role
            });

            if (mailResult.sent) {
                notify.success('✅ Invitación creada y correo enviado.');
            } else {
                notify.warning('⚠️ Invitación creada pero NO enviada (falta sesión Google). Notificar manualmente.');
            }

            setIsInviteModalOpen(false);
            setInviteData({ email: '', full_name: '', role: 'seller' });
            fetchPendingInvites();
        } catch (error: any) {
            console.error('Error in handleInviteUser:', error);
            notify.error('Error al procesar invitación: ' + (error.message || 'Error desconocido'));
        } finally {
            setSendingInvite(false);
        }
    };

    const handleCreateQuotationSeller = async () => {
        const normalizedName = additionalSellerName.trim();
        const normalizedEmail = additionalSellerEmail.trim().toLowerCase();

        if (!normalizedName) {
            notify.warning('Debes indicar el nombre del vendedor adicional.');
            return;
        }

        setSavingQuotationSeller(true);
        try {
            const { error } = await supabase
                .from('quotation_sellers')
                .insert({
                    name: normalizedName,
                    email: normalizedEmail || null,
                    active: true,
                    created_by: profile?.id || null,
                    updated_at: new Date().toISOString(),
                });

            if (error) throw error;

            notify.success('Vendedor adicional creado correctamente.');
            setAdditionalSellerName('');
            setAdditionalSellerEmail('');
            setIsInviteModalOpen(false);
            setInviteMode('user');
            await fetchQuotationSellers();
        } catch (error: any) {
            console.error('Error creating quotation seller:', error);
            notify.error(`No se pudo crear el vendedor adicional: ${error.message || 'desconocido'}`);
        } finally {
            setSavingQuotationSeller(false);
        }
    };

    const handleToggleQuotationSeller = async (seller: QuotationSellerRow) => {
        const nextActive = !seller.active;
        const actionLabel = nextActive ? 'reactivar' : 'desactivar';
        if (!await confirmAction(`¿Deseas ${actionLabel} a ${seller.name}?`)) return;

        setTogglingQuotationSellerId(seller.id);
        try {
            const { error } = await supabase
                .from('quotation_sellers')
                .update({
                    active: nextActive,
                    updated_at: new Date().toISOString(),
                })
                .eq('id', seller.id);

            if (error) throw error;
            await fetchQuotationSellers();
        } catch (error: any) {
            console.error('Error toggling quotation seller:', error);
            notify.error(`No se pudo actualizar el vendedor adicional: ${error.message || 'desconocido'}`);
        } finally {
            setTogglingQuotationSellerId(null);
        }
    };

    const sendInvitationEmail = async (invite: InvitePayload): Promise<{ sent: boolean }> => {
        const { data: { session } } = await supabase.auth.getSession();
        if (!session) return { sent: false };

        const companyName = import.meta.env.VITE_COMPANY_NAME || 'Megagen';
        const contactName = invite.full_name?.trim() || invite.email.split('@')[0];
        const subject = `Invitación a ${companyName} CRM 🏥`;
        const message = `Hola ${contactName},\n\nHas sido invitado al CRM de ${companyName} con el rol de ${invite.role.toUpperCase()}.\n\nPara ingresar, simplemente inicia sesión con tu cuenta de Google (${invite.email}) en:\n\n${window.location.origin}/\n\nSaludos,\nEquipo ${companyName}`;

        const utf8Encode = new TextEncoder();
        const subjectEncoded = btoa(String.fromCharCode(...utf8Encode.encode(subject)));
        const rawMimeMessage = [
            `From: ${session?.user.email}`,
            `To: ${invite.email.toLowerCase()}`,
            `Subject: =?utf-8?B?${subjectEncoded}?=`,
            'MIME-Version: 1.0',
            'Content-Type: text/plain; charset="UTF-8"',
            'Content-Transfer-Encoding: 7bit',
            '',
            message
        ].join('\r\n');

        await googleService.fetchGoogleJson('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ raw: btoa(unescape(encodeURIComponent(rawMimeMessage))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') })
        });

        return { sent: true };
    };

    const handleResendInvite = async (invite: InvitePayload) => {
        setResendingInviteEmail(invite.email);
        try {
            const mailResult = await sendInvitationEmail(invite);
            if (mailResult.sent) {
                notify.success(`✅ Invitación reenviada a ${invite.email}.`);
            } else {
                notify.error('⚠️ No se pudo reenviar: falta sesión Google activa. Reconecta Google e intenta nuevamente.');
            }
        } catch (error: any) {
            console.error('Error resending invite:', error);
            notify.error(`❌ Error al reenviar invitación: ${error.message || 'Error desconocido'}`);
        } finally {
            setResendingInviteEmail(null);
        }
    };

    const handleDisableUser = async (id: string, email: string) => {
        if (email === ownerEmail || !await confirmAction(`¿Deshabilitar a ${email}?\n\nEl historial de visitas, pedidos, cotizaciones y tareas se conservará.`)) return;

        try {
            let { error } = await supabase
                .from('profiles')
                .update({ status: 'disabled' })
                .eq('id', id);

            if (error) {
                const legacyRetry = await supabase
                    .from('profiles')
                    .update({ status: 'suspended' } as any)
                    .eq('id', id);
                error = legacyRetry.error;
            }

            if (error) throw error;

            notify.success(`Usuario ${email} deshabilitado correctamente.`);
            fetchUsers();
        } catch (error: any) {
            console.error('Error al deshabilitar usuario:', error);
            notify.error('Error al deshabilitar: ' + error.message);
        }
    };

    const handleDeleteUser = async (user: Profile) => {
        const email = user.email || 'este usuario';
        if (user.id === profile?.id) {
            notify.warning('No puedes eliminar tu propia cuenta mientras tienes una sesión activa.');
            return;
        }

        const confirmed = await confirmAction(
            `¿Eliminar permanentemente a ${email}?\n\nSe eliminará su acceso al CRM. Si el usuario tiene historial operativo asociado, deberás deshabilitarlo para conservar la trazabilidad.`
        );
        if (!confirmed) return;

        setDeletingUserId(user.id);
        try {
            const { error } = await supabase.rpc('delete_crm_user', { p_user_id: user.id });
            if (error) throw error;

            notify.success(`Usuario ${email} eliminado correctamente.`);
            await Promise.all([fetchUsers(), fetchPendingInvites()]);
        } catch (error: any) {
            console.error('Error al eliminar usuario:', error);
            notify.error(`No se pudo eliminar a ${email}: ${error.message || 'Error desconocido'}`);
        } finally {
            setDeletingUserId(null);
        }
    };

    const handleTestGoogleSync = async () => {
        setTestingSync(true);
        try {
            const data = await googleService.fetchGoogleJson<any>('https://www.googleapis.com/calendar/v3/users/me/calendarList');
            console.log("Google Sync Success:", data);
            notify.success(`✅ CONEXIÓN EXITOSA\n\nGoogle Calendar respondió correctamente.\nCalendarios detectados: ${data.items?.length || 0}\n\nLa sincronización está activa.`);
            fetchGoogleStatus();
        } catch (error: any) {
            console.error("Test Error:", error);
            notify.error("❌ ERROR CRÍTICO:\n" + error.message);
        } finally {
            setTestingSync(false);
        }
    };

    const fetchGoogleStatus = async () => {
        setLoadingGoogleStatus(true);
        try {
            const status = await googleService.getConnectionStatus();
            setGoogleStatus(status);
        } catch (error) {
            console.error('Error fetching Google status:', error);
        } finally {
            setLoadingGoogleStatus(false);
        }
    };

    const fetchOrderNotificationSettings = async () => {
        setLoadingOrderNotificationSettings(true);
        try {
            const { data, error } = await supabase
                .from('order_notification_settings')
                .select('*')
                .eq('id', 'default')
                .maybeSingle();

            if (error) throw error;

            const nextSettings: OrderNotificationSettingsRow = data || {
                id: 'default',
                excluded_backoffice_emails: [],
                recipient_emails: [],
                include_backoffice_recipients: true,
                include_seller_cc: true,
                updated_at: new Date().toISOString(),
                updated_by: null
            };

            setOrderNotificationSettings(nextSettings);
            setOrderNotificationRecipientsInput((nextSettings.recipient_emails || []).join('\n'));
        } catch (error) {
            console.error('Error fetching order notification settings:', error);
        } finally {
            setLoadingOrderNotificationSettings(false);
        }
    };

    const fetchClientFollowupSettings = async () => {
        if (!canAccessClientFollowupSettings) return;

        setLoadingClientFollowupSettings(true);
        try {
            const { data, error } = await supabase
                .from('client_followup_settings')
                .select('*')
                .eq('id', 'default')
                .maybeSingle();

            if (error) throw error;

            setClientFollowupSettings(data || {
                id: 'default',
                active_warning_days: 30,
                active_critical_days: 45,
                prospect_warning_days: 30,
                prospect_critical_days: 45,
                pool_reassignment_days: 30,
                quotation_loss_days: 3,
                updated_at: new Date().toISOString(),
                updated_by: null
            });
        } catch (error) {
            console.error('Error fetching client followup settings:', error);
        } finally {
            setLoadingClientFollowupSettings(false);
        }
    };

    const handleSaveClientFollowupSettings = async () => {
        if (!profile?.id) return;

        const activeWarningDays = Math.max(0, Number(clientFollowupSettings.active_warning_days || 0));
        const activeCriticalDays = Math.max(0, Number(clientFollowupSettings.active_critical_days || 0));
        const prospectWarningDays = Math.max(0, Number(clientFollowupSettings.prospect_warning_days || 0));
        const prospectCriticalDays = Math.max(0, Number(clientFollowupSettings.prospect_critical_days || 0));
        const poolReassignmentDays = Math.max(0, Number(clientFollowupSettings.pool_reassignment_days || 0));
        const quotationLossDays = Math.max(1, Number(clientFollowupSettings.quotation_loss_days || 1));

        const payload: Database['public']['Tables']['client_followup_settings']['Insert'] = {
            id: 'default',
            active_warning_days: activeWarningDays,
            active_critical_days: activeCriticalDays,
            prospect_warning_days: prospectWarningDays,
            prospect_critical_days: prospectCriticalDays,
            pool_reassignment_days: poolReassignmentDays,
            quotation_loss_days: quotationLossDays,
            updated_by: profile.id
        };

        if (activeCriticalDays < activeWarningDays) {
            notify.warning('El umbral crítico de clientes activos no puede ser menor que el de riesgo.');
            return;
        }

        if (prospectCriticalDays < prospectWarningDays) {
            notify.warning('El umbral crítico de prospectos no puede ser menor que el de riesgo.');
            return;
        }

        if (quotationLossDays < 1) {
            notify.warning('La cotización perdida automática debe ser de al menos 1 día.');
            return;
        }

        setSavingClientFollowupSettings(true);
        try {
            const { error } = await supabase
                .from('client_followup_settings')
                .upsert(payload, { onConflict: 'id' });

            if (error) throw error;

            notify.success('Configuración de seguimiento de clientes actualizada.');
            await fetchClientFollowupSettings();
        } catch (error: any) {
            console.error('Error saving client followup settings:', error);
            notify.error(`No se pudo guardar la configuración de clientes: ${error.message}`);
        } finally {
            setSavingClientFollowupSettings(false);
        }
    };

    const handleSaveOrderNotificationSettings = async () => {
        if (!profile?.id) return;

        const recipientEmails = parseEmailList(orderNotificationRecipientsInput);
        const invalidEmails = recipientEmails.filter((email) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email));

        if (invalidEmails.length > 0) {
            notify.warning(`Hay correos inválidos en la lista: ${invalidEmails.join(', ')}`);
            return;
        }

        setSavingOrderNotificationSettings(true);
        try {
            const payload: Database['public']['Tables']['order_notification_settings']['Insert'] = {
                id: 'default',
                excluded_backoffice_emails: orderNotificationSettings.excluded_backoffice_emails,
                recipient_emails: recipientEmails,
                include_backoffice_recipients: orderNotificationSettings.include_backoffice_recipients,
                include_seller_cc: orderNotificationSettings.include_seller_cc,
                updated_by: profile.id
            };

            const { error } = await supabase
                .from('order_notification_settings')
                .upsert(payload, { onConflict: 'id' });

            if (error) throw error;

            notify.success('Destinatarios de pedidos actualizados correctamente.');
            await fetchOrderNotificationSettings();
        } catch (error: any) {
            console.error('Error saving order notification settings:', error);
            notify.error(`No se pudo guardar la configuración de destinatarios: ${error.message}`);
        } finally {
            setSavingOrderNotificationSettings(false);
        }
    };

    useEffect(() => {
        if (activeTab === 'integrations') {
            fetchGoogleStatus();
            if (canManageOrderNotifications) fetchOrderNotificationSettings();
        }
        if (activeTab === 'clients') {
            fetchClientFollowupSettings();
        }
    }, [activeTab]);

    useEffect(() => {
        if (!canAccessSettings) return;
        const allowedTabs = {
            users: canAccessUserAdmin,
            permissions: canAccessPermissionMatrix,
            integrations: canAccessIntegrations,
            clients: canAccessClientFollowupSettings
        };
        if (!allowedTabs[activeTab]) {
            const firstAllowed = (Object.keys(allowedTabs) as (keyof typeof allowedTabs)[]).find((tab) => allowedTabs[tab]);
            if (firstAllowed) setActiveTab(firstAllowed);
        }
    }, [activeTab, canAccessSettings, canAccessUserAdmin, canAccessPermissionMatrix, canAccessIntegrations, canAccessClientFollowupSettings]);

    const handleRemoveManualRecipient = (email: string) => {
        const next = configuredManualRecipients.filter((recipient) => recipient !== email);
        setOrderNotificationRecipientsInput(next.join('\n'));
    };

    const handleToggleBackofficeRecipient = (email: string) => {
        setOrderNotificationSettings((prev) => {
            const current = new Set((prev.excluded_backoffice_emails || []).map((item) => item.toLowerCase()));
            if (current.has(email.toLowerCase())) {
                current.delete(email.toLowerCase());
            } else {
                current.add(email.toLowerCase());
            }
            return {
                ...prev,
                excluded_backoffice_emails: Array.from(current),
            };
        });
    };

    if (!profile || !canAccessSettings) return <div className="p-20 text-center font-bold">Acceso Denegado</div>;

    const filteredUsers = users.filter((user) => {
        const isDisabled = ['disabled', 'suspended'].includes((user.status || '').toLowerCase());
        const matchesSearch = (user.email?.toLowerCase() || '').includes(searchTerm.toLowerCase())
            || (user.full_name?.toLowerCase() || '').includes(searchTerm.toLowerCase());
        return matchesSearch && (showDisabledUsers || !isDisabled);
    });

    const editSelectClass = 'bg-gray-50 border-none text-gray-900 text-base md:text-sm rounded-xl focus:ring-2 focus:ring-indigo-500 block w-full p-3 font-bold shadow-sm';

    const renderRoleBadge = (user: Profile) => (
        <span className={`inline-block px-4 py-1.5 rounded-xl text-[10px] font-black uppercase tracking-widest shadow-sm ${normalizeRole(user.role) === 'admin' ? 'bg-indigo-600 text-white' : 'bg-gray-100 text-gray-600'}`}>{normalizeRole(user.role) || 'Sin Rol'}</span>
    );

    const renderStatusBadge = (user: Profile) => (
        <div className="flex items-center gap-2">
            <div className={`h-2 w-2 rounded-full ${user.status === 'active' ? 'bg-emerald-500 animate-pulse' : 'bg-rose-500'}`}></div>
            <span className={`font-black text-[10px] uppercase tracking-widest ${user.status === 'active' ? 'text-emerald-700' : 'text-rose-700'}`}>{user.status || 'Pendiente'}</span>
        </div>
    );

    const renderRoleSelect = () => (
        <select value={tempRole} onChange={(e) => setTempRole(e.target.value)} className={editSelectClass}>
            {roles.map(r => <option key={r} value={r}>{r.charAt(0).toUpperCase() + r.slice(1)}</option>)}
        </select>
    );

    const renderStatusSelect = () => (
        <select value={tempStatus} onChange={(e) => setTempStatus(e.target.value)} className={editSelectClass}>
            <option value="pending">Pendiente</option>
            <option value="active">Activo</option>
            <option value="disabled">Deshabilitado</option>
            <option value="suspended">Suspendido (Legacy)</option>
        </select>
    );

    const renderSupervisorSelect = (user: Profile) => (
        <select
            value={tempSupervisor || ''}
            onChange={(e) => setTempSupervisor(e.target.value || null)}
            className={editSelectClass}
        >
            <option value="">Sin Supervisor</option>
            {users.filter(u => u.id !== user.id && (u.role === 'jefe' || normalizeRole(u.role) === 'admin')).map(u => (
                <option key={u.id} value={u.id}>{u.full_name || u.email}</option>
            ))}
        </select>
    );

    const renderMaxDiscountInput = () => (
        <div className="relative">
            <input
                type="number"
                min={0}
                max={100}
                step="0.5"
                inputMode="decimal"
                value={tempMaxDiscount}
                onChange={(e) => setTempMaxDiscount(e.target.value)}
                placeholder="Libre"
                className={`${editSelectClass} pr-8`}
                title="Descuento máximo que puede aprobar. Vacío = sin tope."
            />
            <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs font-bold text-gray-400">%</span>
        </div>
    );

    const getMaxDiscountLabel = (user: Profile) =>
        user.max_discount_approval_pct == null ? 'Libre' : `${Number(user.max_discount_approval_pct).toLocaleString('es-CL', { maximumFractionDigits: 2 })}%`;

    const getSupervisorLabel = (user: Profile) => {
        const supervisor = users.find(u => u.id === user.supervisor_id);
        return supervisor?.full_name || supervisor?.email || '-';
    };

    // En móvil (asButtons) las acciones se muestran como botones táctiles en grilla;
    // en escritorio como enlaces compactos dentro de la fila de la tabla.
    const renderUserActionButtons = (user: Profile, asButtons: boolean) => {
        const base = asButtons
            ? 'flex items-center justify-center gap-1.5 rounded-xl py-3 disabled:cursor-not-allowed disabled:opacity-30'
            : 'flex items-center gap-1.5 disabled:cursor-not-allowed disabled:opacity-30';
        return (
            <>
                <button
                    onClick={(e) => {
                        e.stopPropagation();
                        setEditingId(user.id);
                        setTempRole(normalizeRole(user.role) || 'seller');
                        setTempStatus(user.status || 'active');
                        setTempSupervisor(user.supervisor_id || null);
                        setTempMaxDiscount(user.max_discount_approval_pct == null ? '' : String(user.max_discount_approval_pct));
                    }}
                    disabled={user.email === ownerEmail}
                    className={`${base} text-indigo-600 hover:text-indigo-800 ${asButtons ? 'bg-indigo-50' : 'order-last'}`}
                >
                    <Edit size={14} />
                    <span className="text-[10px] font-black uppercase tracking-widest">Editar</span>
                </button>
                {canAccessPermissionMatrix && (
                    <button
                        type="button"
                        onClick={() => setPermissionsUser(user)}
                        className={`${base} text-indigo-600 hover:text-indigo-800 ${asButtons ? 'bg-indigo-50' : ''}`}
                        title="Dar o quitar permisos puntuales a esta persona"
                    >
                        <Shield size={15} />
                        <span className="text-[10px] font-black uppercase tracking-widest">Permisos</span>
                    </button>
                )}
                <button
                    type="button"
                    onClick={() => void handleDisableUser(user.id, user.email || '')}
                    disabled={user.email === ownerEmail || user.id === profile?.id || ['disabled', 'suspended'].includes((user.status || '').toLowerCase())}
                    className={`${base} text-amber-600 hover:text-amber-800 ${asButtons ? 'bg-amber-50' : ''}`}
                    title="Deshabilitar usuario y ocultarlo de los listados"
                >
                    <Ban size={15} />
                    <span className="text-[10px] font-black uppercase tracking-widest">Deshabilitar</span>
                </button>
                <button
                    type="button"
                    onClick={() => void handleDeleteUser(user)}
                    disabled={user.email === ownerEmail || user.id === profile?.id || deletingUserId === user.id}
                    className={`${base} text-rose-600 hover:text-rose-800 ${asButtons ? 'bg-rose-50' : ''}`}
                    title="Eliminar usuario permanentemente"
                >
                    <Trash2 size={15} />
                    <span className="text-[10px] font-black uppercase tracking-widest">{deletingUserId === user.id ? 'Eliminando...' : 'Eliminar'}</span>
                </button>
            </>
        );
    };

    return (
        <div className="w-full mx-auto space-y-6 sm:space-y-8 pb-20">
            <div className="flex flex-col gap-4 xl:flex-row xl:items-end xl:justify-between">
                <div className="min-w-0">
                    <h2 className="text-2xl sm:text-4xl font-black text-gray-900 tracking-tight">Configuración Global</h2>
                    <p className="text-gray-400 font-medium mt-1 text-sm sm:text-lg">
                        {canAccessUserAdmin
                            ? 'Control maestro de accesos y permisos'
                            : 'Integraciones operativas para correo, Google y órdenes de compra'}
                    </p>
                </div>
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                    <div className="flex bg-gray-100 p-1.5 rounded-2xl overflow-x-auto no-scrollbar">
                        {canAccessUserAdmin && (
                            <button onClick={() => setActiveTab('users')} className={`shrink-0 flex-1 sm:flex-none px-4 sm:px-6 py-2.5 rounded-xl text-sm sm:text-base font-bold whitespace-nowrap transition-all ${activeTab === 'users' ? 'bg-white text-indigo-600 shadow-sm' : 'text-gray-400 hover:text-gray-600'}`}>Usuarios</button>
                        )}
                        {canAccessPermissionMatrix && (
                            <button onClick={() => setActiveTab('permissions')} className={`shrink-0 flex-1 sm:flex-none px-4 sm:px-6 py-2.5 rounded-xl text-sm sm:text-base font-bold whitespace-nowrap transition-all ${activeTab === 'permissions' ? 'bg-white text-indigo-600 shadow-sm' : 'text-gray-400 hover:text-gray-600'}`}>Roles</button>
                        )}
                        {canAccessIntegrations && (
                            <button onClick={() => setActiveTab('integrations')} className={`shrink-0 flex-1 sm:flex-none px-4 sm:px-6 py-2.5 rounded-xl text-sm sm:text-base font-bold whitespace-nowrap transition-all ${activeTab === 'integrations' ? 'bg-white text-indigo-600 shadow-sm' : 'text-gray-400 hover:text-gray-600'}`}>Integraciones</button>
                        )}
                        {canAccessClientFollowupSettings && (
                            <button onClick={() => setActiveTab('clients')} className={`shrink-0 flex-1 sm:flex-none px-4 sm:px-6 py-2.5 rounded-xl text-sm sm:text-base font-bold whitespace-nowrap transition-all ${activeTab === 'clients' ? 'bg-white text-indigo-600 shadow-sm' : 'text-gray-400 hover:text-gray-600'}`}>Flujo Venta</button>
                        )}
                    </div>
                    {canAccessUserAdmin && (
                        <div className="grid grid-cols-2 gap-3 sm:flex">
                            <button
                                onClick={() => {
                                    setInviteMode('additional_seller');
                                    setIsInviteModalOpen(true);
                                }}
                                className="px-4 sm:px-6 py-3 sm:py-2.5 bg-indigo-600 text-white rounded-xl text-sm sm:text-base font-bold hover:bg-indigo-700 transition-all shadow-lg flex items-center justify-center gap-2 whitespace-nowrap"
                            >
                                <User size={16} /> <span className="sm:hidden">Vendedor</span><span className="hidden sm:inline">Vendedor Adicional</span>
                            </button>
                            <button
                                onClick={() => {
                                    setInviteMode('user');
                                    setIsInviteModalOpen(true);
                                }}
                                className="px-4 sm:px-6 py-3 sm:py-2.5 bg-gray-900 text-white rounded-xl text-sm sm:text-base font-bold hover:bg-black transition-all shadow-lg flex items-center justify-center gap-2 whitespace-nowrap"
                            >
                                <User size={16} /> Invitar
                            </button>
                        </div>
                    )}
                </div>
            </div>

            {activeTab === 'users' && canAccessUserAdmin ? (
                <div className="bg-white rounded-3xl sm:rounded-[2.5rem] shadow-xl border border-gray-100 overflow-hidden">
                    <div className="p-4 sm:p-8 border-b border-gray-100 flex flex-col gap-4 lg:flex-row lg:justify-between lg:items-center bg-white/50 backdrop-blur-md">
                        <h3 className="text-xl sm:text-2xl font-black text-gray-800 flex items-center gap-3"><User className="text-indigo-600" /> Miembros del Equipo</h3>
                        <div className="flex flex-col-reverse gap-3 sm:flex-row sm:items-center">
                            <button
                                type="button"
                                onClick={() => setShowDisabledUsers((current) => !current)}
                                className={`rounded-xl px-4 py-3 text-[10px] font-black uppercase tracking-widest whitespace-nowrap transition-colors ${showDisabledUsers ? 'bg-amber-100 text-amber-800' : 'bg-gray-100 text-gray-500 hover:bg-gray-200'}`}
                            >
                                {showDisabledUsers ? 'Ocultar deshabilitados' : 'Ver deshabilitados'}
                            </button>
                            <div className="relative w-full sm:w-80 lg:w-96">
                                <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400" size={20} />
                                <input type="text" placeholder="Buscar por email o nombre..." value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)} className="w-full pl-12 pr-4 py-3 bg-gray-50 border-none rounded-xl text-base sm:text-sm font-medium focus:ring-2 focus:ring-indigo-500 shadow-inner" />
                            </div>
                        </div>
                    </div>

                    {/* Vista móvil: tarjetas */}
                    <div className="md:hidden divide-y divide-gray-100">
                        {loading ? (
                            <p className="p-10 text-center text-gray-400 font-bold uppercase tracking-widest animate-pulse">Sincronizando...</p>
                        ) : filteredUsers.length === 0 ? (
                            <p className="p-10 text-center text-gray-400 font-bold">Sin resultados.</p>
                        ) : (
                            filteredUsers.map(user => (
                                <div key={user.id} className="p-4 space-y-4">
                                    <div className="flex items-start gap-3">
                                        <div className="h-11 w-11 shrink-0 rounded-2xl bg-indigo-100 flex items-center justify-center text-indigo-700 font-black text-lg shadow-inner">{user.email?.charAt(0).toUpperCase()}</div>
                                        <div className="min-w-0 flex-1">
                                            <p className="font-black text-gray-900 leading-tight break-all">{user.email}</p>
                                            <p className="text-xs text-gray-400 font-bold mt-0.5 truncate">{user.full_name || 'Nombre no definido'}</p>
                                            {editingId !== user.id && (
                                                <div className="mt-2 flex flex-wrap items-center gap-2">
                                                    {renderRoleBadge(user)}
                                                    {renderStatusBadge(user)}
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                    {editingId === user.id ? (
                                        <div className="space-y-3">
                                            <label className="block">
                                                <span className="mb-1 block text-[10px] font-black uppercase tracking-widest text-gray-400">Rol</span>
                                                {renderRoleSelect()}
                                            </label>
                                            <label className="block">
                                                <span className="mb-1 block text-[10px] font-black uppercase tracking-widest text-gray-400">Estado</span>
                                                {renderStatusSelect()}
                                            </label>
                                            <label className="block">
                                                <span className="mb-1 block text-[10px] font-black uppercase tracking-widest text-gray-400">Supervisor / Jefe</span>
                                                {renderSupervisorSelect(user)}
                                            </label>
                                            <label className="block">
                                                <span className="mb-1 block text-[10px] font-black uppercase tracking-widest text-gray-400">Tope aprobación descuento (vacío = libre)</span>
                                                {renderMaxDiscountInput()}
                                            </label>
                                            <div className="grid grid-cols-2 gap-3 pt-1">
                                                <button onClick={() => setEditingId(null)} className="py-3 rounded-xl bg-gray-100 text-gray-500 font-black text-[10px] uppercase tracking-widest">Cancelar</button>
                                                <button onClick={() => handleSave(user.id)} className="py-3 bg-indigo-600 text-white rounded-xl font-black text-[10px] uppercase tracking-widest shadow-lg shadow-indigo-100 flex items-center justify-center gap-2 active:scale-95 transition-all"><Save size={14} /> Guardar</button>
                                            </div>
                                        </div>
                                    ) : (
                                        <>
                                            <p className="text-xs font-bold text-gray-500">
                                                <span className="text-gray-400">Supervisor: </span>{getSupervisorLabel(user)}
                                            </p>
                                            <p className="text-xs font-bold text-gray-500">
                                                <span className="text-gray-400">Tope aprob. descuento: </span>{getMaxDiscountLabel(user)}
                                            </p>
                                            <div className="grid grid-cols-2 gap-2">
                                                {renderUserActionButtons(user, true)}
                                            </div>
                                        </>
                                    )}
                                </div>
                            ))
                        )}
                    </div>

                    <div className="hidden md:block overflow-x-auto">
                        <table className="w-full">
                            <thead className="bg-gray-50/50">
                                <tr>
                                    <th className="px-8 py-4 text-left text-xs font-black text-gray-400 uppercase tracking-widest">Perfil</th>
                                    <th className="px-8 py-4 text-left text-xs font-black text-gray-400 uppercase tracking-widest">Rol</th>
                                    <th className="px-8 py-4 text-left text-xs font-black text-gray-400 uppercase tracking-widest">Estado</th>
                                    <th className="px-8 py-4 text-left text-xs font-black text-gray-400 uppercase tracking-widest">Supervisor / Jefe</th>
                                    <th className="px-8 py-4 text-left text-xs font-black text-gray-400 uppercase tracking-widest" title="Descuento máximo que puede aprobar">Tope Desc.</th>
                                    <th className="px-8 py-4 text-right text-xs font-black text-gray-400 uppercase tracking-widest">Acciones</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-100">
                                {loading ? (
                                    <tr><td colSpan={6} className="p-20 text-center text-gray-400 font-bold uppercase tracking-widest animate-pulse">Sincronizando...</td></tr>
                                ) : filteredUsers.length === 0 ? (
                                    <tr><td colSpan={6} className="p-20 text-center text-gray-400 font-bold">Sin resultados.</td></tr>
                                ) : (
                                    filteredUsers.map(user => (
                                        <tr key={user.id} className="hover:bg-gray-50/50 transition-colors group">
                                            <td className="px-8 py-6">
                                                <div className="flex items-center gap-4">
                                                    <div className="h-12 w-12 rounded-2xl bg-indigo-100 flex items-center justify-center text-indigo-700 font-black text-xl shadow-inner group-hover:scale-110 transition-all">{user.email?.charAt(0).toUpperCase()}</div>
                                                    <div>
                                                        <p className="font-black text-gray-900 leading-tight">{user.email}</p>
                                                        <p className="text-xs text-gray-400 font-bold mt-0.5">{user.full_name || 'Nombre no definido'}</p>
                                                    </div>
                                                </div>
                                            </td>
                                            <td className="px-8 py-6">
                                                {editingId === user.id ? renderRoleSelect() : renderRoleBadge(user)}
                                            </td>
                                            <td className="px-8 py-6">
                                                {editingId === user.id ? renderStatusSelect() : renderStatusBadge(user)}
                                            </td>
                                            <td className="px-8 py-6">
                                                {editingId === user.id ? renderSupervisorSelect(user) : (
                                                    <span className="text-xs font-bold text-gray-500">{getSupervisorLabel(user)}</span>
                                                )}
                                            </td>
                                            <td className="px-8 py-6 w-32">
                                                {editingId === user.id ? renderMaxDiscountInput() : (
                                                    <span className={`text-xs font-bold ${user.max_discount_approval_pct == null ? 'text-gray-400' : 'text-amber-700'}`}>{getMaxDiscountLabel(user)}</span>
                                                )}
                                            </td>
                                            <td className="px-8 py-6 text-right">
                                                {editingId === user.id ? (
                                                    <div className="flex justify-end gap-3">
                                                        <button onClick={() => setEditingId(null)} className="px-4 py-2 text-gray-400 hover:text-gray-600 font-black text-[10px] uppercase tracking-widest">Cancelar</button>
                                                        <button onClick={() => handleSave(user.id)} className="px-6 py-2 bg-indigo-600 text-white rounded-xl font-black text-[10px] uppercase tracking-widest shadow-lg shadow-indigo-100 flex items-center gap-2 hover:bg-indigo-700 active:scale-95 transition-all"><Save size={14} /> Guardar</button>
                                                    </div>
                                                ) : (
                                                    <div className="flex flex-wrap justify-end items-center gap-x-4 gap-y-2">
                                                        {renderUserActionButtons(user, false)}
                                                    </div>
                                                )}
                                            </td>
                                        </tr>
                                    ))
                                )}
                            </tbody>
                        </table>
                    </div>

                    {/* Pending Invitations Section */}
                    {pendingInvites.length > 0 && (
                        <div className="border-t border-gray-100">
                            <div className="p-4 sm:p-8 bg-orange-50/30">
                                <h3 className="text-lg sm:text-xl font-black text-gray-800 flex items-center gap-3 mb-6">
                                    <span className="bg-orange-100 text-orange-600 p-2 rounded-lg"><User size={20} /></span>
                                    Invitaciones Pendientes
                                    <span className="text-xs bg-orange-200 text-orange-800 px-2 py-1 rounded-md font-bold">{pendingInvites.length}</span>
                                </h3>
                                <div className="space-y-3">
                                    {pendingInvites.map((invite: any) => (
                                        <div key={invite.email} className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between bg-white p-4 rounded-2xl border border-orange-100 shadow-sm">
                                            <div className="flex items-center gap-4 min-w-0">
                                                <div className="h-10 w-10 shrink-0 rounded-full bg-orange-100 flex items-center justify-center text-orange-600 font-bold">
                                                    {invite.email[0].toUpperCase()}
                                                </div>
                                                <div className="min-w-0">
                                                    <p className="font-bold text-gray-900 break-all">{invite.email}</p>
                                                    <p className="text-xs text-orange-400 font-medium">Esperando registro (Rol: {invite.role})</p>
                                                </div>
                                            </div>
                                            <div className="flex items-center justify-end gap-2">
                                                <button
                                                    onClick={() => handleResendInvite({
                                                        email: invite.email,
                                                        full_name: invite.full_name || null,
                                                        role: invite.role || 'seller'
                                                    })}
                                                    disabled={resendingInviteEmail === invite.email}
                                                    className="text-indigo-600 hover:text-indigo-700 px-3 py-2 hover:bg-indigo-50 rounded-lg transition-all font-black text-[10px] uppercase tracking-widest flex items-center gap-2 disabled:opacity-40"
                                                >
                                                    <Mail size={14} />
                                                    {resendingInviteEmail === invite.email ? 'Enviando...' : 'Reenviar'}
                                                </button>
                                                <button
                                                    onClick={async () => {
                                                        if (await confirmAction(`¿Eliminar invitación para ${invite.email}?`)) {
                                                            await supabase.from('user_whitelist').delete().eq('email', invite.email);
                                                            fetchPendingInvites();
                                                        }
                                                    }}
                                                    className="text-gray-300 hover:text-red-500 p-2 hover:bg-red-50 rounded-lg transition-all"
                                                >
                                                    <Trash2 size={16} />
                                                </button>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        </div>
                    )}

                    <div className="border-t border-gray-100">
                        <div className="p-4 sm:p-8 bg-indigo-50/30">
                            <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between mb-6">
                                <div>
                                    <h3 className="text-lg sm:text-xl font-black text-gray-800 flex items-center gap-3">
                                        <span className="bg-indigo-100 text-indigo-600 p-2 rounded-lg"><User size={20} /></span>
                                        Vendedores Adicionales
                                    </h3>
                                    <p className="mt-2 text-sm font-medium text-gray-500">
                                        Vendedores permanentes sin acceso al CRM. Quedan disponibles para seleccionarlos en cotizaciones.
                                    </p>
                                </div>
                                <button
                                    onClick={() => {
                                        setInviteMode('additional_seller');
                                        setIsInviteModalOpen(true);
                                    }}
                                    className="rounded-2xl bg-indigo-600 px-5 py-3 text-xs font-black uppercase tracking-widest text-white shadow-lg shadow-indigo-100 hover:bg-indigo-700"
                                >
                                    Crear vendedor adicional
                                </button>
                            </div>

                            {loadingQuotationSellers ? (
                                <div className="rounded-2xl bg-white p-8 text-center text-sm font-bold text-gray-400">
                                    Cargando vendedores adicionales...
                                </div>
                            ) : quotationSellers.length === 0 ? (
                                <div className="rounded-2xl bg-white p-8 text-center text-sm font-bold text-gray-400">
                                    Aún no hay vendedores adicionales creados.
                                </div>
                            ) : (
                                <div className="space-y-3">
                                    {quotationSellers.map((seller) => (
                                        <div key={seller.id} className="flex flex-col gap-4 rounded-2xl border border-indigo-100 bg-white p-4 shadow-sm md:flex-row md:items-center md:justify-between">
                                            <div className="min-w-0">
                                                <p className="font-black text-gray-900">{seller.name}</p>
                                                <p className="text-xs font-medium text-gray-500 break-all">{seller.email || 'Sin correo registrado'}</p>
                                            </div>
                                            <div className="flex items-center justify-between gap-3 md:justify-end">
                                                <span className={`rounded-full px-3 py-1 text-[10px] font-black uppercase tracking-widest ${seller.active ? 'bg-emerald-100 text-emerald-700' : 'bg-gray-100 text-gray-500'}`}>
                                                    {seller.active ? 'Activo' : 'Inactivo'}
                                                </span>
                                                <button
                                                    onClick={() => void handleToggleQuotationSeller(seller)}
                                                    disabled={togglingQuotationSellerId === seller.id}
                                                    className={`rounded-xl px-4 py-2 text-[10px] font-black uppercase tracking-widest transition-all ${
                                                        seller.active
                                                            ? 'bg-amber-100 text-amber-700 hover:bg-amber-200'
                                                            : 'bg-emerald-100 text-emerald-700 hover:bg-emerald-200'
                                                    } disabled:opacity-50`}
                                                >
                                                    {togglingQuotationSellerId === seller.id
                                                        ? 'Guardando...'
                                                        : seller.active
                                                            ? 'Desactivar'
                                                            : 'Reactivar'}
                                                </button>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            ) : activeTab === 'permissions' && canAccessPermissionMatrix ? (
                <div className="bg-white rounded-3xl sm:rounded-[2.5rem] shadow-xl border border-gray-100 overflow-hidden">
                    <div className="p-4 sm:p-8 border-b border-gray-100 flex flex-col gap-4 sm:flex-row sm:justify-between sm:items-center bg-gray-50/30">
                        <div>
                            <h3 className="text-xl sm:text-2xl font-black text-gray-800 flex items-center gap-3"><Shield className="text-indigo-600" /> Matriz de Permisos</h3>
                            <p className="text-sm text-gray-400 font-bold mt-1 uppercase tracking-wider">Configura qué puede hacer cada perfil</p>
                        </div>
                        <button
                            onClick={handleSaveRolePermissions}
                            disabled={savingPerms}
                            className={`px-8 py-4 rounded-2xl font-black text-xs uppercase tracking-widest shadow-xl flex items-center justify-center gap-2 transition-all ${savingPerms ? 'bg-gray-200 text-gray-400' : 'bg-indigo-600 text-white hover:bg-indigo-700 active:scale-95'}`}
                        >
                            {savingPerms ? 'Sincronizando...' : <><Save size={16} /> Aplicar Cambios</>}
                        </button>
                    </div>

                    <p className="px-4 pt-3 text-[11px] font-bold text-gray-400 md:hidden">Desliza horizontalmente para ver todos los roles →</p>
                    <div className="overflow-x-auto p-2 sm:p-4">
                        <table className="w-full border-separate border-spacing-1 sm:border-spacing-2">
                            <thead>
                                <tr>
                                    <th className="sticky left-0 z-10 p-3 sm:p-4 text-left text-xs font-black text-gray-400 uppercase tracking-widest bg-gray-50 rounded-xl min-w-[150px]">Módulo / Capacidad</th>
                                    {roles.map(role => (
                                        <th key={role} className="p-2 sm:p-4 text-center text-[10px] font-black uppercase tracking-widest bg-gray-50 rounded-xl min-w-[72px] sm:min-w-[120px]">
                                            <span className={role === 'admin' ? 'text-indigo-600' : 'text-gray-600'}>
                                                {role === 'admin' ? 'Admin (Fijo)' : role}
                                            </span>
                                        </th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody>
                                {PERMISSION_MODULES.map(module => (
                                    <React.Fragment key={module.id}>
                                    <tr>
                                        <td colSpan={roles.length + 1} className="px-3 sm:px-6 pt-6 sm:pt-8 pb-2 text-xs font-black uppercase tracking-[0.2em] text-indigo-600">{module.label}</td>
                                    </tr>
                                {permissionList.filter(perm => perm.module === module.id).map(perm => (
                                    <tr key={perm.key} className="group hover:bg-gray-50/50 transition-colors">
                                        <td className="sticky left-0 z-10 bg-white p-3 sm:p-6 min-w-[150px]">
                                            <p className="font-black text-gray-800 text-sm leading-tight sm:leading-none">{perm.label}</p>
                                            <p className="text-[10px] text-gray-400 font-bold mt-1.5 leading-tight">{perm.desc}</p>
                                        </td>
                                        {roles.map(role => {
                                            const isActive = role === 'admin' || (rolePerms[role] || []).includes(perm.key);
                                            return (
                                                <td key={role} className="p-1 sm:p-4 text-center">
                                                    <button
                                                        onClick={() => handleTogglePermission(role, perm.key)}
                                                        disabled={role === 'admin'}
                                                        className={`mx-auto w-10 h-10 sm:w-12 sm:h-12 rounded-xl sm:rounded-2xl flex items-center justify-center transition-all ${isActive
                                                            ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-100 scale-105'
                                                            : 'bg-gray-100 text-gray-300 hover:bg-gray-200'
                                                            } ${role === 'admin' ? 'cursor-default opacity-80' : ''}`}
                                                    >
                                                        {isActive ? <CheckCircle size={20} /> : <Ban size={20} />}
                                                    </button>
                                                </td>
                                            );
                                        })}
                                    </tr>
                                ))}
                                    </React.Fragment>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            ) : activeTab === 'clients' && canAccessClientFollowupSettings ? (
                <div className="bg-white rounded-3xl sm:rounded-[2.5rem] shadow-xl border border-gray-100 overflow-hidden">
                    <div className="p-4 sm:p-8 border-b border-gray-100">
                        <h3 className="text-xl sm:text-2xl font-black text-gray-800 flex items-center gap-3"><AlertTriangle className="text-indigo-600" /> Flujo de Venta</h3>
                        <p className="mt-2 text-sm font-medium text-gray-500">
                            Define cuándo una cotización se pierde automáticamente y cuándo un prospecto o cliente activo pasa a riesgoso o crítico por falta de gestión comercial.
                            La actividad considera visitas, cotizaciones, pedidos, llamadas, WhatsApp y correos.
                        </p>
                    </div>

                    <div className="grid grid-cols-1 gap-4 sm:gap-8 p-4 sm:p-8 lg:grid-cols-3">
                        <div className="space-y-4 rounded-3xl border border-rose-100 bg-rose-50/60 p-6">
                            <h4 className="text-lg font-black text-rose-900">Cotizaciones</h4>
                            <div>
                                <label className="mb-2 block text-xs font-black uppercase tracking-[0.2em] text-rose-700">Pasa a pérdida desde (días)</label>
                                <input
                                    type="number"
                                    min="1"
                                    value={clientFollowupSettings.quotation_loss_days}
                                    onChange={(event) => setClientFollowupSettings((prev) => ({ ...prev, quotation_loss_days: Number(event.target.value) || 1 }))}
                                    disabled={loadingClientFollowupSettings}
                                    className="w-full rounded-2xl border border-rose-200 bg-white px-4 py-3 font-bold text-slate-800 outline-none focus:border-rose-400"
                                />
                                <p className="mt-2 text-xs font-medium text-rose-800">
                                    Si una cotización enviada sigue sin movimiento ni pedido dentro de este plazo, el embudo la pasa automáticamente a cierre perdido.
                                </p>
                            </div>
                        </div>

                        <div className="space-y-4 rounded-3xl border border-amber-100 bg-amber-50/60 p-6">
                            <h4 className="text-lg font-black text-amber-900">Prospectos</h4>
                            <div>
                                <label className="mb-2 block text-xs font-black uppercase tracking-[0.2em] text-amber-700">Riesgo desde (días)</label>
                                <input
                                    type="number"
                                    min="0"
                                    value={clientFollowupSettings.prospect_warning_days}
                                    onChange={(event) => setClientFollowupSettings((prev) => ({ ...prev, prospect_warning_days: Number(event.target.value) || 0 }))}
                                    disabled={loadingClientFollowupSettings}
                                    className="w-full rounded-2xl border border-amber-200 bg-white px-4 py-3 font-bold text-slate-800 outline-none focus:border-amber-400"
                                />
                            </div>
                            <div>
                                <label className="mb-2 block text-xs font-black uppercase tracking-[0.2em] text-amber-700">Crítico desde (días)</label>
                                <input
                                    type="number"
                                    min="0"
                                    value={clientFollowupSettings.prospect_critical_days}
                                    onChange={(event) => setClientFollowupSettings((prev) => ({ ...prev, prospect_critical_days: Number(event.target.value) || 0 }))}
                                    disabled={loadingClientFollowupSettings}
                                    className="w-full rounded-2xl border border-amber-200 bg-white px-4 py-3 font-bold text-slate-800 outline-none focus:border-amber-400"
                                />
                            </div>
                            <div>
                                <label className="mb-2 block text-xs font-black uppercase tracking-[0.2em] text-amber-700">Mover al pool desde (días)</label>
                                <input
                                    type="number"
                                    min="0"
                                    value={clientFollowupSettings.pool_reassignment_days}
                                    onChange={(event) => setClientFollowupSettings((prev) => ({ ...prev, pool_reassignment_days: Number(event.target.value) || 0 }))}
                                    disabled={loadingClientFollowupSettings}
                                    className="w-full rounded-2xl border border-amber-200 bg-white px-4 py-3 font-bold text-slate-800 outline-none focus:border-amber-400"
                                />
                                <p className="mt-2 text-xs font-medium text-amber-800">Prospectos sin actividad comercial por este plazo entran al pool de recuperación.</p>
                            </div>
                        </div>

                        <div className="space-y-4 rounded-3xl border border-indigo-100 bg-indigo-50/60 p-6">
                            <h4 className="text-lg font-black text-indigo-900">Clientes Activos</h4>
                            <div>
                                <label className="mb-2 block text-xs font-black uppercase tracking-[0.2em] text-indigo-700">Riesgo desde (días)</label>
                                <input
                                    type="number"
                                    min="0"
                                    value={clientFollowupSettings.active_warning_days}
                                    onChange={(event) => setClientFollowupSettings((prev) => ({ ...prev, active_warning_days: Number(event.target.value) || 0 }))}
                                    disabled={loadingClientFollowupSettings}
                                    className="w-full rounded-2xl border border-indigo-200 bg-white px-4 py-3 font-bold text-slate-800 outline-none focus:border-indigo-400"
                                />
                            </div>
                            <div>
                                <label className="mb-2 block text-xs font-black uppercase tracking-[0.2em] text-indigo-700">Crítico desde (días)</label>
                                <input
                                    type="number"
                                    min="0"
                                    value={clientFollowupSettings.active_critical_days}
                                    onChange={(event) => setClientFollowupSettings((prev) => ({ ...prev, active_critical_days: Number(event.target.value) || 0 }))}
                                    disabled={loadingClientFollowupSettings}
                                    className="w-full rounded-2xl border border-indigo-200 bg-white px-4 py-3 font-bold text-slate-800 outline-none focus:border-indigo-400"
                                />
                                <p className="mt-2 text-xs font-medium text-indigo-800">Si un cliente activo no recibe gestión comercial dentro de este plazo, se marcará como crítico.</p>
                            </div>
                            <div className="rounded-2xl border border-indigo-100 bg-white/80 p-4 text-xs font-medium text-slate-600">
                                Actividad comercial considerada: última visita, última cotización, último pedido, última llamada, último WhatsApp o último correo, lo que sea más reciente.
                            </div>
                        </div>
                    </div>

                    <div className="flex justify-end border-t border-gray-100 p-4 sm:p-8">
                        <button
                            onClick={() => void handleSaveClientFollowupSettings()}
                            disabled={savingClientFollowupSettings || loadingClientFollowupSettings}
                            className="w-full sm:w-auto rounded-2xl bg-indigo-600 px-6 py-3 font-black text-white shadow-lg shadow-indigo-100 disabled:opacity-60"
                        >
                            {savingClientFollowupSettings ? 'Guardando...' : 'Guardar configuración'}
                        </button>
                    </div>
                </div>
            ) : (
                // NEW: Integrations Tab
                <div className="bg-white rounded-3xl sm:rounded-[2.5rem] shadow-xl border border-gray-100 overflow-hidden p-4 sm:p-8 space-y-6 sm:space-y-8">
                    <div>
                        <h3 className="text-xl sm:text-2xl font-black text-gray-800 flex items-center gap-3">Integraciones & Diagnóstico</h3>
                        <p className="text-sm text-gray-400 font-bold mt-1 uppercase tracking-wider">Verifica el estado de tus conexiones externas</p>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                        {/* Google Workspace Card */}
                        <div className="bg-white rounded-3xl border border-gray-100 p-5 sm:p-8 shadow-sm hover:shadow-md transition-shadow min-w-0">
                            <div className="flex items-center gap-4 mb-6">
                                <div className="w-12 h-12 sm:w-16 sm:h-16 shrink-0 bg-blue-50 text-blue-600 rounded-2xl flex items-center justify-center font-bold text-2xl">
                                    G
                                </div>
                                <div>
                                    <h4 className="text-lg font-black text-gray-900">Google Workspace</h4>
                                    <p className="text-xs text-gray-500 font-medium">Sincronización de eventos, correo y órdenes de compra</p>
                                </div>
                            </div>

                            <div className="bg-gray-50 rounded-2xl p-4 sm:p-6 mb-6">
                                <p className="text-sm text-gray-600 font-medium leading-relaxed">
                                    Verifica si el sistema tiene permiso para leer y escribir en Google Calendar y Gmail. Si falta un refresh token, usa reconexión explícita sin cerrar sesión.
                                </p>
                            </div>

                            <div className="rounded-2xl border border-gray-100 p-4 mb-4 space-y-2">
                                <p className="text-[10px] uppercase tracking-widest font-black text-gray-400">Estado Google</p>
                                {loadingGoogleStatus ? (
                                    <p className="text-sm font-bold text-gray-500">Consultando conexión...</p>
                                ) : googleStatus ? (
                                    <>
                                        <p className={`text-sm font-black ${googleStatus.needsReconnect ? 'text-amber-600' : 'text-emerald-600'}`}>
                                            {googleStatus.needsReconnect ? 'Reconexión requerida' : 'Renovación automática activa'}
                                        </p>
                                        <p className="text-xs text-gray-500 font-medium">
                                            Cuenta: {googleStatus.googleEmail || profile?.email || 'Sin cuenta'}
                                        </p>
                                        {googleStatus.lastRefreshAt && (
                                            <p className="text-xs text-gray-500 font-medium">
                                                Última renovación: {new Date(googleStatus.lastRefreshAt).toLocaleString('es-CL')}
                                            </p>
                                        )}
                                        {googleStatus.lastError && (
                                            <p className="text-xs text-rose-600 font-bold">
                                                Último error: {googleStatus.lastError}
                                            </p>
                                        )}
                                    </>
                                ) : (
                                    <p className="text-sm font-bold text-gray-500">Sin diagnóstico disponible.</p>
                                )}
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                <button
                                    onClick={handleTestGoogleSync}
                                    disabled={testingSync}
                                    className={`w-full py-4 rounded-xl font-black text-sm uppercase tracking-widest shadow-lg transition-all flex items-center justify-center gap-2
                                    ${testingSync ? 'bg-gray-100 text-gray-400 cursor-wait' : 'bg-indigo-600 text-white hover:bg-indigo-700 active:scale-95 shadow-indigo-200'}`}
                                >
                                    {testingSync ? 'Verificando...' : 'Probar Conexión'}
                                </button>
                                <button
                                    onClick={() => void googleService.startReconnect()}
                                    className="w-full py-4 rounded-xl font-black text-sm uppercase tracking-widest border border-gray-200 text-gray-700 hover:bg-gray-50 transition-all"
                                >
                                    Reconectar Google
                                </button>
                            </div>

                            <p className="text-[11px] text-gray-400 font-medium">
                                Para ver calendarios ajenos, Google Workspace debe compartir esos calendarios corporativos con jefes o admins.
                            </p>
                        </div>

                        {canManageOrderNotifications && (
                        <div className="bg-white rounded-3xl border border-gray-100 p-5 sm:p-8 shadow-sm hover:shadow-md transition-shadow min-w-0">
                            <div className="flex items-center gap-4 mb-6">
                                <div className="w-12 h-12 sm:w-16 sm:h-16 shrink-0 bg-indigo-50 text-indigo-600 rounded-2xl flex items-center justify-center font-bold text-2xl">
                                    @
                                </div>
                                <div>
                                    <h4 className="text-lg font-black text-gray-900">Destinatarios de Pedidos</h4>
                                    <p className="text-xs text-gray-500 font-medium">Correos que reciben los pedidos al convertir cotizaciones</p>
                                </div>
                            </div>

                            <div className="bg-gray-50 rounded-2xl p-4 sm:p-6 mb-6 space-y-3">
                                <p className="text-sm text-gray-600 font-medium leading-relaxed">
                                    Define correos adicionales o reemplaza el comportamiento automático. Si no agregas correos manuales, el sistema seguirá usando facturación y tesorería activas.
                                </p>
                                <div>
                                    <p className="text-[10px] uppercase tracking-widest font-black text-gray-400 mb-2">Backoffice activo detectado</p>
                                    <div className="flex flex-wrap gap-2">
                                        {activeBackofficeRecipients.length === 0 ? (
                                            <span className="text-xs font-bold text-amber-600">No hay facturadores o tesoreros activos detectados.</span>
                                        ) : (
                                            activeBackofficeRecipients.map((user) => (
                                                <div
                                                    key={user.id}
                                                    className={`flex items-center gap-2 rounded-full px-3 py-1 text-xs font-black ${
                                                        orderNotificationSettings.excluded_backoffice_emails.includes((user.email || '').toLowerCase())
                                                            ? 'bg-gray-100 text-gray-400'
                                                            : 'bg-indigo-50 text-indigo-700'
                                                    }`}
                                                >
                                                    <span className="truncate">{user.email}</span>
                                                    <button
                                                        type="button"
                                                        onClick={() => handleToggleBackofficeRecipient((user.email || '').toLowerCase())}
                                                        className={`rounded-full px-2 py-0.5 text-[10px] ${
                                                            orderNotificationSettings.excluded_backoffice_emails.includes((user.email || '').toLowerCase())
                                                                ? 'bg-white text-emerald-600'
                                                                : 'bg-white text-rose-600'
                                                        }`}
                                                    >
                                                        {orderNotificationSettings.excluded_backoffice_emails.includes((user.email || '').toLowerCase()) ? 'Incluir' : 'Quitar'}
                                                    </button>
                                                </div>
                                            ))
                                        )}
                                    </div>
                                    <p className="mt-2 text-xs text-gray-400 font-medium">
                                        Puedes quitar uno o más correos automáticos sin cambiar sus roles en el CRM.
                                    </p>
                                </div>
                            </div>

                            <div className="space-y-4">
                                <div>
                                    <label className="block text-[10px] uppercase tracking-widest font-black text-gray-400 mb-2">
                                        Correos adicionales o personalizados
                                    </label>
                                    <textarea
                                        value={orderNotificationRecipientsInput}
                                        onChange={(e) => setOrderNotificationRecipientsInput(e.target.value)}
                                        rows={6}
                                        placeholder={'facturacion@empresa.cl\npagos@empresa.cl'}
                                        className="w-full rounded-2xl border border-gray-200 bg-white px-4 py-4 font-medium text-gray-700 outline-none transition-all focus:border-indigo-300 focus:ring-2 focus:ring-indigo-100"
                                    />
                                    <p className="mt-2 text-xs text-gray-400 font-medium">
                                        Usa una línea por correo, o separa por coma o punto y coma.
                                    </p>
                                    {configuredManualRecipients.length > 0 && (
                                        <div className="mt-3 flex flex-wrap gap-2">
                                            {configuredManualRecipients.map((email) => (
                                                <div key={email} className="flex max-w-full items-center gap-2 rounded-full bg-slate-100 px-3 py-1 text-xs font-black text-slate-700">
                                                    <span className="truncate">{email}</span>
                                                    <button
                                                        type="button"
                                                        onClick={() => handleRemoveManualRecipient(email)}
                                                        className="rounded-full bg-white px-2 py-0.5 text-[10px] text-rose-600"
                                                    >
                                                        Eliminar
                                                    </button>
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </div>

                                <label className="flex items-start gap-3 rounded-2xl border border-gray-100 p-4">
                                    <input
                                        type="checkbox"
                                        checked={orderNotificationSettings.include_backoffice_recipients}
                                        onChange={(e) => setOrderNotificationSettings((prev) => ({
                                            ...prev,
                                            include_backoffice_recipients: e.target.checked
                                        }))}
                                        className="mt-1 h-4 w-4 rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
                                    />
                                    <div>
                                        <p className="font-black text-gray-900">Incluir facturación y tesorería activas</p>
                                        <p className="text-xs text-gray-500 font-medium">Mantiene el comportamiento actual además de cualquier correo manual.</p>
                                    </div>
                                </label>

                                <label className="flex items-start gap-3 rounded-2xl border border-gray-100 p-4">
                                    <input
                                        type="checkbox"
                                        checked={orderNotificationSettings.include_seller_cc}
                                        onChange={(e) => setOrderNotificationSettings((prev) => ({
                                            ...prev,
                                            include_seller_cc: e.target.checked
                                        }))}
                                        className="mt-1 h-4 w-4 rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
                                    />
                                    <div>
                                        <p className="font-black text-gray-900">Copiar al vendedor en CC</p>
                                        <p className="text-xs text-gray-500 font-medium">El vendedor que generó o reenvió el pedido quedará copiado en el correo.</p>
                                    </div>
                                </label>

                                <div className="flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-between pt-2">
                                    <div className="text-xs text-gray-400 font-medium">
                                        {loadingOrderNotificationSettings
                                            ? 'Cargando configuración...'
                                            : `Última actualización: ${new Date(orderNotificationSettings.updated_at).toLocaleString('es-CL')}`}
                                    </div>
                                    <button
                                        onClick={handleSaveOrderNotificationSettings}
                                        disabled={savingOrderNotificationSettings || loadingOrderNotificationSettings}
                                        className={`px-6 py-3 rounded-2xl font-black text-xs uppercase tracking-widest shadow-lg transition-all ${savingOrderNotificationSettings || loadingOrderNotificationSettings
                                            ? 'bg-gray-100 text-gray-400'
                                            : 'bg-indigo-600 text-white hover:bg-indigo-700 active:scale-95 shadow-indigo-100'
                                            }`}
                                    >
                                        {savingOrderNotificationSettings ? 'Guardando...' : 'Guardar destinatarios'}
                                    </button>
                                </div>
                            </div>
                        </div>
                        )}

                        {canManageWebStore && <WooConnectionCard />}
                    </div>
                </div>
            )
            }

            {
                isInviteModalOpen && (
                    <div className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center sm:p-6 backdrop-blur-md bg-black/40">
                        <div
                            className="bg-white rounded-t-[2rem] sm:rounded-[3rem] w-full sm:max-w-xl max-h-[92dvh] overflow-y-auto overscroll-contain p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:p-12 shadow-2xl relative border border-gray-100"
                        >
                            <div className="mx-auto mb-4 h-1.5 w-12 rounded-full bg-gray-200 sm:hidden" />
                            <div className="mb-5 sm:mb-6 flex rounded-2xl bg-gray-100 p-1.5">
                                <button
                                    type="button"
                                    onClick={() => setInviteMode('user')}
                                    className={`flex-1 rounded-xl px-2 sm:px-4 py-3 text-[10px] sm:text-xs font-black uppercase tracking-wider sm:tracking-widest transition-all ${inviteMode === 'user' ? 'bg-white text-indigo-600 shadow-sm' : 'text-gray-400'}`}
                                >
                                    Usuario con acceso
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setInviteMode('additional_seller')}
                                    className={`flex-1 rounded-xl px-2 sm:px-4 py-3 text-[10px] sm:text-xs font-black uppercase tracking-wider sm:tracking-widest transition-all ${inviteMode === 'additional_seller' ? 'bg-white text-indigo-600 shadow-sm' : 'text-gray-400'}`}
                                >
                                    Vendedor adicional
                                </button>
                            </div>
                            <h3 className="text-2xl sm:text-4xl font-black text-gray-900 mb-4 sm:mb-2">
                                {inviteMode === 'user' ? 'Crear Invitación' : 'Crear Vendedor Adicional'}
                            </h3>
                            <form onSubmit={handleInviteUser} className="space-y-4 sm:space-y-8">
                                {inviteMode === 'user' ? (
                                    <>
                                        <input required type="text" value={inviteData.full_name} onChange={e => setInviteData(p => ({ ...p, full_name: e.target.value }))} className="w-full h-14 sm:h-16 px-5 sm:px-8 bg-gray-50 border-none rounded-2xl text-base font-black" placeholder="Nombre" />
                                        <input required type="email" value={inviteData.email} onChange={e => setInviteData(p => ({ ...p, email: e.target.value.toLowerCase() }))} className="w-full h-14 sm:h-16 px-5 sm:px-8 bg-gray-50 border-none rounded-2xl text-base font-black" placeholder="Email" />

                                        <div>
                                            <label className="block text-xs font-black text-gray-400 uppercase tracking-widest mb-2 sm:mb-4">Rol / Perfil</label>
                                            <select
                                                value={inviteData.role}
                                                onChange={e => setInviteData(p => ({ ...p, role: e.target.value }))}
                                                className="w-full h-14 sm:h-16 px-5 sm:px-8 bg-gray-50 border-none rounded-2xl text-base font-black appearance-none focus:ring-4 focus:ring-indigo-500/10 transition-all uppercase"
                                            >
                                                <option value="seller">Vendedor</option>
                                                <option value="bodega">Bodega</option>
                                                <option value="facturador">Facturador</option>
                                                <option value="tesorero">Tesorero</option>
                                                <option value="jefe">Jefe de Ventas</option>
                                                <option value="driver">Repartidor</option>
                                                <option value="marketing">Marketing</option>
                                                <option value="admin">Admin</option>
                                            </select>
                                        </div>
                                    </>
                                ) : (
                                    <>
                                        <input
                                            required
                                            type="text"
                                            value={additionalSellerName}
                                            onChange={(e) => setAdditionalSellerName(e.target.value)}
                                            className="w-full h-14 sm:h-16 px-5 sm:px-8 bg-gray-50 border-none rounded-2xl text-base font-black"
                                            placeholder="Nombre del vendedor adicional"
                                        />
                                        <input
                                            type="email"
                                            value={additionalSellerEmail}
                                            onChange={(e) => setAdditionalSellerEmail(e.target.value.toLowerCase())}
                                            className="w-full h-14 sm:h-16 px-5 sm:px-8 bg-gray-50 border-none rounded-2xl text-base font-black"
                                            placeholder="Correo opcional"
                                        />
                                        <div className="rounded-2xl border border-indigo-100 bg-indigo-50 px-4 sm:px-5 py-3 sm:py-4 text-sm font-medium text-indigo-800">
                                            Este vendedor quedará guardado de forma permanente en el catálogo comercial y podrá seleccionarse en cotizaciones, sin tener acceso al CRM.
                                        </div>
                                    </>
                                )}

                                <div className="flex flex-col-reverse gap-3 sm:flex-row sm:gap-4 pt-2 sm:pt-4">
                                    <button type="button" onClick={() => setIsInviteModalOpen(false)} className="flex-1 h-14 sm:h-16 rounded-2xl font-black text-gray-400 hover:bg-gray-50 transition-all">CANCELAR</button>
                                    <button
                                        type="submit"
                                        disabled={inviteMode === 'user' ? sendingInvite : savingQuotationSeller}
                                        className="flex-[2] h-14 sm:h-16 px-4 bg-gray-900 text-white rounded-2xl font-black shadow-xl shadow-gray-200 hover:scale-[1.02] active:scale-[0.98] transition-all disabled:opacity-50"
                                    >
                                        {inviteMode === 'user'
                                            ? (sendingInvite ? 'ENVIANDO...' : 'CREAR INVITACIÓN')
                                            : (savingQuotationSeller ? 'GUARDANDO...' : 'CREAR VENDEDOR ADICIONAL')}
                                    </button>
                                </div>
                            </form>
                        </div>
                    </div>
                )
            }

            <UserPermissionsModal
                user={permissionsUser}
                isOpen={Boolean(permissionsUser)}
                onClose={() => setPermissionsUser(null)}
            />
        </div >
    );
};

export default Settings;
