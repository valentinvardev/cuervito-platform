/**
 * Lo que comparten el servidor y la grilla del panel: qué es una foto ahí, de a
 * cuántas se pagina y qué filtros hay. Va aparte de ~/server/fotos-panel para
 * que el componente de cliente lo pueda importar.
 */

export const POR_PAG = 20;

export const FILTROS = [
  { k: "todas", txt: "Todas" },
  { k: "sinrec", txt: "Sin reconocer" },
  { k: "sindor", txt: "Sin dorsal" },
  { k: "vend", txt: "Vendidas" },
] as const;

export type FiltroPanel = (typeof FILTROS)[number]["k"];

export function esFiltro(v: string | null | undefined): v is FiltroPanel {
  return FILTROS.some((f) => f.k === v);
}

export type FotoPanel = {
  id: string;
  url: string | null;
  bib: string | null;
  vendida: boolean;
  ventas: number;
  caras: number;
  reconocida: boolean;
};

/** Cuántas fotos hay en cada filtro, sobre el evento entero. */
export type CuentasPanel = Record<FiltroPanel, number>;

export type PaginaPanel = {
  fotos: FotoPanel[];
  /** Cuántas cumplen el filtro y el dorsal, no cuántas vinieron. */
  total: number;
};

/** El mismo saneo en el campo, en ?dorsal= y en el endpoint. */
export function sanearDorsal(v: string | null | undefined): string {
  return (v ?? "").replace(/[^0-9]/g, "").slice(0, 5);
}
