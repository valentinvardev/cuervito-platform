import Link from "next/link";
import { CircleCheck, Info, Plus, TriangleAlert } from "lucide-react";

import { db } from "~/server/db";

import { pesos, sesionPanel } from "../_components/sesion";
import { quitarCuentaMpAction, renombrarCuentaMpAction } from "./acciones";

export const dynamic = "force-dynamic";

/* Lo que vuelve del OAuth de Mercado Pago y de las acciones de esta pantalla,
   dicho en castellano. Hasta ahora esos ?error= llegaban y nadie los leía. */
const AVISOS: Record<string, { malo: boolean; texto: string }> = {
  "connected:1": { malo: false, texto: "Mercado Pago quedó conectado." },
  "connected:adicional": {
    malo: false,
    texto: "La cuenta quedó conectada. Ya la podés elegir en tus eventos.",
  },
  "aviso:ya_adicional": {
    malo: false,
    texto:
      "La cuenta que autorizaste ya la tenías como adicional: le renovamos la conexión y tu cuenta principal no cambió.",
  },
  "aviso:cuenta_quitada": { malo: false, texto: "Cuenta quitada." },
  "error:misma_cuenta": {
    malo: true,
    texto:
      "Mercado Pago autorizó tu cuenta principal, no una distinta: autoriza la que tengas abierta en este navegador. Entrá a mercadopago.com.ar, cambiá a la otra cuenta y volvé a tocar «Conectar otra cuenta».",
  },
  "error:cuenta_en_uso": {
    malo: true,
    texto:
      "Esa cuenta tiene eventos que cobran en ella. Elegiles otra cuenta desde Precio, en cada evento, y después quitala.",
  },
  "error:sin_permiso": {
    malo: true,
    texto: "Tu cuenta no tiene habilitado conectar más de un Mercado Pago. Escribinos y lo vemos.",
  },
};
const FALLO_GENERICO = { malo: true, texto: "No se pudo conectar Mercado Pago. Probá de nuevo." };

