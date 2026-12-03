import { NextResponse, type NextRequest } from "next/server";
import { revalidateTag } from "next/cache";
import { randomBytes } from "node:crypto";

import { env } from "~/env";
import { alertar } from "~/server/alertas";
import { db } from "~/server/db";
import { accrueCommissionsForSale } from "~/server/commissions";
import { BASE } from "~/server/correos/diseno";
import { mailDeEntrega } from "~/server/correos/entrega";
import { sendEmail } from "~/server/email";
import { fetchPayment } from "~/server/mp";
import { tokenDeVendedor, vencida } from "~/server/mp-token";
import { recordPendingAndMaybeNotify } from "~/server/sale-notifier";
import { publishSale } from "~/server/sales-bus";

async function sendDeliveryEmailForSale(saleId: string): Promise<void> {
  // El mail lo arma mailDeEntrega, el mismo para los tres lugares que entregan.
  const mail = await mailDeEntrega(saleId);
  if (mail) await sendEmail(mail);
}

/**
 * Mercado Pago webhook handler.
 * MP retries non-200 responses for ~24h, so we always try to ack quickly.
 *
 * Note on signing: MP supports HMAC signatures via the x-signature header
 * (configured per-webhook in the MP panel). We don't validate the signature
 * yet — we re-fetch the payment from MP using the seller's access token,
 * which itself acts as a strong authentication. Add signature validation
 * before exposing to a public webhook in production.
 */

type Notification = {
  /** El user_id de Mercado Pago de la cuenta que cobró. */
  user_id?: string | number;
  type?: string;
  action?: string;
  data?: { id?: string | number };
  topic?: string;
  resource?: string;
};

function downloadToken(): string {
  return randomBytes(24).toString("hex");
}

/** Una credencial con la que probar a leer el pago: la principal de un
 *  fotógrafo (cuentaId null) o una de sus adicionales. */
type Candidata = {
  userId: string;
  cuentaId: string | null;
  mpUserId: bigint | null;
  token: string | null;
  venceAt: Date | null;
};

