import { redirect } from "next/navigation";

import { auth } from "~/server/auth";
import { resolveAvatarUrl } from "~/server/avatar";
import { db } from "~/server/db";
import { slugReservado } from "~/lib/slugs-reservados";

import { iniciales, slugDeNombre } from "./formato";
import type { DatosPerfil } from "./perfil-modal";

/**
 * Control de acceso y datos del encabezado, para todas las pantallas del panel.
 *
 * El control se repite en cada página aunque el layout ya lo haga. No es de
 * más: en el App Router el layout y la página se resuelven EN PARALELO, así
 * que confiar en la redirección del padre hace que la página igual corra con
 * sesión nula y reviente antes de que esa redirección tenga efecto.
 *
 * Que esté en una función y no copiado en cada archivo es lo que evita que
 * dentro de tres pantallas alguien se olvide del segundo control.
 */
export async function sesionPanel() {
  const session = await auth();
  if (!session?.user?.id) redirect("/login?callbackUrl=/dashboard");

  // Ya NO hay control de admin. Mientras esto vivía en /v2 era una vista previa
  // y el candado mandaba al resto al panel viejo; ahora ESTE es el panel, así
  // que ese redirect apuntaría a sí mismo y dejaría a cualquiera que no sea
  // admin dando vueltas en un bucle.

  const userId = session.user.id;
  const yo = await db.user.findUnique({
    where: { id: userId },
    select: {
      name: true,
      slug: true,
      // Para perfilDelRiel, que la anota en las cuentas que entraron por Google.
      onboardingCompletedAt: true,
      image: true,
      bio: true,
      // Para el diálogo de perfil del riel, que se abre sin ir a buscar nada.
      instagramUrl: true,
      websiteUrl: true,
      mpConnectedAt: true,
      // Para que Métodos de pago diga «vencida» cuando Mercado Pago cortó la
      // conexión y hay que volver a autorizar.
      mpTokenExpiresAt: true,
      // Si puede conectar más de una cuenta de Mercado Pago (lo da un admin).
      mpMulticuenta: true,
      // Para puedeUsarHistorias, sin una consulta más en el layout.
      historiasEnabled: true,
    },
  });

  const nombre = yo?.name ?? "fotógrafo";
  return {
    userId,
    yo,
    nombre,
    slug: yo?.slug ?? "tu-usuario",
    iniciales: iniciales(nombre),
    // El rol viaja desde acá y no se vuelve a pedir con otro auth(). El
    // callback jwt de NextAuth consulta la base en CADA auth() para refrescar
    // rol y estado, así que una segunda llamada no es leer una cookie: es un
    // viaje entero a Supabase, y encima en serie después de éste.
    rol: session.user.role,
    historiasEnabled: yo?.historiasEnabled ?? false,
  };
}

/* Las funciones de formateo viven en formato.ts, que no importa nada del
   servidor: así las puede usar también un componente cliente sin arrastrar
   Prisma al navegador. Se reexportan para no tocar lo que ya las importa
   desde acá. */
export { hace, iniciales, pesos, slugDeNombre } from "./formato";

/**
 * Dirección a partir del nombre, con sufijo si está tomada.
 *
 * Es el mismo criterio del alta (src/app/(auth)/signup/actions.ts): al
 * fotógrafo no se le pide que invente un identificador, se le da uno y después
 * puede cambiarlo si quiere desde Mi página.
 *
 * Se usa sólo como red: signup ya asigna slug a todos. Existe para las cuentas
 * viejas que puedan haber quedado sin uno, que si no se caerían al guardar el
 * perfil con un error de un campo que ni siquiera se muestra.
 */
/**
 * Lo que muestra y edita el diálogo de perfil del riel, con la misma consulta
 * de sesionPanel: abrirlo no espera a nadie.
 */
export async function perfilDelRiel(s: Awaited<ReturnType<typeof sesionPanel>>): Promise<DatosPerfil> {
  const { userId, yo, nombre } = s;
  return {
    name: yo?.name ?? "",
    // Con la red de asegurarSlug: el diálogo no muestra la dirección, y sin
    // una guardar fallaría por un campo que no hay forma de arreglar ahí.
    slug: await asegurarSlug(
      userId,
      yo?.name ?? nombre,
      yo?.slug ?? null,
      // Sin fila no hay nada que anotar: se trata como completa.
      yo?.onboardingCompletedAt !== null,
    ),
    bio: yo?.bio ?? "",
    instagramUrl: yo?.instagramUrl ?? "",
    websiteUrl: yo?.websiteUrl ?? "",
    // Resuelta a URL: en la base es una clave de S3 (o, en cuentas viejas, un
    // link de Google que venció). Cruda, el riel mostraba una imagen rota.
    foto: await resolveAvatarUrl(yo?.image),
  };
}

/**
 * Además de la dirección, deja la cuenta dada de alta para la tienda.
 *
 * La tienda no muestra nada de una cuenta sin onboardingCompletedAt (ver
 * app/[slug]/_datos.ts). El registro con email pone esa fecha al crear la
 * cuenta; el de Google no pasa por ningún código nuestro —la fila la crea el
 * adaptador de NextAuth— y entra directo al panel, que no exige el paso. El
 * resultado era un fotógrafo que subía, conectaba Mercado Pago y publicaba, y
 * un link que daba 404. Quien llegó al panel ya tiene lo que pedía ese paso
 * (nombre y dirección), así que se anota acá, que corre en cada pantalla.
 */
export async function asegurarSlug(
  userId: string,
  nombre: string,
  actual: string | null,
  altaCompleta = true,
) {
  if (actual && altaCompleta) return actual;
  let slug = actual;
  if (!slug) {
    const base = slugDeNombre(nombre);
    slug = base;
    for (let i = 2; i < 50; i++) {
      const tomado =
        slugReservado(slug) || (await db.user.findUnique({ where: { slug }, select: { id: true } }));
      if (!tomado) break;
      slug = `${base}-${i}`;
    }
  }
  await db.user.update({
    where: { id: userId },
    data: { slug, ...(altaCompleta ? {} : { onboardingCompletedAt: new Date() }) },
  });
  return slug;
}
