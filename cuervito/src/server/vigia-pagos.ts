import "server-only";

import { env } from "~/env";
import { alertar, alertasConfiguradas } from "~/server/alertas";
import { BASE } from "~/server/correos/diseno";
import { db } from "~/server/db";
import { RENOVAR_ANTES_DIAS, renovarCredencial, type Renovacion } from "~/server/mp-token";

/**
 * El vigía de los pagos: renueva las credenciales de Mercado Pago antes de
 * que venzan y avisa cuando no puede.
 *
 * Corre solo, en el proceso, con el mismo idioma que la cola de fotos y el
 * remitente de correos: arranca desde instrumentation.ts, su estado vive en
 * globalThis y cada vuelta va en su try/catch. Cada seis horas alcanza de
 * sobra: la ventana de renovación es de quince días, y lo que se renueva acá
 * es lo que el checkout no tuvo que renovar él solo (mp-token.ts).
 *
 * /api/cron/pagos es la mirilla y el empujón desde afuera.
 *
 * Mira las dos clases de credencial: la principal de cada fotógrafo y las
 * cuentas adicionales (CuentaMp) de quien tiene el permiso mpMulticuenta.
 */

const TICK_MS = 6 * 60 * 60_000;
/** La primera pasada espera a que el proceso termine de levantar. */
const PRIMER_TICK_MS = 60_000;
/** Mientras falten más días que éstos, un refresh que falla no es noticia:
 *  el vigía lo vuelve a intentar cada seis horas. */
const AVISAR_SI_FALTAN_DIAS = 7;
const ZONA = "America/Argentina/Buenos_Aires";

export type ResumenVigia = {
  corridaAt: string;
  revisadas: number;
  renovadas: string[];
  /** Con cuentaId cuando la que falló es una cuenta adicional. */
  fallidas: { userId: string; cuentaId?: string; estado: string; detalle: string }[];
};

declare global {
  var __cuervito_vigia_pagos__:
    | { arrancado: boolean; corriendo: boolean; ultimoResumen: ResumenVigia | null }
    | undefined;
}
const estado = (globalThis.__cuervito_vigia_pagos__ ??= {
  arrancado: false,
  corriendo: false,
  ultimoResumen: null,
});

const dias = (d: Date | null) => (d ? Math.ceil((d.getTime() - Date.now()) / 86_400_000) : null);
const fecha = (d: Date) =>
  d.toLocaleDateString("es-AR", { day: "numeric", month: "long", timeZone: ZONA });

type Fallida = Extract<Renovacion, { estado: "vencida" | "no-renovada" }>;

async function avisar(
  v: { id: string; name: string | null; email: string | null },
  r: Fallida,
  /** La cuenta adicional que falló; sin esto, es la principal. */
  adicional?: { id: string; alias: string; eventos: number },
): Promise<void> {
  const quien = `${v.name ?? "Un fotógrafo sin nombre"}${v.email ? ` (${v.email})` : ""}${adicional ? `, cuenta adicional «${adicional.alias}»` : ""}`;
  const ventas = await db.sale.count({
    where: { sellerId: v.id, status: "PAID", createdAt: { gte: new Date(Date.now() - 90 * 86_400_000) } },
  });
  const donde = adicional
    ? `en ${adicional.eventos === 1 ? "el evento que cobra" : `los ${adicional.eventos} eventos que cobran`} en esa cuenta`
    : "en su tienda";
  const vencio = r.estado === "vencida";
  const cuando = r.venceAt ? ` el ${fecha(r.venceAt)}` : "";
  await alertar({
    clave: adicional ? `mp-credencial:cuenta:${adicional.id}` : `mp-credencial:${v.id}`,
    cadaMin: 24 * 60,
    asunto: vencio
      ? "Un fotógrafo ya no puede cobrar: hay que volver a conectar Mercado Pago"
      : "No se pudo renovar la credencial de Mercado Pago de un fotógrafo",
    lineas: [
      vencio
        ? `La credencial de Mercado Pago de ${quien} venció${cuando} y el intento de renovarla falló. Desde entonces, cada compra ${donde} falla al iniciar el pago.`
        : `La credencial de Mercado Pago de ${quien} vence${cuando} (en ${dias(r.venceAt) ?? "?"} días) y el intento de renovarla falló. El vigía sigue intentando cada seis horas; si llega a vencer, deja de cobrar ${donde}.`,
      `Tuvo ${ventas} ventas en los últimos 90 días, entre todas sus cuentas.`,
      adicional
        ? "Lo arregla el fotógrafo desde Métodos de pago → «Volver a conectar» en esa cuenta, entrando a Mercado Pago con ella: la credencial nueva dura otros 180 días."
        : "Lo arregla el fotógrafo desde Métodos de pago → «Volver a conectar»: Mercado Pago le pide autorizar de nuevo y la credencial nueva dura otros 180 días.",
    ],
    detalle: r.detalle,
    link: { texto: "Ver usuarios", url: `${BASE}/admin/users` },
  });
}

