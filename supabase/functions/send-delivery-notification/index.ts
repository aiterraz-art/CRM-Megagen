import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import {
  createSupabaseClients,
  encodeUtf8Base64,
  getAuthenticatedUser,
  refreshGoogleAccessTokenForUser,
  sendRawGmailMessage,
} from "../_shared/google-oauth.ts";
import { userHasPermission } from "../_shared/permissions.ts";

/**
 * Confirma al cliente que su pedido fue entregado, con la foto.
 *
 * Sale desde la misma cuenta que los correos de pedidos. complete_delivery deja el pedido en
 * delivery_email_status = 'pending'; esta funcion lo toma una sola vez, de modo que los
 * reintentos de la app no repiten el correo. Las entregas antiguas no tienen ese estado y
 * por eso nunca se notifican.
 */
const SENDER_EMAIL = (
  Deno.env.get("DELIVERY_NOTIFICATION_SENDER_EMAIL") ??
  Deno.env.get("ORDER_NOTIFICATION_SENDER_EMAIL") ??
  ""
).trim().toLowerCase();

const STALE_SENDING_MS = 10 * 60 * 1000;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const jsonResponse = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

const escapeHtml = (value: unknown) =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const parseRecipients = (value: string | null | undefined) =>
  Array.from(new Set(
    String(value || "")
      .split(/[,;\s]+/)
      .map((email) => email.trim().toLowerCase())
      .filter((email) => /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(email)),
  ));

const wrapBase64 = (value: string) => value.replace(/.{76}/g, "$&\r\n");

