import "server-only";

import type { Prisma } from "../../generated/prisma";
import {
  POR_PAG,
  type CuentasPanel,
  type FiltroPanel,
  type FotoPanel,
} from "~/lib/fotos-panel";
import { db } from "~/server/db";
import { resolveMediaUrl } from "~/server/media";

/**
 * La grilla del panel, de a una página.
 *
 * Antes la pantalla traía las 600 fotos más nuevas y filtraba en el navegador.
 * En un álbum más grande eso escondía las más viejas: no se podían ver, elegir
 * ni borrar, el filtro «Todas» decía 600 y buscar un dorsal no las encontraba. Subir el techo no era salida —mover miles de filas desde la base
 * en cada visita es lo que hacía tardar treinta segundos a la tienda—, así que
 * el filtro, el dorsal y la página se resuelven acá y viajan veinte fotos.
 *
 * La usan la página (la primera tanda, que va con el HTML) y
 * /api/dashboard/events/[id]/photos (todas las demás).
 */

type Alcance = {
  eventId: string;
  /** `{ uploadedById }` cuando mira un colaborador, que ve sólo las suyas. */
  mias: { uploadedById?: string };
};

/** Una fila sin tamaño es una subida que se firmó y nunca llegó: no es una foto. */
function visibles({ eventId, mias }: Alcance): Prisma.PhotoWhereInput {
  return { eventId, deletedAt: null, fileSize: { not: null }, ...mias };
}

const SIN_DORSAL: Prisma.PhotoWhereInput = {
  ocrProcessedAt: { not: null },
  OR: [{ bibNumbers: null }, { bibNumbers: "" }],
};

function vendida(eventId: string): Prisma.PhotoWhereInput {
  return { orderItems: { some: { sale: { eventId, status: "PAID" } } } };
}

function dondeFiltro(filtro: FiltroPanel, eventId: string): Prisma.PhotoWhereInput {
  if (filtro === "sinrec") return { ocrProcessedAt: null };
  if (filtro === "sindor") return SIN_DORSAL;
  if (filtro === "vend") return vendida(eventId);
  return {};
}

/**
 * Por prefijo, como en la tienda: con "12" aparecen la 12, la 120 y la 1288.
 * bibNumbers guarda los números separados por coma y sin espacios, así que
 * «empieza con» sobre cualquiera son dos condiciones.
 */
function dondeDorsal(dorsal: string): Prisma.PhotoWhereInput {
  if (!dorsal) return {};
  return {
    OR: [{ bibNumbers: { startsWith: dorsal } }, { bibNumbers: { contains: `,${dorsal}` } }],
  };
}

export async function cuentasDelPanel(a: Alcance): Promise<CuentasPanel> {
  const base = visibles(a);
  const [todas, sinrec, sindor, vend] = await Promise.all([
    db.photo.count({ where: base }),
    db.photo.count({ where: { ...base, ocrProcessedAt: null } }),
    db.photo.count({ where: { AND: [base, SIN_DORSAL] } }),
    db.photo.count({ where: { ...base, ...vendida(a.eventId) } }),
  ]);
  return { todas, sinrec, sindor, vend };
}

export async function paginaDelPanel(
  a: Alcance & { filtro: FiltroPanel; dorsal: string; pagina: number },
): Promise<{ fotos: FotoPanel[]; total: number }> {
  const where: Prisma.PhotoWhereInput = {
    AND: [visibles(a), dondeFiltro(a.filtro, a.eventId), dondeDorsal(a.dorsal)],
  };

  const [filas, total] = await Promise.all([
    db.photo.findMany({
      where,
      // El desempate por id no es adorno: cada tanda de subida crea cincuenta
      // fotos con el mismo createdAt, y paginar sólo por fecha repite o saltea
      // justo ahí.
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (Math.max(1, a.pagina) - 1) * POR_PAG,
      take: POR_PAG,
      select: {
        id: true,
        bibNumbers: true,
        previewKey: true,
        previewCleanKey: true,
        ocrProcessedAt: true,
        _count: {
          select: {
            // Las caras indexadas: es lo que dice si a esa foto la va a
            // encontrar alguien por selfie.
            faceRecords: true,
            // Cuántas veces se vendió. En la misma consulta y no en otra
            // aparte: acá lo caro es cada viaje a la base, no la cuenta.
            orderItems: { where: { sale: { eventId: a.eventId, status: "PAID" } } },
          },
        },
      },
    }),
    db.photo.count({ where }),
  ]);

  const fotos = await Promise.all(
    filas.map(async (f) => ({
      id: f.id,
      url: await resolveMediaUrl(f.previewCleanKey ?? f.previewKey ?? "").catch(() => null),
      bib: f.bibNumbers,
      vendida: f._count.orderItems > 0,
      ventas: f._count.orderItems,
      caras: f._count.faceRecords,
      reconocida: f.ocrProcessedAt !== null,
    })),
  );

  return { fotos, total };
}
