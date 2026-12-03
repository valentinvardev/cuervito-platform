import { NextResponse, type NextRequest } from "next/server";

import { env } from "~/env";
import { auth } from "~/server/auth";
import { db } from "~/server/db";
import { buildOAuthUrl, isMpConfigured } from "~/server/mp";

// Las redirecciones salen con la URL pública: detrás del proxy, req.url es
// localhost y el navegador terminaba en una página que no existe.
const BASE = env.NEXT_PUBLIC_BASE_URL.replace(/\/$/, "");

export async function GET(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.redirect(new URL("/login?callbackUrl=/dashboard/pagos", BASE));
  }
  if (!isMpConfigured()) {
    return NextResponse.json(
      { error: "Mercado Pago no está configurado en este servidor." },
      { status: 500 },
    );
  }

  // Use the public base URL — req.url sees the localhost:3005 origin behind
  // the nginx proxy, but MP needs the exact URI we registered in their panel.
  const base = BASE;
  const redirectUri = `${base}/api/mp/oauth/callback`;

  /* ?cuenta=nueva: lo que se autorice va a una cuenta ADICIONAL y no pisa la
     principal. Viaja en el state, que Mercado Pago devuelve tal cual al
     callback. Sólo para quien tiene el permiso o ya tiene alguna adicional
     (que puede necesitar volver a conectarla aunque le hayan sacado el
     permiso); el callback lo vuelve a mirar. */
  const adicional = new URL(req.url).searchParams.get("cuenta") === "nueva";
  if (adicional) {
    const yo = await db.user.findUnique({
      where: { id: session.user.id },
      select: { mpMulticuenta: true, _count: { select: { cuentasMp: true } } },
    });
    if (!yo?.mpMulticuenta && !yo?._count.cuentasMp) {
      return NextResponse.redirect(new URL("/dashboard/pagos?error=sin_permiso", BASE));
    }
  }
  const state = adicional ? `${session.user.id}.extra` : session.user.id;
  const url = buildOAuthUrl({ state, redirectUri });
  return NextResponse.redirect(url);
}