const buildMimeMessage = (toRecipients: string[], subject: string, html: string) =>
  [
    `From: ${SENDER_EMAIL}`,
    `To: ${toRecipients.join(", ")}`,
    `Subject: =?utf-8?B?${encodeUtf8Base64(subject)}?=`,
    "MIME-Version: 1.0",
    'Content-Type: text/html; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    wrapBase64(encodeUtf8Base64(html)),
  ].join("\r\n");

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  let claimedOrderId: string | null = null;
  let markFailed: ((message: string) => Promise<void>) | null = null;

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) throw new Error("Missing Authorization header");

    const { userClient, serviceClient } = createSupabaseClients(authHeader);
    const authUser = await getAuthenticatedUser(userClient);

    const payload = await req.json();
    const orderId = String(payload?.order_id || "").trim();
    if (!orderId) throw new Error("Missing order_id");

    const { data: order, error: orderError } = await serviceClient
      .from("orders")
      .select("id, folio, user_id, client_id, route_id, delivery_status, delivered_at, delivery_photo_url, delivery_email_status, delivery_email_at")
      .eq("id", orderId)
      .single();
    if (orderError || !order) throw new Error("Pedido no encontrado");

    const canManage = await userHasPermission(serviceClient, authUser.id, "MANAGE_DISPATCH");
    if (!canManage) {
      const { data: route } = await serviceClient
        .from("delivery_routes")
        .select("driver_id")
        .eq("id", order.route_id)
        .maybeSingle();
      if (!route || route.driver_id !== authUser.id) {
        throw new Error("No tienes permisos para notificar esta entrega");
      }
    }

    if (order.delivery_status !== "delivered") throw new Error("El pedido no esta entregado");

    const isStaleSending = order.delivery_email_status === "sending"
      && canManage
      && Date.now() - new Date(order.delivery_email_at || 0).getTime() > STALE_SENDING_MS;
    if (!["pending", "failed", "no_email"].includes(order.delivery_email_status || "") && !isStaleSending) {
      return jsonResponse({ status: "skipped", current: order.delivery_email_status });
    }

    const setStatus = async (status: string, errorMessage: string | null = null) => {
      const { error } = await serviceClient
        .from("orders")
        .update({
          delivery_email_status: status,
          delivery_email_error: errorMessage ? errorMessage.slice(0, 500) : null,
          delivery_email_at: new Date().toISOString(),
        })
        .eq("id", order.id);
      if (error) console.error("send-delivery-notification: status update failed", error.message);
    };

    // Solo una llamada pasa de aqui: la segunda ya no encuentra el estado anterior.
    const { data: claimed, error: claimError } = await serviceClient
      .from("orders")
      .update({ delivery_email_status: "sending", delivery_email_at: new Date().toISOString() })
      .eq("id", order.id)
      .eq("delivery_email_status", order.delivery_email_status)
      .select("id");
    if (claimError) throw claimError;
    if (!claimed || claimed.length === 0) return jsonResponse({ status: "skipped", current: "sending" });
    claimedOrderId = order.id;
    markFailed = (message) => setStatus("failed", message);

    const [clientRes, queueRes, itemsRes, routeItemRes, senderRes] = await Promise.all([
      serviceClient.from("clients").select("id, name, email, address").eq("id", order.client_id).single(),
      serviceClient.from("dispatch_queue_items").select("invoice_number, client_address_snapshot").eq("order_id", order.id).maybeSingle(),
      serviceClient.from("order_items").select("quantity, product:inventory(name, is_service_item)").eq("order_id", order.id),
      serviceClient.from("route_items").select("received_by_name").eq("order_id", order.id).eq("status", "delivered").limit(1).maybeSingle(),
      serviceClient.from("profiles").select("id, status").eq("email", SENDER_EMAIL).maybeSingle(),
    ]);
    if (clientRes.error || !clientRes.data) throw clientRes.error || new Error("Cliente no encontrado");
    if (itemsRes.error) throw itemsRes.error;

    const toRecipients = parseRecipients(clientRes.data.email);
    if (toRecipients.length === 0) {
      await setStatus("no_email");
      return jsonResponse({ status: "no_email" });
    }

    if (!SENDER_EMAIL) throw new Error("ORDER_NOTIFICATION_SENDER_EMAIL is missing");
    if (senderRes.error) throw senderRes.error;
    if (!senderRes.data || String(senderRes.data.status || "").toLowerCase() !== "active") {
      throw new Error(`La cuenta emisora ${SENDER_EMAIL} no esta activa`);
    }

    const deliveredAt = new Intl.DateTimeFormat("es-CL", {
      dateStyle: "long",
      timeStyle: "short",
      timeZone: "America/Santiago",
    }).format(new Date(order.delivered_at));
    const rows = (itemsRes.data || [])
      .filter((item: any) => !item.product?.is_service_item)
      .map((item: any) =>
        `<tr><td style="padding:8px;border-bottom:1px solid #eee">${escapeHtml(item.product?.name || "Producto")}</td><td style="padding:8px;border-bottom:1px solid #eee;text-align:right">${escapeHtml(item.quantity)}</td></tr>`
      ).join("");
    const detail = [
      ["Fecha", deliveredAt],
      ["Direccion", queueRes.data?.client_address_snapshot || clientRes.data.address],
      ["Factura", queueRes.data?.invoice_number],
      ["Recibido por", routeItemRes.data?.received_by_name],
    ].filter(([, value]) => value)
      .map(([label, value]) => `<li><strong>${label === "Direccion" ? "Dirección" : label}:</strong> ${escapeHtml(value)}</li>`)
      .join("");

    const orderLabel = `#${order.folio || String(order.id).slice(0, 8)}`;
    const subject = `Tu pedido ${orderLabel} fue entregado`;
    const html = `<div style="font-family:Arial,sans-serif;color:#1e293b;max-width:600px">
<h2>Tu pedido fue entregado</h2>
<p>Hola ${escapeHtml(clientRes.data.name)},</p>
<p>Te confirmamos la entrega de tu pedido <strong>${escapeHtml(orderLabel)}</strong>.</p>
<ul>${detail}</ul>
${rows ? `<table style="width:100%;border-collapse:collapse"><thead><tr><th style="padding:8px;text-align:left;border-bottom:2px solid #ddd">Producto</th><th style="padding:8px;text-align:right;border-bottom:2px solid #ddd">Cantidad</th></tr></thead><tbody>${rows}</tbody></table>` : ""}
${order.delivery_photo_url ? `<p><strong>Foto de la entrega</strong></p><img src="${escapeHtml(order.delivery_photo_url)}" alt="Foto de la entrega" style="max-width:100%;border-radius:8px">` : ""}
<p style="margin-top:20px;font-size:12px;color:#64748b">Si algo no corresponde, responde este correo.</p>
</div>`;

    const { accessToken } = await refreshGoogleAccessTokenForUser(serviceClient, senderRes.data.id);
    const gmailResult = await sendRawGmailMessage(accessToken, buildMimeMessage(toRecipients, subject, html));
    // El correo ya salio: un error de aqui en adelante no debe dejarlo como fallido.
    markFailed = null;
    await setStatus("sent");

    const { error: logError } = await serviceClient.from("email_logs").insert({
      client_id: clientRes.data.id,
      user_id: order.user_id,
      subject,
      snippet: `Entrega confirmada el ${deliveredAt}.`,
    });
    if (logError) console.warn("send-delivery-notification: email_logs insert failed", logError.message);

    return jsonResponse({ status: "sent", gmailMessageId: gmailResult.messageId });
  } catch (error: any) {
    const message = error?.message || "Unknown error";
    console.error("send-delivery-notification:", claimedOrderId, message);
    if (markFailed) {
      await markFailed(message);
      return jsonResponse({ status: "failed", error: message });
    }
    return jsonResponse({ error: message }, 400);
  }
});