/** Una pasada: renovar lo que vence pronto, avisar lo que no se pudo. */
export async function renovarCredenciales(): Promise<ResumenVigia> {
  if (estado.corriendo && estado.ultimoResumen) return estado.ultimoResumen;
  estado.corriendo = true;
  const resumen: ResumenVigia = {
    corridaAt: new Date().toISOString(),
    revisadas: 0,
    renovadas: [],
    fallidas: [],
  };
  try {
    const limite = new Date(Date.now() + RENOVAR_ANTES_DIAS * 86_400_000);
    const vendedores = await db.user.findMany({
      where: { mpAccessToken: { not: null }, mpTokenExpiresAt: { lt: limite } },
      select: { id: true, name: true, email: true, role: true, testModeEnabled: true },
      orderBy: { mpTokenExpiresAt: "asc" },
    });
    /* Las adicionales, con cuántos eventos cobran en cada una: una que no usa
       ningún evento se renueva igual, pero si falla no deja a nadie sin cobrar
       y no es para despertar a nadie. */
    const adicionales = await db.cuentaMp.findMany({
      where: { mpTokenExpiresAt: { lt: limite } },
      select: {
        id: true,
        alias: true,
        user: { select: { id: true, name: true, email: true } },
        _count: { select: { events: true } },
      },
      orderBy: { mpTokenExpiresAt: "asc" },
    });
    resumen.revisadas = vendedores.length + adicionales.length;

    for (const v of vendedores) {
      const r = await renovarCredencial(v.id);
      if (r.estado === "renovada") {
        resumen.renovadas.push(v.id);
        continue;
      }
      if (r.estado !== "vencida" && r.estado !== "no-renovada") continue;
      resumen.fallidas.push({ userId: v.id, estado: r.estado, detalle: r.detalle });

      /* Un admin en modo de prueba cobra sin Mercado Pago: su credencial
         vencida no deja a nadie sin pagar. Se intenta renovar igual, pero no
         es una alerta. */
      if (v.role === "ADMIN" && v.testModeEnabled) continue;
      const faltan = dias(r.venceAt);
      if (r.estado === "vencida" || (faltan !== null && faltan <= AVISAR_SI_FALTAN_DIAS)) {
        await avisar(v, r);
      }
    }
    for (const c of adicionales) {
      const r = await renovarCredencial(c.user.id, false, c.id);
      if (r.estado === "renovada") {
        resumen.renovadas.push(`${c.user.id}/${c.id}`);
        continue;
      }
      if (r.estado !== "vencida" && r.estado !== "no-renovada") continue;
      resumen.fallidas.push({ userId: c.user.id, cuentaId: c.id, estado: r.estado, detalle: r.detalle });
      if (c._count.events === 0) continue;
      const faltan = dias(r.venceAt);
      if (r.estado === "vencida" || (faltan !== null && faltan <= AVISAR_SI_FALTAN_DIAS)) {
        await avisar(c.user, r, { id: c.id, alias: c.alias, eventos: c._count.events });
      }
    }
    console.log(
      `[vigía pagos] ${resumen.revisadas} revisadas, ${resumen.renovadas.length} renovadas, ${resumen.fallidas.length} sin renovar`,
    );
  } finally {
    estado.corriendo = false;
    estado.ultimoResumen = resumen;
  }
  return resumen;
}

/** Para la mirilla: cada credencial conectada y cuándo vence. */
export async function estadoVigia() {
  const [principales, adicionales] = await Promise.all([
    db.user.findMany({
      where: { mpAccessToken: { not: null } },
      select: { id: true, name: true, mpTokenExpiresAt: true, mpConnectedAt: true },
    }),
    db.cuentaMp.findMany({
      select: {
        id: true,
        mpTokenExpiresAt: true,
        connectedAt: true,
        user: { select: { id: true, name: true } },
      },
    }),
  ]);
  type Fila = {
    id: string;
    name: string | null;
    mpTokenExpiresAt: Date | null;
    mpConnectedAt: Date | null;
    cuentaId: string | null;
  };
  const vendedores: Fila[] = [
    ...principales.map((u) => ({ ...u, cuentaId: null })),
    ...adicionales.map((c) => ({
      id: c.user.id,
      name: c.user.name,
      mpTokenExpiresAt: c.mpTokenExpiresAt,
      mpConnectedAt: c.connectedAt,
      cuentaId: c.id,
    })),
    // Como el orderBy de antes: primero la que vence antes, sin fecha al final.
  ].sort(
    (a, b) => (a.mpTokenExpiresAt?.getTime() ?? Infinity) - (b.mpTokenExpiresAt?.getTime() ?? Infinity),
  );
  return {
    arrancado: estado.arrancado,
    corriendo: estado.corriendo,
    cadaHoras: TICK_MS / 3_600_000,
    renovarAntesDias: RENOVAR_ANTES_DIAS,
    avisosConfigurados: alertasConfiguradas(),
    ultimoResumen: estado.ultimoResumen,
    credenciales: vendedores.map((v) => {
      const d = dias(v.mpTokenExpiresAt);
      return {
        userId: v.id,
        // Null en la principal; el id de CuentaMp en una adicional.
        cuentaId: v.cuentaId,
        nombre: v.name,
        conectadaAt: v.mpConnectedAt?.toISOString() ?? null,
        venceAt: v.mpTokenExpiresAt?.toISOString() ?? null,
        dias: d,
        estado:
          d === null ? "sin-fecha" : d <= 0 ? "vencida" : d <= RENOVAR_ANTES_DIAS ? "por-vencer" : "vigente",
      };
    }),
  };
}

/* ── Arranque ───────────────────────────────────────────────────────────── */

export function arrancarVigiaPagos(): void {
  if (estado.arrancado) return;
  if (!env.PROCESADOR_ACTIVO) return;
  estado.arrancado = true;
  console.log(
    `[vigía pagos] arranca · cada ${TICK_MS / 3_600_000} h, renueva lo que vence en menos de ${RENOVAR_ANTES_DIAS} días`,
  );

  const tick = () => {
    renovarCredenciales().catch((e: unknown) => console.error("[vigía pagos] tick falló:", e));
  };
  const primero = setTimeout(tick, PRIMER_TICK_MS);
  primero.unref?.();
  const cada = setInterval(tick, TICK_MS);
  cada.unref?.();
}
