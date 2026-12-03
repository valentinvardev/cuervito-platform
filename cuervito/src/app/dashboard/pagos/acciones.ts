"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { auth } from "~/server/auth";
import { db } from "~/server/db";

/**
 * Las cuentas adicionales de Mercado Pago, desde Métodos de pago.
 *
 * Conectar una no está acá: es el OAuth de /api/mp/oauth/start?cuenta=nueva.
 * Acá, lo que se hace con una ya conectada: cambiarle el nombre y quitarla.
 * Las dos buscan la cuenta junto con su dueño, así que el id de una cuenta
 * ajena no encuentra nada.
 */

function campo(fd: FormData, nombre: string): string {
  const v = fd.get(nombre);
  return typeof v === "string" ? v.trim() : "";
}

async function miCuenta(fd: FormData) {
  const session = await auth();
  if (!session?.user?.id) redirect("/login?callbackUrl=/dashboard/pagos");
  const id = campo(fd, "id");
  const cuenta = id
    ? await db.cuentaMp.findFirst({
        where: { id, userId: session.user.id },
        select: { id: true, _count: { select: { events: true } } },
      })
    : null;
  return cuenta;
}

export async function renombrarCuentaMpAction(fd: FormData): Promise<void> {
  const cuenta = await miCuenta(fd);
  const alias = campo(fd, "alias").slice(0, 60);
  if (!cuenta || !alias) return;
  await db.cuentaMp.update({ where: { id: cuenta.id }, data: { alias } });
  revalidatePath("/dashboard/pagos");
}

/**
 * Quitar una cuenta adicional.
 *
 * No se puede mientras haya eventos que cobran en ella. La alternativa era
 * pasarlos solos a la principal, y eso es mover adónde va la plata de un
 * evento sin que nadie lo haya decidido: primero se les elige otra cuenta, uno
 * por uno, y después se quita.
 *
 * Quitarla borra la credencial de nuestro lado. Un pago de esa cuenta que
 * Mercado Pago todavía no confirmó ya no se va a poder leer, y la pantalla lo
 * avisa antes del botón.
 */
export async function quitarCuentaMpAction(fd: FormData): Promise<void> {
  const cuenta = await miCuenta(fd);
  if (!cuenta) return;
  if (cuenta._count.events > 0) redirect(`/dashboard/pagos?error=cuenta_en_uso`);
  await db.cuentaMp.delete({ where: { id: cuenta.id } });
  revalidatePath("/dashboard/pagos");
  redirect("/dashboard/pagos?aviso=cuenta_quitada");
}
