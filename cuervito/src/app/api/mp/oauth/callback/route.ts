import { NextResponse, type NextRequest } from "next/server";

import { env } from "~/env";
import { auth } from "~/server/auth";
import { db } from "~/server/db";
import { exchangeOAuthCode, fetchMpUser } from "~/server/mp";

// Las redirecciones salen con la URL pública: detrás del proxy, req.url es
// localhost y el navegador terminaba en una página que no existe.
const BASE = env.NEXT_PUBLIC_BASE_URL.replace(/\/$/, "");

export async function GET(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.redirect(new URL("/login", BASE));
  }

  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const errorParam = url.searchParams.get("error");

  if (errorParam || !code || !state) {
    return NextResponse.redirect(
      new URL(`/dashboard/pagos?error=${encodeURIComponent(errorParam ?? "missing_code")}`, BASE),
    );
  }

  // Defensive: confirm the state matches the current user. Con «.extra» al
  // final, lo autorizado va a una cuenta adicional (ver /start).
  const [quien, modo] = state.split(".");
  if (quien !== session.user.id) {
    return NextResponse.redirect(new URL(`/dashboard/pagos?error=state_mismatch`, BASE));
  }
  const comoAdicional = modo === "extra";
  const ir = (q: string) => NextResponse.redirect(new URL(`/dashboard/pagos?${q}`, BASE));

  // Must match exactly what we sent to MP in /start (and what's registered in
  // the MP panel). Using req.url here would give localhost behind the proxy.
  const base = BASE;
  const redirectUri = `${base}/api/mp/oauth/callback`;

  try {
    const yo = await db.user.findUnique({
      where: { id: session.user.id },
      select: {
        mpUserId: true,
        mpMulticuenta: true,
        cuentasMp: { select: { id: true, mpUserId: true } },
      },
    });
    if (!yo) return NextResponse.redirect(new URL("/login", BASE));
    if (comoAdicional && !yo.mpMulticuenta && yo.cuentasMp.length === 0) return ir("error=sin_permiso");

    const tokens = await exchangeOAuthCode({ code, redirectUri });
    const expiresAt = new Date(Date.now() + tokens.expiresInSeconds * 1000);
    const mpUserId = BigInt(tokens.userId);
    const credencial = {
      mpAccessToken: tokens.accessToken,
      mpRefreshToken: tokens.refreshToken,
      mpPublicKey: tokens.publicKey,
      mpTokenExpiresAt: expiresAt,
      mpLiveMode: tokens.liveMode,
    };

    /* Qué cuenta se autorizó no lo elige nuestro botón: lo decide con cuál
       está abierto Mercado Pago en ese navegador. Y autorizar de nuevo una
       cuenta que ya estaba conectada emite una credencial nueva para ESA
       cuenta. Por eso la credencial se guarda siempre donde ya vive esa
       cuenta —la principal o una adicional—, se haya entrado por el botón que
       se haya entrado: guardarla en otro lado dejaría la misma cuenta dos
       veces, y descartarla puede dejar a la que estaba con una credencial que
       Mercado Pago ya reemplazó. */
    const yaAdicional = yo.cuentasMp.find((c) => c.mpUserId === mpUserId);
    if (yaAdicional) {
      await db.cuentaMp.update({
        where: { id: yaAdicional.id },
        data: { ...credencial, connectedAt: new Date() },
      });
      return ir(comoAdicional ? "connected=adicional" : "aviso=ya_adicional");
    }

    if (comoAdicional) {
      if (yo.mpUserId === mpUserId) {
        await db.user.update({ where: { id: session.user.id }, data: credencial });
        return ir("error=misma_cuenta");
      }
      // Tenía adicionales pero ya no el permiso: puede volver a conectar las
      // que tiene (arriba), no sumar una nueva.
      if (!yo.mpMulticuenta) return ir("error=sin_permiso");

      const perfil = await fetchMpUser(tokens.accessToken);
      await db.cuentaMp.create({
        data: {
          userId: session.user.id,
          alias: (perfil?.nickname ?? perfil?.email ?? `Cuenta ${tokens.userId}`).slice(0, 60),
          mpEmail: perfil?.email ?? null,
          mpUserId,
          ...credencial,
        },
      });
      return ir("connected=adicional");
    }

    await db.user.update({
      where: { id: session.user.id },
      data: {
        mpUserId,
        ...credencial,
        mpConnectedAt: new Date(),
        mpOnboardingSkipped: false,
      },
    });

    return ir("connected=1");
  } catch (err) {
    console.error("[mp callback] failed:", err);
    return NextResponse.redirect(
      new URL(`/dashboard/pagos?error=oauth_failed`, BASE),
    );
  }
}
