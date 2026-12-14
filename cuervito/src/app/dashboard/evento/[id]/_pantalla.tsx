"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  Check,
  Copy,
  ExternalLink,
  Image as ImagenIcono,
  Info,
  ListFilter,
  Percent,
  ScanFace,
  ScanSearch,
  ShieldCheck,
  ShoppingBag,
  Tag,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";

import { CUENTA_PRINCIPAL, type OpcionCuenta } from "~/lib/cuentas-mp";
import { DISCIPLINAS } from "~/lib/disciplinas";
import {
  FILTROS,
  POR_PAG,
  type CuentasPanel,
  type FiltroPanel,
  type FotoPanel,
  type PaginaPanel,
} from "~/lib/fotos-panel";

import { Desplegable } from "../../_components/desplegable";
import { Fecha } from "../../_components/fecha";
import {
  borrarEventoAction,
  guardarBarridoAction,
  guardarCuentaMpAction,
  guardarDatosAction,
  guardarPrecioAction,
  publicarAction,
} from "./acciones";
import { Descuentos } from "./_descuentos";
import { type Colaborador, Equipo } from "./_equipo";
import { Soltador } from "./_soltador";
import { Visor } from "./_visor";

type Foto = FotoPanel;
/** Lo del colaborador que mira: sus fotos, sus ventas y lo que le toca. */
type MiParte = {
  fotos: number;
  vendidas: number;
  comision: string;
  pct: number;
  alcance: "NONE" | "OWN" | "ALL";
};

/** Tope de la portada. El mismo que acepta el endpoint. */
const MAX_PORTADA = 8 * 1024 * 1024;

/** Cuánto se espera después de la última tecla del dorsal antes de pedir. */
const RETARDO_DORSAL = 250;

/**
 * Pantalla del evento.
 *
 * Las tres tarjetas-solapa de la versión actual (Galería, Monetización, Info)
 * ocupaban una franja de alto permanente sólo para elegir pestaña. En una
 * pantalla donde el fotógrafo viene a mirar sus fotos, ese espacio es de las
 * fotos: acá las solapas son una barra compacta.
 *
 * La grilla se pagina, y se pagina EN EL SERVIDOR: `fotos` es la primera página
 * y las demás —otra página, otro filtro, un dorsal— se piden de a veinte a
 * /api/dashboard/events/[id]/photos. Antes venían las 600 más nuevas y se
 * filtraba acá, así que en un álbum más grande el resto no existía.
 *
 * La demo (`simulado`) no tiene servidor al que pedirle: ahí `fotos` son todas
 * y se filtra en memoria, como antes.
 */
