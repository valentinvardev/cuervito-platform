import Link from "next/link";
import { ArrowLeft } from "lucide-react";

import { opcionesDeCobro } from "~/server/cuentas-mp";

import { sesionPanel } from "../_components/sesion";
import { Asistente } from "./_asistente";

export const dynamic = "force-dynamic";

export default async function V2Nuevo() {
  const { userId, yo } = await sesionPanel();
  // Null para casi todos: sólo hay algo que elegir con el permiso y con una
  // cuenta adicional conectada. Sin el permiso ni se pregunta.
  const cuentasMp = yo?.mpMulticuenta ? await opcionesDeCobro(userId) : null;

  return (
    <main className="canvas">
      <div className="canvas-in">
        <div className="head">
          <div>
            <Link
              href="/dashboard/eventos"
              className="btn btn-ghost btn-sm"
              style={{ marginBottom: "var(--s-3)" }}
            >
              <ArrowLeft /> Eventos
            </Link>
            <h1>Nuevo evento</h1>
          </div>
        </div>

        <Asistente cuentasMp={cuentasMp} />
      </div>
    </main>
  );
}
