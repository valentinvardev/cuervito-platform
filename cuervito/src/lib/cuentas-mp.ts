/**
 * Lo que comparten el servidor y los formularios sobre "en qué cuenta de
 * Mercado Pago cobra este evento". Sin imports del servidor, para que lo pueda
 * usar un componente cliente.
 */

/** El valor del desplegable que significa "la cuenta principal": en la base es
 *  cuentaMpId = null, y un desplegable no tiene cómo mandar un null. */
export const CUENTA_PRINCIPAL = "principal";

export type OpcionCuenta = { valor: string; texto: string };
