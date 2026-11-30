import { NextResponse, type NextRequest } from "next/server";

import { esFiltro, sanearDorsal, type PaginaPanel } from "~/lib/fotos-panel";
import { accesoEvento, filtroFotosPropias } from "~/server/acceso-evento";
import { auth } from "~/server/auth";
import { paginaDelPanel } from "~/server/fotos-panel";

export const dynamic = "force-dynamic";

/**
 * Una página de la grilla del panel: ?filtro=&dorsal=&pagina=
 *
 * Con las mismas reglas que la pantalla: el dueño y el admin ven todas las
 * fotos del evento; el colaborador, las que subió él.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id: eventId } = await ctx.params;
  const acceso = await accesoEvento(eventId, session.user);
  if (!acceso) {
    return NextResponse.json({ error: "Evento no encontrado" }, { status: 404 });
  }

  const q = req.nextUrl.searchParams;
  const filtro = q.get("filtro");
  const pagina = Number.parseInt(q.get("pagina") ?? "1", 10);
  const alcance = { eventId, mias: filtroFotosPropias(acceso, session.user.id) };

  // Sin las cuentas por filtro: ésas vienen con la página y se ponen al día
  // con cada router.refresh(). Pedirlas acá eran cuatro consultas más por cada
  // cambio de página, para números que no cambian al pasar de página.
  const cuerpo: PaginaPanel = await paginaDelPanel({
    ...alcance,
    filtro: esFiltro(filtro) ? filtro : "todas",
    dorsal: sanearDorsal(q.get("dorsal")),
    pagina: Number.isFinite(pagina) && pagina > 0 ? Math.min(pagina, 100_000) : 1,
  });
  return NextResponse.json(cuerpo, { headers: { "cache-control": "private, no-store" } });
}