export default async function V2Pagos(props: {
  searchParams: Promise<{ connected?: string; aviso?: string; error?: string }>;
}) {
  const { userId, yo } = await sesionPanel();
  const sp = await props.searchParams;
  const aviso = sp.error
    ? (AVISOS[`error:${sp.error}`] ?? FALLO_GENERICO)
    : sp.aviso
      ? (AVISOS[`aviso:${sp.aviso}`] ?? null)
      : sp.connected
        ? (AVISOS[`connected:${sp.connected}`] ?? null)
        : null;

  /* Las cuentas adicionales. Se muestran aunque ya no tenga el permiso: si
     hay eventos cobrando en una, tiene que poder verla, reconectarla y
     quitarla. Lo que da el permiso es sumar otra. */
  const adicionales = await db.cuentaMp.findMany({
    where: { userId },
    orderBy: { connectedAt: "asc" },
    select: {
      id: true,
      alias: true,
      mpEmail: true,
      connectedAt: true,
      mpTokenExpiresAt: true,
      _count: { select: { events: true } },
    },
  });
  const multicuenta = !!yo?.mpMulticuenta;

  const desdeMes = new Date();
  desdeMes.setDate(1);
  desdeMes.setHours(0, 0, 0, 0);

  const mes = await db.sale.aggregate({
    _sum: { totalCents: true, platformFeeCents: true, sellerNetCents: true },
    where: { sellerId: userId, status: "PAID", paidAt: { gte: desdeMes } },
  });

  const bruto = mes._sum.totalCents ?? 0;
  const comision = mes._sum.platformFeeCents ?? 0;
  const neto = mes._sum.sellerNetCents ?? 0;
  const conectada = !!yo?.mpConnectedAt;
  /* Mercado Pago vence la conexión a los 180 días. El vigía la renueva antes
     (vigia-pagos.ts); si igual llegó a vencer, hasta que no la vuelva a
     autorizar nadie puede pagarle, y eso lo tiene que decir esta pantalla, no
     el carrito de un comprador. */
  const vencida =
    conectada && !!yo?.mpTokenExpiresAt && yo.mpTokenExpiresAt.getTime() <= Date.now();

  return (
    <main className="canvas">
      <div className="canvas-in">
        <div className="head">
          <div>
            <h1>Métodos de pago</h1>
            <p>Dónde recibís la plata de tus ventas.</p>
          </div>
        </div>

        {aviso && (
          <div className="porque" role="status">
            {aviso.malo ? <TriangleAlert /> : <CircleCheck />}
            <span>{aviso.texto}</span>
          </div>
        )}

        {/* La cuenta conectada abre la pantalla. Antes acá iba un "te va a
            entrar el lunes 18", que describía un saldo pendiente nuestro que
            no existe: con el reparto de Mercado Pago la plata cae en la cuenta
            del fotógrafo en el momento de la venta. */}
        <section className="metodo">
          <div className="metodo-h">
            <span className="mp-marca ancha" role="img" aria-label="Mercado Pago" />
            {vencida ? (
              <span className="pill bad">
                <i /> Vencida
              </span>
            ) : conectada ? (
              <span className="pill live">
                <i /> Conectada
              </span>
            ) : (
              <span className="pill draft">
                <i /> Sin conectar
              </span>
            )}
          </div>
          {(multicuenta || adicionales.length > 0) && (
            <div className="ec-nota" style={{ marginTop: "var(--s-3)" }}>
              Cuenta principal: acá cobran todos los eventos que no eligieron otra.
            </div>
          )}

          <dl className="metodo-d">
            <div>
              <dt>Cuenta</dt>
              <dd>
                {vencida
                  ? "Vinculada, pero la autorización venció"
                  : conectada
                    ? "Vinculada a Mercado Pago"
                    : "Todavía no vinculaste ninguna"}
              </dd>
            </div>
            <div>
              <dt>Conectada</dt>
              <dd>
                {yo?.mpConnectedAt
                  ? yo.mpConnectedAt.toLocaleDateString("es-AR", {
                      day: "numeric",
                      month: "long",
                      year: "numeric",
                    })
                  : "—"}
              </dd>
            </div>
            <div>
              <dt>Recibiste este mes</dt>
              <dd className="tnum">{pesos(neto)}</dd>
            </div>
          </dl>

          <div className="metodo-f">
            {/* Con Link, igual que en /onboarding/mp: el destino es el
                handler que arranca el OAuth de Mercado Pago. */}
            <Link
              href="/api/mp/oauth/start"
              className={`btn btn-sm ${vencida ? "btn-accent" : "btn-ghost"}`}
            >
              {vencida ? "Volver a conectar" : conectada ? "Cambiar cuenta" : "Conectar Mercado Pago"}
            </Link>
            {conectada && !vencida && (
              <span className="mp-ok" style={{ marginLeft: "auto" }}>
                <CircleCheck /> Activo
              </span>
            )}
          </div>
        </section>

        {vencida ? (
          <div className="porque">
            <TriangleAlert />
            <span>
              <b>Tu autorización de Mercado Pago venció</b> y, hasta que no la vuelvas a dar, nadie
              puede pagarte: cada compra en tu tienda falla al iniciar el pago. Mercado Pago la corta
              cada 180 días; la renovamos solos antes de que pase, pero ésta llegó a vencer. Tocá
              «Volver a conectar»: es la misma pantalla de Mercado Pago de la primera vez.
            </span>
          </div>
        ) : multicuenta || adicionales.length > 0 ? null : (
          /* Decirlo evita que el fotógrafo busque una segunda opción que no
             existe y crea que le falta configurar algo. */
          <div className="porque">
            <Info />
            <span>
              Hoy Mercado Pago es el único método. Es el que usa el atleta para pagar y el que te
              deposita a vos, así que no hay una segunda cuenta que conectar.
            </span>
          </div>
        )}

        {/* ── Cuentas adicionales ── */}
        {adicionales.map((c) => {
          const cVencida = !!c.mpTokenExpiresAt && c.mpTokenExpiresAt.getTime() <= Date.now();
          const enUso = c._count.events;
          return (
            <section className="metodo" key={c.id}>
              <div className="metodo-h">
                <div className="mp-t">
                  <b>{c.alias}</b>
                  <span>{c.mpEmail ?? "Cuenta adicional de Mercado Pago"}</span>
                </div>
                {cVencida ? (
                  <span className="pill bad">
                    <i /> Vencida
                  </span>
                ) : (
                  <span className="pill live">
                    <i /> Conectada
                  </span>
                )}
              </div>

              <dl className="metodo-d">
                <div>
                  <dt>Cobran acá</dt>
                  <dd>
                    {enUso === 0
                      ? "Ningún evento todavía"
                      : `${enUso} ${enUso === 1 ? "evento" : "eventos"}`}
                  </dd>
                </div>
                <div>
                  <dt>Conectada</dt>
                  <dd>
                    {c.connectedAt.toLocaleDateString("es-AR", {
                      day: "numeric",
                      month: "long",
                      year: "numeric",
                    })}
                  </dd>
                </div>
                <div>
                  <dt>Nombre</dt>
                  <dd style={{ overflow: "visible" }}>
                    <form action={renombrarCuentaMpAction} style={{ display: "flex", gap: 6 }}>
                      <input type="hidden" name="id" value={c.id} />
                      <input
                        className="inp"
                        name="alias"
                        defaultValue={c.alias}
                        maxLength={60}
                        required
                        aria-label="Nombre de la cuenta"
                        style={{ minWidth: 0 }}
                      />
                      <button type="submit" className="btn btn-ghost btn-sm">
                        Guardar
                      </button>
                    </form>
                  </dd>
                </div>
              </dl>

              {cVencida && (
                <div className="ec-nota" style={{ marginTop: "var(--s-4)", color: "var(--bad-txt)" }}>
                  La autorización de esta cuenta venció:{" "}
                  {enUso > 0 ? "los eventos que cobran acá no pueden vender" : "no va a poder cobrar"}{" "}
                  hasta que la vuelvas a conectar. Entrá a Mercado Pago con esta cuenta antes de tocar el
                  botón.
                </div>
              )}

              <div className="metodo-f">
                <Link
                  href="/api/mp/oauth/start?cuenta=nueva"
                  className={`btn btn-sm ${cVencida ? "btn-accent" : "btn-ghost"}`}
                >
                  Volver a conectar
                </Link>
                {enUso === 0 ? (
                  <form action={quitarCuentaMpAction} style={{ marginLeft: "auto" }}>
                    <input type="hidden" name="id" value={c.id} />
                    <button type="submit" className="btn btn-ghost btn-sm">
                      Quitar
                    </button>
                  </form>
                ) : (
                  <span className="ec-nota" style={{ marginLeft: "auto" }}>
                    Para quitarla, primero elegiles otra cuenta a sus eventos.
                  </span>
                )}
              </div>
            </section>
          );
        })}

        {multicuenta && (
          <div className="porque">
            <Info />
            <span>
              <b>Podés cobrar en más de una cuenta de Mercado Pago.</b> Conectá las que necesites y
              elegí en cada evento, desde Precio, en cuál cobra. Mercado Pago autoriza la cuenta que
              tengas abierta en este navegador: antes de conectar otra, entrá a mercadopago.com.ar y
              cambiá a esa cuenta.
              <br />
              <Link
                href="/api/mp/oauth/start?cuenta=nueva"
                className="btn btn-ghost btn-sm"
                style={{ marginTop: "var(--s-3)" }}
              >
                <Plus /> Conectar otra cuenta
              </Link>
            </span>
          </div>
        )}

        <div className="duo">
          <section className="card">
            <div className="card-h">
              <div>
                <h2>Cómo se reparte cada venta</h2>
                <div className="sub">Este mes, hasta hoy</div>
              </div>
            </div>

            <dl className="desglose">
              <div>
                <dt>Precio de lista</dt>
                <dd className="tnum">{pesos(bruto)}</dd>
              </div>
              <div className="fee">
                <dt>Comisión encontrate</dt>
                <dd className="tnum">− {pesos(comision)}</dd>
              </div>
              <div className="tot">
                <dt>Recibiste</dt>
                <dd className="tnum">{pesos(neto)}</dd>
              </div>
            </dl>

            <div className="fund">
              <Info />
              <span>
                {bruto > 0 ? (
                  <>
                    Sobre {pesos(bruto)} vendidos, la comisión fue{" "}
                    <b>{((comision / bruto) * 100).toFixed(1)}%</b>.
                  </>
                ) : (
                  <>Todavía no hay ventas este mes, así que no hay nada que repartir.</>
                )}
              </span>
            </div>
          </section>

          <section className="card">
            <div className="card-h">
              <div>
                <h2>Cómo funciona</h2>
              </div>
            </div>
            <div className="pasos" style={{ gridTemplateColumns: "minmax(0,1fr)", gap: "var(--s-4)" }}>
              <div className="paso">
                <span className="paso-n">1</span>
                <b>El atleta paga en tu página</b>
                <p>Con tarjeta, débito o dinero en cuenta, todo por Mercado Pago.</p>
              </div>
              <div className="paso">
                <span className="paso-n">2</span>
                <b>La plata entra en tu cuenta, en el momento</b>
                <p>
                  Directo a tu Mercado Pago, con la comisión ya descontada. No pasa por nosotros ni
                  queda retenida acá.
                </p>
              </div>
              <div className="paso">
                <span className="paso-n">3</span>
                <b>La usás como cualquier otra venta tuya</b>
                <p>
                  Los plazos para retirarla a tu banco son los de tu cuenta de Mercado Pago, y los
                  manejás desde ahí.
                </p>
              </div>
            </div>
          </section>
        </div>
      </div>
    </main>
  );
}