export function Pantalla({
  evento,
  fotos,
  totalFotos,
  cuentas: cuentasIniciales,
  colaboradores,
  publico,
  yo,
  fotosDelDueno,
  vendidasDelDueno = null,
  totalEvento = 0,
  deudaTotal = null,
  comoColaborador = null,
  miParte = null,
  simulado = false,
  historias = false,
  dorsalInicial = "",
  comoAdmin = null,
}: {
  evento: {
    id: string;
    nombre: string;
    fecha: string | null;
    lugar: string | null;
    disciplina: string | null;
    /** Para el selector de fecha, que trabaja en aaaa-mm-dd y no en "14 de agosto". */
    fechaISO: string | null;
    portada: string | null;
    publicado: boolean;
    precio: number;
    /** Si esta cuenta tiene el permiso de regalar fotos. Decide qué significa
     *  poner el precio en cero, que son dos cosas opuestas. */
    puedeRegalar: boolean;
    /** Las cuentas de Mercado Pago del dueño entre las que se puede elegir
     *  dónde cobra el evento. Null o ausente: no hay nada que elegir. */
    cuentasMp?: OpcionCuenta[] | null;
    /** La elegida hoy: el id de una adicional, o CUENTA_PRINCIPAL. */
    cuentaMp?: string;
    /** El nombre de la adicional en la que cobra, si cobra en una. */
    cuentaMpNombre?: string | null;
    comision: number;
    reconocimiento: boolean;
    leeDorsales: boolean;
    /** Si el barrido rige en este evento: lo suyo o, si no eligió, lo de Mi página. */
    barrido: boolean;
    /** Si todavía no eligió nada acá y está siguiendo a Mi página. */
    barridoHeredado: boolean;
    /** Tope por foto, para avisar antes de mandar y no después. */
    maxFoto: number;
    descripcion: string | null;
    total: number;
    reconocidas: number;
    /** Fotos que llegaron y todavía no se ven en la tienda. */
    noVisibles: number;
    /** Nombres de las que se dieron por perdidas: hay que volver a exportarlas. */
    noSePudieron: string[];
    conDorsal: number;
    ventas: number;
    recaudado: string;
  };
  /** La primera página (con ?dorsal= aplicado). En la demo, todas. */
  fotos: Foto[];
  /** Cuántas hay en esa primera vista, no cuántas vinieron. */
  totalFotos?: number;
  /** Cuántas hay en cada filtro, sobre el evento entero. */
  cuentas?: CuentasPanel;
  colaboradores: Colaborador[];
  publico: string | null;
  yo: string;
  fotosDelDueno: number;
  /** Cuántas vendió el dueño. Null cuando quien mira no lo ve. */
  vendidasDelDueno?: number | null;
  /** Las fotos de todo el evento, para el colaborador, que ve sólo las suyas. */
  totalEvento?: number;
  /** Lo que el dueño debe entre todos, formateado. */
  deudaTotal?: string | null;
  /**
   * Modo demo. Lo usa /demo/subida para grabar esta misma pantalla subiendo
   * un álbum sin tocar la red ni crear fotos de verdad.
   */
  simulado?: boolean;
  /** Tiene el estudio de historias: al terminar de subir se le ofrece armar una. */
  historias?: boolean;
  /** El dorsal con el que se llega desde el buscador de la barra (?dorsal=). */
  dorsalInicial?: string;
  /**
   * El nombre del dueño, cuando el que mira es un admin y el evento es de otro.
   * Se esconde lo que es sólo del dueño (ver src/server/acceso-evento.ts):
   * subir fotos, descuentos, invitar y borrar el evento.
   */
  comoAdmin?: string | null;
  /**
   * El nombre del dueño, cuando el que mira es un colaborador. Sube fotos y
   * ve las suyas; el precio, la portada, publicar, invitar y borrar son del
   * dueño, y las ventas de los demás no las ve.
   */
  comoColaborador?: string | null;
  /** Lo suyo, cuando mira un colaborador. */
  miParte?: MiParte | null;
}) {
  const [publicando, empezarPub] = useTransition();

  // La portada se podía poner al crear el evento y después nunca más. El que
  // se equivocaba de foto —o la subía antes de tener una buena— se quedaba con
  // esa para siempre, y es lo primero que ve el atleta en la página de venta.
  const portadaRef = useRef<HTMLInputElement>(null);
  const [subiendoPortada, setSubiendoPortada] = useState(false);
  const [errorPortada, setErrorPortada] = useState<string | null>(null);

  async function cambiarPortada(archivo: File) {
    setErrorPortada(null);
    // Se filtra acá además del servidor: subir ocho megas para que los
    // rechacen del otro lado es esperar al pedo con datos móviles.
    if (!["image/jpeg", "image/png", "image/webp"].includes(archivo.type)) {
      setErrorPortada("Tiene que ser JPG, PNG o WebP.");
      return;
    }
    if (archivo.size > MAX_PORTADA) {
      setErrorPortada("La portada no puede pesar más de 8 MB.");
      return;
    }
    setSubiendoPortada(true);
    try {
      const cuerpo = new FormData();
      cuerpo.append("cover", archivo);
      const r = await fetch(`/api/dashboard/events/${evento.id}/cover`, {
        method: "POST",
        body: cuerpo,
      });
      if (!r.ok) {
        const d = (await r.json().catch(() => ({}))) as { error?: string };
        throw new Error(d.error ?? "No se pudo subir la portada.");
      }
      router.refresh();
    } catch (e) {
      setErrorPortada(e instanceof Error ? e.message : "No se pudo subir la portada.");
    } finally {
      setSubiendoPortada(false);
    }
  }

  async function quitarPortada() {
    setErrorPortada(null);
    setSubiendoPortada(true);
    try {
      const r = await fetch(`/api/dashboard/events/${evento.id}/cover`, { method: "DELETE" });
      if (!r.ok) throw new Error("No se pudo quitar la portada.");
      router.refresh();
    } catch (e) {
      setErrorPortada(e instanceof Error ? e.message : "No se pudo quitar la portada.");
    } finally {
      setSubiendoPortada(false);
    }
  }
  const [avisoPub, setAvisoPub] = useState<string | null>(null);


  const [solapa, setSolapa] = useState<"fotos" | "precio" | "equipo" | "info">("fotos");
  const [filtro, setFiltro] = useState<FiltroPanel>("todas");
  const [buscado, setBuscado] = useState(dorsalInicial);
  const [pagina, setPagina] = useState(1);
  // Buscar otro dorsal desde la barra estando ya en este evento es la misma
  // ruta con otro ?dorsal=: el componente no se vuelve a montar, así que el
  // estado se pone al día acá.
  useEffect(() => {
    setBuscado(dorsalInicial);
    setPagina(1);
  }, [dorsalInicial]);
  const [abierto, setAbierto] = useState(false);
  const [copiado, setCopiado] = useState(false);

  const router = useRouter();
  const [elegidas, setElegidas] = useState<Set<string>>(new Set());
  const [borrando, setBorrando] = useState(false);
  const [errorLote, setErrorLote] = useState<string | null>(null);

  // Índice dentro de la página que se está viendo en grande, o null.
  const [viendo, setViendo] = useState<number | null>(null);

  // El modo selección se prende tocando un tilde y se apaga cuando no queda
  // ninguna elegida. No es un estado aparte: si hubiera un interruptor propio,
  // se podría quedar prendido sin nada seleccionado y las fotos dejarían de
  // abrirse sin motivo visible.
  const modoSel = elegidas.size > 0;

  function alternar(id: string) {
    setElegidas((prev) => {
      const s = new Set(prev);
      if (s.has(id)) s.delete(id);
      else s.add(id);
      return s;
    });
  }

  /** Borrar fotos. La usan la barra de selección y el visor. */
  async function borrarFotos(ids: string[]) {
    if (ids.length === 0) return;
    setBorrando(true);
    setErrorLote(null);
    try {
      // De a 500, que es el tope del endpoint.
      for (let i = 0; i < ids.length; i += 500) {
        const r = await fetch(`/api/dashboard/events/${evento.id}/photos/bulk-delete`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ photoIds: ids.slice(i, i + 500) }),
        });
        if (!r.ok) {
          const d = (await r.json().catch(() => ({}))) as { error?: string };
          throw new Error(d.error ?? "No se pudieron borrar");
        }
      }
      setElegidas(new Set());
      router.refresh();
    } catch (e) {
      setErrorLote(e instanceof Error ? e.message : "No se pudieron borrar");
    } finally {
      setBorrando(false);
    }
  }

  // La barra flotante y el recuadro de cada foto cuelgan de :root[data-sel] en
  // el CSS del laboratorio, que es lo que hace que la barra entre deslizándose
  // desde abajo en vez de aparecer de golpe.
  useEffect(() => {
    document.documentElement.dataset.sel = elegidas.size > 0 ? "on" : "";
    return () => {
      document.documentElement.dataset.sel = "";
    };
  }, [elegidas]);

  // Escape cancela la selección, que es lo primero que prueba cualquiera.
  useEffect(() => {
    if (elegidas.size === 0) return;
    const alTecla = (e: KeyboardEvent) => {
      if (e.key === "Escape") setElegidas(new Set());
    };
    window.addEventListener("keydown", alTecla);
    return () => window.removeEventListener("keydown", alTecla);
  }, [elegidas.size]);

  // Al cambiar de solapa o de filtro la selección se cancela. Si no, quedaba la
  // barra flotante diciendo "12 seleccionadas" sobre una grilla que ya
  // muestra otras fotos, y Eliminar borraba doce que no estaban a la vista.
  useEffect(() => {
    setElegidas(new Set());
    // Y se cierra el visor: si no, queda mirando una foto que ya no está en la
    // lista, y las flechas se mueven sobre otro conjunto. La página va como
    // `pagina` y no como `pag`, que se calcula más abajo.
    setViendo(null);
  }, [solapa, filtro, buscado, pagina]);

  /* ── La grilla ──────────────────────────────────────────────────────────
     Dos caminos con la misma salida (trozo, cuántas hay, las cuentas):
     en la demo se filtra `fotos` en memoria; en el panel de verdad se pide la
     página al servidor. */

  // El dorsal va con retardo porque cada tecla sería un pedido.
  const [buscadoTardio, setBuscadoTardio] = useState(dorsalInicial);
  useEffect(() => {
    if (simulado) return;
    const reloj = setTimeout(() => setBuscadoTardio(buscado), RETARDO_DORSAL);
    return () => clearTimeout(reloj);
  }, [buscado, simulado]);

  // La vista con la que llegó la página: ésa ya está en `fotos`, no se pide.
  const enInicial = filtro === "todas" && buscadoTardio === dorsalInicial && pagina === 1;

  const [traida, setTraida] = useState<PaginaPanel | null>(null);
  const [trayendo, setTrayendo] = useState(false);
  const [falloGrilla, setFalloGrilla] = useState(false);
  const [reintento, setReintento] = useState(0);
  // Para descartar respuestas viejas: pasar tres páginas rápido puede hacer
  // que la segunda llegue después de la tercera y pise lo que se está mirando.
  const turno = useRef(0);

  useEffect(() => {
    if (simulado) return;
    const mio = ++turno.current;
    setFalloGrilla(false);
    if (enInicial) {
      setTraida(null);
      setTrayendo(false);
      return;
    }
    setTrayendo(true);
    void (async () => {
      try {
        const u = new URLSearchParams({ filtro, pagina: String(pagina) });
        if (buscadoTardio) u.set("dorsal", buscadoTardio);
        const r = await fetch(`/api/dashboard/events/${evento.id}/photos?${u.toString()}`);
        if (turno.current !== mio) return;
        if (!r.ok) throw new Error(String(r.status));
        const d = (await r.json()) as PaginaPanel;
        if (turno.current !== mio) return;
        setTraida(d);
      } catch {
        if (turno.current === mio) setFalloGrilla(true);
      } finally {
        if (turno.current === mio) setTrayendo(false);
      }
    })();
    // `fotos` entra a propósito: cambia con cada router.refresh() —una subida
    // que terminó, un borrado—, y ahí la página que se está mirando también
    // quedó vieja.
  }, [simulado, enInicial, filtro, buscadoTardio, pagina, fotos, evento.id, reintento]);

  const enMemoria = useMemo(() => {
    if (!simulado) return null;
    const c: CuentasPanel = { todas: fotos.length, sinrec: 0, sindor: 0, vend: 0 };
    for (const f of fotos) {
      if (!f.reconocida) c.sinrec++;
      else if (!f.bib) c.sindor++;
      if (f.vendida) c.vend++;
    }
    const filtradas = fotos.filter((f) => {
      if (filtro === "sinrec" && f.reconocida) return false;
      if (filtro === "sindor" && (!f.reconocida || f.bib)) return false;
      if (filtro === "vend" && !f.vendida) return false;
      // Por prefijo y no exacto: se tipea "12" y aparecen 1247 y 1288
      // mientras se sigue escribiendo.
      if (buscado && !(f.bib ?? "").split(",").some((b) => b.trim().startsWith(buscado))) return false;
      return true;
    });
    return { cuentas: c, filtradas };
  }, [simulado, fotos, filtro, buscado]);

  // Mientras viaja un pedido se sigue mostrando lo anterior: una grilla que
  // se vacía y se vuelve a llenar en cada página parpadea.
  const vista: PaginaPanel =
    enInicial || !traida ? { fotos, total: totalFotos ?? fotos.length } : traida;

  // Las cuentas por filtro son del evento entero y vienen con la página: no
  // cambian al pasar de página, así que no se vuelven a pedir.
  const cuentas: CuentasPanel = enMemoria?.cuentas ??
    cuentasIniciales ?? { todas: evento.total, sinrec: 0, sindor: 0, vend: 0 };
  const totalFiltradas = enMemoria ? enMemoria.filtradas.length : vista.total;
  const paginas = Math.max(1, Math.ceil(totalFiltradas / POR_PAG));
  const pag = Math.min(pagina, paginas);
  const trozo = enMemoria
    ? enMemoria.filtradas.slice((pag - 1) * POR_PAG, pag * POR_PAG)
    : vista.fotos;

  // Borrar la última página entera deja `pagina` apuntando a una que ya no
  // existe: el servidor contesta cero fotos y un total que da menos páginas.
  useEffect(() => {
    if (!simulado && !trayendo && pagina > paginas) setPagina(paginas);
  }, [simulado, trayendo, pagina, paginas]);

  const faltan = evento.total - evento.reconocidas;

  return (
    <main className="canvas">
      <div className="canvas-in">
        <Link
          href={comoAdmin ? "/admin/eventos" : "/dashboard/eventos"}
          className="btn btn-ghost btn-sm"
          style={{ justifySelf: "start" }}
        >
          <ArrowLeft /> {comoAdmin ? "Eventos de todos" : "Eventos"}
        </Link>

        {/* Que no quede duda de que es el evento de otro: lo que se toque acá
            lo ve su dueño en su panel y los atletas en la tienda. */}
        {comoAdmin && (
          <div className="porque">
            <ShieldCheck />
            <span>
              Estás en el evento de <b>{comoAdmin}</b> como admin. Podés cambiar la portada, los
              datos y el precio, publicarlo y sacar fotos. Subir fotos, invitar, los descuentos y
              borrar el evento son sólo de su dueño.
            </span>
          </div>
        )}

        {comoColaborador && (
          <div className="porque">
            <Users />
            <span>
              Colaborás en el evento de <b>{comoColaborador}</b>. Subís tus fotos y ves cómo se
              venden; el precio, la portada y publicar son de {comoColaborador.split(" ")[0]}.
            </span>
          </div>
        )}

        <section
          className="banda"
          style={
            evento.portada ? { backgroundImage: `url(${evento.portada})`, backgroundSize: "cover" } : undefined
          }
        >
          <div className="banda-in">
            <div>
              <div className="banda-meta">
                {evento.publicado ? (
                  <span className="pill live">
                    <i /> Publicado
                  </span>
                ) : (
                  <span className="pill draft">
                    <i /> Borrador
                  </span>
                )}
                <span className="dato">
                  {evento.fecha ?? "Sin fecha"}
                  {evento.lugar && (
                    <>
                      <i />
                      {evento.lugar}
                    </>
                  )}
                </span>
              </div>
              <h1>{evento.nombre}</h1>
            </div>
            {/* Publicar es la acción de la pantalla, así que va en la banda y
                no adentro de una solapa. Antes acá había un link que se iba al
                panel viejo. */}
            {/* Portada y publicar son del dueño, o de un admin. */}
            {!comoColaborador && (
            <div className="banda-acc">
              {(avisoPub ?? errorPortada) && (
                <span className="btn btn-vidrio">{avisoPub ?? errorPortada}</span>
              )}

              {/* Cambiar la portada. Va acá, sobre la propia portada, y no
                  enterrado en la solapa de Info: es el único lugar donde se
                  ve el resultado mientras se decide. */}
              <input
                ref={portadaRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void cambiarPortada(f);
                  // Se limpia para que elegir el mismo archivo dos veces
                  // vuelva a disparar el change.
                  e.target.value = "";
                }}
              />
              <button
                className="btn btn-vidrio"
                type="button"
                disabled={subiendoPortada}
                onClick={() => portadaRef.current?.click()}
                data-tip="JPG, PNG o WebP, hasta 8 MB"
              >
                <ImagenIcono />
                {subiendoPortada
                  ? "Subiendo"
                  : evento.portada
                    ? "Cambiar portada"
                    : "Poner portada"}
              </button>

              {evento.portada && !subiendoPortada && (
                <button
                  className="btn btn-vidrio"
                  type="button"
                  onClick={() => void quitarPortada()}
                  data-tip="Vuelve al fondo sin foto"
                  aria-label="Quitar portada"
                >
                  <X />
                </button>
              )}
              <button
                className="btn btn-vidrio"
                type="button"
                disabled={publicando}
                onClick={() =>
                  empezarPub(async () => {
                    const r = await publicarAction(evento.id);
                    if (r.error) {
                      setAvisoPub(r.error);
                      setTimeout(() => setAvisoPub(null), 3000);
                    }
                  })
                }
              >
                {publicando
                  ? "Un momento"
                  : evento.publicado
                    ? "Despublicar"
                    : "Publicar evento"}
              </button>
            </div>
            )}
          </div>
        </section>

        {/* Publicar sin repartir el link no vende nada, así que el paso
            siguiente a publicar va a la vista y no enterrado. */}
        {publico && (
          <div className="link-pub">
            <ExternalLink />
            <span className="url">encontrate.app{publico}</span>
            <button
              className="btn btn-ghost btn-sm"
              onClick={() => {
                void navigator.clipboard.writeText(`${location.origin}${publico}`);
                setCopiado(true);
                setTimeout(() => setCopiado(false), 1800);
              }}
            >
              <Copy /> {copiado ? "Copiado" : "Copiar"}
            </button>
            <a href={publico} target="_blank" rel="noopener" className="btn btn-ghost btn-sm">
              <ExternalLink /> Ver
            </a>
          </div>
        )}

        {miParte ? (
          <section className="cifras">
            <div className="card cifra">
              <div className="c-top">
                <span>Tus fotos</span>
                <ImagenIcono />
              </div>
              <b className="tnum">{miParte.fotos.toLocaleString("es-AR")}</b>
              <div className="nota-c">De {totalEvento.toLocaleString("es-AR")} en el evento</div>
            </div>
            <div className="card cifra">
              <div className="c-top">
                <span>Buscables</span>
                <ScanSearch />
              </div>
              <b className="tnum">{evento.reconocidas.toLocaleString("es-AR")}</b>
              <div className={`nota-c${faltan > 0 ? " alerta" : ""}`}>
                {faltan > 0 ? `${faltan.toLocaleString("es-AR")} todavía procesando` : "Todas listas"}
              </div>
            </div>
            <div className="card cifra">
              <div className="c-top">
                <span>Vendidas</span>
                <ShoppingBag />
              </div>
              <b className="tnum">{miParte.vendidas.toLocaleString("es-AR")}</b>
              <div className="nota-c">De tus fotos</div>
            </div>
            {/* Lo que le toca, con la regla al pie: es la pregunta que se
                hace antes de aceptar y la que se vuelve a hacer con cada
                venta. */}
            <div className="card cifra">
              <div className="c-top">
                <span>Te corresponde</span>
                <Percent />
              </div>
              <b className="tnum">
                {miParte.alcance === "NONE" || miParte.pct === 0 ? "—" : miParte.comision}
              </b>
              <div className="nota-c">
                {miParte.alcance === "NONE" || miParte.pct === 0
                  ? "Sin comisión pactada"
                  : miParte.alcance === "OWN"
                    ? `${miParte.pct}% de lo que venden las tuyas`
                    : `${miParte.pct}% de todas las ventas`}
              </div>
            </div>
          </section>
        ) : (
        <section className="cifras">
          <div className="card cifra">
            <div className="c-top">
              <span>Fotos</span>
              <ImagenIcono />
            </div>
            <b className="tnum">{evento.total.toLocaleString("es-AR")}</b>
            <div className="nota-c">En este evento</div>
          </div>

          <div className="card cifra">
            <div className="c-top">
              <span>Buscables</span>
              <ScanSearch />
            </div>
            <b className="tnum">{evento.reconocidas.toLocaleString("es-AR")}</b>
            <div className={`nota-c${faltan > 0 ? " alerta" : ""}`}>
              {faltan > 0 ? `${faltan.toLocaleString("es-AR")} todavía procesando` : "Todas listas"}
            </div>
          </div>

          <div className="card cifra">
            <div className="c-top">
              <span>Ventas</span>
              <ShoppingBag />
            </div>
            <b className="tnum">{evento.ventas.toLocaleString("es-AR")}</b>
            <div className="nota-c">Compras de este evento</div>
          </div>

          <div className="card cifra">
            <div className="c-top">
              <span>Recaudado</span>
              <Tag />
            </div>
            <b className="tnum">{evento.recaudado}</b>
            <div className="nota-c">Tu parte, ya cobrada</div>
          </div>
        </section>
        )}

        {/* Subir y reconocer tardan muy distinto. Mostrar una sola barra hace
            que después de subir parezca que el sistema se colgó, cuando en
            realidad está en la parte lenta. */}
        {faltan > 0 && (
          <section className="card proc">
            <div className="etapa lenta">
              <div className="etapa-t">
                <b>
                  <span className="et-i">
                    <ScanFace />
                  </span>{" "}
                  Reconociendo caras y dorsales
                </b>
                <span className="cuenta">
                  {evento.reconocidas.toLocaleString("es-AR")} de {evento.total.toLocaleString("es-AR")}
                </span>
              </div>
              <div className="pista-b">
                <i style={{ width: `${(evento.reconocidas / Math.max(1, evento.total)) * 100}%` }} />
              </div>
              <div className="detalle">Podés cerrar esta pantalla, sigue solo.</div>
            </div>
          </section>
        )}

        <div className="solapas" role="tablist">
          <button
            className="solapa"
            role="tab"
            aria-selected={solapa === "fotos"}
            onClick={() => setSolapa("fotos")}
          >
            <ImagenIcono /> Fotos <span className="n">{evento.total.toLocaleString("es-AR")}</span>
          </button>
          {!comoColaborador && (
            <button
              className="solapa"
              role="tab"
              aria-selected={solapa === "precio"}
              onClick={() => setSolapa("precio")}
            >
              <Tag /> Precio
            </button>
          )}
          <button
            className="solapa"
            role="tab"
            aria-selected={solapa === "equipo"}
            onClick={() => setSolapa("equipo")}
          >
            <Users /> Equipo <span className="n">{colaboradores.length + 1}</span>
          </button>
          <button
            className="solapa"
            role="tab"
            aria-selected={solapa === "info"}
            onClick={() => setSolapa("info")}
          >
            <Info /> Info
          </button>
        </div>

        {solapa === "fotos" && (
          <section className="panel-s" data-activo="1">
            {/* Subidas por un admin, las fotos quedarían a su nombre y con sus ventas. */}
            {!comoAdmin && (
              <Soltador
                eventId={evento.id}
                eventoNombre={evento.nombre}
                maxBytes={evento.maxFoto}
                simulado={simulado}
                historias={historias}
              />
            )}

            <div className="barra">
              <div style={{ display: "flex", gap: "var(--s-2)", alignItems: "center", flexWrap: "wrap" }}>
                {/* Los cuatro estados plegados: en fila comían todo el ancho y
                    crecen con cada estado nuevo. */}
                <div className="dd" data-abierto={abierto ? "1" : ""}>
                  <button
                    type="button"
                    className="dd-t"
                    aria-expanded={abierto}
                    onClick={() => setAbierto((v) => !v)}
                  >
                    <ListFilter />
                    <span className="dd-v">{FILTROS.find((f) => f.k === filtro)?.txt}</span>
                  </button>
                  <div className="dd-m" role="listbox">
                    {FILTROS.map((f) => (
                      <button
                        type="button"
                        key={f.k}
                        className="dd-o"
                        role="option"
                        aria-selected={filtro === f.k}
                        onClick={() => {
                          setFiltro(f.k);
                          setPagina(1);
                          setAbierto(false);
                        }}
                      >
                        {f.txt} <b className="dd-n">{cuentas[f.k].toLocaleString("es-AR")}</b>
                      </button>
                    ))}
                  </div>
                </div>

                {/* El numeral es prefijo fijo del campo: así dice qué espera
                    sin necesitar rótulo, y nadie lo escribe de más. */}
                <div className="pegado chico" style={{ width: 150 }}>
                  <span className="fijo">#</span>
                  <input
                    className="inp tnum"
                    inputMode="numeric"
                    placeholder="Dorsal"
                    value={buscado}
                    onChange={(e) => {
                      setBuscado(e.target.value.replace(/[^0-9]/g, "").slice(0, 5));
                      setPagina(1);
                    }}
                  />
                </div>
              </div>

              {/* "Todas" es LA PÁGINA, no las 2.162 del evento. Decir que
                  seleccionaste dos mil fotos y después borrar veinte es una
                  mentira, y al revés —creer que seleccionaste todas y borrar
                  las dos mil— es peor. */}
              <button
                className="btn btn-ghost btn-sm"
                type="button"
                onClick={() => {
                  const enPagina = trozo.map((f) => f.id);
                  const faltan = enPagina.some((id) => !elegidas.has(id));
                  setElegidas((prev) => {
                    const s = new Set(prev);
                    for (const id of enPagina) {
                      if (faltan) s.add(id);
                      else s.delete(id);
                    }
                    return s;
                  });
                }}
              >
                {trozo.every((f) => elegidas.has(f.id)) && trozo.length > 0
                  ? "Quitar selección"
                  : "Seleccionar todas"}
              </button>
            </div>

            {trozo.length > 0 ? (
              <>
                <div className="fg" aria-busy={trayendo} style={trayendo ? { opacity: 0.6 } : undefined}>
                  {trozo.map((f, i) => {
                    const elegida = elegidas.has(f.id);
                    return (
                      <div
                        className={`ft ${elegida ? "sel" : ""}`}
                        key={f.id}
                        role="button"
                        tabIndex={0}
                        aria-pressed={modoSel ? elegida : undefined}
                        // Tocar la foto la abre; sólo selecciona si YA se entró
                        // al modo selección tocando un tilde. Mirar es lo que se
                        // hace todo el tiempo acá y seleccionar es ocasional:
                        // el gesto barato tiene que hacer lo frecuente.
                        onClick={() => (modoSel ? alternar(f.id) : setViendo(i))}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            if (modoSel) alternar(f.id);
                            else setViendo(i);
                          }
                        }}
                      >
                        <div
                          className="ft-i"
                          style={
                            f.url
                              ? {
                                  backgroundImage: `url(${f.url})`,
                                  backgroundSize: "cover",
                                  backgroundPosition: "center",
                                }
                              : undefined
                          }
                        >
                          {/* Sin imagen todavía. La celda ya caía a un recuadro
                              vacío, que se lee como una foto que no cargó;
                              decirlo la convierte en una foto que va a estar. */}
                          {!f.url && (
                            <span
                              style={{
                                position: "absolute",
                                inset: 0,
                                display: "grid",
                                placeItems: "center",
                                fontSize: 11,
                                color: "var(--tenue)",
                              }}
                            >
                              procesando
                            </span>
                          )}
                        </div>
                        <div className="ft-v" />
                        {/* El tilde es la puerta de entrada al modo selección:
                            tocarlo elige esa foto y a partir de ahí cualquier
                            toque sobre una foto elige, sin abrir nada. */}
                        <span
                          className="ft-c"
                          role="checkbox"
                          aria-checked={elegida}
                          aria-label={elegida ? "Quitar de la selección" : "Seleccionar"}
                          tabIndex={0}
                          onClick={(e) => {
                            e.stopPropagation();
                            alternar(f.id);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              e.stopPropagation();
                              alternar(f.id);
                            }
                          }}
                        >
                          <Check />
                        </span>
                        {!f.reconocida && (
                          <span className="ft-f warn" title="Todavía procesando">
                            <ScanFace />
                          </span>
                        )}
                        {f.vendida && (
                          <span className="ft-f sold" title="Vendida">
                            <Check />
                          </span>
                        )}
                        <div className="ft-d">
                          {f.bib && (
                            <span className="bib">
                              <i>#</i>
                              {f.bib.split(",")[0]}
                            </span>
                          )}
                          {/* Aparece al pasar el mouse: cuántas caras se
                              indexaron y, si se vendió, cuántas veces. Las
                              caras son lo que decide si esa foto va a aparecer
                              en una búsqueda por selfie, así que un cero acá
                              explica por qué una foto no la encuentra nadie. */}
                          <span className="ft-meta">
                            <ScanFace /> {f.caras}
                            {f.ventas > 0 && (
                              <>
                                {" "}
                                <ShoppingBag /> {f.ventas}
                              </>
                            )}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="pag">
                  <span className="pag-info">
                    {((pag - 1) * POR_PAG + 1).toLocaleString("es-AR")}–
                    {((pag - 1) * POR_PAG + trozo.length).toLocaleString("es-AR")} de{" "}
                    {totalFiltradas.toLocaleString("es-AR")}
                    {falloGrilla && (
                      <>
                        {" · "}No se pudieron traer.{" "}
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => setReintento((n) => n + 1)}
                        >
                          Reintentar
                        </button>
                      </>
                    )}
                  </span>
                  <div className="pag-btns">
                    {/* Deshabilitados en los extremos y no escondidos: si
                        desaparecen, los demás se corren bajo el dedo. */}
                    <button className="pag-b" disabled={pag === 1} onClick={() => setPagina(pag - 1)}>
                      ‹
                    </button>
                    <span className="pag-info tnum">
                      {pag} / {paginas}
                    </span>
                    <button className="pag-b" disabled={pag === paginas} onClick={() => setPagina(pag + 1)}>
                      ›
                    </button>
                  </div>
                </div>
              </>
            ) : (
              <div className="empty">
                <div className="empty-i">
                  <ScanSearch />
                </div>
                {/* Un evento sin NINGUNA foto no es lo mismo que un filtro sin
                    resultados. Recién creado mostraba “Probá con otro filtro”
                    estando en Todas, que no lleva a ninguna parte: lo que hay
                    que hacer ahí es subir fotos, y el soltador está arriba. */}
                <h3>
                  {cuentas.todas === 0
                    ? comoColaborador
                      ? "Todavía no subiste fotos a este evento"
                      : "Todavía no hay fotos en este evento"
                    : buscado
                      ? "Ninguna foto con ese dorsal"
                      : "No hay fotos con ese filtro"}
                </h3>
                <p>
                  {cuentas.todas === 0
                    ? "Subilas desde el recuadro de arriba. Podés soltar la carpeta entera del evento."
                    : buscado
                      ? "Puede que el dorsal no se haya leído bien, o que esa foto todavía esté procesando."
                      : "Probá con otro filtro."}
                </p>
              </div>
            )}
            {viendo !== null && (
              <Visor
                fotos={trozo}
                indice={viendo}
                eventId={evento.id}
                alCerrar={() => setViendo(null)}
                alIr={setViendo}
                alBorrar={(id) => void borrarFotos([id])}
                conDescarga={!comoAdmin}
              />
            )}

            {/* Flotante y abajo, no arriba de la grilla: la selección se hace
                mirando las fotos, y una barra pegada al encabezado obliga a
                subir la vista para actuar. El CSS la desliza según data-sel. */}
            <div className="lote">
              <span className="lote-n">
                {elegidas.size} {elegidas.size === 1 ? "seleccionada" : "seleccionadas"}
              </span>
              {errorLote && <span style={{ fontSize: 12.5 }}>{errorLote}</span>}
              {/* Del laboratorio faltan acá "Reconocer" y "Descargar". No las
                  puse porque no existe endpoint para ninguna de las dos: el
                  reconocimiento no se puede volver a disparar a mano, y la
                  descarga es de a una foto, así que en lote sería abrir treinta
                  pestañas que el navegador bloquea. Van cuando exista con qué. */}
              <button
                className="btn btn-ghost btn-sm peligro"
                type="button"
                disabled={borrando}
                onClick={() => void borrarFotos(Array.from(elegidas))}
              >
                <Trash2 /> {borrando ? "Borrando" : `Eliminar ${elegidas.size}`}
              </button>
              <button
                className="btn btn-ghost btn-icon lote-x"
                type="button"
                onClick={() => setElegidas(new Set())}
                aria-label="Cancelar selección"
              >
                <X />
              </button>
            </div>
          </section>
        )}

        {solapa === "precio" && !comoColaborador && (
          <section className="panel-s" data-activo="1">
            <Precio
              eventoId={evento.id}
              inicial={evento.precio}
              comision={evento.comision}
              puedeRegalar={evento.puedeRegalar}
            />

            {(evento.cuentasMp ?? evento.cuentaMpNombre) && (
              <DondeCobra
                eventoId={evento.id}
                opciones={evento.cuentasMp ?? null}
                inicial={evento.cuentaMp ?? CUENTA_PRINCIPAL}
                nombre={evento.cuentaMpNombre ?? null}
              />
            )}

            {!comoAdmin && <Descuentos eventId={evento.id} precio={evento.precio} />}

            <Proteccion eventoId={evento.id} inicial={evento.barrido} heredado={evento.barridoHeredado} />

            {/* En el laboratorio esto eran tres interruptores: por cara, por
                dorsal y marca de agua. No los porté porque no hay ninguna
                columna atrás: el reconocimiento corre igual para todos los
                eventos y la marca de agua también. Un interruptor que se mueve
                y no cambia nada es peor que no tenerlo, porque el fotógrafo lo
                apaga creyendo que apagó algo.

                Lo que sí se puede decir es qué encontró el reconocimiento en
                ESTE evento, que es la pregunta de abajo: si mis fotos se van a
                poder encontrar. */}
            <div className="card blq">
              <h2>Cómo se buscan tus fotos</h2>
              <p className="ayuda">
                Se hace solo cuando subís. Hoy no es algo que se configure por evento.
              </p>
              <div className="blq-b" style={{ gap: 0 }}>
                <div className="aj">
                  <div className="aj-t">
                    <b>Por cara</b>
                    <span>El atleta se saca una selfie y aparecen sus fotos</span>
                  </div>
                  <span className="pill live">
                    <i /> {evento.reconocidas.toLocaleString("es-AR")} de{" "}
                    {evento.total.toLocaleString("es-AR")}
                  </span>
                </div>
                <div className="aj">
                  <div className="aj-t">
                    <b>Por dorsal</b>
                    <span>
                      {evento.leeDorsales
                        ? "Leemos el número de la camiseta o del dorsal"
                        : "Apagado: en las primeras fotos no apareció ningún dorsal"}
                    </span>
                  </div>
                  {evento.leeDorsales ? (
                    <span className="pill live">
                      <i /> {evento.conDorsal.toLocaleString("es-AR")} de{" "}
                      {evento.total.toLocaleString("es-AR")}
                    </span>
                  ) : (
                    <span className="pill draft">
                      <i /> Apagado
                    </span>
                  )}
                </div>
              </div>
              {/* Dicho acá y no en un log del servidor: el fotógrafo ve el
                  contador de dorsales quieto y sin esto no tiene forma de saber
                  que fue una decisión y no una falla. */}
              {!evento.leeDorsales && (
                <div className="porque">
                  <Info />
                  <span>
                    La lectura de dorsales se apagó sola: en las primeras cuarenta fotos procesadas no
                    apareció ningún número. Pasa en trail, ciclismo o entrenamientos, donde nadie
                    lleva dorsal. La búsqueda por cara sigue funcionando igual.
                  </span>
                </div>
              )}

              {/* Tres estados distintos y no uno.

                  Antes esto decía siempre "igual se venden: aparecen en tu
                  galería", y para una foto sin marca de agua eso es falso: la
                  tienda filtra por previewKey, así que no aparece en ningún
                  lado. Alguien podía mirar este cartel tranquilo mientras
                  ciento sesenta fotos estaban invisibles. */}
              {evento.noVisibles > 0 && (
                <div className="porque">
                  <Info />
                  <span>
                    <b>{evento.noVisibles.toLocaleString("es-AR")}</b>{" "}
                    {evento.noVisibles === 1 ? "foto se está procesando" : "fotos se están procesando"}
                    : todavía no aparecen en la tienda. Se hacen unas treinta por minuto.
                  </span>
                </div>
              )}

              {evento.noSePudieron.length > 0 && (
                <div className="porque">
                  <Info />
                  <span>
                    <b>
                      {evento.noSePudieron.length}{" "}
                      {evento.noSePudieron.length === 1 ? "foto no se pudo" : "fotos no se pudieron"}{" "}
                      procesar
                    </b>{" "}
                    y no van a aparecer en la tienda. Probá exportarlas de nuevo y volvé a subirlas:{" "}
                    {evento.noSePudieron.join(", ")}.
                  </span>
                </div>
              )}

              {evento.noVisibles === 0 &&
                evento.total > 0 &&
                evento.reconocidas < evento.total && (
                  <div className="porque">
                    <Info />
                    <span>
                      Las que faltan son fotos donde no se ve ninguna cara. Se venden igual: están
                      en tu galería y se pueden encontrar por dorsal.
                    </span>
                  </div>
                )}
            </div>
          </section>
        )}

        {solapa === "equipo" && (
          <section className="panel-s" data-activo="1">
            <Equipo
              eventoId={evento.id}
              precio={evento.precio}
              comision={evento.comision}
              modo={comoAdmin ? "admin" : comoColaborador ? "colaborador" : "duenio"}
              duenio={{ nombre: yo, fotos: fotosDelDueno, vendidas: vendidasDelDueno }}
              colaboradores={colaboradores}
              deudaTotal={deudaTotal}
            />
          </section>
        )}

        {solapa === "info" && (
          <section className="panel-s" data-activo="1">
            {comoColaborador ? <DatosLectura evento={evento} /> : <Datos evento={evento} />}
            {!comoAdmin && !comoColaborador && (
              <Borrar eventoId={evento.id} nombre={evento.nombre} fotos={evento.total} />
            )}
          </section>
        )}
      </div>
    </main>
  );
}