async function handlePayment(paymentId: string, cobrador: string | null) {
  // We need *some* seller access token to fetch the payment. The Sale row
  // tells us which seller owns it via external_reference, but we don't know
  // that yet — so iterate: try recent PENDING sales with mpPaymentId == null
  // first, or just query MP with each candidate token. The simplest is to look
  // up the recent sales and try their seller token.
  //
  // In practice the webhook payload includes `user_id` of the collector,
  // which is the seller's MP user id. We use it to find the seller.
  // We accept either path here: if we can't find by user_id (e.g. the
  // event doesn't have user_id), we fall back to scanning by externalRef
  // after the fact (it's set inside the payment body).

  // Try every recently active seller (small N in dev). For prod we should
  // pre-index by user_id from the webhook payload itself.
  const [principales, adicionales] = await Promise.all([
    db.user.findMany({
      where: { mpAccessToken: { not: null } },
      select: { id: true, mpUserId: true, mpAccessToken: true, mpTokenExpiresAt: true },
      take: 50,
      orderBy: { mpConnectedAt: "desc" },
    }),
    // Las cuentas adicionales cobran con su propia credencial: un pago hecho
    // en una de ellas no lo puede leer la principal de su dueño.
    db.cuentaMp.findMany({
      select: { id: true, userId: true, mpUserId: true, mpAccessToken: true, mpTokenExpiresAt: true },
      take: 50,
      orderBy: { connectedAt: "desc" },
    }),
  ]);
  const sellers: Candidata[] = [
    ...principales.map((u) => ({
      userId: u.id,
      cuentaId: null,
      mpUserId: u.mpUserId,
      token: u.mpAccessToken,
      venceAt: u.mpTokenExpiresAt,
    })),
    ...adicionales.map((c) => ({
      userId: c.userId,
      cuentaId: c.id,
      mpUserId: c.mpUserId,
      token: c.mpAccessToken,
      venceAt: c.mpTokenExpiresAt,
    })),
  ];
  /* La notificación suele traer el user_id de quien cobró. Si coincide con una
     cuenta conectada, se prueba primero: es la que va a poder leer el pago. Es
     sólo el orden; si no viene o no coincide, se prueban todas como siempre. */
  if (cobrador) {
    const suya = (s: Candidata) => (s.mpUserId !== null && String(s.mpUserId) === cobrador ? 0 : 1);
    sellers.sort((a, b) => suya(a) - suya(b));
  }
  if (sellers.length === 0) {
    console.warn("[mp webhook] no sellers connected, dropping payment", paymentId);
    return;
  }

  // First attempt: use the most recently active seller. If the payment isn't
  // theirs MP returns 401/404 — try the next.
  let payment: Awaited<ReturnType<typeof fetchPayment>> | null = null;
  for (const s of sellers) {
    if (!s.token) continue;
    /* Una credencial vencida no identifica a nadie: Mercado Pago contesta 401
       igual que si el pago fuera de otro vendedor, y el pago de ESE vendedor
       quedaría sin leer para siempre. Se renueva antes de probar (mp-token.ts);
       si no se puede, se saltea. */
    const token = vencida(s.venceAt)
      ? await tokenDeVendedor(s.userId, { cuentaId: s.cuentaId }).catch(() => null)
      : s.token;
    if (!token) continue;
    try {
      payment = await fetchPayment({ paymentId, sellerAccessToken: token });
      if (payment) break;
    } catch {
      // Not this seller — try next
    }
  }

  if (!payment) {
    console.warn("[mp webhook] could not fetch payment", paymentId);
    // Si alguien pagó, su venta sigue en PENDING y no recibió las fotos: eso
    // lo tiene que saber una persona, no sólo el log.
    void alertar({
      clave: "webhook:pago-ilegible",
      asunto: "Mercado Pago avisó un pago que no se pudo leer",
      lineas: [
        `Llegó la notificación del pago ${paymentId} y ninguna de las ${sellers.length} credenciales conectadas pudo consultarlo.`,
        "Si alguien pagó, su venta sigue en PENDING y no recibió las fotos. Mercado Pago reintenta la notificación durante un día; si el problema es una credencial vencida, el vigía la renueva y el próximo reintento entra.",
      ],
      link: { texto: "Ver ventas", url: `${BASE}/admin/sales` },
    });
    return;
  }

  const saleId = payment.externalReference;
  if (!saleId) {
    console.warn("[mp webhook] payment has no external_reference", paymentId);
    return;
  }

  const sale = await db.sale.findUnique({
    where: { id: saleId },
    select: {
      id: true,
      status: true,
      mpPaymentId: true,
      downloadToken: true,
      sellerId: true,
      totalCents: true,
      buyerName: true,
      event: { select: { name: true } },
      _count: { select: { items: true } },
    },
  });
  if (!sale) {
    console.warn("[mp webhook] sale not found:", saleId);
    return;
  }

  const newStatus =
    payment.status === "approved"
      ? "PAID"
      : payment.status === "rejected" || payment.status === "cancelled"
        ? "FAILED"
        : payment.status === "refunded" || payment.status === "charged_back"
          ? "REFUNDED"
          : "PENDING";

  const pagoId = String(payment.id);

  /* Una venta puede tener más de un pago: si la primera tarjeta rebota, el
     comprador prueba con otra desde el mismo checkout y Mercado Pago crea un
     pago nuevo con la misma referencia. La notificación del rechazado puede
     llegar (o repetirse) después de la aprobada, y antes bajaba la venta a
     FAILED: el comprador se quedaba sin descarga habiendo pagado. Una venta
     cobrada sólo la mueve su propio pago (un reintegro, un contracargo). */
  if (sale.status === "PAID" && newStatus !== "PAID" && sale.mpPaymentId && sale.mpPaymentId !== pagoId) {
    console.log(`[mp webhook] sale=${sale.id} ya cobrada con ${sale.mpPaymentId}; se ignora ${pagoId} (${payment.status})`);
    return;
  }

  let recienPagada = false;
  let paidAt: Date | null = null;
  if (newStatus === "PAID") {
    /* paidAt es cuándo aprobó Mercado Pago, no cuándo llegó el aviso. Antes era
       new Date() en cada notificación «approved», y Mercado Pago las repite
       por tandas: la mayoría de las ventas quedaban fechadas días o semanas
       después de la compra, y los números del mes del panel caían en el mes
       equivocado. */
    const aprobada = payment.dateApproved ? new Date(payment.dateApproved) : null;
    paidAt = aprobada && !Number.isNaN(aprobada.getTime()) ? aprobada : new Date();

    /* La transición se reclama en la base y no con el estado leído arriba.
       Mercado Pago manda payment.created y payment.updated casi juntos: con
       el if sobre lo leído, los dos veían PENDING y los dos mandaban el mail de
       entrega y el aviso al fotógrafo. Con el where, sólo uno cambia la fila;
       el otro cuenta 0 y no hace nada. Por la misma razón el token de descarga
       va acá adentro: lo emite el que gana, una sola vez.

       El token dura DOWNLOAD_TOKEN_RETENTION_DAYS, lo mismo que sobreviven las
       fotos en S3 (ver /api/cron/cleanup): después daría 404 igual. */
    const { count } = await db.sale.updateMany({
      where: { id: sale.id, status: { not: "PAID" } },
      data: {
        status: "PAID",
        mpPaymentId: pagoId,
        paidAt,
        ...(sale.downloadToken
          ? {}
          : {
              downloadToken: downloadToken(),
              downloadTokenExpires: new Date(
                Date.now() + env.DOWNLOAD_TOKEN_RETENTION_DAYS * 24 * 60 * 60 * 1000,
              ),
            }),
      },
    });
    recienPagada = count === 1;
  } else {
    await db.sale.update({
      where: { id: sale.id },
      data: { status: newStatus, mpPaymentId: pagoId },
    });
  }

  // Real-time toast for the seller's dashboard + bust their cached counts.
  // Also send the buyer their download link, and queue the seller email
  // (which batches progressively — see sale-notifier.ts).
  if (recienPagada && paidAt) {
    // Devengar comisiones de colaboradores. Es idempotente, así que un
    // reenvío del webhook no duplica.
    void accrueCommissionsForSale(sale.id).catch((err: unknown) =>
      console.error("[mp webhook] accrueCommissions failed:", err),
    );

    publishSale(sale.sellerId, {
      saleId: sale.id,
      amount: sale.totalCents,
      itemCount: sale._count.items,
      eventName: sale.event.name,
      buyerName: sale.buyerName,
      paidAt: paidAt.toISOString(),
    });
    revalidateTag(`user:${sale.sellerId}:dashboard`);

    // Buyer delivery email (best-effort, don't fail webhook on send error)
    void sendDeliveryEmailForSale(sale.id).catch((err: unknown) =>
      console.error("[mp webhook] delivery email failed:", err),
    );

    // Seller notification (queued with progressive batching)
    void recordPendingAndMaybeNotify(sale.id).catch((err: unknown) =>
      console.error("[mp webhook] seller notify failed:", err),
    );
  }

  console.log(
    `[mp webhook] sale=${sale.id} ${sale.status} → ${newStatus} (payment=${payment.id})`,
  );
}

export async function POST(req: NextRequest) {
  let body: Notification = {};
  try {
    body = (await req.json()) as Notification;
  } catch {
    return NextResponse.json({ ok: true }); // ack malformed payloads so MP doesn't retry forever
  }

  const url = new URL(req.url);
  const queryTopic = url.searchParams.get("topic") ?? url.searchParams.get("type");
  const queryId = url.searchParams.get("id") ?? url.searchParams.get("data.id");

  const isPayment =
    body.type === "payment" ||
    body.action?.startsWith("payment.") ||
    body.topic === "payment" ||
    queryTopic === "payment";

  const paymentId =
    body.data?.id?.toString() ??
    (body.resource?.includes("/payments/")
      ? body.resource.split("/").pop()
      : undefined) ??
    queryId ??
    null;

  if (!isPayment || !paymentId) {
    return NextResponse.json({ ok: true });
  }

  try {
    await handlePayment(paymentId, body.user_id != null ? String(body.user_id) : null);
  } catch (err) {
    console.error("[mp webhook] handlePayment failed:", err);
  }

  return NextResponse.json({ ok: true });
}

// MP sometimes pings with GET to confirm the endpoint exists
export async function GET() {
  return NextResponse.json({ ok: true });
}
