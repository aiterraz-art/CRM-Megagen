import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";
import { userHasPermission, usersWithPermission } from "../_shared/permissions.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const VAPID_PUBLIC_KEY = Deno.env.get("VAPID_PUBLIC_KEY") ?? "";
const VAPID_PRIVATE_KEY = Deno.env.get("VAPID_PRIVATE_KEY") ?? "";
const VAPID_SUBJECT = Deno.env.get("VAPID_SUBJECT") ?? "mailto:soporte@crm.local";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

type KitLoanEvent = "created" | "delivered" | "returned" | "cancelled" | "extended";

// Estado en que debe estar la solicitud para que el aviso tenga sentido. Evita que
// alguien dispare, por ejemplo, un "entregado" de una solicitud que sigue pendiente.
const EXPECTED_STATUS: Record<KitLoanEvent, string> = {
  created: "pending_dispatch",
  delivered: "delivered",
  returned: "returned",
  cancelled: "cancelled",
  extended: "delivered",
};

const formatDate = (value: string | null | undefined) =>
  value
    ? new Intl.DateTimeFormat("es-CL", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      timeZone: "America/Santiago",
    }).format(new Date(value))
    : "sin fecha";

const jsonResponse = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    if (!SUPABASE_URL || !SUPABASE_ANON_KEY || !SUPABASE_SERVICE_ROLE_KEY) {
      throw new Error("Supabase credentials are missing");
    }
    if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) {
      throw new Error("VAPID keys are missing");
    }

    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      throw new Error("Missing Authorization header");
    }

    const userClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      global: { headers: { Authorization: authHeader } },
    });
    const serviceClient = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

    const { data: authData, error: authError } = await userClient.auth.getUser();
    if (authError || !authData.user) {
      throw new Error("Unauthorized user");
    }
    const callerId = authData.user.id;

    if (!await userHasPermission(serviceClient, callerId, "VIEW_KIT_LOANS")) {
      return jsonResponse({ error: "No tienes permisos sobre préstamos de kits" }, 403);
    }

    const { request_id, event, icon } = await req.json();
    const loanEvent = String(event || "") as KitLoanEvent;
    if (!request_id || !(loanEvent in EXPECTED_STATUS)) {
      throw new Error("Missing request_id or invalid event");
    }

    const { data: request, error: requestError } = await serviceClient
      .from("kit_loan_requests")
      .select("id, status, requester_id, client_name_snapshot, kit_name_snapshot, kit_number_snapshot, due_at, cancel_note")
      .eq("id", request_id)
      .maybeSingle();
    if (requestError || !request) {
      throw new Error("Kit loan request not found");
    }
    if (request.status !== EXPECTED_STATUS[loanEvent]) {
      return jsonResponse({ sent: 0, skipped: true, reason: "status_mismatch" });
    }

    const { data: caller } = await serviceClient
      .from("profiles")
      .select("full_name, email")
      .eq("id", callerId)
      .maybeSingle();
    const callerName = caller?.full_name?.trim() || caller?.email?.split("@")[0] || "Alguien";

    const kitLabel = `${request.kit_name_snapshot} (${request.kit_number_snapshot})`;
    const callerIsRequester = request.requester_id === callerId;

    let recipientIds: string[] = [];
    let title = "";
    let body = "";

    switch (loanEvent) {
      case "created":
        recipientIds = await usersWithPermission(serviceClient, "MANAGE_KIT_LOANS");
        title = "Nueva solicitud de kit";
        body = `${callerName} pidió ${kitLabel} para ${request.client_name_snapshot}.`;
        break;
      case "cancelled":
        recipientIds = callerIsRequester
          ? await usersWithPermission(serviceClient, "MANAGE_KIT_LOANS")
          : [request.requester_id];
        title = "Solicitud de kit cancelada";
        body = `${callerName} canceló ${kitLabel} para ${request.client_name_snapshot}.`
          + (request.cancel_note ? ` Motivo: ${request.cancel_note}` : "");
        break;
      case "delivered":
        recipientIds = [request.requester_id];
        title = "Kit entregado";
        body = `${kitLabel} fue entregado a ${request.client_name_snapshot}. Vence el ${formatDate(request.due_at)}.`;
        break;
      case "returned":
        recipientIds = [request.requester_id];
        title = "Kit devuelto";
        body = `${kitLabel} fue devuelto por ${request.client_name_snapshot}.`;
        break;
      case "extended":
        recipientIds = [request.requester_id];
        title = "Préstamo de kit extendido";
        body = `${kitLabel} en ${request.client_name_snapshot} ahora vence el ${formatDate(request.due_at)}.`;
        break;
    }

    recipientIds = Array.from(new Set(recipientIds.filter((id) => id && id !== callerId)));
    if (recipientIds.length === 0) {
      return jsonResponse({ sent: 0, reason: "no_recipients" });
    }

    const { data: subscriptions } = await serviceClient
      .from("push_subscriptions")
      .select("id, endpoint, p256dh, auth, user_id")
      .in("user_id", recipientIds);

    if (!subscriptions || subscriptions.length === 0) {
      return jsonResponse({ sent: 0, reason: "no_subscriptions" });
    }

    webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);

    const payload = JSON.stringify({
      title,
      body,
      url: "/kit-loans",
      tag: `kit-loan-${request.id}-${loanEvent}`,
      icon: icon || "/logo_megagen.png",
      badge: icon || "/logo_megagen.png",
    });

    let sent = 0;
    const staleIds: string[] = [];

    for (const sub of subscriptions) {
      try {
        await webpush.sendNotification(
          { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
          payload,
        );
        sent += 1;
      } catch (err: any) {
        const statusCode = Number(err?.statusCode || err?.status || 0);
        if (statusCode === 404 || statusCode === 410) {
          staleIds.push(sub.id);
        } else {
          console.warn("send-kit-loan-push failed for subscription", sub.id, err?.message || err);
        }
      }
    }

    if (staleIds.length > 0) {
      await serviceClient.from("push_subscriptions").delete().in("id", staleIds);
    }

    return jsonResponse({ sent, totalSubscriptions: subscriptions.length, staleRemoved: staleIds.length });
  } catch (error: any) {
    return jsonResponse({ error: error?.message || "Unknown error" }, 400);
  }
});
