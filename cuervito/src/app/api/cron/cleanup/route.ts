import { NextResponse, type NextRequest } from "next/server";

import { env } from "~/env";
import { barrerHuerfanas } from "~/server/cola-fotos";
import { limpiar } from "~/server/limpieza";

export const dynamic = "force-dynamic";

/**
 * La limpieza diaria, pedida desde afuera con
 *   Authorization: Bearer <CRON_SECRET>
 *
 * Ya no es el mecanismo: la limpieza corre sola en el proceso una vez por día
 * (server/limpieza.ts), porque el VPS no tiene cron y esto no lo llamaba
 * nadie. Queda como empujón a mano.
 *
 *  1. Las subidas que se firmaron y nunca llegaron (barrerHuerfanas). Va
 *     primero: el paso siguiente devuelve 502 si S3 falla, y no tiene que
 *     saltearla.
 *  2. Las fotos borradas hace más de PHOTO_RETENTION_DAYS se van de S3 y de
 *     la base (SaleItem.photoId queda en null).
 *  3. Los links de descarga vencidos pierden el token. La venta queda.
 */
export async function POST(req: NextRequest) {
  if (!env.CRON_SECRET) {
    return NextResponse.json({ error: "CRON_SECRET no configurado" }, { status: 503 });
  }
  const authHeader = req.headers.get("authorization") ?? "";
  if (authHeader !== `Bearer ${env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const huerfanas = await barrerHuerfanas();
  const r = await limpiar();

  return NextResponse.json(
    {
      ...(r.s3Fallo ? { error: "S3 delete failed" } : {}),
      photosDeleted: r.photosDeleted,
      huerfanas,
      tokensExpired: r.tokensExpired,
      photoBacklogRemaining: r.photoBacklogRemaining,
    },
    { status: r.s3Fallo ? 502 : 200 },
  );
}