/**
 * Los datos del evento, editables acá mismo.
 *
 * Antes esto era una lista de sólo lectura y un botón que mandaba a
 * /dashboard/events/[id]/edit: se salía del panel nuevo para cambiar un lugar,
 * y se volvía a otra interfaz.
 *
 * La fecha va con <input type="date"> y no con el calendario dibujado del
 * laboratorio. El calendario propio son unas doscientas líneas para conseguir
 * lo mismo que el nativo, que además ya sabe de teclado, de lectores de
 * pantalla y del formato de fecha de quien lo usa.
 */
function Datos({
  evento,
}: {
  evento: {
    id: string;
    nombre: string;
    fechaISO: string | null;
    lugar: string | null;
    disciplina: string | null;
    descripcion: string | null;
  };
}) {
  const [d, setD] = useState({
    name: evento.nombre,
    eventDate: evento.fechaISO ?? "",
    location: evento.lugar ?? "",
    discipline: evento.disciplina ?? "",
    description: evento.descripcion ?? "",
  });
  const [guardando, empezar] = useTransition();
  const [aviso, setAviso] = useState<string | null>(null);
  const [error, setError] = useState(false);

  const original = {
    name: evento.nombre,
    eventDate: evento.fechaISO ?? "",
    location: evento.lugar ?? "",
    discipline: evento.disciplina ?? "",
    description: evento.descripcion ?? "",
  };
  const cambiado = (Object.keys(d) as (keyof typeof d)[]).some((k) => d[k] !== original[k]);
  const cambiaElLink = d.name.trim() !== evento.nombre;

  const campo = (k: keyof typeof d) => ({
    value: d[k],
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setD({ ...d, [k]: e.target.value }),
  });

  function guardar() {
    empezar(async () => {
      const r = await guardarDatosAction(evento.id, {
        name: d.name.trim(),
        location: d.location.trim() || undefined,
        discipline: d.discipline.trim() || undefined,
        eventDate: d.eventDate || undefined,
        description: d.description.trim() || undefined,
      });
      setError(!!r.error);
      setAviso(r.error ?? "Guardado");
      setTimeout(() => setAviso(null), 2400);
    });
  }

  return (
    <div className="card blq">
      <h2>Datos del evento</h2>
      <div className="blq-b">
        <div className="campo">
          <label htmlFor="nom">Nombre</label>
          <input className="inp" id="nom" {...campo("name")} />
          {/* Se avisa ANTES de guardar y no después. El panel viejo rehace la
              dirección al cambiar el nombre sin decir nada, y los links que ya
              se repartieron dejan de funcionar. */}
          {cambiaElLink && (
            <div className="pista">
              Cambiar el nombre cambia el link del evento. Los que ya compartiste dejan de funcionar.
            </div>
          )}
        </div>

        <div className="par">
          <div className="campo">
            <label htmlFor="fecha">Fecha</label>
            <Fecha
              id="fecha"
              valor={d.eventDate || null}
              alCambiar={(v) => setD({ ...d, eventDate: v ?? "" })}
            />
          </div>
          <div className="campo">
            <label htmlFor="lugar">Lugar</label>
            <input className="inp" id="lugar" placeholder="Tandil, Buenos Aires" {...campo("location")} />
          </div>
        </div>

        <div className="campo">
          <label htmlFor="disc">Disciplina</label>
          {/* Las mismas opciones que el alta. Antes era texto libre, así que el
              mismo deporte terminaba escrito "Running", "running" y "Carrera"
              según el día, y eso después no se puede agrupar ni filtrar. */}
          <Desplegable
            id="disc"
            opciones={DISCIPLINAS.map((x) => ({ valor: x, texto: x }))}
            valor={d.discipline}
            alCambiar={(v) => setD({ ...d, discipline: v })}
          />
        </div>

        <div className="campo">
          <label htmlFor="desc">Descripción</label>
          <textarea
            className="ta"
            id="desc"
            placeholder="Un par de líneas para el atleta que llega desde el link."
            {...campo("description")}
          />
        </div>

        <div style={{ display: "flex", gap: "var(--s-3)", alignItems: "center" }}>
          <button
            className="btn btn-pri"
            type="button"
            onClick={guardar}
            disabled={guardando || !cambiado}
          >
            {guardando ? "Guardando" : "Guardar cambios"}
          </button>
          {aviso && (
            <span style={{ fontSize: 13, color: error ? "var(--bad)" : "var(--ok)" }}>{aviso}</span>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Borrar el evento.
 *
 * Pide escribir el nombre. Es más fricción que un "¿seguro?", y es a propósito:
 * esto se lleva puestas las fotos y el link público, y un diálogo de confirmar
 * se acepta sin leer cuando uno viene haciendo clicks.
 */
function Borrar({ eventoId, nombre, fotos }: { eventoId: string; nombre: string; fotos: number }) {
  const [confirmando, setConfirmando] = useState(false);
  const [escrito, setEscrito] = useState("");
  const [borrando, empezar] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const coincide = escrito.trim().toLowerCase() === nombre.trim().toLowerCase();

  return (
    <div className="card blq riesgo">
      <h2>Borrar el evento</h2>
      <p className="ayuda">
        Se borran {fotos > 0 ? `las ${fotos.toLocaleString("es-AR")} fotos` : "las fotos"} y el link
        público deja de funcionar. Las ventas ya hechas quedan registradas y el que compró conserva
        su descarga. No se puede deshacer.
      </p>
      <div className="blq-b">
        {confirmando ? (
          <>
            <div className="campo">
              <label htmlFor="conf">
                Escribí <b>{nombre}</b> para confirmar
              </label>
              <input
                className="inp"
                id="conf"
                value={escrito}
                autoFocus
                onChange={(e) => setEscrito(e.target.value)}
              />
            </div>
            <div style={{ display: "flex", gap: "var(--s-2)", alignItems: "center" }}>
              <button
                type="button"
                className="btn btn-peligro"
                disabled={!coincide || borrando}
                onClick={() =>
                  empezar(async () => {
                    const r = await borrarEventoAction(eventoId);
                    // Si salió bien no se llega acá: la acción redirige.
                    if (r?.error) setError(r.error);
                  })
                }
              >
                <Trash2 /> {borrando ? "Borrando" : "Borrar para siempre"}
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  setConfirmando(false);
                  setEscrito("");
                }}
              >
                Cancelar
              </button>
              {error && <span style={{ color: "var(--bad)", fontSize: 13 }}>{error}</span>}
            </div>
          </>
        ) : (
          <button
            type="button"
            className="btn btn-peligro"
            style={{ justifySelf: "start" }}
            onClick={() => setConfirmando(true)}
          >
            Borrar este evento
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * Los datos del evento para quien no los puede cambiar: el colaborador. La
 * misma ficha sin los campos, con el precio al pie, que es lo que necesita
 * para saber de qué habla cuando habla con el dueño.
 */
function DatosLectura({
  evento,
}: {
  evento: {
    nombre: string;
    fecha: string | null;
    lugar: string | null;
    disciplina: string | null;
    descripcion: string | null;
    precio: number;
  };
}) {
  const filas: [string, string][] = [
    ["Nombre", evento.nombre],
    ["Fecha", evento.fecha ?? "Sin fecha"],
    ["Lugar", evento.lugar ?? "—"],
    ["Disciplina", evento.disciplina ?? "—"],
    ["Precio por foto", evento.precio > 0 ? `$${evento.precio.toLocaleString("es-AR")}` : "Gratis"],
  ];
  return (
    <div className="card blq">
      <h2>Datos del evento</h2>
      <p className="ayuda">Los cambia el dueño del evento.</p>
      <div className="blq-b" style={{ gap: 0 }}>
        {filas.map(([k, v]) => (
          <div className="aj" key={k}>
            <div className="aj-t">
              <b>{k}</b>
            </div>
            <span>{v}</span>
          </div>
        ))}
        {evento.descripcion && (
          <div className="aj">
            <div className="aj-t">
              <b>Descripción</b>
              <span>{evento.descripcion}</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Cuánto sale una foto de este evento.
 *
 * La versión actual manda a editar el evento entero para tocar el precio, que
 * es un formulario con nombre, fecha, lugar y descripción, y termina en otra
 * pantalla. Cambiar un número no debería costar eso.
 *
 * Debajo del campo va lo que el fotógrafo realmente quiere saber, que no es el
 * precio sino cuánto le queda. Calcularlo mentalmente con una comisión de dos
 * dígitos es justo la fricción que hace que nadie ajuste precios nunca.
 */
function Precio({
  eventoId,
  inicial,
  comision,
  puedeRegalar,
}: {
  eventoId: string;
  inicial: number;
  comision: number;
  puedeRegalar: boolean;
}) {
  // Se guardan los dígitos pelados y se muestra con puntos: el separador es
  // presentación, y tenerlo en el estado obliga a limpiarlo en cada lectura.
  const [digitos, setDigitos] = useState(String(Math.round(inicial)));
  const campo = useRef<HTMLInputElement>(null);
  const [guardando, empezar] = useTransition();
  const [aviso, setAviso] = useState<string | null>(null);
  const [error, setError] = useState(false);

  const n = Number(digitos);
  const valido = digitos !== "" && Number.isFinite(n) && n >= 0;
  const cambiado = valido && Math.round(n * 100) !== Math.round(inicial * 100);
  const neto = valido ? Math.round(n * (1 - comision / 100)) : 0;

  function guardar() {
    if (!valido || !cambiado) return;
    empezar(async () => {
      const r = await guardarPrecioAction(eventoId, n);
      setError(!!r.error);
      setAviso(r.error ?? "Precio actualizado");
      setTimeout(() => setAviso(null), 2400);
    });
  }

  return (
    <div className="card blq">
      <h2>Cuánto sale</h2>
      <p className="ayuda">
        Podés cambiarlo cuando quieras. El precio nuevo rige de acá en adelante; las ventas hechas no
        se tocan.
      </p>
      <div className="blq-b">
        <div className="precios">
          <div className="campo">
            <label htmlFor="p1">Una foto</label>
            <div className="pegado">
              <span className="fijo">$</span>
              <input
                ref={campo}
                className="inp tnum"
                id="p1"
                inputMode="numeric"
                value={digitos === "" ? "" : Number(digitos).toLocaleString("es-AR")}
                onChange={(e) => {
                  const el = e.target;
                  // Cuántos dígitos había antes del cursor. Reformatear corre
                  // el texto —escribir un dígito puede agregar un punto— y sin
                  // esto el cursor se va al final en medio de una corrección.
                  const antes = el.value.slice(0, el.selectionStart ?? 0).replace(/\D/g, "").length;
                  const limpio = el.value.replace(/\D/g, "").slice(0, 8);
                  setDigitos(limpio);

                  const puesto = limpio === "" ? "" : Number(limpio).toLocaleString("es-AR");
                  let pos = puesto.length;
                  for (let i = 0, d = 0; i < puesto.length; i++) {
                    if (/\d/.test(puesto[i]!)) d++;
                    if (d === antes) {
                      pos = i + 1;
                      break;
                    }
                  }
                  // En el próximo cuadro: React todavía no escribió el valor
                  // nuevo en el input, y mover el cursor ahora no serviría.
                  requestAnimationFrame(() => campo.current?.setSelectionRange(pos, pos));
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    guardar();
                  }
                }}
              />
            </div>
          </div>

          <div className="campo" style={{ justifyContent: "flex-end" }}>
            <button
              type="button"
              className="btn btn-pri"
              onClick={guardar}
              disabled={guardando || !valido || !cambiado}
            >
              {guardando ? "Guardando" : cambiado ? "Guardar precio" : "Guardado"}
            </button>
          </div>
        </div>

        <div className="cuenta-p">
          {valido ? (
            n === 0 ? (
              // Las dos mitades de esto son verdad o mentira según el permiso,
              // y hasta que existió el permiso el cartel prometía algo que no
              // pasaba: a $0 el cobro fallaba y nadie podía bajar nada.
              puedeRegalar ? (
                <>
                  A <b>$0</b> las fotos se regalan: el que las quiere deja su mail y las baja, sin
                  pasar por Mercado Pago. No vas a cobrar nada.
                </>
              ) : (
                <>
                  A <b>$0</b> nadie va a poder comprarlas: un cobro necesita un importe. Si querés
                  regalar las fotos de este evento, escribinos y te habilitamos.
                </>
              )
            ) : (
              <>
                Por cada foto vendida te quedan <b>${neto.toLocaleString("es-AR")}</b>, con la
                comisión de {comision}% ya descontada. Cae en tu Mercado Pago en el momento.
              </>
            )
          ) : (
            <>Poné un número.</>
          )}
        </div>

        {aviso && (
          <div style={{ fontSize: 13, color: error ? "var(--bad)" : "var(--ok)" }}>{aviso}</div>
        )}
      </div>
    </div>
  );
}

/**
 * En qué cuenta de Mercado Pago cobra este evento.
 *
 * Sólo aparece para quien tiene más de una cuenta conectada (permiso
 * mpMulticuenta). Se guarda al elegir, optimista, como el barrido: es un solo
 * dato y un botón de Guardar al lado sería un paso de más.
 *
 * Sin opciones pero con nombre es el caso de quien eligió una cuenta adicional
 * y después perdió el permiso: el evento sigue cobrando ahí, y eso se dice
 * aunque ya no se pueda cambiar.
 */
function DondeCobra({
  eventoId,
  opciones,
  inicial,
  nombre,
}: {
  eventoId: string;
  opciones: OpcionCuenta[] | null;
  inicial: string;
  nombre: string | null;
}) {
  const [valor, setValor] = useState(inicial);
  const [, empezar] = useTransition();
  const [aviso, setAviso] = useState<string | null>(null);
  const [error, setError] = useState(false);

  function elegir(nuevo: string) {
    if (nuevo === valor) return;
    const antes = valor;
    setValor(nuevo);
    empezar(async () => {
      const r = await guardarCuentaMpAction(eventoId, nuevo);
      setError(Boolean(r.error));
      setAviso(r.error ?? "Guardado");
      if (r.error) setValor(antes);
      setTimeout(() => setAviso(null), 2400);
    });
  }

  return (
    <div className="card blq">
      <h2>Dónde cobrás</h2>
      <p className="ayuda">
        La cuenta de Mercado Pago a la que va la plata de las ventas de este evento. El cambio rige
        de acá en adelante; lo ya vendido quedó en la cuenta en la que se cobró.
      </p>
      <div className="blq-b">
        {opciones ? (
          <div className="campo">
            <label htmlFor="cuenta-mp">Cuenta de Mercado Pago</label>
            <Desplegable
              id="cuenta-mp"
              opciones={opciones}
              valor={valor}
              alCambiar={elegir}
              permiteVacio={false}
            />
          </div>
        ) : (
          <div className="cuenta-p">
            Este evento cobra en tu cuenta adicional <b>{nombre}</b>.
          </div>
        )}
        {aviso && (
          <div style={{ fontSize: 13, color: error ? "var(--bad)" : "var(--ok)" }}>{aviso}</div>
        )}
      </div>
    </div>
  );
}

/**
 * El barrido, por evento: un interruptor, el mismo de Mi página.
 *
 * Muestra lo que rige, que hasta que el fotógrafo toca algo es lo de Mi
 * página; por eso un evento nuevo puede aparecer prendido. Al tocarlo queda
 * escrito en el evento y deja de seguir a Mi página, y la leyenda lo dice.
 * Se guarda al tocar, optimista: si falla vuelve atrás y avisa.
 */
function Proteccion({
  eventoId,
  inicial,
  heredado: heredadoInicial,
}: {
  eventoId: string;
  /** Si rige hoy, venga de donde venga. */
  inicial: boolean;
  /** Si todavía sigue a Mi página. */
  heredado: boolean;
}) {
  const [activo, setActivo] = useState(inicial);
  const [heredado, setHeredado] = useState(heredadoInicial);
  const [, empezar] = useTransition();
  const [aviso, setAviso] = useState<string | null>(null);
  const [error, setError] = useState(false);

  function alternar() {
    const nuevo = !activo;
    setActivo(nuevo);
    setHeredado(false);
    empezar(async () => {
      const r = await guardarBarridoAction(eventoId, nuevo);
      setError(Boolean(r.error));
      setAviso(r.error ?? "Guardado");
      if (r.error) {
        setActivo(!nuevo);
        setHeredado(heredadoInicial);
      }
      setTimeout(() => setAviso(null), 2400);
    });
  }

  return (
    <div className="card blq">
      <h2>Protección</h2>
      <p className="ayuda">La marca de agua va siempre. El barrido es un extra para quien quiera más.</p>
      <div className="blq-b" style={{ gap: 0 }}>
        <div className="aj">
          <div className="aj-t">
            <b>Barrido</b>
            <span>
              Las fotos se ven borrosas y una banda nítida las recorre, en la grilla y en la foto
              grande: una captura de pantalla se lleva una franja, no la foto.{" "}
              {heredado ? "Hoy sigue lo que pusiste en Mi página." : "Elegido para este evento."}
            </span>
          </div>
          <button
            type="button"
            className="sw"
            role="switch"
            aria-checked={activo}
            aria-label="Barrido"
            onClick={alternar}
          />
        </div>
        {aviso && (
          <span style={{ fontSize: 13, color: error ? "var(--bad)" : "var(--ok)" }}>{aviso}</span>
        )}
      </div>
    </div>
  );
}
