import "server-only";

import { env } from "~/env";
import { db } from "~/server/db";
import { deleteS3Objects } from "~/server/s3";

/**
 * La limpieza diaria: vacía la papelera vencida y apaga los links de descarga
 * que ya caducaron.
 *
 * Corre sola, en el proceso, como la cola de fotos y el vigía de pagos. Antes
 * dependía de que el crontab del VPS llamara a /api/cron/cleanup, y en el VPS
 * no hay cron: no corrió nunca. Se acumularon cientos de fotos borradas hace
 * más de treinta días, todavía en S3 y todavía contando en el espacio de su
 * dueño.
 *
 * Cuándo corrió queda en Setting y no en memoria: el proceso se reinicia en
 * cada deploy, y con un reloj en memoria un día de varios deploys la correría
 * varias veces y una semana sin deploys… también, pero por otra razón. Se mira
 * cada hora y se corre si pasaron más de veinticuatro desde la última.
 *
 * /api/cron/cleanup sigue existiendo como empujón desde afuera.
 */

export const CLAVE_LIMPIEZA = "cron:cleanup:ultimaCorrida";

const LOTE = 500;
/** Tope por corrida: un atraso grande se achica en días, no de un saque. */
const LOTES_POR_CORRIDA = 4;
const CADA_MS = 24 * 60 * 60_000;
const TICK_MS = 60 * 60_000;
/** La primera mirada espera a que el proceso termine de levantar. */
const PRIMER_TICK_MS = 5 * 60_000;

export type ResumenLimpieza = {
  photosDeleted: number;
  tokensExpired: number;
  photoBacklogRemaining: boolean;
  /** Si S3 no dejó borrar: las filas quedan y se reintenta mañana. */
  s3Fallo: boolean;
};

declare global {
  var __cuervito_limpieza__: { arrancada: boolean; corriendo: boolean } | undefined;
}
const estado = (globalThis.__cuervito_limpieza__ ??= { arrancada: false, corriendo: false });

export async function limpiar(): Promise<ResumenLimpieza> {
  const ahora = new Date();
  const corte = new Date(ahora.getTime() - env.PHOTO_RETENTION_DAYS * 24 * 60 * 60_000);

  // ── 1) Fotos borradas hace más que la retención: se van de S3 y de la base.
  let photosDeleted = 0;
  let quedan = false;
  let s3Fallo = false;
  for (let vuelta = 0; vuelta < LOTES_POR_CORRIDA; vuelta++) {
    const vencidas = await db.photo.findMany({
      where: { deletedAt: { not: null, lt: corte } },
      take: LOTE,
      select: {
        id: true,
        storageKey: true,
        previewKey: true,
        previewCleanKey: true,
        // La miniatura y la de portfolio también: si no, quedan sin dueño.
        thumbKey: true,
        portfolioKey: true,
      },
    });
    if (vencidas.length === 0) break;

    const claves = vencidas
      .flatMap((p) => [p.storageKey, p.previewKey, p.previewCleanKey, p.thumbKey, p.portfolioKey])
      .filter((k): k is string => Boolean(k));

    // Si S3 falla, las filas quedan: se reintenta mañana en vez de dejar
    // archivos pagando storage sin nada que los nombre.
    try {
      // DeleteObjects acepta hasta 1000 claves por llamada, y cada foto trae
      // hasta cinco: un lote de 500 fotos son 2500. Va de a mil.
      for (let i = 0; i < claves.length; i += 1000) await deleteS3Objects(claves.slice(i, i + 1000));
    } catch (err) {
      console.error("[limpieza] S3 no dejó borrar:", err);
      s3Fallo = true;
      quedan = true;
      break;
    }

    const r = await db.photo.deleteMany({ where: { id: { in: vencidas.map((p) => p.id) } } });
    photosDeleted += r.count;
    quedan = vencidas.length === LOTE;
    if (!quedan) break;
  }

  // ── 2) Links de descarga vencidos: se limpia el token y la fecha.
  const tokens = await db.sale.updateMany({
    where: { downloadToken: { not: null }, downloadTokenExpires: { lt: ahora } },
    data: { downloadToken: null, downloadTokenExpires: null },
  });

  // Queda anotado cuándo corrió: es lo que se puede mirar desde afuera, y lo
  // que decide si hoy ya se hizo.
  await db.setting
    .upsert({
      where: { key: CLAVE_LIMPIEZA },
      create: { key: CLAVE_LIMPIEZA, value: ahora.toISOString() },
      update: { value: ahora.toISOString() },
    })
    .catch(() => undefined);

  return { photosDeleted, tokensExpired: tokens.count, photoBacklogRemaining: quedan, s3Fallo };
}

async function siToca(): Promise<void> {
  if (estado.corriendo) return;
  estado.corriendo = true;
  try {
    const fila = await db.setting.findUnique({ where: { key: CLAVE_LIMPIEZA }, select: { value: true } });
    const ultima = fila ? Date.parse(fila.value) : NaN;
    if (Number.isFinite(ultima) && Date.now() - ultima < CADA_MS) return;
    const r = await limpiar();
    console.log(
      `[limpieza] ${r.photosDeleted} fotos de la papelera, ${r.tokensExpired} links vencidos${r.photoBacklogRemaining ? " · queda atraso" : ""}`,
    );
  } finally {
    estado.corriendo = false;
  }
}

export function arrancarLimpieza(): void {
  if (estado.arrancada) return;
  if (!env.PROCESADOR_ACTIVO) return;
  estado.arrancada = true;
  console.log(`[limpieza] arranca · una vez por día, retención de ${env.PHOTO_RETENTION_DAYS} días`);

  const tick = () => {
    siToca().catch((e: unknown) => console.error("[limpieza] tick falló:", e));
  };
  const primero = setTimeout(tick, PRIMER_TICK_MS);
  primero.unref?.();
  const cada = setInterval(tick, TICK_MS);
  cada.unref?.();
}
