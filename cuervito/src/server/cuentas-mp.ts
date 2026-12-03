import "server-only";

import { CUENTA_PRINCIPAL, type OpcionCuenta } from "~/lib/cuentas-mp";
import { db } from "~/server/db";

/**
 * Las cuentas de Mercado Pago entre las que un fotógrafo puede elegir dónde
 * cobra un evento.
 *
 * Es de quien tiene el permiso mpMulticuenta (lo da un admin) y además conectó
 * al menos una cuenta adicional. Para todos los demás no hay nada que elegir
 * —cobran en la principal— y esto devuelve null: quien llama no muestra el
 * campo, en vez de mostrar un desplegable de una sola opción.
 */
export async function opcionesDeCobro(userId: string): Promise<OpcionCuenta[] | null> {
  return armarOpciones(await db.user.findUnique({ where: { id: userId }, select: SELECT_COBRO }));
}

/** Lo que hay que traer del dueño para armar las opciones. Para quien ya está
 *  consultando al usuario y no quiere un viaje más a la base. */
export const SELECT_COBRO = {
  mpMulticuenta: true,
  mpConnectedAt: true,
  cuentasMp: { orderBy: { connectedAt: "asc" }, select: { id: true, alias: true, mpEmail: true } },
} as const;

export function armarOpciones(
  u: {
    mpMulticuenta: boolean;
    mpConnectedAt: Date | null;
    cuentasMp: { id: string; alias: string; mpEmail: string | null }[];
  } | null,
): OpcionCuenta[] | null {
  if (!u?.mpMulticuenta || u.cuentasMp.length === 0) return null;
  return [
    {
      valor: CUENTA_PRINCIPAL,
      texto: u.mpConnectedAt ? "Cuenta principal" : "Cuenta principal (sin conectar)",
    },
    ...u.cuentasMp.map((c) => ({ valor: c.id, texto: etiquetaCuenta(c) })),
  ];
}

export function etiquetaCuenta(c: { alias: string; mpEmail: string | null }): string {
  return c.mpEmail && c.mpEmail !== c.alias ? `${c.alias} · ${c.mpEmail}` : c.alias;
}

/**
 * Lo que eligió el formulario, llevado a lo que guarda Event.cuentaMpId.
 *
 * Se valida contra `opcionesDeCobro` y no sólo contra "la cuenta existe": así
 * la elección que acepta el servidor es exactamente la que el formulario pudo
 * ofrecer, con el permiso incluido. Sin elección, o con la principal, es null.
 */
export async function cuentaElegida(
  userId: string,
  valor: string | null | undefined,
): Promise<{ ok: true; cuentaMpId: string | null } | { ok: false }> {
  if (!valor || valor === CUENTA_PRINCIPAL) return { ok: true, cuentaMpId: null };
  const opciones = await opcionesDeCobro(userId);
  return opciones?.some((o) => o.valor === valor) ? { ok: true, cuentaMpId: valor } : { ok: false };
}
