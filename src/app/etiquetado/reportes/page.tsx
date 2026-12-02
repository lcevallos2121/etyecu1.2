"use client";

import { useEffect, useState, useCallback, useMemo } from "react";
import Link from "next/link";
import { Sidebar } from "@/components/Sidebar";
import { Topbar } from "@/components/Topbar";
import { createClient } from "@/lib/supabase-browser";
import ExcelJS from "exceljs";
import { Printer, X, Check, HelpCircle, ChevronLeft, ChevronRight } from "lucide-react";
import { ConfirmModal, Toast } from "@/components/Feedback";
import { BuscadorCatalogo } from "@/components/BuscadorCatalogo";
import TrazabilidadPiso from "./TrazabilidadPiso";
import {
  BarChart,
  Bar,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
} from "recharts";

export const dynamic = "force-dynamic";

type OrdenEtq = {
  id: string;
  numero_etq: string;
  origen: "etyecu" | "externo";
  cliente_nombre: string | null;
  tipo_producto: string | null;
  estado: string;
  fecha: string;
  creado_en: string;
  concluida_en: string | null;
  tallas: string[] | null;
};

type ItemEtq = {
  id: string;
  orden_id: string;
  palet: string | null;
  cajas: string | null;
  codigo: string | null;
  descripcion: string | null;
  marca: string | null;
  tienda: string | null;
  cantidad_contada: number;
  cantidad_factura: number;
  tallas_detalle: Record<string, number> | null;
  composicion: string | null;
  pais: string | null;
  tiene_codigo: boolean | null;
  tiene_talla: boolean | null;
  codigo_nuevo: boolean | null;
  tipo_etiqueta: string | null;
  novedad: string | null;
  ya_impreso: boolean | null;
  inen_marquilla: "inen" | "marquilla" | null;
  revisado: boolean | null;
};

type VarianteEtq = {
  id: string;
  item_id: string;
  palet: string | null;
  color: string | null;
  composicion: string | null;
  pais: string | null;
  cajas: string | null;
  cantidad: number;
  tallas_detalle: Record<string, number> | null;
  tiene_codigo: boolean | null;
  tiene_talla: boolean | null;
  codigo_nuevo: boolean | null;
  ya_impreso: boolean | null;
  inen_marquilla: "inen" | "marquilla" | null;
};

type TallasPorCaja = {
  id: string;
  item_id: string;
  variante_id: string | null;
  caja: string;
  numero_caja: string | null;
  tallas_detalle: Record<string, number> | null;
};

// Desglose de "ya_impreso" por CAJA FÍSICA: etq_items/etq_variantes solo
// guardan un booleano por FILA, pero una fila puede agrupar varias cajas
// (ej. "250(18) 259(6) 260(12)") — marcar impreso viendo una sola caja
// filtrada marcaba las tres juntas. Esta tabla desglosa el estado real por
// caja, igual que TallasPorCaja desglosa las tallas.
type CajaImpresa = {
  id: string;
  item_id: string;
  variante_id: string | null;
  caja: string;
  numero_caja: string | null;
  impreso: boolean;
};

// Desglose del PALET real por CAJA FÍSICA: etq_items.palet/etq_variantes.palet
// son un único valor por FILA, pero cuando dos códigos se unifican porque en
// realidad son el mismo producto (función "Unificar códigos"), sus cajas
// pueden venir de palets distintos — al fusionarse en una sola fila solo
// queda el palet de uno de los dos, y las demás cajas quedan mostrando un
// palet que no es el real (caso detectado en FD10589: caja 19 era del
// palet 2, quedó mostrando palet 4). Esta tabla guarda el palet real de
// cada caja, igual que TallasPorCaja desglosa las tallas.
type CajaPalet = {
  id: string;
  item_id: string;
  variante_id: string | null;
  caja: string;
  numero_caja: string | null;
  palet: string | null;
};

type Movimiento = {
  id: string;
  orden_id: string;
  item_id: string | null;
  mesa_id: string | null;
  cantidad: number;
  creado_en: string;
  fase: "inventario" | "etiquetado" | null;
};

type Mesa = {
  id: string;
  orden_id: string;
  nombre: string;
  integrantes: string[] | null;
};

// --- Cálculo de tiempos de proceso (reportes) --------------------------------
// Horas ACTIVAS y días trabajados de un conjunto de movimientos. Las horas se
// suman por día (último − primer movimiento de cada día), de modo que los
// huecos de una noche a otra NO cuentan como tiempo trabajado — así el número
// refleja el trabajo real y no el calendario. Los días son las fechas
// distintas en que hubo al menos un movimiento.
function metricasDeMovimientos(movs: { creado_en: string }[]): { dias: number; horas: number } {
  if (movs.length === 0) return { dias: 0, horas: 0 };
  const porDia: Record<string, number[]> = {};
  movs.forEach((m) => {
    const dia = m.creado_en.slice(0, 10);
    (porDia[dia] ||= []).push(new Date(m.creado_en).getTime());
  });
  let horas = 0;
  Object.values(porDia).forEach((tiempos) => {
    horas += (Math.max(...tiempos) - Math.min(...tiempos)) / (1000 * 60 * 60);
  });
  return { dias: Object.keys(porDia).length, horas: Math.round(horas * 10) / 10 };
}

// Duración total del proceso: desde que se creó la orden hasta que se concluyó
// (o hasta ahora si sigue abierta). Devuelve días + horas de reloj (calendario).
function duracionProceso(
  creadoEn: string,
  concluidaEn: string | null
): { dias: number; horas: number; horasTotales: number; enCurso: boolean } {
  const ini = new Date(creadoEn).getTime();
  const fin = concluidaEn ? new Date(concluidaEn).getTime() : Date.now();
  const ms = Math.max(0, fin - ini);
  const horasTotales = ms / (1000 * 60 * 60);
  const dias = Math.floor(horasTotales / 24);
  const horas = Math.round(horasTotales - dias * 24);
  return { dias, horas, horasTotales: Math.round(horasTotales * 10) / 10, enCurso: !concluidaEn };
}

// "2d 5h", "5h", "0h" — texto compacto de una duración en días + horas.
function formatoDH(dias: number, horas: number): string {
  if (dias <= 0 && horas <= 0) return "—";
  if (dias <= 0) return `${horas}h`;
  return `${dias}d ${horas}h`;
}

// Convierte un total de horas (puede venir con decimales, ej. promedios) a
// texto "Xd Yh".
function formatoHorasTotales(horasTotales: number): string {
  if (!horasTotales || horasTotales <= 0) return "—";
  const dias = Math.floor(horasTotales / 24);
  const horas = Math.round(horasTotales - dias * 24);
  return formatoDH(dias, horas);
}

// Controles de paginación reutilizables (Anterior / Siguiente + rango). No
// renderiza nada si todo cabe en una sola página.
function Paginacion({
  pagina,
  total,
  tamano,
  onCambio,
}: {
  pagina: number;
  total: number;
  tamano: number;
  onCambio: (p: number) => void;
}) {
  const totalPaginas = Math.max(1, Math.ceil(total / tamano));
  if (totalPaginas <= 1) return null;
  const desde = (pagina - 1) * tamano + 1;
  const hasta = Math.min(total, pagina * tamano);
  return (
    <div className="flex items-center justify-between px-1 py-3 print:hidden">
      <span className="text-[11.5px] text-text-faint">
        {desde}–{hasta} de {total}
      </span>
      <div className="flex items-center gap-2">
        <button
          onClick={() => onCambio(Math.max(1, pagina - 1))}
          disabled={pagina <= 1}
          className="btn-secondary text-[11.5px] px-2.5 py-1.5 rounded-lg disabled:opacity-40 flex items-center gap-1"
        >
          <ChevronLeft size={14} /> Anterior
        </button>
        <span className="text-[11.5px] text-text-dim">
          Página {pagina} de {totalPaginas}
        </span>
        <button
          onClick={() => onCambio(Math.min(totalPaginas, pagina + 1))}
          disabled={pagina >= totalPaginas}
          className="btn-secondary text-[11.5px] px-2.5 py-1.5 rounded-lg disabled:opacity-40 flex items-center gap-1"
        >
          Siguiente <ChevronRight size={14} />
        </button>
      </div>
    </div>
  );
}

type ErrorConsulta = { message: string } | null;

// Supabase devuelve como máximo 1000 filas por consulta. Si una tabla del
// sistema (items, movimientos, variantes...) supera ese tope, las filas
// sobrantes quedan fuera del resultado y desaparecen del reporte sin ningún
// aviso — por eso códigos cargados recientemente pueden "no aparecer" aunque
// estén guardados. Este helper pagina en bloques de 1000 con .range() hasta
// traerlas TODAS, sin importar cuánto crezca el sistema.
async function traerTodo<T>(
  pagina: (desde: number, hasta: number) => PromiseLike<{ data: T[] | null; error: ErrorConsulta }>
): Promise<{ data: T[]; error: ErrorConsulta }> {
  const TAMANO = 1000;
  const acumulado: T[] = [];
  let desde = 0;
  for (;;) {
    const { data, error } = await pagina(desde, desde + TAMANO - 1);
    if (error) return { data: acumulado, error };
    const lote = data ?? [];
    acumulado.push(...lote);
    if (lote.length < TAMANO) break; // último bloque: ya no hay más filas
    desde += TAMANO;
  }
  return { data: acumulado, error: null };
}

const tabs = [
  { id: "resumen", label: "Resumen" },
  { id: "ordenes", label: "Órdenes" },
  { id: "inventario", label: "Inventario" },
  { id: "inconsistencias", label: "Inconsistencias" },
  { id: "productividad", label: "Productividad" },
  { id: "trazabilidad-piso", label: "Trazabilidad de piso" },
] as const;

export default function ReportesEtiquetadoPage() {
  const supabase = createClient();

  const [tab, setTab] = useState<(typeof tabs)[number]["id"]>("resumen");
  const [ordenes, setOrdenes] = useState<OrdenEtq[]>([]);
  const [items, setItems] = useState<ItemEtq[]>([]);
  const [variantesTodas, setVariantesTodas] = useState<VarianteEtq[]>([]);
  const [tallasPorCajaTodas, setTallasPorCajaTodas] = useState<TallasPorCaja[]>([]);
  const [cajasImpresasTodas, setCajasImpresasTodas] = useState<CajaImpresa[]>([]);
  const [cajasPaletTodas, setCajasPaletTodas] = useState<CajaPalet[]>([]);
  const [movimientos, setMovimientos] = useState<Movimiento[]>([]);
  const [mesas, setMesas] = useState<Mesa[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [fechaDesde, setFechaDesde] = useState("");
  const [fechaHasta, setFechaHasta] = useState("");
  const [filtroOrigen, setFiltroOrigen] = useState<"todos" | "etyecu" | "externo">("todos");
  const [filtroCliente, setFiltroCliente] = useState<string>("todos");
  const [ordenSeleccionadaId, setOrdenSeleccionadaId] = useState<string>("");
  const [paletSeleccionado, setPaletSeleccionado] = useState<string>("todos");
  const [showImpresionRapida, setShowImpresionRapida] = useState(false);
  const [cajaFiltro, setCajaFiltro] = useState("");
  const [composicionFiltro, setComposicionFiltro] = useState<string>("todas");
  const [busquedaComposicion, setBusquedaComposicion] = useState("");
  const [sugerenciasComposicionAbiertas, setSugerenciasComposicionAbiertas] = useState(false);
  const [tallaFiltro, setTallaFiltro] = useState<string>("todas");
  const [busquedaTalla, setBusquedaTalla] = useState("");
  const [sugerenciasTallaAbiertas, setSugerenciasTallaAbiertas] = useState(false);

  // Módulo de Inconsistencias
  const [tipoInconsistencia, setTipoInconsistencia] = useState<
    "todas" | "completo" | "faltante" | "sobrante" | "nuevo"
  >(
    "todas"
  );
  const [filtroRevisado, setFiltroRevisado] = useState<"todos" | "revisado" | "sin_revisar">("todos");
  const [filtroImpreso, setFiltroImpreso] = useState<"todos" | "impreso" | "sin_imprimir">("todos");
  // Filtros de Palet/Caja PROPIOS de Inconsistencias (independientes de los
  // de Inventario), mismo patrón en cascada: primero se elige el palet,
  // luego opcionalmente una caja específica dentro de ese palet.
  const [paletInconsistencia, setPaletInconsistencia] = useState<string>("todos");
  const [cajaFiltroInconsistencia, setCajaFiltroInconsistencia] = useState("");
  const [busquedaInconsistencias, setBusquedaInconsistencias] = useState("");
  const [itemRevisarId, setItemRevisarId] = useState<string | null>(null);
  const [cajaEditId, setCajaEditId] = useState<string | null>(null);
  const [cajaEditTexto, setCajaEditTexto] = useState("");
  const [cajaEditTallas, setCajaEditTallas] = useState<Record<string, number>>({});
  const [cajaAEliminarId, setCajaAEliminarId] = useState<string | null>(null);

  // Edición de los datos generales del código (palet, marca, composición,
  // país, tienda, tipo etiqueta, novedad) directamente desde el modal de
  // "Revisar cajas" — para que no haga falta abrir la pantalla de Inventario
  // en otra pestaña.
  const [editandoDatosGenerales, setEditandoDatosGenerales] = useState(false);
  const [egPalet, setEgPalet] = useState("");
  const [egCajas, setEgCajas] = useState("");
  const [egMarca, setEgMarca] = useState("");
  const [egComposicion, setEgComposicion] = useState("");
  const [egPais, setEgPais] = useState("");
  const [egTienda, setEgTienda] = useState("");
  const [egTipoEtiqueta, setEgTipoEtiqueta] = useState("COSIDO");
  const [egNovedad, setEgNovedad] = useState("");
  const [guardandoDatosGenerales, setGuardandoDatosGenerales] = useState(false);

  // Catálogo de países (compartido con el módulo de captura): permite
  // agregar uno que no esté en la lista sin bloquear el trabajo.
  const [catalogoPaises, setCatalogoPaises] = useState<string[]>([]);

  const cargarCatalogoPaises = useCallback(async () => {
    const { data } = await supabase
      .from("etq_paises_catalogo")
      .select("pais")
      .order("pais");
    setCatalogoPaises((data ?? []).map((d: { pais: string }) => d.pais));
  }, [supabase]);

  useEffect(() => {
    cargarCatalogoPaises();
  }, [cargarCatalogoPaises]);

  async function agregarPaisAlCatalogo(texto: string) {
    const limpio = texto.trim().toUpperCase();
    if (!limpio) return;
    const { error } = await supabase
      .from("etq_paises_catalogo")
      .insert({ pais: limpio })
      .select()
      .maybeSingle();
    if (error && !error.message.includes("duplicate")) {
      setErrorMsg(`No se pudo agregar el país al catálogo: ${error.message}`);
    }
    cargarCatalogoPaises();
  }

  // Unificar dos códigos que en realidad son el mismo producto (el
  // proveedor a veces manda un código distinto para completar un
  // faltante). Isabel busca el código secundario, elige cuál de los dos
  // queda como principal, y todo se fusiona en él.
  const [showUnificar, setShowUnificar] = useState(false);
  const [busquedaUnificar, setBusquedaUnificar] = useState("");
  const [codigoSecundarioId, setCodigoSecundarioId] = useState<string | null>(null);
  const [principalElegido, setPrincipalElegido] = useState<"actual" | "otro">("actual");
  const [unificando, setUnificando] = useState(false);

  // Módulo de Productividad
  const [vistaProductividad, setVistaProductividad] = useState<"general" | "orden">("general");
  const [prodFechaDesde, setProdFechaDesde] = useState("");
  const [prodFechaHasta, setProdFechaHasta] = useState("");
  const [prodMesaFiltro, setProdMesaFiltro] = useState<string>("todas"); // "todas" o el NOMBRE de la mesa
  const [busquedaInventario, setBusquedaInventario] = useState("");
  const [tipoBusqueda, setTipoBusqueda] = useState<
    "todos" | "codigo" | "descripcion" | "tallas" | "composicion" | "pais"
  >("todos");

  // Paginación de las tablas/gráficas largas (para que no crezcan hasta el
  // fondo de la página, mismo criterio que el resto del sistema).
  const PAGINA = 20;
  const [paginaOrdenes, setPaginaOrdenes] = useState(1);
  const [paginaProductividad, setPaginaProductividad] = useState(1);

  const cargar = useCallback(async () => {
    setLoading(true);
    // Cada tabla se trae PAGINADA (traerTodo) para no quedar cortada en las
    // primeras 1000 filas: este panel calcula KPIs y gráficos sobre TODAS las
    // órdenes a la vez, así que necesita el dataset completo.
    const [ordRes, itemsRes, movRes, mesasRes, varRes, tallasCajaRes, cajasImpresasRes, cajasPaletRes] = await Promise.all([
      traerTodo<OrdenEtq>((desde, hasta) =>
        supabase
          .from("etq_ordenes")
          .select("id, numero_etq, origen, cliente_nombre, tipo_producto, estado, fecha, creado_en, concluida_en, tallas")
          .range(desde, hasta)
      ),
      traerTodo<ItemEtq>((desde, hasta) =>
        supabase
          .from("etq_items")
          .select(
            "id, orden_id, palet, cajas, codigo, descripcion, marca, tienda, cantidad_contada, cantidad_factura, tallas_detalle, composicion, pais, tiene_codigo, tiene_talla, codigo_nuevo, tipo_etiqueta, novedad, ya_impreso, inen_marquilla, revisado"
          )
          .range(desde, hasta)
      ),
      traerTodo<Movimiento>((desde, hasta) =>
        supabase
          .from("etq_movimientos")
          .select("id, orden_id, item_id, mesa_id, cantidad, creado_en, fase")
          .range(desde, hasta)
      ),
      traerTodo<Mesa>((desde, hasta) =>
        supabase.from("etq_mesas").select("id, orden_id, nombre, integrantes").range(desde, hasta)
      ),
      traerTodo<VarianteEtq>((desde, hasta) =>
        supabase
          .from("etq_variantes")
          .select(
            "id, item_id, palet, color, composicion, pais, cajas, cantidad, tallas_detalle, tiene_codigo, tiene_talla, codigo_nuevo, ya_impreso, inen_marquilla"
          )
          .range(desde, hasta)
      ),
      traerTodo<TallasPorCaja>((desde, hasta) =>
        supabase
          .from("etq_tallas_por_caja")
          .select("id, item_id, variante_id, caja, numero_caja, tallas_detalle")
          .range(desde, hasta)
      ),
      traerTodo<CajaImpresa>((desde, hasta) =>
        supabase
          .from("etq_cajas_impresas")
          .select("id, item_id, variante_id, caja, numero_caja, impreso")
          .range(desde, hasta)
      ),
      traerTodo<CajaPalet>((desde, hasta) =>
        supabase
          .from("etq_cajas_palet")
          .select("id, item_id, variante_id, caja, numero_caja, palet")
          .range(desde, hasta)
      ),
    ]);

    if (ordRes.error) {
      setErrorMsg(
        ordRes.error.message.includes("does not exist") || ordRes.error.message.includes("relation")
          ? "Falta crear las tablas de etiquetado. ¿Corriste etiquetado_schema.sql en Supabase?"
          : ordRes.error.message
      );
    } else {
      setErrorMsg(null);
    }

    setOrdenes((ordRes.data as OrdenEtq[]) ?? []);
    setItems((itemsRes.data as ItemEtq[]) ?? []);
    setMovimientos((movRes.data as Movimiento[]) ?? []);
    setMesas((mesasRes.data as Mesa[]) ?? []);
    setVariantesTodas((varRes.data as VarianteEtq[]) ?? []);
    setTallasPorCajaTodas((tallasCajaRes.data as TallasPorCaja[]) ?? []);
    setCajasImpresasTodas((cajasImpresasRes.data as CajaImpresa[]) ?? []);
    setCajasPaletTodas((cajasPaletRes.data as CajaPalet[]) ?? []);
    setLoading(false);
  }, [supabase]);

  useEffect(() => {
    cargar();
  }, [cargar]);

  // Órdenes filtradas por fecha y origen, de la más reciente a la más antigua.
  const ordenesFiltradas = useMemo(() => {
    return ordenes
      .filter((o) => {
        const f = new Date(o.fecha).getTime();
        if (fechaDesde && f < new Date(fechaDesde).getTime()) return false;
        if (fechaHasta && f > new Date(fechaHasta + "T23:59:59").getTime()) return false;
        if (filtroOrigen !== "todos" && o.origen !== filtroOrigen) return false;
        if (filtroCliente !== "todos" && (o.cliente_nombre ?? "") !== filtroCliente) return false;
        return true;
      })
      .sort((a, b) => b.numero_etq.localeCompare(a.numero_etq, undefined, { numeric: true }));
  }, [ordenes, fechaDesde, fechaHasta, filtroOrigen, filtroCliente]);

  // Lista de clientes distintos (para el filtro), ordenada alfabéticamente.
  const clientesDisponibles = useMemo(() => {
    const set = new Set<string>();
    ordenes.forEach((o) => {
      const c = (o.cliente_nombre ?? "").trim();
      if (c) set.add(c);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [ordenes]);

  const idsFiltrados = useMemo(() => new Set(ordenesFiltradas.map((o) => o.id)), [ordenesFiltradas]);

  const itemsFiltrados = useMemo(
    () => items.filter((it) => idsFiltrados.has(it.orden_id)),
    [items, idsFiltrados]
  );

  const movimientosFiltrados = useMemo(
    () => movimientos.filter((m) => idsFiltrados.has(m.orden_id)),
    [movimientos, idsFiltrados]
  );

  // KPIs de resumen
  const resumen = useMemo(() => {
    const totalContado = itemsFiltrados.reduce((a, it) => a + Number(it.cantidad_contada || 0), 0);
    const totalFactura = itemsFiltrados.reduce((a, it) => a + Number(it.cantidad_factura || 0), 0);
    const completos = itemsFiltrados.filter(
      (it) => it.cantidad_factura > 0 && it.cantidad_contada === it.cantidad_factura
    ).length;
    const conProblema = itemsFiltrados.filter(
      (it) => it.cantidad_factura > 0 && it.cantidad_contada !== it.cantidad_factura
    ).length;
    const totalCodigos = itemsFiltrados.filter((it) => it.cantidad_factura > 0).length;
    const pctCompletos = totalCodigos > 0 ? Math.round((completos / totalCodigos) * 100) : 0;
    return {
      totalOrdenes: ordenesFiltradas.length,
      totalContado,
      totalFactura,
      pctCompletos,
      conProblema,
    };
  }, [itemsFiltrados, ordenesFiltradas]);

  // Órdenes por cliente (barras, para ver quién trae más)
  const porCliente = useMemo(() => {
    const conteo: Record<string, number> = {};
    ordenesFiltradas.forEach((o) => {
      const c = o.cliente_nombre ?? "Sin cliente";
      conteo[c] = (conteo[c] ?? 0) + 1;
    });
    return Object.entries(conteo)
      .map(([nombre, ordenes]) => ({ nombre, ordenes }))
      .sort((a, b) => b.ordenes - a.ordenes)
      .slice(0, 8);
  }, [ordenesFiltradas]);

  // ---- Módulo de Productividad ----

  // Movimientos según la vista elegida: general (rango de fechas, todas las
  // órdenes) o por la orden seleccionada arriba en el módulo de Inventario.
  const movimientosProductividad = useMemo(() => {
    let base = movimientos;
    if (vistaProductividad === "orden") {
      if (!ordenSeleccionadaId) return [];
      base = movimientos.filter((m) => m.orden_id === ordenSeleccionadaId);
    } else {
      if (prodFechaDesde) {
        const desde = new Date(prodFechaDesde).getTime();
        base = base.filter((m) => new Date(m.creado_en).getTime() >= desde);
      }
      if (prodFechaHasta) {
        const hasta = new Date(prodFechaHasta + "T23:59:59").getTime();
        base = base.filter((m) => new Date(m.creado_en).getTime() <= hasta);
      }
    }
    // El filtro de Cliente (barra superior) también acota Productividad, para
    // poder ver el rendimiento con las órdenes de un cliente puntual.
    if (filtroCliente !== "todos") {
      const idsCliente = new Set(
        ordenes.filter((o) => (o.cliente_nombre ?? "") === filtroCliente).map((o) => o.id)
      );
      base = base.filter((m) => idsCliente.has(m.orden_id));
    }
    if (prodMesaFiltro !== "todas") {
      // "Mesa 1" puede existir con IDs distintos en cada orden (cada orden
      // crea sus propias mesas), así que se filtra por NOMBRE, agrupando
      // todos los ids de mesas que comparten ese nombre.
      const idsConEseNombre = new Set(
        mesas.filter((m) => m.nombre === prodMesaFiltro).map((m) => m.id)
      );
      base = base.filter((m) => m.mesa_id && idsConEseNombre.has(m.mesa_id));
    }
    return base;
  }, [
    movimientos,
    mesas,
    ordenes,
    filtroCliente,
    vistaProductividad,
    ordenSeleccionadaId,
    prodFechaDesde,
    prodFechaHasta,
    prodMesaFiltro,
  ]);

  // Todas las mesas que aparecen en el rango (deduplicadas por nombre, ya que
  // una "Mesa 1" puede existir en varias órdenes con distinto id).
  const mesasEnRango = useMemo(() => {
    const idsConMovimiento = new Set(movimientosProductividad.map((m) => m.mesa_id));
    return mesas.filter((m) => idsConMovimiento.has(m.id));
  }, [mesas, movimientosProductividad]);

  // Detalle de productividad por mesa: unidades, cajas, horas trabajadas, ritmo.
  // Se agrupa por NOMBRE de mesa (no por id), porque en la vista general una
  // misma "Mesa 1" puede tener varios ids distintos (uno por cada orden).
  type FilaProductividad = {
    mesaId: string;
    nombre: string;
    integrantes: string[];
    etiqueta: string; // nombres de las personas/equipo (o el nombre de la mesa si no hay)
    unidades: number;
    cajas: number;
    horas: number;
    ritmo: number; // unidades por hora
  };

  const productividadPorMesa: FilaProductividad[] = useMemo(() => {
    const nombresUnicos = Array.from(new Set(mesasEnRango.map((m) => m.nombre)));

    return nombresUnicos
      .map((nombre) => {
        // Todos los ids de mesas (de cualquier orden) que llevan este nombre
        const idsDelNombre = new Set(mesas.filter((m) => m.nombre === nombre).map((m) => m.id));
        const movs = movimientosProductividad.filter(
          (mv) => mv.mesa_id && idsDelNombre.has(mv.mesa_id)
        );
        const unidades = movs.reduce((a, mv) => a + Number(mv.cantidad || 0), 0);
        const cajas = movs.length;
        let horas = 0;
        if (movs.length >= 2) {
          const tiempos = movs.map((mv) => new Date(mv.creado_en).getTime()).sort((a, b) => a - b);
          horas = (tiempos[tiempos.length - 1] - tiempos[0]) / (1000 * 60 * 60);
        }
        const ritmo = horas > 0 ? unidades / horas : 0;
        // Integrantes: de la mesa más reciente con este nombre que tenga movimiento
        const mesaConIntegrantes = mesasEnRango.find((m) => m.nombre === nombre);
        const integrantes = mesaConIntegrantes?.integrantes ?? [];
        // Etiqueta legible: los nombres de las personas/equipo. Si esa mesa no
        // tiene integrantes cargados, se usa el nombre de la mesa como respaldo.
        const etiqueta = integrantes.length > 0 ? integrantes.join(", ") : nombre;
        return {
          mesaId: nombre, // usado solo como key en la tabla, no como id real
          nombre,
          integrantes,
          etiqueta,
          unidades,
          cajas,
          horas: Math.round(horas * 10) / 10,
          ritmo: Math.round(ritmo),
        };
      })
      .filter((f) => f.unidades > 0)
      .sort((a, b) => b.unidades - a.unidades);
  }, [mesasEnRango, mesas, movimientosProductividad]);

  // KPIs generales del período/orden elegidos
  const kpisProductividad = useMemo(() => {
    const unidadesTotales = productividadPorMesa.reduce((a, f) => a + f.unidades, 0);
    const horasTotales = productividadPorMesa.reduce((a, f) => a + f.horas, 0);
    const ritmoPromedio = horasTotales > 0 ? Math.round(unidadesTotales / horasTotales) : 0;
    const mesaTop =
      productividadPorMesa.length > 0
        ? [...productividadPorMesa].sort((a, b) => b.ritmo - a.ritmo)[0]?.etiqueta ?? "—"
        : "—";
    return { unidadesTotales, horasTotales: Math.round(horasTotales * 10) / 10, ritmoPromedio, mesaTop };
  }, [productividadPorMesa]);

  // Evolución diaria: unidades producidas por día, para la gráfica de línea/barras
  const evolucionDiaria = useMemo(() => {
    const porDia: Record<string, number> = {};
    movimientosProductividad.forEach((mv) => {
      const dia = mv.creado_en.slice(0, 10);
      porDia[dia] = (porDia[dia] ?? 0) + Number(mv.cantidad || 0);
    });
    return Object.entries(porDia)
      .map(([fecha, unidades]) => ({ fecha, unidades }))
      .sort((a, b) => a.fecha.localeCompare(b.fecha));
  }, [movimientosProductividad]);

  // ---- Tiempos de proceso por orden ----
  // Para cada orden: tiempo de inventario, tiempo de etiquetado (según la fase
  // marcada en cada movimiento) y tiempo total del proceso (creación →
  // conclusión). Alimenta la columna de tiempos en "Órdenes" y el resumen de
  // la vista "Por orden específica" en Productividad.
  type TiemposOrden = {
    inventario: { dias: number; horas: number };
    etiquetado: { dias: number; horas: number };
    total: { dias: number; horas: number; horasTotales: number; enCurso: boolean };
    concluida: boolean;
  };

  const tiemposPorOrden = useMemo(() => {
    const movsPorOrden: Record<string, Movimiento[]> = {};
    movimientos.forEach((m) => {
      (movsPorOrden[m.orden_id] ||= []).push(m);
    });
    const map = new Map<string, TiemposOrden>();
    ordenes.forEach((o) => {
      const movs = movsPorOrden[o.id] ?? [];
      map.set(o.id, {
        inventario: metricasDeMovimientos(movs.filter((m) => m.fase === "inventario")),
        etiquetado: metricasDeMovimientos(movs.filter((m) => m.fase === "etiquetado")),
        total: duracionProceso(o.creado_en, o.concluida_en),
        concluida: !!o.concluida_en,
      });
    });
    return map;
  }, [ordenes, movimientos]);

  // ---- KPIs de tiempos para el Resumen (panel ejecutivo) ----
  // Promedios sobre las órdenes del período: inventario y etiquetado sobre las
  // que tienen esa fase registrada; total del proceso solo sobre las concluidas
  // (una orden en curso aún no tiene tiempo total definitivo).
  const resumenTiempos = useMemo(() => {
    let concluidas = 0;
    let sumaInv = 0;
    let nInv = 0;
    let sumaEtq = 0;
    let nEtq = 0;
    let sumaTotal = 0;
    let nTotal = 0;
    ordenesFiltradas.forEach((o) => {
      const t = tiemposPorOrden.get(o.id);
      if (!t) return;
      if (t.concluida) {
        concluidas++;
        sumaTotal += t.total.horasTotales;
        nTotal++;
      }
      if (t.inventario.horas > 0) {
        sumaInv += t.inventario.horas;
        nInv++;
      }
      if (t.etiquetado.horas > 0) {
        sumaEtq += t.etiquetado.horas;
        nEtq++;
      }
    });
    return {
      concluidas,
      enCurso: ordenesFiltradas.length - concluidas,
      promInventario: nInv > 0 ? sumaInv / nInv : 0,
      promEtiquetado: nEtq > 0 ? sumaEtq / nEtq : 0,
      promTotal: nTotal > 0 ? sumaTotal / nTotal : 0,
    };
  }, [ordenesFiltradas, tiemposPorOrden]);

  // Evolución diaria de unidades del período (para la gráfica del Resumen),
  // sobre los movimientos de las órdenes filtradas por fecha/origen.
  const evolucionResumen = useMemo(() => {
    const porDia: Record<string, number> = {};
    movimientosFiltrados.forEach((mv) => {
      const dia = mv.creado_en.slice(0, 10);
      porDia[dia] = (porDia[dia] ?? 0) + Number(mv.cantidad || 0);
    });
    return Object.entries(porDia)
      .map(([fecha, unidades]) => ({ fecha, unidades }))
      .sort((a, b) => a.fecha.localeCompare(b.fecha));
  }, [movimientosFiltrados]);

  // Reiniciar la página al cambiar los filtros que afectan cada listado.
  // eslint-disable-next-line react-hooks/set-state-in-effect -- reset de página al cambiar de filtro
  useEffect(() => setPaginaOrdenes(1), [fechaDesde, fechaHasta, filtroOrigen, filtroCliente]);
  useEffect(
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset de página al cambiar de filtro
    () => setPaginaProductividad(1),
    [vistaProductividad, ordenSeleccionadaId, prodFechaDesde, prodFechaHasta, prodMesaFiltro]
  );

  // Inventario de la orden seleccionada (para el tab "Inventario", por orden)
  const itemsOrdenSeleccionada = useMemo(
    () => items.filter((it) => it.orden_id === ordenSeleccionadaId),
    [items, ordenSeleccionadaId]
  );

  // Texto legible de las tallas: {"S":24,"M":48} -> "S:24 M:48"
  // Orden lógico conocido de tallas de ropa. JSONB de Postgres NO garantiza
  // conservar el orden en que se ingresaron las claves de un objeto — por
  // eso antes se veían las tallas mezcladas (ej. "L M S" en vez de
  // "S M L", aunque se hubieran escrito en ese orden). Se ordena
  // explícitamente según esta secuencia conocida; cualquier talla que no
  // esté en la lista (numeración de calzado, tallas especiales, etc.) se
  // agrega al final ordenada alfabética/numéricamente como respaldo.
  const ORDEN_TALLAS = ["XXS", "XS", "S", "M", "L", "XL", "XXL", "XXXL", "3XL", "4XL"];

  function ordenarClavesDeTallas(claves: string[]): string[] {
    return [...claves].sort((a, b) => {
      const ia = ORDEN_TALLAS.indexOf(a.toUpperCase());
      const ib = ORDEN_TALLAS.indexOf(b.toUpperCase());
      if (ia !== -1 && ib !== -1) return ia - ib; // ambas conocidas: por el orden de la lista
      if (ia !== -1) return -1; // solo "a" es conocida: va primero
      if (ib !== -1) return 1; // solo "b" es conocida: va primero
      // Ninguna conocida (ej. numeración de calzado): orden numérico si
      // ambas son números, si no alfabético.
      const na = Number(a);
      const nb = Number(b);
      if (!isNaN(na) && !isNaN(nb)) return na - nb;
      return a.localeCompare(b);
    });
  }

  function formatoTallas(detalle: Record<string, number> | null): string {
    if (!detalle || Object.keys(detalle).length === 0) return "—";
    return ordenarClavesDeTallas(Object.keys(detalle))
      .map((talla) => `${talla}:${detalle[talla]}`)
      .join(" ");
  }

  // Cuando el filtro de Talla está activo, muestra SOLO esa talla con su
  // cantidad en la columna de Tallas de la tabla — para que Isabel no
  // tenga que buscarla visualmente entre todas las demás tallas del
  // código. Sin filtro activo, se comporta igual que formatoTallas normal.
  function formatoTallasSegunFiltro(
    detalle: Record<string, number> | null,
    filtro: string
  ): string {
    if (filtro === "todas") return formatoTallas(detalle);
    if (!detalle) return "—";
    const cantidad = detalle[filtro];
    if (cantidad === undefined || Number(cantidad) <= 0) return "—";
    return `${filtro}:${cantidad}`;
  }

  // Total de etiquetas a imprimir: suma de las cantidades dentro de cada talla
  function sumarTallasDetalle(detalle: Record<string, number> | null): number {
    if (!detalle) return 0;
    return Object.values(detalle).reduce((a, n) => a + Number(n || 0), 0);
  }

  // ¿El texto de cajas ("164(24) 165(24)" o "179 A 182(96)") contiene ese
  // número de caja exacto, suelto o dentro de un rango "A"?
  function textoContieneCaja(cajasTexto: string | null, numeroCaja: string): boolean {
    if (!cajasTexto || !numeroCaja) return false;
    const objetivo = Number(numeroCaja);
    if (Number.isNaN(objetivo)) return false;

    // Rango: "179 A 182(96)" -> caja 179,180,181,182
    const regexRango = /(\d+)\s*A\s*(\d+)\s*\(/gi;
    let match;
    while ((match = regexRango.exec(cajasTexto)) !== null) {
      const desde = Number(match[1]);
      const hasta = Number(match[2]);
      if (objetivo >= desde && objetivo <= hasta) return true;
    }

    // Números sueltos: "164(24) 165(24)" -> caja 164, 165
    const regexSuelto = /(\d+)\s*\(/g;
    while ((match = regexSuelto.exec(cajasTexto)) !== null) {
      if (Number(match[1]) === objetivo) return true;
    }
    return false;
  }

  // Filtro de búsqueda: código, descripción o tallas
  // Lista de palets disponibles en la orden (para el selector). Incluye
  // también el palet propio de cada variante, por si viene en un palet
  // que ningún código de la orden tiene como palet principal.
  const paletsDisponibles = useMemo(() => {
    const idsDeLaOrden = new Set(itemsOrdenSeleccionada.map((it) => it.id));
    const set = new Set(
      itemsOrdenSeleccionada.map((it) => (it.palet ?? "").trim()).filter(Boolean)
    );
    variantesTodas.forEach((v) => {
      if (!idsDeLaOrden.has(v.item_id)) return;
      const p = (v.palet ?? "").trim();
      if (p) set.add(p);
    });
    return Array.from(set).sort((a, b) => {
      const na = Number(a), nb = Number(b);
      if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb;
      return a.localeCompare(b);
    });
  }, [itemsOrdenSeleccionada, variantesTodas]);

  // Paso 1: filtrar por el palet elegido. Un código entra si SU propio
  // palet coincide, o si alguna de sus variantes tiene ese palet (una
  // variante puede venir en un palet distinto al del código) — el filtro
  // final por fila (dentro de filasInventario) es el que decide qué fila
  // exacta se muestra, esto solo evita descartar códigos completos cuyo
  // único punto de coincidencia está en una variante.
  const itemsDelPalet = useMemo(() => {
    if (paletSeleccionado === "todos") return itemsOrdenSeleccionada;
    return itemsOrdenSeleccionada.filter(
      (it) =>
        (it.palet ?? "").trim() === paletSeleccionado ||
        variantesTodas.some(
          (v) => v.item_id === it.id && (v.palet ?? it.palet ?? "").trim() === paletSeleccionado
        )
    );
  }, [itemsOrdenSeleccionada, paletSeleccionado, variantesTodas]);

  // Paso 2: dentro del palet, filtrar por número de caja exacto (tipo Excel)
  const itemsDeLaCaja = useMemo(() => {
    const caja = cajaFiltro.trim();
    if (!caja) return itemsDelPalet;
    return itemsDelPalet.filter((it) => textoContieneCaja(it.cajas, caja));
  }, [itemsDelPalet, cajaFiltro]);

  // Composiciones únicas que existen en TODA la orden, para poblar el
  // desplegable del filtro de Composición.
  // Composiciones que existen DENTRO del palet/caja ya elegidos (si no hay
  // palet/caja elegidos, itemsDeLaCaja = toda la orden, así que en ese caso
  // igual muestra todas). Así el buscador de composición solo sugiere lo
  // que de verdad existe en la selección actual, no de toda la orden.
  const composicionesDisponibles = useMemo(() => {
    const set = new Set<string>();
    itemsDeLaCaja.forEach((it) => {
      const c = (it.composicion ?? "").trim();
      if (c) set.add(c);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [itemsDeLaCaja]);

  // Sugerencias que coinciden con lo que Isabel va escribiendo — para no
  // mostrar un desplegable largo con TODAS las composiciones de una vez,
  // sino solo las que coinciden con la búsqueda (como el resto de
  // buscadores del sistema).
  const composicionesSugeridas = useMemo(() => {
    const q = busquedaComposicion.trim().toLowerCase();
    if (!q) return composicionesDisponibles;
    return composicionesDisponibles.filter((c) => c.toLowerCase().includes(q));
  }, [composicionesDisponibles, busquedaComposicion]);

  // Paso 2.5: filtro de composición COMO SUB-FILTRO dentro de Palet/Caja.
  // Cuando ella ya eligió palet 1 + caja 1, el filtro de composición acota
  // dentro de esa selección (solo las composiciones de esa caja puntual),
  // no de toda la orden.
  const itemsPorComposicion = useMemo(() => {
    if (composicionFiltro === "todas") return itemsDeLaCaja;
    return itemsDeLaCaja.filter((it) => (it.composicion ?? "").trim() === composicionFiltro);
  }, [itemsDeLaCaja, composicionFiltro]);

  // Tallas que existen dentro de la selección actual (Palet/Caja/Composición
  // ya aplicados), para que el buscador de Talla solo sugiera lo que de
  // verdad está presente ahí — mismo patrón que Composición. Se ordenan de
  // forma lógica (S, M, L... o numeración de calzado) con la misma función
  // que ya corrige el orden al imprimir.
  const tallasDisponibles = useMemo(() => {
    const set = new Set<string>();
    itemsPorComposicion.forEach((it) => {
      Object.keys(it.tallas_detalle ?? {}).forEach((t) => set.add(t));
    });
    return ordenarClavesDeTallas(Array.from(set));
  }, [itemsPorComposicion]);

  const tallasSugeridas = useMemo(() => {
    const q = busquedaTalla.trim().toLowerCase();
    if (!q) return tallasDisponibles;
    return tallasDisponibles.filter((t) => t.toLowerCase().includes(q));
  }, [tallasDisponibles, busquedaTalla]);

  // Paso 2.75: filtro de talla — igual patrón que composición, como
  // sub-filtro dentro de la selección actual. Se queda solo con los
  // códigos que tengan esa talla presente con cantidad mayor a 0 (no basta
  // con que la clave exista, porque una edición pudo dejarla en 0).
  const itemsPorTalla = useMemo(() => {
    if (tallaFiltro === "todas") return itemsPorComposicion;
    return itemsPorComposicion.filter(
      (it) => Number(it.tallas_detalle?.[tallaFiltro] ?? 0) > 0
    );
  }, [itemsPorComposicion, tallaFiltro]);

  // Paso 3: búsqueda de texto libre (código, descripción, tallas, etc.)
  const itemsInventarioFiltrados = useMemo(() => {
    const q = busquedaInventario.trim().toLowerCase();
    if (!q) return itemsPorTalla;
    return itemsPorTalla.filter((it) => {
      const codigo = (it.codigo ?? "").toLowerCase();
      const marca = (it.marca ?? "").toLowerCase();
      const descripcion = (it.descripcion ?? "").toLowerCase();
      const tallas = formatoTallas(it.tallas_detalle).toLowerCase();
      const composicion = (it.composicion ?? "").toLowerCase();
      const pais = (it.pais ?? "").toLowerCase();

      if (tipoBusqueda === "codigo") return codigo.includes(q);
      if (tipoBusqueda === "descripcion") return descripcion.includes(q);
      if (tipoBusqueda === "tallas") return tallas.includes(q);
      if (tipoBusqueda === "composicion") return composicion.includes(q);
      if (tipoBusqueda === "pais") return pais.includes(q);

      return (
        codigo.includes(q) ||
        marca.includes(q) ||
        descripcion.includes(q) ||
        tallas.includes(q) ||
        composicion.includes(q) ||
        pais.includes(q)
      );
    });
  }, [itemsPorTalla, busquedaInventario, tipoBusqueda]);

  // Ordena los números de caja de un código de menor a mayor, sin importar
  // en qué orden se hayan tipeado al capturar el inventario: "227(6) 223(35)"
  // -> "223(35) 227(6)". Los rangos ("179 A 182(96)") se ordenan como un
  // solo bloque, por su número inicial. No modifica el texto guardado, solo
  // cómo se muestra aquí.
  function ordenarCajasTexto(cajasTexto: string | null | undefined): string {
    if (!cajasTexto) return "";
    const tokens = cajasTexto.match(/\d+\s*A\s*\d+\s*\(\d+\)|\d+\s*\(\d+\)/gi);
    if (!tokens || tokens.length <= 1) return cajasTexto;
    return tokens
      .map((t) => ({ texto: t.trim(), numero: Number(t.match(/\d+/)?.[0] ?? 0) }))
      .sort((a, b) => a.numero - b.numero)
      .map((c) => c.texto)
      .join(" ");
  }

  // Menor número de caja de una fila (para poder ordenar las FILAS del
  // reporte de menor a mayor, no solo los números dentro de una misma
  // celda). Las filas sin ninguna caja todavía (Infinity) quedan al final,
  // en el mismo orden relativo en que ya estaban.
  function menorNumeroCaja(cajasTexto: string | null): number {
    if (!cajasTexto) return Infinity;
    const tokens = cajasTexto.match(/\d+\s*A\s*\d+\s*\(\d+\)|\d+\s*\(\d+\)/gi);
    if (!tokens || tokens.length === 0) return Infinity;
    return Math.min(...tokens.map((t) => Number(t.match(/\d+/)?.[0] ?? Infinity)));
  }

  // Extrae SOLO la caja buscada del texto completo: "164(24) 165(24)" + "165"
  // -> "165(24)". Si no hay filtro de caja activo, muestra el texto completo
  // (ya ordenado de menor a mayor).
  function textoCajaFiltrada(cajasTexto: string | null): string {
    if (!cajasTexto) return "—";
    const caja = cajaFiltro.trim();
    if (!caja) return ordenarCajasTexto(cajasTexto);
    const objetivo = Number(caja);
    if (Number.isNaN(objetivo)) return cajasTexto;

    // Si viene de un rango "179 A 182(96)", se muestra el rango completo
    // (no se puede aislar solo un número dentro del rango).
    const regexRango = /(\d+)\s*A\s*(\d+)\s*\((\d+)\)/gi;
    let match;
    while ((match = regexRango.exec(cajasTexto)) !== null) {
      const desde = Number(match[1]);
      const hasta = Number(match[2]);
      if (objetivo >= desde && objetivo <= hasta) return match[0];
    }

    // Número suelto: extraer solo "165(24)"
    const regexSuelto = new RegExp(`\\b${objetivo}\\s*\\(\\d+\\)`, "g");
    const encontrado = cajasTexto.match(regexSuelto);
    return encontrado ? encontrado[0] : cajasTexto;
  }

  // Descompone el texto de cajas de una fila en sus cajas físicas
  // individuales: "250(18) 259(6) 260(12)" -> tres cajas separadas. Un
  // rango ("179 A 182(96)") cuenta como una sola caja física en este
  // desglose, igual que en etq_tallas_por_caja. Se usa para saber, caja por
  // caja, si ya se marcó como impresa.
  function extraerCajasIndividuales(
    cajasTexto: string | null | undefined
  ): { caja: string; numeroCaja: string; cantidad: number }[] {
    if (!cajasTexto) return [];
    const tokens = cajasTexto.match(/\d+\s*A\s*\d+\s*\(\d+\)|\d+\s*\(\d+\)/gi) ?? [];
    return tokens
      .map((t) => ({ caja: t.trim(), numeroCaja: t.match(/\d+/)?.[0] ?? "", cantidad: sumarCajasTexto(t) }))
      .filter((c) => c.numeroCaja);
  }

  // Reparte un desglose de tallas entre varias cajas físicas, proporcional a
  // la cantidad de cada una — mismo criterio usado en la pantalla de la
  // orden para autocompletar el desglose por caja cuando falta. Se usa acá
  // solo para MOSTRAR un estimado en Impresión rápida cuando el código no
  // tiene todavía su desglose real guardado (no escribe nada en la base).
  function repartirTallasPorCaja(
    tallas: Record<string, number>,
    cajas: { caja: string; numeroCaja: string; cantidad: number }[]
  ): { numeroCaja: string; tallas: Record<string, number> }[] {
    const totalCajas = cajas.reduce((acc, c) => acc + c.cantidad, 0);
    if (totalCajas === 0 || cajas.length === 0) return [];
    const resultado = cajas.map((c) => ({ numeroCaja: c.numeroCaja, tallas: {} as Record<string, number> }));
    Object.entries(tallas).forEach(([talla, cantidadTotal]) => {
      let acumulado = 0;
      cajas.forEach((c, i) => {
        if (i === cajas.length - 1) {
          resultado[i].tallas[talla] = Number(cantidadTotal || 0) - acumulado;
        } else {
          const parte = Math.round((Number(cantidadTotal || 0) * c.cantidad) / totalCajas);
          resultado[i].tallas[talla] = parte;
          acumulado += parte;
        }
      });
    });
    return resultado;
  }

  // Texto compacto de tallas para Impresión rápida: "S 18 · M 18 · L 18"
  function formatoTallasCompacto(detalle: Record<string, number> | null | undefined): string {
    if (!detalle || Object.keys(detalle).length === 0) return "—";
    return ordenarClavesDeTallas(Object.keys(detalle))
      .filter((t) => Number(detalle[t]) > 0)
      .map((t) => `${t} ${detalle[t]}`)
      .join(" · ");
  }

  // Busca si una caja física puntual ya fue marcada como impresa en
  // etq_cajas_impresas. Sin registro todavía -> no impresa (nunca se asume
  // impreso por defecto, para no repetir el bug que se está corrigiendo).
  function cajaEstaImpresa(itemId: string, varianteId: string | null, numeroCaja: string): boolean {
    const registro = cajasImpresasTodas.find(
      (c) => c.item_id === itemId && c.variante_id === varianteId && c.numero_caja === numeroCaja
    );
    return registro?.impreso ?? false;
  }

  // Palet real de una caja física puntual, según etq_cajas_palet. Si esa
  // caja no tiene registro propio todavía (código nunca unificado, o caja
  // capturada antes de este desglose), se usa el palet general del código
  // como respaldo — sigue siendo el comportamiento de siempre para el caso
  // normal donde todas las cajas vienen del mismo palet.
  function paletDeCaja(
    itemId: string,
    varianteId: string | null,
    numeroCaja: string,
    fallback: string | null
  ): string | null {
    const registro = cajasPaletTodas.find(
      (c) => c.item_id === itemId && c.variante_id === varianteId && c.numero_caja === numeroCaja
    );
    return registro?.palet ?? fallback;
  }

  // Palet a mostrar para una fila completa (sin filtro de caja activo): si
  // sus cajas físicas están repartidas en MÁS de un palet (por ejemplo tras
  // unificar dos códigos que venían de palets distintos), se muestran todos
  // separados por coma en vez de uno solo que escondería el resto — así
  // Isabel sabe que ese código está repartido y necesita filtrar por caja
  // para imprimir cada una en su palet correcto.
  function paletResumenFila(
    itemId: string,
    varianteId: string | null,
    cajasTexto: string | null,
    fallback: string | null
  ): string | null {
    const cajas = extraerCajasIndividuales(cajasTexto);
    if (cajas.length === 0) return fallback;
    const palets = new Set(
      cajas
        .map((c) => paletDeCaja(itemId, varianteId, c.numeroCaja, fallback) ?? "")
        .filter(Boolean)
    );
    if (palets.size === 0) return fallback;
    if (palets.size === 1) return [...palets][0];
    return [...palets].sort().join(", ");
  }

  // Estado "impreso" a mostrar para una fila completa: con filtro de caja
  // activo, el de esa caja puntual. Sin filtro, la fila representa TODAS
  // las cajas que agrupa su campo "cajas" — se muestra marcada solo si
  // TODAS están impresas, para no dar un falso "ya impreso" parcial. Si el
  // texto de cajas no tiene ningún número reconocible, se usa el valor
  // viejo (fallback) tal como estaba antes de este desglose.
  function calcularYaImpreso(
    itemId: string,
    varianteId: string | null,
    cajasTexto: string | null,
    cajaActiva: string,
    fallback: boolean
  ): boolean {
    if (cajaActiva) return cajaEstaImpresa(itemId, varianteId, cajaActiva);
    const individuales = extraerCajasIndividuales(cajasTexto);
    if (individuales.length === 0) return fallback;
    return individuales.every((c) => cajaEstaImpresa(itemId, varianteId, c.numeroCaja));
  }

  // Para el filtro de "impreso" en Inconsistencias (a nivel de código
  // completo, no de caja puntual): un código cuenta como impreso si
  // AL MENOS una de sus cajas ya está marcada. Si todavía no tiene ningún
  // registro por caja (código sin desglose reconocible), cae al valor
  // viejo de etq_items.ya_impreso.
  function itemMarcadoComoImpreso(itemId: string, fallback: boolean): boolean {
    const registros = cajasImpresasTodas.filter((c) => c.item_id === itemId && c.variante_id === null);
    if (registros.length === 0) return fallback;
    return registros.some((c) => c.impreso);
  }

  // tiene variantes). Así Isabel ve por separado cada color/composición con
  // su propio desglose de tallas, listo para saber qué imprimir de cada uno.
  type FilaInventario = {
    key: string;
    idReal: string; // id real del item o de la variante, para poder actualizarlo
    esVarianteParaGuardar: boolean; // true = idReal es de etq_variantes, false = de etq_items
    palet: string | null;
    codigo: string | null;
    marca: string | null;
    tienda: string | null;
    descripcion: string | null;
    color: string | null;
    composicion: string | null;
    pais: string | null;
    cajas: string | null;
    cantidad: number;
    tallasTexto: string;
    totalTallas: number;
    esVariante: boolean;
    sinDesgloseDeCaja: boolean; // true si hay filtro de caja pero no hay historial para esa caja
    tieneCodigo: boolean | null;
    tieneTalla: boolean | null;
    yaImpreso: boolean;
    tipoEtiqueta: string | null; // del código (las variantes heredan el del item)
    alertaFactura: boolean; // true si la factura del código no cuadra con lo contado
  };

  // Un renglón de "Impresión rápida" = un código/variante dentro de UNA
  // caja física puntual del palet elegido (no el total del código).
  type FilaImpresionRapida = {
    key: string;
    itemId: string;
    varianteId: string | null;
    numeroCaja: string;
    caja: string;
    codigo: string | null;
    descripcion: string | null;
    marca: string | null;
    pais: string | null;
    composicion: string | null;
    tallasTexto: string;
    cantidad: number; // lo que le toca a ESTA caja de este código
    alertaFactura: boolean;
    notaDividido: string | null; // código repartido en varias cajas
    notaVariante: boolean; // mismo código 2 veces en la misma caja (otro color)
    yaImpreso: boolean;
  };

  const filasInventario: FilaInventario[] = useMemo(() => {
    const filas: FilaInventario[] = [];
    const cajaActiva = cajaFiltro.trim();

    itemsInventarioFiltrados.forEach((it) => {
      const variantesDelItem = variantesTodas.filter((v) => v.item_id === it.id);
      if (variantesDelItem.length === 0) {
        // ¿Hay filtro de caja? Buscar el desglose específico de esa caja.
        // Si no existe (código capturado antes de tener este historial), se
        // muestra el TOTAL del código como respaldo — no es exacto de esa
        // caja puntual, pero es un número real y utilizable para imprimir.
        let tallasAMostrar = it.tallas_detalle;
        let sinDesglose = false;
        if (cajaActiva) {
          const registro = tallasPorCajaTodas.find(
            (t) => t.item_id === it.id && t.variante_id === null && t.numero_caja === cajaActiva
          );
          if (registro) {
            tallasAMostrar = registro.tallas_detalle;
          } else {
            sinDesglose = true; // se queda con el total del código (it.tallas_detalle)
          }
        }
        filas.push({
          key: it.id,
          idReal: it.id,
          esVarianteParaGuardar: false,
          palet: cajaActiva
            ? paletDeCaja(it.id, null, cajaActiva, it.palet)
            : paletResumenFila(it.id, null, it.cajas, it.palet),
          codigo: it.codigo,
          marca: it.marca,
          tienda: it.tienda,
          descripcion: it.descripcion,
          color: null,
          composicion: it.composicion,
          pais: it.pais,
          cajas: it.cajas,
          cantidad: it.cantidad_contada,
          tallasTexto: formatoTallasSegunFiltro(tallasAMostrar, tallaFiltro),
          totalTallas: sumarTallasDetalle(tallasAMostrar),
          esVariante: false,
          sinDesgloseDeCaja: sinDesglose,
          tieneCodigo: it.tiene_codigo,
          tieneTalla: it.tiene_talla,
          yaImpreso: calcularYaImpreso(it.id, null, it.cajas, cajaActiva, it.ya_impreso ?? false),
          tipoEtiqueta: it.tipo_etiqueta,
          alertaFactura: it.cantidad_factura > 0 && Number(it.cantidad_contada) - Number(it.cantidad_factura) !== 0,
        });
      } else {
        // Fila del propio código: su caja base, ANTES de sumarle las cajas
        // de sus variantes (que ya están sumadas dentro de it.cajas /
        // it.cantidad_contada para cuadrar contra factura). it.tallas_detalle
        // nunca se toca al agregar una variante, así que sigue representando
        // solo el desglose propio del código.
        let cajasPropias = (it.cajas ?? "").trim();
        variantesDelItem.forEach((v) => {
          const cajaVariante = (v.cajas ?? "").trim();
          if (cajaVariante) {
            cajasPropias = cajasPropias.replace(cajaVariante, "").replace(/\s+/g, " ").trim();
          }
        });

        let tallasPropiasAMostrar = it.tallas_detalle;
        let sinDesglosePropio = false;
        if (cajaActiva) {
          const registro = tallasPorCajaTodas.find(
            (t) => t.item_id === it.id && t.variante_id === null && t.numero_caja === cajaActiva
          );
          if (registro) {
            tallasPropiasAMostrar = registro.tallas_detalle;
          } else {
            sinDesglosePropio = true;
          }
        }
        filas.push({
          key: it.id,
          idReal: it.id,
          esVarianteParaGuardar: false,
          palet: cajaActiva
            ? paletDeCaja(it.id, null, cajaActiva, it.palet)
            : paletResumenFila(it.id, null, cajasPropias, it.palet),
          codigo: it.codigo,
          marca: it.marca,
          tienda: it.tienda,
          descripcion: it.descripcion,
          color: null,
          composicion: it.composicion,
          pais: it.pais,
          cajas: cajasPropias || null,
          cantidad: sumarCajasTexto(cajasPropias),
          tallasTexto: formatoTallasSegunFiltro(tallasPropiasAMostrar, tallaFiltro),
          totalTallas: sumarTallasDetalle(tallasPropiasAMostrar),
          esVariante: false,
          sinDesgloseDeCaja: sinDesglosePropio,
          tieneCodigo: it.tiene_codigo,
          tieneTalla: it.tiene_talla,
          yaImpreso: calcularYaImpreso(it.id, null, cajasPropias, cajaActiva, it.ya_impreso ?? false),
          tipoEtiqueta: it.tipo_etiqueta,
          alertaFactura: it.cantidad_factura > 0 && Number(it.cantidad_contada) - Number(it.cantidad_factura) !== 0,
        });

        variantesDelItem.forEach((v, i) => {
          let tallasAMostrar = v.tallas_detalle;
          let sinDesglose = false;
          if (cajaActiva) {
            const registro = tallasPorCajaTodas.find(
              (t) => t.item_id === it.id && t.variante_id === v.id && t.numero_caja === cajaActiva
            );
            if (registro) {
              tallasAMostrar = registro.tallas_detalle;
            } else {
              sinDesglose = true; // se queda con el total de la variante (v.tallas_detalle)
            }
          }
          filas.push({
            key: `${it.id}-${i}`,
            idReal: v.id,
            esVarianteParaGuardar: true,
            palet: cajaActiva
              ? paletDeCaja(it.id, v.id, cajaActiva, v.palet ?? it.palet)
              : paletResumenFila(it.id, v.id, v.cajas, v.palet ?? it.palet),
            codigo: it.codigo,
            marca: it.marca,
            tienda: it.tienda,
            descripcion: it.descripcion,
            color: v.color,
            composicion: v.composicion ?? it.composicion,
            pais: v.pais ?? it.pais,
            cajas: v.cajas,
            cantidad: v.cantidad,
            tallasTexto: formatoTallasSegunFiltro(tallasAMostrar, tallaFiltro),
            totalTallas: sumarTallasDetalle(tallasAMostrar),
            esVariante: true,
            sinDesgloseDeCaja: sinDesglose,
            tieneCodigo: v.tiene_codigo,
            tieneTalla: v.tiene_talla,
            yaImpreso: calcularYaImpreso(it.id, v.id, v.cajas, cajaActiva, v.ya_impreso ?? false),
            tipoEtiqueta: it.tipo_etiqueta,
            alertaFactura: it.cantidad_factura > 0 && Number(it.cantidad_contada) - Number(it.cantidad_factura) !== 0,
          });
        });
      }
    });
    // Ordenar las FILAS del reporte por su número de caja más bajo, para
    // que Isabel las vea en el mismo orden en que va a ir tomando las
    // cajas físicamente (no en el orden en que los chicos las escribieron
    // al capturar el inventario). Es un sort estable: las filas con el
    // mismo número (o sin caja todavía) mantienen su orden relativo.
    const filasOrdenadas = [...filas].sort((a, b) => menorNumeroCaja(a.cajas) - menorNumeroCaja(b.cajas));

    // Filtro final por CAJA a nivel de fila: itemsDeLaCaja ya dejó pasar el
    // código completo si su campo de cajas combinado contenía el número
    // (ese campo incluye también las cajas de sus variantes, para cuadrar
    // el total contra factura) — pero aquí se decide qué fila exacta se
    // muestra, para que filtrar por la caja de una variante no arrastre
    // también la fila propia del código con OTRA caja que no coincide.
    const cajaActivaFinal = cajaFiltro.trim();
    const filasPorCaja = cajaActivaFinal
      ? filasOrdenadas.filter((f) => textoContieneCaja(f.cajas, cajaActivaFinal))
      : filasOrdenadas;

    // Filtro final por PALET a nivel de fila: itemsDelPalet ya dejó pasar el
    // código completo si el código o alguna de sus variantes coincidía, pero
    // aquí se decide qué fila exacta se muestra — para que un código en un
    // palet no arrastre a la vista la fila de una variante de OTRO palet
    // (y viceversa: seleccionar el palet de una variante muestra solo esa
    // fila, no la del código base que está en otro palet).
    // f.palet puede venir como "2, 4" cuando la fila agrupa cajas de varios
    // palets (sin filtro de caja activo) — se compara contra cada uno por
    // separado, no como texto exacto.
    if (paletSeleccionado === "todos") return filasPorCaja;
    return filasPorCaja.filter((f) =>
      (f.palet ?? "")
        .split(",")
        .map((p) => p.trim())
        .includes(paletSeleccionado)
    );
  }, [itemsInventarioFiltrados, variantesTodas, tallasPorCajaTodas, cajasImpresasTodas, cajasPaletTodas, cajaFiltro, tallaFiltro, paletSeleccionado]);

  // Agrupa las filas de Impresión rápida: una por CADA caja física del
  // palet elegido, con el código/variante que le toca y cuánto de ese
  // código va en esa caja puntual (no el total del código).
  const gruposImpresionRapida = useMemo(() => {
    if (paletSeleccionado === "todos") return [];
    const filas: FilaImpresionRapida[] = [];

    function procesarFila(params: {
      itemId: string;
      varianteId: string | null;
      codigo: string | null;
      descripcion: string | null;
      marca: string | null;
      pais: string | null;
      composicion: string | null;
      cajasTexto: string | null;
      tallasTotal: Record<string, number> | null;
      palet: string | null;
      alertaFactura: boolean;
    }) {
      const cajasDeLaFila = extraerCajasIndividuales(params.cajasTexto);
      if (cajasDeLaFila.length === 0) return;
      const cajasEnEstePalet = cajasDeLaFila.filter(
        (c) =>
          (paletDeCaja(params.itemId, params.varianteId, c.numeroCaja, params.palet) ?? "").trim() ===
          paletSeleccionado
      );
      if (cajasEnEstePalet.length === 0) return;

      const reparto =
        cajasDeLaFila.length > 1 ? repartirTallasPorCaja(params.tallasTotal ?? {}, cajasDeLaFila) : null;
      const totalFila = cajasDeLaFila.reduce((acc, c) => acc + c.cantidad, 0);

      cajasEnEstePalet.forEach((c) => {
        const registro = tallasPorCajaTodas.find(
          (t) => t.item_id === params.itemId && t.variante_id === params.varianteId && t.numero_caja === c.numeroCaja
        );
        const tallasCaja =
          registro?.tallas_detalle ??
          reparto?.find((r) => r.numeroCaja === c.numeroCaja)?.tallas ??
          params.tallasTotal ??
          {};
        filas.push({
          key: `${params.itemId}-${params.varianteId ?? "base"}-${c.numeroCaja}`,
          itemId: params.itemId,
          varianteId: params.varianteId,
          numeroCaja: c.numeroCaja,
          caja: c.caja,
          codigo: params.codigo,
          descripcion: params.descripcion,
          marca: params.marca,
          pais: params.pais,
          composicion: params.composicion,
          tallasTexto: formatoTallasCompacto(tallasCaja),
          cantidad: c.cantidad,
          alertaFactura: params.alertaFactura,
          notaDividido:
            cajasDeLaFila.length > 1
              ? `Parte de ${params.codigo} (${totalFila}, repartido en cajas ${cajasDeLaFila
                  .map((x) => x.numeroCaja)
                  .join(" · ")})`
              : null,
          notaVariante: false,
          yaImpreso: cajaEstaImpresa(params.itemId, params.varianteId, c.numeroCaja),
        });
      });
    }

    itemsOrdenSeleccionada.forEach((it) => {
      const variantesDelItem = variantesTodas.filter((v) => v.item_id === it.id);
      let cajasPropias = (it.cajas ?? "").trim();
      variantesDelItem.forEach((v) => {
        const cajaVariante = (v.cajas ?? "").trim();
        if (cajaVariante) {
          cajasPropias = cajasPropias.replace(cajaVariante, "").replace(/\s+/g, " ").trim();
        }
      });
      const alerta = it.cantidad_factura > 0 && Number(it.cantidad_contada) - Number(it.cantidad_factura) !== 0;

      procesarFila({
        itemId: it.id,
        varianteId: null,
        codigo: it.codigo,
        descripcion: it.descripcion,
        marca: it.marca,
        pais: it.pais,
        composicion: it.composicion,
        cajasTexto: cajasPropias,
        tallasTotal: it.tallas_detalle,
        palet: it.palet,
        alertaFactura: alerta,
      });

      variantesDelItem.forEach((v) => {
        procesarFila({
          itemId: it.id,
          varianteId: v.id,
          codigo: it.codigo,
          descripcion: it.descripcion,
          marca: it.marca,
          pais: v.pais ?? it.pais,
          composicion: v.composicion ?? it.composicion,
          cajasTexto: v.cajas,
          tallasTotal: v.tallas_detalle,
          palet: v.palet ?? it.palet,
          alertaFactura: alerta,
        });
      });
    });

    // Dos renglones del mismo código en la MISMA caja = variantes de color
    // que viajan juntas en esa caja — avisar para que carguen la otra.
    const conteoPorCajaCodigo = new Map<string, number>();
    filas.forEach((f) => {
      const k = `${f.numeroCaja}|${f.codigo}`;
      conteoPorCajaCodigo.set(k, (conteoPorCajaCodigo.get(k) ?? 0) + 1);
    });
    filas.forEach((f) => {
      const k = `${f.numeroCaja}|${f.codigo}`;
      if ((conteoPorCajaCodigo.get(k) ?? 0) > 1) f.notaVariante = true;
    });

    const grupos = new Map<string, FilaImpresionRapida[]>();
    filas.forEach((f) => {
      const arr = grupos.get(f.numeroCaja) ?? [];
      arr.push(f);
      grupos.set(f.numeroCaja, arr);
    });
    return Array.from(grupos.entries())
      .sort((a, b) => Number(a[0]) - Number(b[0]))
      .map(([numeroCaja, items]) => ({ numeroCaja, items }));
  }, [itemsOrdenSeleccionada, variantesTodas, tallasPorCajaTodas, cajasImpresasTodas, cajasPaletTodas, paletSeleccionado]);

  // Resumen de Impresión rápida: progreso, rango de cajas, marca/país más
  // comunes del palet (para el subtítulo del modal).
  const resumenImpresionRapida = useMemo(() => {
    const filas = gruposImpresionRapida.flatMap((g) => g.items);
    const totalFilas = filas.length;
    const hechos = filas.filter((f) => f.yaImpreso).length;
    const etiquetasHechas = filas.filter((f) => f.yaImpreso).reduce((a, f) => a + f.cantidad, 0);
    const totalEtiquetas = filas.reduce((a, f) => a + f.cantidad, 0);
    const numerosCaja = gruposImpresionRapida.map((g) => Number(g.numeroCaja)).filter((n) => !Number.isNaN(n));
    const rangoCajas =
      numerosCaja.length > 0
        ? numerosCaja.length === 1
          ? `Caja ${numerosCaja[0]}`
          : `Cajas ${Math.min(...numerosCaja)}–${Math.max(...numerosCaja)}`
        : "";
    const masComun = (valores: (string | null)[]) => {
      const conteo = new Map<string, number>();
      valores.forEach((v) => {
        if (v) conteo.set(v, (conteo.get(v) ?? 0) + 1);
      });
      return [...conteo.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    };
    return {
      totalFilas,
      hechos,
      etiquetasHechas,
      totalEtiquetas,
      rangoCajas,
      marca: masComun(filas.map((f) => f.marca)),
      pais: masComun(filas.map((f) => f.pais)),
      pct: totalFilas > 0 ? (hechos / totalFilas) * 100 : 0,
    };
  }, [gruposImpresionRapida]);

  // Marca/desmarca impreso una caja puntual dentro de Impresión rápida.
  async function toggleImpresoRapida(fila: FilaImpresionRapida) {
    const nuevoValor = !fila.yaImpreso;
    const existente = cajasImpresasTodas.find(
      (r) => r.item_id === fila.itemId && r.variante_id === fila.varianteId && r.numero_caja === fila.numeroCaja
    );
    if (existente) {
      const { error } = await supabase
        .from("etq_cajas_impresas")
        .update({ impreso: nuevoValor, caja: fila.caja, actualizado_en: new Date().toISOString() })
        .eq("id", existente.id);
      if (error) {
        setToast(`No se pudo actualizar: ${error.message}`);
        return;
      }
    } else {
      const { error } = await supabase.from("etq_cajas_impresas").insert({
        item_id: fila.itemId,
        variante_id: fila.varianteId,
        caja: fila.caja,
        numero_caja: fila.numeroCaja,
        impreso: nuevoValor,
      });
      if (error) {
        setToast(`No se pudo actualizar: ${error.message}`);
        return;
      }
    }
    const { data } = await traerTodo<CajaImpresa>((desde, hasta) =>
      supabase
        .from("etq_cajas_impresas")
        .select("id, item_id, variante_id, caja, numero_caja, impreso")
        .range(desde, hasta)
    );
    setCajasImpresasTodas(data ?? []);
  }

  // Desmarca todo lo que esté marcado como impreso dentro del palet actual
  // de Impresión rápida (botón "Reiniciar").
  async function reiniciarImpresionRapida() {
    const marcadas = gruposImpresionRapida.flatMap((g) => g.items).filter((f) => f.yaImpreso);
    if (marcadas.length === 0) return;
    for (const f of marcadas) {
      const existente = cajasImpresasTodas.find(
        (r) => r.item_id === f.itemId && r.variante_id === f.varianteId && r.numero_caja === f.numeroCaja
      );
      if (existente) {
        await supabase
          .from("etq_cajas_impresas")
          .update({ impreso: false, actualizado_en: new Date().toISOString() })
          .eq("id", existente.id);
      }
    }
    const { data } = await traerTodo<CajaImpresa>((desde, hasta) =>
      supabase
        .from("etq_cajas_impresas")
        .select("id, item_id, variante_id, caja, numero_caja, impreso")
        .range(desde, hasta)
    );
    setCajasImpresasTodas(data ?? []);
  }

  // Marca/desmarca "Ya impreso" en la fila, caja por caja. Con filtro de
  // caja activo, marca SOLO esa caja puntual. Sin filtro, marca/desmarca
  // TODAS las cajas que agrupa la fila a la vez (bloque completo). Si el
  // texto de cajas no tiene ningún número reconocible (dato viejo sin
  // desglose), cae al comportamiento anterior sobre etq_items/etq_variantes.
  async function toggleYaImpreso(fila: FilaInventario) {
    const nuevoValor = !fila.yaImpreso;
    const itemId = fila.esVarianteParaGuardar
      ? variantesTodas.find((v) => v.id === fila.idReal)?.item_id ?? null
      : fila.idReal;
    const varianteId = fila.esVarianteParaGuardar ? fila.idReal : null;
    const cajaActiva = cajaFiltro.trim();
    const cajasATocar = cajaActiva
      ? extraerCajasIndividuales(fila.cajas).filter((c) => c.numeroCaja === cajaActiva)
      : extraerCajasIndividuales(fila.cajas);

    if (!itemId || cajasATocar.length === 0) {
      // Sin caja reconocible: mantener el comportamiento anterior, marcando
      // el registro completo (etq_items/etq_variantes).
      const tabla = fila.esVarianteParaGuardar ? "etq_variantes" : "etq_items";
      const { error } = await supabase.from(tabla).update({ ya_impreso: nuevoValor }).eq("id", fila.idReal);
      if (error) {
        setToast(`No se pudo actualizar: ${error.message}`);
        return;
      }
      if (fila.esVarianteParaGuardar) {
        setVariantesTodas((prev) =>
          prev.map((v) => (v.id === fila.idReal ? { ...v, ya_impreso: nuevoValor } : v))
        );
      } else {
        setItems((prev) =>
          prev.map((it) => (it.id === fila.idReal ? { ...it, ya_impreso: nuevoValor } : it))
        );
      }
      return;
    }

    for (const c of cajasATocar) {
      const existente = cajasImpresasTodas.find(
        (r) => r.item_id === itemId && r.variante_id === varianteId && r.numero_caja === c.numeroCaja
      );
      if (existente) {
        const { error } = await supabase
          .from("etq_cajas_impresas")
          .update({ impreso: nuevoValor, caja: c.caja, actualizado_en: new Date().toISOString() })
          .eq("id", existente.id);
        if (error) {
          setToast(`No se pudo actualizar: ${error.message}`);
          return;
        }
      } else {
        const { error } = await supabase.from("etq_cajas_impresas").insert({
          item_id: itemId,
          variante_id: varianteId,
          caja: c.caja,
          numero_caja: c.numeroCaja,
          impreso: nuevoValor,
        });
        if (error) {
          setToast(`No se pudo actualizar: ${error.message}`);
          return;
        }
      }
    }
    // Se recarga solo la tabla de cajas impresas (liviana), no todo el
    // reporte — para que las inserciones nuevas queden con su id real sin
    // parpadeo en el resto de la pantalla.
    const { data } = await traerTodo<CajaImpresa>((desde, hasta) =>
      supabase
        .from("etq_cajas_impresas")
        .select("id, item_id, variante_id, caja, numero_caja, impreso")
        .range(desde, hasta)
    );
    setCajasImpresasTodas(data ?? []);
  }

  // Marca/desmarca "Revisado" en Inconsistencias, directamente sobre
  // etq_items (ahí las filas son códigos completos, no variantes
  // separadas). Actualiza el estado local sin recargar toda la tabla, para
  // evitar el mismo parpadeo que ya corregimos en "Ya impreso".
  async function toggleRevisado(itemId: string, valorActual: boolean | null) {
    const nuevoValor = !valorActual;
    const { error } = await supabase.from("etq_items").update({ revisado: nuevoValor }).eq("id", itemId);
    if (error) {
      setToast(`No se pudo actualizar: ${error.message}`);
      return;
    }
    setItems((prev) => prev.map((it) => (it.id === itemId ? { ...it, revisado: nuevoValor } : it)));
  }

  // Descarga el inventario UNIFICADO por código (respetando los filtros de
  // palet/caja/búsqueda que estén activos en pantalla) — este Excel es para
  // que el cliente lo cruce contra el Informe Final en PDF, que factura por
  // código unificado, no por cada variante de color/composición ni por cada
  // caja ingresada por separado. Antes salía una fila por variante/ingreso
  // y el mismo código aparecía repetido, lo que confundía al cliente al
  // compararlo contra el PDF (caso reportado: STONE-04BS-UR-10-26, con una
  // variante de composición, salía en dos filas en vez de una).
  async function descargarInventarioExcel() {
    const ordenActual = ordenes.find((o) => o.id === ordenSeleccionadaId);

    type GrupoExcel = {
      palet: string;
      cajas: string[];
      codigo: string;
      marca: string;
      descripcion: string;
      colores: Set<string>;
      composiciones: Set<string>;
      tallas: Record<string, number>;
      tipoEtiqueta: string;
      tienda: string;
      paises: Set<string>;
      factura: number | "";
      contado: number;
      inen: boolean;
      marquilla: boolean;
      novedad: string;
      codigoNuevo: boolean;
    };

    const grupos = new Map<string, GrupoExcel>();

    filasInventario.forEach((f) => {
      const itemId = f.esVarianteParaGuardar
        ? variantesTodas.find((v) => v.id === f.idReal)?.item_id ?? f.idReal
        : f.idReal;
      const itemOriginal = itemsInventarioFiltrados.find((it) => it.id === itemId);
      const varianteOriginal = f.esVariante
        ? variantesTodas.find((v) => v.id === f.idReal)
        : null;

      if (!grupos.has(itemId)) {
        grupos.set(itemId, {
          palet: itemOriginal?.palet ?? f.palet ?? "",
          cajas: [],
          codigo: f.codigo ?? "",
          marca: itemOriginal?.marca ?? f.marca ?? "",
          descripcion: itemOriginal?.descripcion ?? f.descripcion ?? "",
          colores: new Set(),
          composiciones: new Set(),
          tallas: {},
          tipoEtiqueta: itemOriginal?.tipo_etiqueta ?? f.tipoEtiqueta ?? "",
          tienda: itemOriginal?.tienda ?? "",
          paises: new Set<string>(),
          factura: itemOriginal?.cantidad_factura ?? "",
          contado: itemOriginal?.cantidad_contada ?? 0,
          inen: itemOriginal?.inen_marquilla === "inen",
          marquilla: itemOriginal?.inen_marquilla === "marquilla",
          novedad: itemOriginal?.novedad ?? "",
          codigoNuevo: !!itemOriginal?.codigo_nuevo,
        });
      }
      const grupo = grupos.get(itemId)!;
      if (f.cajas) grupo.cajas.push(f.cajas);
      if (f.color) grupo.colores.add(f.color);
      if (f.composicion) grupo.composiciones.add(f.composicion);
      if (f.pais) grupo.paises.add(f.pais);
      const tallasDeLaFila = f.esVariante ? varianteOriginal?.tallas_detalle : itemOriginal?.tallas_detalle;
      Object.entries(tallasDeLaFila ?? {}).forEach(([talla, cant]) => {
        grupo.tallas[talla] = (grupo.tallas[talla] ?? 0) + Number(cant || 0);
      });
      if (varianteOriginal?.inen_marquilla === "inen") grupo.inen = true;
      if (varianteOriginal?.inen_marquilla === "marquilla") grupo.marquilla = true;
    });

    // Los códigos nuevos van al final del Excel (pedido de Isabel), el
    // resto ordenado por su número de caja más bajo, igual que en pantalla.
    const gruposOrdenados = Array.from(grupos.values()).sort((a, b) => {
      if (a.codigoNuevo !== b.codigoNuevo) return a.codigoNuevo ? 1 : -1;
      return menorNumeroCaja(a.cajas.join(" ")) - menorNumeroCaja(b.cajas.join(" "));
    });

    // Formato pedido por la compañera de Isabel: mismo orden de columnas que
    // su plantilla (Palet, Caja, Código, Tienda, Marca, Descripción, País,
    // Tallas, Factura, Contado, Diferencia, Total etiquetas, Inconsistencia,
    // Novedad, Tipo de etiqueta), con encabezado en color, bordes y filtro
    // — que se vea "formal y moderno" al pasárselo al cliente. Las columnas
    // que no estaban en esa plantilla (Composición, Color, Inen, Marquilla)
    // se agregan al final, sin quitar información que ya se venía dando.
    const workbook = new ExcelJS.Workbook();
    const ws = workbook.addWorksheet("Inventario");
    ws.columns = [
      { header: "Palet", key: "palet", width: 8 },
      { header: "Caja", key: "caja", width: 24 },
      { header: "Código", key: "codigo", width: 20 },
      { header: "Tienda", key: "tienda", width: 18 },
      { header: "Marca", key: "marca", width: 16 },
      { header: "Descripción", key: "descripcion", width: 26 },
      { header: "Composición", key: "composicion", width: 28 },
      { header: "País", key: "pais", width: 12 },
      { header: "Tallas", key: "tallas", width: 26 },
      { header: "Factura", key: "factura", width: 10 },
      { header: "Contado", key: "contado", width: 10 },
      { header: "Diferencia", key: "diferencia", width: 11 },
      { header: "Total etiquetas", key: "totalEtiquetas", width: 14 },
      { header: "Inconsistencia", key: "inconsistencia", width: 14 },
      { header: "Novedad", key: "novedad", width: 22 },
      { header: "Tipo de etiqueta", key: "tipoEtiqueta", width: 14 },
      { header: "Color", key: "color", width: 12 },
      { header: "Inen", key: "inen", width: 7 },
      { header: "Marquilla", key: "marquilla", width: 10 },
    ];

    gruposOrdenados.forEach((g) => {
      // Inconsistencia contra factura (Completo/Faltante/Sobrante/Nuevo) —
      // los códigos nuevos no tienen factura de referencia, así que se
      // marcan aparte en vez de calcular una diferencia contra 0.
      let inconsistencia = "";
      let diferencia: number | "" = "";
      if (g.codigoNuevo) {
        inconsistencia = "Nuevo";
      } else if (typeof g.factura === "number" && g.factura > 0) {
        diferencia = g.contado - g.factura;
        inconsistencia = diferencia === 0 ? "Completo" : diferencia > 0 ? "Sobrante" : "Faltante";
      }
      const fila = ws.addRow({
        palet: g.palet,
        caja: ordenarCajasTexto(g.cajas.join(" ")),
        codigo: g.codigo,
        tienda: g.tienda,
        marca: g.marca,
        descripcion: g.descripcion,
        pais: Array.from(g.paises).join(" / "),
        tallas: formatoTallas(g.tallas),
        factura: g.factura,
        contado: g.contado,
        diferencia,
        totalEtiquetas: sumarTallasDetalle(g.tallas),
        inconsistencia,
        novedad: g.novedad,
        tipoEtiqueta: g.tipoEtiqueta,
        composicion: Array.from(g.composiciones).join(" / "),
        color: Array.from(g.colores).join(" / "),
        inen: g.inen ? "Sí" : "",
        marquilla: g.marquilla ? "Sí" : "",
      });

      // Alerta roja: la cantidad contada no cuadra con la factura (pedido
      // de Isabel, misma alerta que ya se ve en pantalla en Reportes >
      // Inventario). "Nuevo" y "Completo" no se resaltan, solo Faltante
      // y Sobrante.
      if (inconsistencia === "Faltante" || inconsistencia === "Sobrante") {
        fila.eachCell((celda) => {
          celda.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFCA5A5" } };
        });
      }
    });

    const BORDE_GRIS = { style: "thin" as const, color: { argb: "FFD1D5DB" } };
    const encabezado = ws.getRow(1);
    encabezado.height = 22;
    encabezado.eachCell((celda) => {
      celda.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFD966" } };
      celda.font = { bold: true, color: { argb: "FF1F2937" } };
      celda.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
      celda.border = { top: BORDE_GRIS, left: BORDE_GRIS, bottom: BORDE_GRIS, right: BORDE_GRIS };
    });
    ws.eachRow((fila, numeroFila) => {
      if (numeroFila === 1) return;
      fila.eachCell((celda) => {
        celda.border = { top: BORDE_GRIS, left: BORDE_GRIS, bottom: BORDE_GRIS, right: BORDE_GRIS };
        celda.alignment = { vertical: "middle" };
      });
    });
    ws.views = [{ state: "frozen", ySplit: 1 }];
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: ws.columns.length } };

    const buffer = await workbook.xlsx.writeBuffer();
    const blob = new Blob([buffer], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    const url = URL.createObjectURL(blob);
    const enlace = document.createElement("a");
    enlace.href = url;
    enlace.download = `Inventario_${ordenActual?.numero_etq ?? "orden"}.xlsx`;
    enlace.click();
    URL.revokeObjectURL(url);
  }

  const totalesOrdenSeleccionada = itemsOrdenSeleccionada.reduce(
    (acc, it) => ({
      factura: acc.factura + Number(it.cantidad_factura || 0),
      contado: acc.contado + Number(it.cantidad_contada || 0),
    }),
    { factura: 0, contado: 0 }
  );

  // ---- Módulo de Inconsistencias ----

  // Todos los códigos capturados de la orden seleccionada, con su
  // diferencia contra factura. Un código se considera "nuevo" si alguien lo
  // marcó a mano con el toggle "Código nuevo" O si su cantidad_factura es 0
  // — esto último por sí solo YA significa que no venía en la factura
  // original, así que no debe depender de que el operador se acuerde de
  // tildar el toggle aparte (si no lo tildaba, el código con factura 0
  // desaparecía por completo de esta lista, ni siquiera salía como "Nuevo").
  const inconsistencias = useMemo(() => {
    return itemsOrdenSeleccionada.map((it) => ({
      ...it,
      diferencia: it.cantidad_contada - it.cantidad_factura,
      esNuevo: !!it.codigo_nuevo || it.cantidad_factura <= 0,
    }));
  }, [itemsOrdenSeleccionada]);

  const inconsistenciasFiltradas = useMemo(() => {
    const q = busquedaInconsistencias.trim().toLowerCase();
    return inconsistencias.filter((it) => {
      if (tipoInconsistencia === "completo" && it.diferencia !== 0) return false;
      if (tipoInconsistencia === "faltante" && it.diferencia >= 0) return false;
      if (tipoInconsistencia === "sobrante" && it.diferencia <= 0) return false;
      if (tipoInconsistencia === "nuevo" && !it.esNuevo) return false;
      if (filtroRevisado === "revisado" && !it.revisado) return false;
      if (filtroRevisado === "sin_revisar" && it.revisado) return false;
      if (paletInconsistencia !== "todos" && (it.palet ?? "").trim() !== paletInconsistencia) return false;
      if (cajaFiltroInconsistencia.trim() && !textoContieneCaja(it.cajas, cajaFiltroInconsistencia.trim()))
        return false;
      const marcadoComoImpreso = itemMarcadoComoImpreso(it.id, it.ya_impreso ?? false);
      if (filtroImpreso === "impreso" && !marcadoComoImpreso) return false;
      if (filtroImpreso === "sin_imprimir" && marcadoComoImpreso) return false;
      if (!q) return true;
      const codigo = (it.codigo ?? "").toLowerCase();
      const descripcion = (it.descripcion ?? "").toLowerCase();
      const marca = (it.marca ?? "").toLowerCase();
      return codigo.includes(q) || descripcion.includes(q) || marca.includes(q);
    });
  }, [
    inconsistencias,
    tipoInconsistencia,
    filtroRevisado,
    filtroImpreso,
    paletInconsistencia,
    cajaFiltroInconsistencia,
    busquedaInconsistencias,
    cajasImpresasTodas,
  ]);

  const itemEnRevision = items.find((it) => it.id === itemRevisarId) ?? null;
  const tallasOrdenDeLaOrdenSeleccionada =
    ordenes.find((o) => o.id === ordenSeleccionadaId)?.tallas ?? [];

  // Todas las cajas registradas de ese código (del código simple Y de sus variantes)
  const cajasDelItemEnRevision: TallasPorCaja[] = useMemo(() => {
    if (!itemRevisarId) return [];
    return tallasPorCajaTodas.filter((t) => t.item_id === itemRevisarId);
  }, [itemRevisarId, tallasPorCajaTodas]);

  async function abrirRevisarCajas(itemId: string) {
    setItemRevisarId(itemId);
    setCajaEditId(null);
    setEditandoDatosGenerales(false);
    const item = items.find((it) => it.id === itemId);
    if (item) {
      setEgPalet(item.palet ?? "");
      setEgCajas(item.cajas ?? "");
      setEgMarca(item.marca ?? "");
      setEgComposicion(item.composicion ?? "");
      setEgPais(item.pais ?? "");
      setEgTienda(item.tienda ?? "");
      setEgTipoEtiqueta(item.tipo_etiqueta ?? "COSIDO");
      setEgNovedad(item.novedad ?? "");
    }
  }

  function abrirEditarCaja(reg: TallasPorCaja) {
    setCajaEditId(reg.id);
    setCajaEditTexto(reg.caja);
    setCajaEditTallas(reg.tallas_detalle ?? {});
  }

  // Recalcula y guarda el total del código (o variante) a partir de TODAS
  // sus cajas registradas, después de editar o eliminar una de ellas.
  async function recalcularTotalDesdeRegistros(itemId: string, varianteId: string | null) {
    const query = supabase
      .from("etq_tallas_por_caja")
      .select("caja, tallas_detalle")
      .eq("item_id", itemId);
    const { data: registros } = varianteId
      ? await query.eq("variante_id", varianteId)
      : await query.is("variante_id", null);

    const regs = (registros as { caja: string; tallas_detalle: Record<string, number> }[]) ?? [];
    const cajasTexto = regs.map((r) => r.caja).join(" ").trim();
    const tallasCombinadas: Record<string, number> = {};
    regs.forEach((r) => {
      Object.entries(r.tallas_detalle ?? {}).forEach(([talla, cant]) => {
        tallasCombinadas[talla] = (tallasCombinadas[talla] ?? 0) + Number(cant || 0);
      });
    });
    const nuevaCantidad = sumarCajasTexto(cajasTexto);

    if (varianteId) {
      await supabase
        .from("etq_variantes")
        .update({ cajas: cajasTexto || null, cantidad: nuevaCantidad, tallas_detalle: tallasCombinadas })
        .eq("id", varianteId);
    } else {
      await supabase
        .from("etq_items")
        .update({
          cajas: cajasTexto || null,
          cantidad_contada: nuevaCantidad,
          tallas_detalle: tallasCombinadas,
        })
        .eq("id", itemId);
    }
  }

  function sumarCajasTexto(texto: string): number {
    if (!texto) return 0;
    const nums = texto.match(/\((\d+)\)/g);
    if (!nums) return 0;
    return nums.reduce((a, n) => a + Number(n.replace(/[()]/g, "")), 0);
  }

  async function guardarDatosGeneralesCodigo() {
    if (!itemRevisarId) return;
    setGuardandoDatosGenerales(true);
    setErrorMsg(null);
    try {
      const { error } = await supabase
        .from("etq_items")
        .update({
          palet: egPalet.trim() || null,
          cajas: egCajas.trim() || null,
          marca: egMarca.trim() || null,
          composicion: egComposicion.trim() || null,
          pais: egPais.trim() || null,
          tienda: egTienda.trim() || null,
          tipo_etiqueta: egTipoEtiqueta.trim() || null,
          novedad: egNovedad.trim() || null,
          actualizado_en: new Date().toISOString(),
        })
        .eq("id", itemRevisarId);
      if (error) {
        setErrorMsg(error.message);
        return;
      }
      setEditandoDatosGenerales(false);
      setToast("Datos del código actualizados.");
      cargar();
    } finally {
      setGuardandoDatosGenerales(false);
    }
  }

  // Búsqueda de códigos candidatos a unificar, dentro de la MISMA orden que
  // el código en revisión (nunca cruza órdenes distintas, evita mezclar
  // inventarios de cargas diferentes por error).
  const candidatosUnificar = useMemo(() => {
    if (!itemRevisarId || !itemEnRevision) return [];
    const q = busquedaUnificar.trim().toLowerCase();
    return items.filter((it) => {
      if (it.id === itemRevisarId) return false; // no puede unificarse consigo mismo
      if (it.orden_id !== itemEnRevision.orden_id) return false; // misma orden siempre
      if (!q) return false; // solo muestra sugerencias si ya escribió algo
      const codigo = (it.codigo ?? "").toLowerCase();
      const descripcion = (it.descripcion ?? "").toLowerCase();
      return codigo.includes(q) || descripcion.includes(q);
    });
  }, [items, itemRevisarId, itemEnRevision, busquedaUnificar]);

  const codigoSecundario = items.find((it) => it.id === codigoSecundarioId) ?? null;

  function abrirUnificar() {
    setShowUnificar(true);
    setBusquedaUnificar("");
    setCodigoSecundarioId(null);
    setPrincipalElegido("actual");
    setErrorMsg(null);
  }

  // Fusiona codigoSecundario DENTRO del código elegido como principal:
  // suma cantidades, combina cajas y tallas, y reasigna todo el historial
  // (registros de tallas por caja, variantes, movimientos de mesa) al
  // principal — así no se pierde nada de lo que Isabel ya capturó. Al
  // final, borra el código secundario, que ya quedó vacío.
  async function confirmarUnificar() {
    if (!itemRevisarId || !codigoSecundarioId || !itemEnRevision || !codigoSecundario) return;
    setUnificando(true);
    setErrorMsg(null);
    try {
      const principalId = principalElegido === "actual" ? itemRevisarId : codigoSecundarioId;
      const secundarioId = principalElegido === "actual" ? codigoSecundarioId : itemRevisarId;
      const principal = principalElegido === "actual" ? itemEnRevision : codigoSecundario;
      const secundario = principalElegido === "actual" ? codigoSecundario : itemEnRevision;

      // 1. Combinar cajas (texto) y calcular el nuevo total combinado
      const cajasCombinadas = [principal.cajas, secundario.cajas]
        .filter(Boolean)
        .join(" ")
        .trim();

      // 2. Combinar tallas_detalle sumando talla por talla
      const tallasCombinadas: Record<string, number> = { ...(principal.tallas_detalle ?? {}) };
      Object.entries(secundario.tallas_detalle ?? {}).forEach(([talla, cant]) => {
        tallasCombinadas[talla] = (tallasCombinadas[talla] ?? 0) + Number(cant || 0);
      });

      // 3. Antes de fusionar, registrar en etq_cajas_palet el palet REAL de
      // cada caja de ambos códigos (si todavía no estaba registrado) — así,
      // si alguno venía de un palet distinto, ese dato no se pierde al
      // quedar todo en una sola fila (caso detectado en FD10589: caja 19
      // era del palet 2, el código principal era del palet 4 y esa caja
      // terminó mostrando el palet equivocado).
      const cajasPrincipal = extraerCajasIndividuales(principal.cajas);
      const cajasSecundario = extraerCajasIndividuales(secundario.cajas);
      const { data: paletExistente } = await supabase
        .from("etq_cajas_palet")
        .select("item_id, numero_caja")
        .in("item_id", [principalId, secundarioId]);
      const trackeadoPrincipal = new Set(
        (paletExistente ?? []).filter((r) => r.item_id === principalId).map((r) => r.numero_caja)
      );
      const trackeadoSecundario = new Set(
        (paletExistente ?? []).filter((r) => r.item_id === secundarioId).map((r) => r.numero_caja)
      );
      const nuevosRegistrosPalet = [
        ...cajasPrincipal
          .filter((c) => !trackeadoPrincipal.has(c.numeroCaja))
          .map((c) => ({
            item_id: principalId,
            variante_id: null,
            caja: c.caja,
            numero_caja: c.numeroCaja,
            palet: principal.palet,
          })),
        ...cajasSecundario
          .filter((c) => !trackeadoSecundario.has(c.numeroCaja))
          .map((c) => ({
            item_id: secundarioId,
            variante_id: null,
            caja: c.caja,
            numero_caja: c.numeroCaja,
            palet: secundario.palet,
          })),
      ];
      if (nuevosRegistrosPalet.length > 0) {
        const { error: errPaletSeed } = await supabase.from("etq_cajas_palet").insert(nuevosRegistrosPalet);
        if (errPaletSeed) {
          setErrorMsg(`No se pudo guardar el palet por caja: ${errPaletSeed.message}`);
          return;
        }
      }

      // 3b. Reasignar el historial de palet por caja del secundario al principal
      const { error: errCajasPaletReasignar } = await supabase
        .from("etq_cajas_palet")
        .update({ item_id: principalId })
        .eq("item_id", secundarioId);
      if (errCajasPaletReasignar) {
        setErrorMsg(`No se pudo reasignar el palet por caja: ${errCajasPaletReasignar.message}`);
        return;
      }

      // 4. Reasignar el historial de tallas por caja del secundario al principal
      const { error: errCajas } = await supabase
        .from("etq_tallas_por_caja")
        .update({ item_id: principalId })
        .eq("item_id", secundarioId);
      if (errCajas) {
        setErrorMsg(`No se pudo reasignar el historial de cajas: ${errCajas.message}`);
        return;
      }

      // 5. Reasignar las variantes de color del secundario al principal
      const { error: errVariantes } = await supabase
        .from("etq_variantes")
        .update({ item_id: principalId })
        .eq("item_id", secundarioId);
      if (errVariantes) {
        setErrorMsg(`No se pudo reasignar las variantes: ${errVariantes.message}`);
        return;
      }

      // 6. Reasignar los movimientos (historial de producción por mesa)
      const { error: errMovs } = await supabase
        .from("etq_movimientos")
        .update({ item_id: principalId })
        .eq("item_id", secundarioId);
      if (errMovs) {
        setErrorMsg(`No se pudo reasignar el historial de producción: ${errMovs.message}`);
        return;
      }

      // 7. Actualizar el código principal con los totales combinados. La
      // factura también se suma: confirmado por Isabel — cuando dos
      // códigos se unifican es porque en realidad son el mismo producto
      // capturado por separado, así que cada uno traía solo una parte de
      // la factura total (antes se dejaba solo la del principal y el
      // resto quedaba "de más", marcando el código como falso sobrante).
      const { error: errUpdate } = await supabase
        .from("etq_items")
        .update({
          cajas: cajasCombinadas || null,
          cantidad_contada: (principal.cantidad_contada || 0) + (secundario.cantidad_contada || 0),
          cantidad_factura: (principal.cantidad_factura || 0) + (secundario.cantidad_factura || 0),
          tallas_detalle: tallasCombinadas,
          actualizado_en: new Date().toISOString(),
        })
        .eq("id", principalId);
      if (errUpdate) {
        setErrorMsg(`No se pudo actualizar el código principal: ${errUpdate.message}`);
        return;
      }

      // 8. Borrar el código secundario, que ya quedó vacío (todo se movió)
      const { error: errDelete } = await supabase.from("etq_items").delete().eq("id", secundarioId);
      if (errDelete) {
        setErrorMsg(`Se combinaron los datos pero no se pudo borrar el código sobrante: ${errDelete.message}`);
        return;
      }

      const facturaTotal = (principal.cantidad_factura || 0) + (secundario.cantidad_factura || 0);
      setShowUnificar(false);
      setItemRevisarId(null);
      setToast(`Códigos unificados en ${principal.codigo} (factura total: ${facturaTotal}).`);
      cargar();
    } finally {
      setUnificando(false);
    }
  }

  async function guardarEdicionCaja() {
    if (!cajaEditId || !itemRevisarId) return;
    const reg = cajasDelItemEnRevision.find((r) => r.id === cajaEditId);

    const { error } = await supabase
      .from("etq_tallas_por_caja")
      .update({ caja: cajaEditTexto.trim(), tallas_detalle: cajaEditTallas })
      .eq("id", cajaEditId);
    if (error) {
      setErrorMsg(error.message);
      return;
    }

    await recalcularTotalDesdeRegistros(itemRevisarId, reg?.variante_id ?? null);
    setCajaEditId(null);
    setToast("Caja actualizada.");
    cargar();
  }

  async function confirmarEliminarCaja() {
    if (!cajaAEliminarId || !itemRevisarId) return;
    const reg = cajasDelItemEnRevision.find(
      (r) => r.id === cajaAEliminarId
    );

    await supabase.from("etq_tallas_por_caja").delete().eq("id", cajaAEliminarId);
    await recalcularTotalDesdeRegistros(itemRevisarId, reg?.variante_id ?? null);
    setCajaAEliminarId(null);
    setToast("Caja eliminada y total recalculado.");
    cargar();
  }

  function exportarCSV() {
    const filas = [
      [
        "N° Etiquetado",
        "Origen",
        "Cliente",
        "Producto",
        "Estado",
        "Fecha",
        "Tiempo inventario",
        "Tiempo etiquetado",
        "Tiempo total proceso",
        "Concluida el",
      ],
      ...ordenesFiltradas.map((o) => {
        const t = tiemposPorOrden.get(o.id);
        return [
          o.numero_etq,
          o.origen === "etyecu" ? "ETYECU" : "Cliente externo",
          o.cliente_nombre ?? "",
          o.tipo_producto ?? "",
          t?.concluida ? "Concluida" : o.estado,
          new Date(o.fecha).toLocaleDateString("es-EC"),
          t ? formatoDH(t.inventario.dias, t.inventario.horas) : "",
          t ? formatoDH(t.etiquetado.dias, t.etiquetado.horas) : "",
          t ? formatoDH(t.total.dias, t.total.horas) + (t.total.enCurso ? " (en curso)" : "") : "",
          o.concluida_en ? new Date(o.concluida_en).toLocaleString("es-EC") : "",
        ];
      }),
    ];
    const csv = filas.map((f) => f.map((c) => `"${c}"`).join(",")).join("\n");
    const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `reportes_etiquetado_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="flex min-h-screen">
      <Sidebar activePath="/etiquetado/reportes" />

      <main className="flex-1 min-w-0">
        <Topbar />

        <div className="px-6.5 pt-5.5 pb-10">
          <div className="flex items-center justify-between mb-4.5 print:hidden">
            <div>
              <h1 className="text-[21px] font-semibold mb-0.5">Reportes de etiquetado</h1>
              <p className="text-[12.5px] text-text-faint">
                Indicadores y métricas del módulo de etiquetado
              </p>
            </div>
            <div className="flex gap-2">
              <button
                onClick={exportarCSV}
                className="btn-secondary flex items-center gap-1.5 text-[12.5px] font-semibold px-3.5 py-2 rounded-lg"
              >
                Exportar CSV
              </button>
              <button
                onClick={() => window.print()}
                className="btn-secondary flex items-center gap-1.5 text-[12.5px] font-semibold px-3.5 py-2 rounded-lg"
              >
                <Printer size={14} /> Imprimir
              </button>
            </div>
          </div>

          {errorMsg && (
            <div className="mb-4 px-4 py-3 rounded-lg bg-red/10 border border-red/20 text-[12.5px] text-[#fca5a5]">
              {errorMsg}
            </div>
          )}

          {/* Tabs */}
          <div className="flex gap-2 mb-4 print:hidden">
            {tabs.map((t) => (
              <button
                key={t.id}
                onClick={() => setTab(t.id)}
                className={`text-[12px] font-medium px-3 py-1.5 rounded-lg ${
                  tab === t.id ? "bg-accent/[0.18] text-[#c4b8ff]" : "card text-text-dim"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {/* Filtros */}
          <div className="flex gap-3 mb-4.5 print:hidden flex-wrap items-end card p-3">
            <div>
              <label className="text-[10.5px] text-text-faint block mb-1">Desde</label>
              <input
                type="date"
                value={fechaDesde}
                onChange={(e) => setFechaDesde(e.target.value)}
                className="card px-3 py-1.5 text-[12px] outline-none"
              />
            </div>
            <div>
              <label className="text-[10.5px] text-text-faint block mb-1">Hasta</label>
              <input
                type="date"
                value={fechaHasta}
                onChange={(e) => setFechaHasta(e.target.value)}
                className="card px-3 py-1.5 text-[12px] outline-none"
              />
            </div>
            <div>
              <label className="text-[10.5px] text-text-faint block mb-1">Origen</label>
              <select
                value={filtroOrigen}
                onChange={(e) => setFiltroOrigen(e.target.value as typeof filtroOrigen)}
                className="card px-3 py-1.5 text-[12px] outline-none"
              >
                <option value="todos">Todos</option>
                <option value="etyecu">ETYECU</option>
                <option value="externo">Cliente externo</option>
              </select>
            </div>
            <div>
              <label className="text-[10.5px] text-text-faint block mb-1">Cliente</label>
              <select
                value={filtroCliente}
                onChange={(e) => setFiltroCliente(e.target.value)}
                className="card px-3 py-1.5 text-[12px] outline-none max-w-[240px]"
              >
                <option value="todos">Todos los clientes</option>
                {clientesDisponibles.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            {(fechaDesde || fechaHasta || filtroCliente !== "todos" || filtroOrigen !== "todos") && (
              <button
                onClick={() => {
                  setFechaDesde("");
                  setFechaHasta("");
                  setFiltroCliente("todos");
                  setFiltroOrigen("todos");
                }}
                className="text-[11.5px] text-text-faint hover:text-text underline py-1.5"
              >
                Limpiar filtros
              </button>
            )}
          </div>

          {loading ? (
            <p className="text-[13px] text-text-faint">Cargando…</p>
          ) : (
            <>
              {tab === "resumen" && (
                <>
                  {/* KPIs principales del período */}
                  <div className="grid grid-cols-4 gap-3 mb-3">
                    <div className="card p-3.5">
                      <p className="text-[11px] text-text-faint">Órdenes en el período</p>
                      <p className="text-[22px] font-semibold mt-1">{resumen.totalOrdenes}</p>
                    </div>
                    <div className="card p-3.5">
                      <p className="text-[11px] text-text-faint">Concluidas / En curso</p>
                      <p className="text-[22px] font-semibold mt-1">
                        <span className="text-[#6ee7b7]">{resumenTiempos.concluidas}</span>
                        <span className="text-text-faint"> / </span>
                        <span className="text-[#fbbf24]">{resumenTiempos.enCurso}</span>
                      </p>
                    </div>
                    <div className="card p-3.5">
                      <p className="text-[11px] text-text-faint">Unidades etiquetadas</p>
                      <p className="text-[22px] font-semibold mt-1">
                        {resumen.totalContado.toLocaleString("es-EC")}
                      </p>
                    </div>
                    <div className="card p-3.5">
                      <p className="text-[11px] text-text-faint">% Completos vs factura</p>
                      <p className="text-[22px] font-semibold mt-1">{resumen.pctCompletos}%</p>
                    </div>
                  </div>

                  {/* KPIs de tiempos del proceso */}
                  <div className="grid grid-cols-4 gap-3 mb-4">
                    <div className="card p-3.5 bg-amber/[0.04]">
                      <p className="text-[11px] text-text-faint">Tiempo prom. inventario</p>
                      <p className="text-[22px] font-semibold mt-1 text-[#fbbf24]">
                        {formatoHorasTotales(resumenTiempos.promInventario)}
                      </p>
                    </div>
                    <div className="card p-3.5 bg-accent/[0.04]">
                      <p className="text-[11px] text-text-faint">Tiempo prom. etiquetado</p>
                      <p className="text-[22px] font-semibold mt-1 text-[#c4b8ff]">
                        {formatoHorasTotales(resumenTiempos.promEtiquetado)}
                      </p>
                    </div>
                    <div className="card p-3.5 bg-green/[0.04]">
                      <p className="text-[11px] text-text-faint">Tiempo prom. total proceso</p>
                      <p className="text-[22px] font-semibold mt-1 text-[#6ee7b7]">
                        {formatoHorasTotales(resumenTiempos.promTotal)}
                      </p>
                      <p className="text-[10px] text-text-faint mt-0.5">
                        promedio de {resumenTiempos.concluidas} concluida
                        {resumenTiempos.concluidas !== 1 ? "s" : ""}
                      </p>
                    </div>
                    <div className="card p-3.5">
                      <p className="text-[11px] text-text-faint">Códigos con inconsistencia</p>
                      <p className="text-[22px] font-semibold mt-1">{resumen.conProblema}</p>
                    </div>
                  </div>

                  {/* Gráficas útiles */}
                  <div className="grid grid-cols-2 gap-4 mb-4">
                    <div className="card p-4">
                      <p className="text-[12.5px] font-semibold mb-3">
                        Evolución diaria de unidades etiquetadas
                      </p>
                      {evolucionResumen.length <= 1 ? (
                        <p className="text-[12px] text-text-faint">
                          Se necesita más de un día con datos para ver la evolución.
                        </p>
                      ) : (
                        <ResponsiveContainer width="100%" height={220}>
                          <LineChart data={evolucionResumen}>
                            <CartesianGrid strokeDasharray="3 3" />
                            <XAxis dataKey="fecha" tick={{ fontSize: 10.5 }} />
                            <YAxis />
                            <Tooltip />
                            <Line
                              type="monotone"
                              dataKey="unidades"
                              stroke="#7c6cf0"
                              strokeWidth={2}
                              dot={{ r: 3 }}
                            />
                          </LineChart>
                        </ResponsiveContainer>
                      )}
                    </div>
                    <div className="card p-4">
                      <p className="text-[12.5px] font-semibold mb-3">Órdenes por cliente (top 8)</p>
                      {porCliente.length === 0 ? (
                        <p className="text-[12px] text-text-faint">Sin datos en el período.</p>
                      ) : (
                        <ResponsiveContainer width="100%" height={220}>
                          <BarChart data={porCliente} layout="vertical" margin={{ left: 10 }}>
                            <CartesianGrid strokeDasharray="3 3" horizontal={false} />
                            <XAxis type="number" allowDecimals={false} />
                            <YAxis type="category" dataKey="nombre" width={110} tick={{ fontSize: 10.5 }} />
                            <Tooltip />
                            <Bar dataKey="ordenes" fill="#6ee7b7" radius={[0, 4, 4, 0]} />
                          </BarChart>
                        </ResponsiveContainer>
                      )}
                    </div>
                  </div>
                </>
              )}

              {tab === "ordenes" && (
                <>
                  <div className="card overflow-x-auto">
                    <div className="min-w-[1180px]">
                      <div className="grid grid-cols-[110px_200px_80px_100px_110px_95px_105px_105px_130px] gap-3 px-5 py-3 text-[11px] uppercase tracking-wide text-text-faint border-b border-border">
                        <span>N° Etiquetado</span>
                        <span>Cliente</span>
                        <span>Origen</span>
                        <span>Producto</span>
                        <span>Estado</span>
                        <span className="text-right">Fecha</span>
                        <span className="text-right">Inventario</span>
                        <span className="text-right">Etiquetado</span>
                        <span className="text-right">Total proceso</span>
                      </div>
                      {ordenesFiltradas.length === 0 ? (
                        <p className="text-[12.5px] text-text-faint p-5">No hay órdenes en el período.</p>
                      ) : (
                        ordenesFiltradas
                          .slice((paginaOrdenes - 1) * PAGINA, paginaOrdenes * PAGINA)
                          .map((o) => {
                            const t = tiemposPorOrden.get(o.id);
                            return (
                              <div
                                key={o.id}
                                className="grid grid-cols-[110px_200px_80px_100px_110px_95px_105px_105px_130px] gap-3 px-5 py-3 items-center border-b border-border last:border-b-0 text-[12.5px]"
                              >
                                <span className="font-medium">{o.numero_etq}</span>
                                <span className="truncate">{o.cliente_nombre ?? "—"}</span>
                                <span className="text-text-dim">
                                  {o.origen === "etyecu" ? "ETYECU" : "Externo"}
                                </span>
                                <span className="text-text-dim capitalize">{o.tipo_producto ?? "—"}</span>
                                <span>
                                  <span
                                    className={`text-[10.5px] px-2 py-0.5 rounded-full capitalize ${
                                      t?.concluida
                                        ? "bg-green/15 text-[#6ee7b7]"
                                        : "bg-accent/[0.18] text-[#c4b8ff]"
                                    }`}
                                  >
                                    {t?.concluida ? "Concluida" : o.estado}
                                  </span>
                                </span>
                                <span className="text-right text-text-dim">
                                  {new Date(o.fecha).toLocaleDateString("es-EC")}
                                </span>
                                <span className="text-right text-[#fbbf24]">
                                  {t ? formatoDH(t.inventario.dias, t.inventario.horas) : "—"}
                                </span>
                                <span className="text-right text-[#c4b8ff]">
                                  {t ? formatoDH(t.etiquetado.dias, t.etiquetado.horas) : "—"}
                                </span>
                                <span className="text-right font-medium">
                                  {t ? formatoDH(t.total.dias, t.total.horas) : "—"}
                                  {t?.total.enCurso && (
                                    <span className="text-[9px] text-text-faint ml-1">en curso</span>
                                  )}
                                </span>
                              </div>
                            );
                          })
                      )}
                    </div>
                  </div>
                  <Paginacion
                    pagina={paginaOrdenes}
                    total={ordenesFiltradas.length}
                    tamano={PAGINA}
                    onCambio={setPaginaOrdenes}
                  />
                  <p className="text-[10.5px] text-text-faint mt-1">
                    <b>Inventario</b> y <b>Etiquetado</b> = tiempo activo de trabajo (suma de horas por
                    día, según la fase marcada al capturar). <b>Total proceso</b> = desde que se creó la
                    orden hasta que se concluyó (o hasta ahora si sigue abierta).
                  </p>
                </>
              )}

              {tab === "inventario" && (
                <>
                  <div className="card p-3 mb-4 flex items-center gap-3 flex-wrap">
                    <label className="text-[11.5px] text-text-faint">Orden:</label>
                    <select
                      value={ordenSeleccionadaId}
                      onChange={(e) => {
                        setOrdenSeleccionadaId(e.target.value);
                        setBusquedaInventario("");
                        setPaletSeleccionado("todos");
                        setCajaFiltro("");
                      }}
                      className="card px-3 py-1.5 text-[12.5px] outline-none min-w-[280px]"
                    >
                      <option value="">Selecciona una orden…</option>
                      {ordenesFiltradas.map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.numero_etq} · {o.cliente_nombre ?? "—"}
                        </option>
                      ))}
                    </select>
                    {ordenSeleccionadaId && (
                      <>
                        <button
                          onClick={() => {
                            if (paletSeleccionado === "todos") {
                              setToast("Elige un palet puntual arriba (en el filtro Palet) para usar Impresión rápida.");
                              return;
                            }
                            setShowImpresionRapida(true);
                          }}
                          className="btn-primary flex items-center gap-1.5 text-[11.5px] font-semibold px-3 py-1.5 rounded-lg ml-auto"
                        >
                          <Printer size={13} /> Impresión rápida
                        </button>
                        <button
                          onClick={descargarInventarioExcel}
                          className="btn-secondary text-[11.5px] font-semibold px-3 py-1.5 rounded-lg"
                        >
                          Descargar inventario en Excel
                        </button>
                        <Link
                          href={`/etiquetado/${ordenSeleccionadaId}`}
                          className="btn-secondary text-[11.5px] font-semibold px-3 py-1.5 rounded-lg"
                        >
                          Abrir orden / generar informe final
                        </Link>
                      </>
                    )}
                  </div>

                  {!ordenSeleccionadaId ? (
                    <div className="card p-8 text-center">
                      <p className="text-[13px] text-text-faint">
                        Elige una orden arriba para ver su inventario completo.
                      </p>
                    </div>
                  ) : itemsOrdenSeleccionada.length === 0 ? (
                    <div className="card p-8 text-center">
                      <p className="text-[13px] text-text-faint">Esta orden aún no tiene inventario cargado.</p>
                    </div>
                  ) : (
                    <>
                      <div className="grid grid-cols-3 gap-3 mb-4">
                        <div className="card p-3.5">
                          <p className="text-[11px] text-text-faint">Total declarado (factura)</p>
                          <p className="text-[22px] font-semibold mt-1">
                            {totalesOrdenSeleccionada.factura.toLocaleString("es-EC")}
                          </p>
                        </div>
                        <div className="card p-3.5">
                          <p className="text-[11px] text-text-faint">Total contado (etiquetas)</p>
                          <p className="text-[22px] font-semibold mt-1">
                            {totalesOrdenSeleccionada.contado.toLocaleString("es-EC")}
                          </p>
                        </div>
                        <div className="card p-3.5">
                          <p className="text-[11px] text-text-faint">Diferencia neta</p>
                          <p
                            className={`text-[22px] font-semibold mt-1 ${
                              totalesOrdenSeleccionada.contado - totalesOrdenSeleccionada.factura === 0
                                ? "text-[#6ee7b7]"
                                : "text-[#fbbf24]"
                            }`}
                          >
                            {(
                              totalesOrdenSeleccionada.contado - totalesOrdenSeleccionada.factura
                            ).toLocaleString("es-EC")}
                          </p>
                        </div>
                      </div>

                      {/* Selector de PALET + filtro de CAJA (para imprimir caja por caja) */}
                      <div className="card p-3 mb-3 flex items-center gap-3 flex-wrap">
                        <div>
                          <label className="text-[11px] text-text-faint block mb-1">Palet</label>
                          <select
                            value={paletSeleccionado}
                            onChange={(e) => {
                              setPaletSeleccionado(e.target.value);
                              setCajaFiltro("");
                            }}
                            className="card px-3 py-2 text-[12.5px] outline-none min-w-[140px]"
                          >
                            <option value="todos">Todos los palets</option>
                            {paletsDisponibles.map((p) => (
                              <option key={p} value={p}>
                                Palet {p}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="text-[11px] text-text-faint block mb-1">
                            Caja (dentro del palet)
                          </label>
                          <input
                            value={cajaFiltro}
                            onChange={(e) => setCajaFiltro(e.target.value)}
                            placeholder="Ej. 1, 12…"
                            className="card px-3 py-2 text-[12.5px] outline-none w-[160px] font-mono"
                          />
                        </div>

                        <div className="w-px self-stretch bg-border" />

                        <div className="relative">
                          <label className="text-[11px] text-text-faint block mb-1">
                            Composición
                          </label>
                          {composicionFiltro !== "todas" ? (
                            <div className="flex items-center gap-1.5 card px-3 py-2 min-w-[220px]">
                              <span className="text-[12.5px] flex-1 truncate">{composicionFiltro}</span>
                              <button
                                onClick={() => {
                                  setComposicionFiltro("todas");
                                  setBusquedaComposicion("");
                                }}
                                className="text-text-faint hover:text-text"
                                title="Quitar filtro de composición"
                              >
                                <X size={13} />
                              </button>
                            </div>
                          ) : (
                            <input
                              value={busquedaComposicion}
                              onChange={(e) => setBusquedaComposicion(e.target.value)}
                              onFocus={() => setSugerenciasComposicionAbiertas(true)}
                              onBlur={() => setTimeout(() => setSugerenciasComposicionAbiertas(false), 150)}
                              placeholder="Buscar composición…"
                              className="card px-3 py-2 text-[12.5px] outline-none w-[220px]"
                            />
                          )}
                          {sugerenciasComposicionAbiertas && composicionFiltro === "todas" && (
                            <div className="absolute z-20 top-full mt-1 w-[260px] max-h-[220px] overflow-y-auto card p-1 shadow-lg">
                              {composicionesSugeridas.length === 0 ? (
                                <p className="text-[11.5px] text-text-faint px-2 py-2">
                                  Ninguna composición coincide.
                                </p>
                              ) : (
                                composicionesSugeridas.map((c) => (
                                  <button
                                    key={c}
                                    onClick={() => {
                                      setComposicionFiltro(c);
                                      setBusquedaComposicion("");
                                    }}
                                    className="w-full text-left px-2.5 py-1.5 rounded-md text-[12px] hover:bg-white/[0.06]"
                                  >
                                    {c}
                                  </button>
                                ))
                              )}
                            </div>
                          )}
                        </div>

                        <div className="relative">
                          <label className="text-[11px] text-text-faint block mb-1">Talla</label>
                          {tallaFiltro !== "todas" ? (
                            <div className="flex items-center gap-1.5 card px-3 py-2 min-w-[110px]">
                              <span className="text-[12.5px] flex-1 truncate">{tallaFiltro}</span>
                              <button
                                onClick={() => {
                                  setTallaFiltro("todas");
                                  setBusquedaTalla("");
                                }}
                                className="text-text-faint hover:text-text"
                                title="Quitar filtro de talla"
                              >
                                <X size={13} />
                              </button>
                            </div>
                          ) : (
                            <input
                              value={busquedaTalla}
                              onChange={(e) => setBusquedaTalla(e.target.value)}
                              onFocus={() => setSugerenciasTallaAbiertas(true)}
                              onBlur={() => setTimeout(() => setSugerenciasTallaAbiertas(false), 150)}
                              placeholder="Buscar talla…"
                              className="card px-3 py-2 text-[12.5px] outline-none w-[110px]"
                            />
                          )}
                          {sugerenciasTallaAbiertas && tallaFiltro === "todas" && (
                            <div className="absolute z-20 top-full mt-1 w-[140px] max-h-[220px] overflow-y-auto card p-1 shadow-lg">
                              {tallasSugeridas.length === 0 ? (
                                <p className="text-[11.5px] text-text-faint px-2 py-2">
                                  Ninguna talla coincide.
                                </p>
                              ) : (
                                tallasSugeridas.map((t) => (
                                  <button
                                    key={t}
                                    onClick={() => {
                                      setTallaFiltro(t);
                                      setBusquedaTalla("");
                                    }}
                                    className="w-full text-left px-2.5 py-1.5 rounded-md text-[12px] hover:bg-white/[0.06]"
                                  >
                                    {t}
                                  </button>
                                ))
                              )}
                            </div>
                          )}
                        </div>

                        {(paletSeleccionado !== "todos" || cajaFiltro || composicionFiltro !== "todas" || tallaFiltro !== "todas") && (
                          <button
                            onClick={() => {
                              setPaletSeleccionado("todos");
                              setCajaFiltro("");
                              setComposicionFiltro("todas");
                              setBusquedaComposicion("");
                              setTallaFiltro("todas");
                              setBusquedaTalla("");
                            }}
                            className="text-[11.5px] text-text-faint hover:text-text underline self-end pb-2"
                          >
                            Limpiar filtros
                          </button>
                        )}
                        {composicionFiltro !== "todas" && (
                          <span className="text-[11px] text-[#c4b8ff] self-end pb-2">
                            Filtrando además por composición "{composicionFiltro}"
                            {(paletSeleccionado !== "todos" || cajaFiltro) && " dentro de la selección actual"}.
                          </span>
                        )}
                        {tallaFiltro !== "todas" && (
                          <span className="text-[11px] text-[#6ee7b7] self-end pb-2">
                            Filtrando además por talla "{tallaFiltro}".
                          </span>
                        )}
                      </div>

                      <div className="card p-3 mb-4 flex gap-2">
                        <select
                          value={tipoBusqueda}
                          onChange={(e) => setTipoBusqueda(e.target.value as typeof tipoBusqueda)}
                          className="card px-3 py-2 text-[12.5px] outline-none w-[170px] shrink-0"
                        >
                          <option value="todos">Todos los campos</option>
                          <option value="codigo">Código</option>
                          <option value="descripcion">Descripción</option>
                          <option value="tallas">Talla</option>
                          <option value="composicion">Composición</option>
                          <option value="pais">País</option>
                        </select>
                        <input
                          value={busquedaInventario}
                          onChange={(e) => setBusquedaInventario(e.target.value)}
                          placeholder="Escribe el texto a buscar (código, descripción, talla...)…"
                          className="w-full card px-3 py-2 text-[12.5px] outline-none"
                        />
                      </div>

                      <div className="card overflow-x-auto">
                        <div className="min-w-[1800px]">
                            <div className="grid grid-cols-[50px_70px_100px_110px_90px_150px_90px_150px_170px_90px_90px_90px_120px_90px_80px_80px] gap-3 px-5 py-3 text-[11px] uppercase tracking-wide text-text-faint border-b border-border">
                              <span className="text-center">Impr.</span>
                              <span>Palet</span>
                              <span>Cajas</span>
                              <span>Código</span>
                              <span>Marca</span>
                              <span>Descripción</span>
                              <span>Color</span>
                              <span>Tallas</span>
                              <span>Composición</span>
                              <span>País</span>
                              <span className="text-right">Factura</span>
                              <span className="text-right">Contado</span>
                              <span className="text-right">Total etiquetas</span>
                              <span className="text-right">Diferencia</span>
                              <span className="text-center">Cód.✓</span>
                              <span className="text-center">Talla✓</span>
                            </div>
                            {filasInventario.length === 0 ? (
                              <p className="text-[12.5px] text-text-faint p-5">
                                Ningún código coincide con la búsqueda.
                              </p>
                            ) : (
                              filasInventario.map((f) => (
                                <div
                                  key={f.key}
                                  title={f.alertaFactura ? "La cantidad contada de este código no cuadra con la factura" : undefined}
                                  className={`grid grid-cols-[50px_70px_100px_110px_90px_150px_90px_150px_170px_90px_90px_90px_120px_90px_80px_80px] gap-3 px-5 py-2.5 items-start border-b border-border last:border-b-0 text-[12.5px] transition-colors duration-300 ${
                                    f.alertaFactura
                                      ? "bg-red-500/[0.14] border-l-2 border-l-red-500"
                                      : f.yaImpreso
                                      ? "bg-teal-500/[0.1]"
                                      : f.esVariante
                                      ? "bg-amber/[0.03]"
                                      : ""
                                  }`}
                                >
                                  <span className="flex justify-center pt-0.5">
                                    <button
                                      type="button"
                                      onClick={() => toggleYaImpreso(f)}
                                      title={f.yaImpreso ? "Marcado como impreso" : "Marcar como impreso"}
                                      className={`w-5 h-5 rounded flex items-center justify-center border transition-colors ${
                                        f.yaImpreso
                                          ? "bg-teal-500 border-teal-500"
                                          : "bg-white/[0.04] border-border hover:border-teal-500/50"
                                      }`}
                                    >
                                      {f.yaImpreso && <Check size={13} className="text-white" />}
                                    </button>
                                  </span>
                                  <span className="text-text-dim pt-0.5">{f.palet ?? "—"}</span>
                                  <span className="text-text-dim leading-snug font-mono text-[11px]">
                                    {textoCajaFiltrada(f.cajas)}
                                  </span>
                                  <span className="font-medium pt-0.5">{f.codigo ?? "—"}</span>
                                  <span className="text-text-dim pt-0.5">{f.marca ?? "—"}</span>
                                  <span className="text-text-dim pt-0.5">{f.descripcion ?? "—"}</span>
                                  <span className="text-text-dim pt-0.5">
                                    {f.esVariante ? (
                                      <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-amber/[0.18] text-[#fbbf24]">
                                        {f.color ?? "—"}
                                      </span>
                                    ) : (
                                      "—"
                                    )}
                                  </span>
                                  <span className="text-text-dim text-[11px] font-mono leading-snug">
                                    {f.tallasTexto}
                                  </span>
                                  <span className="text-text-dim leading-snug">{f.composicion ?? "—"}</span>
                                  <span className="text-text-dim pt-0.5">{f.pais ?? "—"}</span>
                                  <span className="text-right pt-0.5 text-text-faint">
                                    {f.esVariante ? "—" : itemsInventarioFiltrados.find((it) => it.id === f.key)?.cantidad_factura}
                                  </span>
                                  <span className="text-right pt-0.5 font-medium">{f.cantidad}</span>
                                  <span className="text-right pt-0.5 font-semibold text-[#c4b8ff]">
                                    {f.totalTallas}
                                  </span>
                                  <span className="text-right pt-0.5">
                                    {f.esVariante ? (
                                      <span className="text-text-faint">—</span>
                                    ) : (
                                      (() => {
                                        const original = itemsInventarioFiltrados.find((it) => it.id === f.key);
                                        if (!original) return <span className="text-text-faint">—</span>;
                                        const dif = original.cantidad_contada - original.cantidad_factura;
                                        return (
                                          <span
                                            className={`font-medium ${
                                              dif === 0
                                                ? "text-[#6ee7b7]"
                                                : dif < 0
                                                ? "text-[#fca5a5]"
                                                : "text-[#fbbf24]"
                                            }`}
                                          >
                                            {dif > 0 ? `+${dif}` : dif}
                                          </span>
                                        );
                                      })()
                                    )}
                                  </span>
                                  <span className="flex justify-center pt-0.5">
                                    {f.tieneCodigo === true ? (
                                      <Check size={14} className="text-[#6ee7b7]" />
                                    ) : f.tieneCodigo === false ? (
                                      <X size={14} className="text-[#fca5a5]" />
                                    ) : (
                                      <HelpCircle size={13} className="text-text-faint" />
                                    )}
                                  </span>
                                  <span className="flex justify-center pt-0.5">
                                    {f.tieneTalla === true ? (
                                      <Check size={14} className="text-[#6ee7b7]" />
                                    ) : f.tieneTalla === false ? (
                                      <X size={14} className="text-[#fca5a5]" />
                                    ) : (
                                      <HelpCircle size={13} className="text-text-faint" />
                                    )}
                                  </span>
                                </div>
                              ))
                            )}
                          </div>
                        </div>
                      {variantesTodas.length > 0 && (
                        <p className="text-[11px] text-text-faint mt-2">
                          Las filas resaltadas son variantes de color/composición de un mismo código. Su
                          suma es la que cuadra contra la factura del código.
                        </p>
                      )}
                    </>
                  )}
                </>
              )}

              {tab === "inconsistencias" && (
                <>
                  <div className="card p-3 mb-3">
                    <label className="text-[11px] text-text-faint block mb-1">Orden</label>
                    <select
                      value={ordenSeleccionadaId}
                      onChange={(e) => {
                        setOrdenSeleccionadaId(e.target.value);
                        setItemRevisarId(null);
                      }}
                      className="card px-3 py-2 text-[12.5px] outline-none min-w-[280px]"
                    >
                      <option value="">Selecciona una orden…</option>
                      {ordenesFiltradas.map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.numero_etq} · {o.cliente_nombre ?? "—"}
                        </option>
                      ))}
                    </select>
                  </div>

                  {!ordenSeleccionadaId ? (
                    <div className="card p-8 text-center">
                      <p className="text-[13px] text-text-faint">
                        Elige una orden arriba para ver sus inconsistencias.
                      </p>
                    </div>
                  ) : (
                    <>
                      <div className="card p-3 mb-4 flex items-center gap-2 flex-wrap">
                        <select
                          value={tipoInconsistencia}
                          onChange={(e) =>
                            setTipoInconsistencia(e.target.value as typeof tipoInconsistencia)
                          }
                          className="card px-3 py-2 text-[12.5px] outline-none w-[160px] shrink-0"
                        >
                          <option value="todas">Todas</option>
                          <option value="completo">Solo completos</option>
                          <option value="faltante">Solo faltantes</option>
                          <option value="sobrante">Solo sobrantes</option>
                          <option value="nuevo">Solo códigos nuevos</option>
                        </select>
                        <select
                          value={filtroRevisado}
                          onChange={(e) => setFiltroRevisado(e.target.value as typeof filtroRevisado)}
                          className="card px-3 py-2 text-[12.5px] outline-none w-[150px] shrink-0"
                        >
                          <option value="todos">Revisado: todos</option>
                          <option value="revisado">Solo revisados</option>
                          <option value="sin_revisar">Solo sin revisar</option>
                        </select>
                        <select
                          value={filtroImpreso}
                          onChange={(e) => setFiltroImpreso(e.target.value as typeof filtroImpreso)}
                          className="card px-3 py-2 text-[12.5px] outline-none w-[150px] shrink-0"
                        >
                          <option value="todos">Impreso: todos</option>
                          <option value="impreso">Solo impresos</option>
                          <option value="sin_imprimir">Solo sin imprimir</option>
                        </select>
                        <select
                          value={paletInconsistencia}
                          onChange={(e) => {
                            setPaletInconsistencia(e.target.value);
                            setCajaFiltroInconsistencia("");
                          }}
                          className="card px-3 py-2 text-[12.5px] outline-none w-[130px] shrink-0"
                        >
                          <option value="todos">Todos los palets</option>
                          {paletsDisponibles.map((p) => (
                            <option key={p} value={p}>
                              Palet {p}
                            </option>
                          ))}
                        </select>
                        <input
                          value={cajaFiltroInconsistencia}
                          onChange={(e) => setCajaFiltroInconsistencia(e.target.value)}
                          placeholder="Caja…"
                          className="card px-3 py-2 text-[12.5px] outline-none w-[100px] shrink-0 font-mono"
                        />
                        <input
                          value={busquedaInconsistencias}
                          onChange={(e) => setBusquedaInconsistencias(e.target.value)}
                          placeholder="Buscar por código, descripción o marca…"
                          className="w-full card px-3 py-2 text-[12.5px] outline-none"
                        />
                      </div>

                      {inconsistenciasFiltradas.length === 0 ? (
                        <div className="card p-8 text-center">
                          <p className="text-[13px] text-text-faint">
                            {inconsistencias.length === 0
                              ? "Esta orden aún no tiene códigos capturados en Inventario."
                              : "Ningún código coincide con el filtro."}
                          </p>
                        </div>
                      ) : (
                        <div className="card overflow-hidden overflow-x-auto">
                          <div className="min-w-[1650px]">
                            <div className="grid grid-cols-[50px_70px_90px_100px_1fr_90px_90px_60px_60px_60px_140px_90px_70px_70px_70px_130px] gap-3 px-5 py-3 text-[11px] uppercase tracking-wide text-text-faint border-b border-border">
                              <span className="text-center">Rev.</span>
                              <span>Palet</span>
                              <span>Cajas</span>
                              <span>Código</span>
                              <span>Descripción</span>
                              <span>Marca</span>
                              <span>Etiqueta</span>
                              <span className="text-center">Nuevo</span>
                              <span className="text-center">Cód.✓</span>
                              <span className="text-center">Talla✓</span>
                              <span>Composición</span>
                              <span>Tallas</span>
                              <span className="text-right">Factura</span>
                              <span className="text-right">Contado</span>
                              <span className="text-right">Dif.</span>
                              <span className="text-right">Acción</span>
                            </div>
                            {inconsistenciasFiltradas.map((it) => (
                              <div
                                key={it.id}
                                className={`grid grid-cols-[50px_70px_90px_100px_1fr_90px_90px_60px_60px_60px_140px_90px_70px_70px_70px_130px] gap-3 px-5 py-2.5 items-center border-b border-border last:border-b-0 text-[12.5px] transition-colors duration-300 ${
                                  it.revisado ? "bg-teal-500/[0.1]" : ""
                                }`}
                              >
                                <span className="flex justify-center">
                                  <button
                                    type="button"
                                    onClick={() => toggleRevisado(it.id, it.revisado)}
                                    title={it.revisado ? "Marcado como revisado" : "Marcar como revisado"}
                                    className={`w-5 h-5 rounded flex items-center justify-center border transition-colors ${
                                      it.revisado
                                        ? "bg-teal-500 border-teal-500"
                                        : "bg-white/[0.04] border-border hover:border-teal-500/50"
                                    }`}
                                  >
                                    {it.revisado && <Check size={13} className="text-white" />}
                                  </button>
                                </span>
                                <span className="text-text-faint">{it.palet ?? "—"}</span>
                                <span className="text-text-faint text-[11px] truncate" title={it.cajas ?? ""}>
                                  {it.cajas ?? "—"}
                                </span>
                                <span className="font-medium">{it.codigo ?? "—"}</span>
                                <span className="text-text-dim truncate">{it.descripcion ?? "—"}</span>
                                <span className="text-text-dim truncate">{it.marca ?? "—"}</span>
                                <span className="text-text-faint truncate text-[11px]">
                                  {it.tipo_etiqueta ?? "—"}
                                </span>
                                <span className="flex justify-center">
                                  {it.esNuevo ? (
                                    <Check size={14} className="text-[#6ee7b7]" />
                                  ) : (
                                    <span className="text-text-faint">—</span>
                                  )}
                                </span>
                                <span className="flex justify-center">
                                  {it.tiene_codigo === true ? (
                                    <Check size={14} className="text-[#6ee7b7]" />
                                  ) : it.tiene_codigo === false ? (
                                    <X size={14} className="text-[#fca5a5]" />
                                  ) : (
                                    <HelpCircle size={13} className="text-text-faint" />
                                  )}
                                </span>
                                <span className="flex justify-center">
                                  {it.tiene_talla === true ? (
                                    <Check size={14} className="text-[#6ee7b7]" />
                                  ) : it.tiene_talla === false ? (
                                    <X size={14} className="text-[#fca5a5]" />
                                  ) : (
                                    <HelpCircle size={13} className="text-text-faint" />
                                  )}
                                </span>
                                <span className="text-text-faint truncate text-[11px]" title={it.composicion ?? ""}>
                                  {it.composicion ?? "—"}
                                </span>
                                <span className="text-text-faint truncate text-[11px]">
                                  {(() => {
                                    const cajaActiva = cajaFiltroInconsistencia.trim();
                                    if (!cajaActiva) return formatoTallas(it.tallas_detalle);
                                    // Con un filtro de Caja activo, mostrar el desglose real de ESA
                                    // caja puntual (si existe historial guardado para ella) en vez
                                    // del total de todo el código — igual que ya hace Inventario.
                                    const registro = tallasPorCajaTodas.find(
                                      (t) => t.item_id === it.id && t.variante_id === null && t.numero_caja === cajaActiva
                                    );
                                    return formatoTallas(registro?.tallas_detalle ?? it.tallas_detalle);
                                  })()}
                                </span>
                                <span className="text-right">{it.cantidad_factura}</span>
                                <span className="text-right">{it.cantidad_contada}</span>
                                <span
                                  className={`text-right font-semibold ${
                                    it.diferencia === 0
                                      ? "text-[#6ee7b7]"
                                      : it.diferencia < 0
                                      ? "text-[#fca5a5]"
                                      : "text-[#fbbf24]"
                                  }`}
                                >
                                  {it.diferencia === 0
                                    ? "Completo"
                                    : it.diferencia > 0
                                    ? `+${it.diferencia}`
                                    : it.diferencia}
                                </span>
                                <span className="text-right">
                                  <button
                                    onClick={() => abrirRevisarCajas(it.id)}
                                    className="text-[11.5px] text-[#c4b8ff] hover:underline"
                                  >
                                    Revisar / Editar →
                                  </button>
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </>
              )}

              {tab === "productividad" && (
                <>
                  {/* Selector de vista: General (rango de fechas) vs Por orden */}
                  <div className="card p-3 mb-3 flex items-center gap-2">
                    <button
                      onClick={() => setVistaProductividad("general")}
                      className={`text-[12px] font-medium px-3 py-1.5 rounded-lg ${
                        vistaProductividad === "general"
                          ? "bg-accent/[0.18] text-[#c4b8ff]"
                          : "text-text-dim hover:text-text"
                      }`}
                    >
                      General (rango de fechas)
                    </button>
                    <button
                      onClick={() => setVistaProductividad("orden")}
                      className={`text-[12px] font-medium px-3 py-1.5 rounded-lg ${
                        vistaProductividad === "orden"
                          ? "bg-accent/[0.18] text-[#c4b8ff]"
                          : "text-text-dim hover:text-text"
                      }`}
                    >
                      Por orden específica
                    </button>
                  </div>

                  {/* Filtros según la vista elegida */}
                  <div className="card p-3 mb-4 flex items-end gap-3 flex-wrap">
                    {vistaProductividad === "general" ? (
                      <>
                        <div>
                          <label className="text-[10.5px] text-text-faint block mb-1">Desde</label>
                          <input
                            type="date"
                            value={prodFechaDesde}
                            onChange={(e) => setProdFechaDesde(e.target.value)}
                            className="card px-3 py-1.5 text-[12px] outline-none"
                          />
                        </div>
                        <div>
                          <label className="text-[10.5px] text-text-faint block mb-1">Hasta</label>
                          <input
                            type="date"
                            value={prodFechaHasta}
                            onChange={(e) => setProdFechaHasta(e.target.value)}
                            className="card px-3 py-1.5 text-[12px] outline-none"
                          />
                        </div>
                        {(prodFechaDesde || prodFechaHasta) && (
                          <button
                            onClick={() => {
                              setProdFechaDesde("");
                              setProdFechaHasta("");
                            }}
                            className="text-[11.5px] text-text-faint hover:text-text underline pb-1.5"
                          >
                            Limpiar fechas
                          </button>
                        )}
                      </>
                    ) : (
                      <div>
                        <label className="text-[10.5px] text-text-faint block mb-1">Orden</label>
                        <select
                          value={ordenSeleccionadaId}
                          onChange={(e) => setOrdenSeleccionadaId(e.target.value)}
                          className="card px-3 py-2 text-[12.5px] outline-none min-w-[280px]"
                        >
                          <option value="">Selecciona una orden…</option>
                          {ordenesFiltradas.map((o) => (
                            <option key={o.id} value={o.id}>
                              {o.numero_etq} · {o.cliente_nombre ?? "—"}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                    <div>
                      <label className="text-[10.5px] text-text-faint block mb-1">Mesa</label>
                      <select
                        value={prodMesaFiltro}
                        onChange={(e) => setProdMesaFiltro(e.target.value)}
                        className="card px-3 py-2 text-[12.5px] outline-none min-w-[140px]"
                      >
                        <option value="todas">Todas las mesas</option>
                        {Array.from(new Set(mesas.map((m) => m.nombre)))
                          .sort()
                          .map((nombre) => (
                            <option key={nombre} value={nombre}>
                              {nombre}
                            </option>
                          ))}
                      </select>
                    </div>
                  </div>

                  {vistaProductividad === "orden" && !ordenSeleccionadaId ? (
                    <div className="card p-8 text-center">
                      <p className="text-[13px] text-text-faint">
                        Elige una orden arriba para ver su productividad.
                      </p>
                    </div>
                  ) : productividadPorMesa.length === 0 ? (
                    <div className="card p-8 text-center">
                      <p className="text-[13px] text-text-faint">
                        No hay movimientos registrados en este período/orden.
                      </p>
                    </div>
                  ) : (
                    <>
                      {/* KPIs */}
                      <div className="grid grid-cols-4 gap-3 mb-4">
                        <div className="card p-3.5">
                          <p className="text-[11px] text-text-faint">Unidades totales</p>
                          <p className="text-[22px] font-semibold mt-1">
                            {kpisProductividad.unidadesTotales.toLocaleString("es-EC")}
                          </p>
                        </div>
                        <div className="card p-3.5">
                          <p className="text-[11px] text-text-faint">Horas trabajadas</p>
                          <p className="text-[22px] font-semibold mt-1">
                            {kpisProductividad.horasTotales} h
                          </p>
                        </div>
                        <div className="card p-3.5">
                          <p className="text-[11px] text-text-faint">Ritmo promedio</p>
                          <p className="text-[22px] font-semibold mt-1">
                            {kpisProductividad.ritmoPromedio} u/h
                          </p>
                        </div>
                        <div className="card p-3.5">
                          <p className="text-[11px] text-text-faint">Equipo con mejor ritmo</p>
                          <p className="text-[18px] font-semibold mt-1 text-[#6ee7b7]">
                            {kpisProductividad.mesaTop}
                          </p>
                        </div>
                      </div>

                      {/* Tiempos del proceso (solo en la vista por orden) */}
                      {vistaProductividad === "orden" &&
                        ordenSeleccionadaId &&
                        (() => {
                          const t = tiemposPorOrden.get(ordenSeleccionadaId);
                          if (!t) return null;
                          return (
                            <div className="card p-4 mb-4">
                              <p className="text-[12.5px] font-semibold mb-3">
                                Tiempos del proceso de esta orden
                              </p>
                              <div className="grid grid-cols-3 gap-3">
                                <div className="card p-3.5 bg-amber/[0.04]">
                                  <p className="text-[11px] text-text-faint">Inventario</p>
                                  <p className="text-[22px] font-semibold mt-1 text-[#fbbf24]">
                                    {formatoDH(t.inventario.dias, t.inventario.horas)}
                                  </p>
                                  <p className="text-[10.5px] text-text-faint mt-0.5">
                                    {t.inventario.dias} día(s) con actividad
                                  </p>
                                </div>
                                <div className="card p-3.5 bg-accent/[0.04]">
                                  <p className="text-[11px] text-text-faint">Etiquetado</p>
                                  <p className="text-[22px] font-semibold mt-1 text-[#c4b8ff]">
                                    {formatoDH(t.etiquetado.dias, t.etiquetado.horas)}
                                  </p>
                                  <p className="text-[10.5px] text-text-faint mt-0.5">
                                    {t.etiquetado.dias} día(s) con actividad
                                  </p>
                                </div>
                                <div className="card p-3.5 bg-green/[0.04]">
                                  <p className="text-[11px] text-text-faint">Total del proceso</p>
                                  <p className="text-[22px] font-semibold mt-1 text-[#6ee7b7]">
                                    {formatoDH(t.total.dias, t.total.horas)}
                                  </p>
                                  <p className="text-[10.5px] text-text-faint mt-0.5">
                                    {t.concluida ? "Orden concluida" : "En curso (aún sin concluir)"}
                                  </p>
                                </div>
                              </div>
                              {!t.concluida && (
                                <p className="text-[11px] text-[#fbbf24] mt-3">
                                  Esta orden aún no está concluida: el “Total del proceso” sigue
                                  corriendo. Ciérrala con el botón “Concluir orden” en la pantalla de la
                                  orden para fijar el tiempo total.
                                </p>
                              )}
                            </div>
                          );
                        })()}

                      {/* Gráficas */}
                      <div className="grid grid-cols-2 gap-4 mb-4">
                        <div className="card p-4">
                          <p className="text-[12.5px] font-semibold mb-3">
                            Unidades por equipo / personas
                          </p>
                          <ResponsiveContainer width="100%" height={240}>
                            <BarChart data={productividadPorMesa} layout="vertical" margin={{ left: 20 }}>
                              <CartesianGrid strokeDasharray="3 3" horizontal={false} />
                              <XAxis type="number" />
                              <YAxis type="category" dataKey="etiqueta" width={130} tick={{ fontSize: 10.5 }} />
                              <Tooltip />
                              <Bar dataKey="unidades" fill="#6ee7b7" radius={[0, 4, 4, 0]} />
                            </BarChart>
                          </ResponsiveContainer>
                        </div>
                        <div className="card p-4">
                          <p className="text-[12.5px] font-semibold mb-3">
                            Ritmo por equipo / personas (u/h)
                          </p>
                          <ResponsiveContainer width="100%" height={240}>
                            <BarChart data={productividadPorMesa} layout="vertical" margin={{ left: 20 }}>
                              <CartesianGrid strokeDasharray="3 3" horizontal={false} />
                              <XAxis type="number" />
                              <YAxis type="category" dataKey="etiqueta" width={130} tick={{ fontSize: 10.5 }} />
                              <Tooltip />
                              <Bar dataKey="ritmo" fill="#7c6cf0" radius={[0, 4, 4, 0]} />
                            </BarChart>
                          </ResponsiveContainer>
                        </div>
                      </div>

                      <div className="card p-4 mb-4">
                        <p className="text-[12.5px] font-semibold mb-3">
                          Evolución diaria de unidades producidas
                        </p>
                        {evolucionDiaria.length <= 1 ? (
                          <p className="text-[12px] text-text-faint">
                            Se necesita más de un día con datos para ver la evolución.
                          </p>
                        ) : (
                          <ResponsiveContainer width="100%" height={240}>
                            <LineChart data={evolucionDiaria}>
                              <CartesianGrid strokeDasharray="3 3" />
                              <XAxis dataKey="fecha" tick={{ fontSize: 10.5 }} />
                              <YAxis />
                              <Tooltip />
                              <Line
                                type="monotone"
                                dataKey="unidades"
                                stroke="#7c6cf0"
                                strokeWidth={2}
                                dot={{ r: 3 }}
                              />
                            </LineChart>
                          </ResponsiveContainer>
                        )}
                      </div>

                      {/* Tabla detallada */}
                      <div className="card overflow-hidden">
                        <div className="grid grid-cols-[1fr_90px_90px_90px_100px] gap-3 px-5 py-3 text-[11px] uppercase tracking-wide text-text-faint border-b border-border">
                          <span>Personas / equipo</span>
                          <span className="text-right">Unidades</span>
                          <span className="text-right">Cajas</span>
                          <span className="text-right">Horas</span>
                          <span className="text-right">Ritmo (u/h)</span>
                        </div>
                        {productividadPorMesa
                          .slice((paginaProductividad - 1) * PAGINA, paginaProductividad * PAGINA)
                          .map((f) => (
                            <div
                              key={f.mesaId}
                              className="grid grid-cols-[1fr_90px_90px_90px_100px] gap-3 px-5 py-3 items-center border-b border-border last:border-b-0 text-[12.5px]"
                            >
                              <div>
                                <p className="font-medium">
                                  {f.integrantes.length > 0 ? f.integrantes.join(", ") : f.nombre}
                                </p>
                                <p className="text-[10.5px] text-text-faint">
                                  {f.integrantes.length > 0 ? f.nombre : "Sin personas registradas"}
                                </p>
                              </div>
                              <span className="text-right font-medium">
                                {f.unidades.toLocaleString("es-EC")}
                              </span>
                              <span className="text-right text-text-dim">{f.cajas}</span>
                              <span className="text-right text-text-dim">{f.horas}</span>
                              <span className="text-right font-semibold text-[#c4b8ff]">{f.ritmo}</span>
                            </div>
                          ))}
                      </div>
                      <Paginacion
                        pagina={paginaProductividad}
                        total={productividadPorMesa.length}
                        tamano={PAGINA}
                        onCambio={setPaginaProductividad}
                      />
                      <p className="text-[10.5px] text-text-faint mt-2">
                        Ritmo = unidades ÷ horas trabajadas (tiempo entre el primer y último movimiento
                        de la mesa en el período). Horas = 0 si solo hay un movimiento registrado.
                      </p>
                    </>
                  )}
                </>
              )}

              {tab === "trazabilidad-piso" && <TrazabilidadPiso />}
            </>
          )}
        </div>
      </main>

      {/* Modal: Revisar cajas de un código con inconsistencia */}
      {itemRevisarId && itemEnRevision && (
        <div className="fixed inset-0 bg-black/60 flex items-start justify-center z-[60] p-4 overflow-y-auto">
          <div className="card w-full max-w-[680px] my-6 p-6">
            <div className="flex items-center justify-between mb-3">
              <div>
                <h2 className="text-[16px] font-semibold">{itemEnRevision.codigo}</h2>
                <p className="text-[12px] text-text-dim">{itemEnRevision.descripcion}</p>
              </div>
              <button onClick={() => setItemRevisarId(null)} className="text-text-faint hover:text-text">
                <X size={18} />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-3 mb-4">
              <div className="card p-2.5 bg-white/[0.02]">
                <p className="text-[10px] text-text-faint">Factura</p>
                <p className="text-[16px] font-semibold">{itemEnRevision.cantidad_factura}</p>
              </div>
              <div className="card p-2.5 bg-white/[0.02]">
                <p className="text-[10px] text-text-faint">Contado (total)</p>
                <p className="text-[16px] font-semibold">{itemEnRevision.cantidad_contada}</p>
              </div>
              <div className="card p-2.5 bg-white/[0.02]">
                <p className="text-[10px] text-text-faint">Diferencia</p>
                <p
                  className={`text-[16px] font-semibold ${
                    itemEnRevision.cantidad_contada - itemEnRevision.cantidad_factura < 0
                      ? "text-[#fca5a5]"
                      : "text-[#fbbf24]"
                  }`}
                >
                  {itemEnRevision.cantidad_contada - itemEnRevision.cantidad_factura > 0 ? "+" : ""}
                  {itemEnRevision.cantidad_contada - itemEnRevision.cantidad_factura}
                </p>
              </div>
            </div>

            {errorMsg && (
              <div className="mb-3 px-3 py-2 rounded-lg bg-red/10 border border-red/20 text-[12px] text-[#fca5a5]">
                {errorMsg}
              </div>
            )}

            <button
              type="button"
              onClick={() => setEditandoDatosGenerales((v) => !v)}
              className="w-full flex items-center justify-between px-3 py-2 mb-3 rounded-lg bg-white/[0.03] hover:bg-white/[0.05] text-[12px] font-medium text-text-dim"
            >
              <span>Datos generales del código (palet, marca, composición, país, tienda...)</span>
              <span className="text-text-faint">{editandoDatosGenerales ? "▲ Ocultar" : "▼ Editar"}</span>
            </button>

            <button
              type="button"
              onClick={abrirUnificar}
              className="w-full flex items-center justify-between px-3 py-2 mb-3 rounded-lg bg-accent/[0.1] hover:bg-accent/[0.18] text-[12px] font-medium text-[#c4b8ff]"
            >
              <span>¿Es el mismo producto que otro código de esta orden? Unificar aquí</span>
              <span>→</span>
            </button>

            {editandoDatosGenerales && (
              <div className="card p-3 mb-4 bg-white/[0.02]">
                <div className="grid grid-cols-2 gap-3 mb-3">
                  <div>
                    <label className="text-[10.5px] text-text-faint block mb-1">Palet</label>
                    <input
                      value={egPalet}
                      onChange={(e) => setEgPalet(e.target.value)}
                      className="w-full card px-2.5 py-1.5 text-[12.5px] outline-none"
                    />
                  </div>
                  <div className="col-span-2">
                    <label className="text-[10.5px] text-text-faint block mb-1">
                      Cantidad por caja (ej. 165(24) 166(30))
                    </label>
                    <input
                      value={egCajas}
                      onChange={(e) => setEgCajas(e.target.value)}
                      placeholder="Número de caja seguido de su cantidad entre paréntesis"
                      className="w-full card px-2.5 py-1.5 text-[12.5px] outline-none font-mono"
                    />
                  </div>
                  <div>
                    <label className="text-[10.5px] text-text-faint block mb-1">Marca</label>
                    <input
                      value={egMarca}
                      onChange={(e) => setEgMarca(e.target.value)}
                      className="w-full card px-2.5 py-1.5 text-[12.5px] outline-none"
                    />
                  </div>
                  <div>
                    <label className="text-[10.5px] text-text-faint block mb-1">País de origen</label>
                    <BuscadorCatalogo
                      valor={egPais}
                      onChange={setEgPais}
                      catalogo={catalogoPaises}
                      onAgregarAlCatalogo={agregarPaisAlCatalogo}
                      placeholder="Ej. CHINA"
                    />
                  </div>
                  <div>
                    <label className="text-[10.5px] text-text-faint block mb-1">Tienda</label>
                    <input
                      value={egTienda}
                      onChange={(e) => setEgTienda(e.target.value)}
                      className="w-full card px-2.5 py-1.5 text-[12.5px] outline-none"
                    />
                  </div>
                  <div className="col-span-2">
                    <label className="text-[10.5px] text-text-faint block mb-1">Composición</label>
                    <input
                      value={egComposicion}
                      onChange={(e) => setEgComposicion(e.target.value)}
                      placeholder="Ej. 95% Algodón, 5% Elastano"
                      className="w-full card px-2.5 py-1.5 text-[12.5px] outline-none"
                    />
                  </div>
                  <div>
                    <label className="text-[10.5px] text-text-faint block mb-1">Tipo de etiqueta</label>
                    <select
                      value={egTipoEtiqueta}
                      onChange={(e) => setEgTipoEtiqueta(e.target.value)}
                      className="w-full card px-2.5 py-1.5 text-[12.5px] outline-none"
                    >
                      <option value="COSIDO">Cosido</option>
                      <option value="ADHESIVA">Adhesiva</option>
                    </select>
                  </div>
                  <div>
                    <label className="text-[10.5px] text-text-faint block mb-1">Novedad</label>
                    <input
                      value={egNovedad}
                      onChange={(e) => setEgNovedad(e.target.value)}
                      placeholder="Ej. DOBLE, CONJUNTO"
                      className="w-full card px-2.5 py-1.5 text-[12.5px] outline-none"
                    />
                  </div>
                </div>
                <div className="flex justify-end">
                  <button
                    onClick={guardarDatosGeneralesCodigo}
                    disabled={guardandoDatosGenerales}
                    className="btn-primary text-[12px] font-semibold px-4 py-1.5 rounded-lg disabled:opacity-50"
                  >
                    {guardandoDatosGenerales ? "Guardando…" : "Guardar datos generales"}
                  </button>
                </div>
              </div>
            )}

            <p className="text-[11.5px] font-semibold text-text-dim mb-2">
              Todas las cajas capturadas de este código ({cajasDelItemEnRevision.length})
            </p>

            {cajasDelItemEnRevision.length === 0 ? (
              <p className="text-[12px] text-amber mb-2">
                Este código no tiene historial de cajas individuales (se capturó antes de que
                existiera este detalle). Solo se puede editar el total desde el módulo de Inventario.
              </p>
            ) : (
              <div className="flex flex-col gap-2 mb-2">
                {cajasDelItemEnRevision.map((reg) =>
                  cajaEditId === reg.id ? (
                    <div key={reg.id} className="card p-3 border-accent-2/40">
                      <div className="mb-2">
                        <label className="text-[10.5px] text-text-faint block mb-1">Caja</label>
                        <input
                          value={cajaEditTexto}
                          onChange={(e) => setCajaEditTexto(e.target.value)}
                          className="w-full card px-2.5 py-1.5 text-[12.5px] outline-none font-mono"
                        />
                      </div>
                      <label className="text-[10.5px] text-text-faint block mb-1">Tallas</label>
                      <div className="flex flex-wrap gap-2 mb-2">
                        {tallasOrdenDeLaOrdenSeleccionada.map((t) => (
                          <div key={t} className="flex flex-col items-center">
                            <span className="text-[9.5px] text-text-faint mb-0.5">{t}</span>
                            <input
                              value={cajaEditTallas[t] ?? ""}
                              onChange={(e) => {
                                const v = e.target.value;
                                setCajaEditTallas((prev) => {
                                  const nuevo = { ...prev };
                                  if (v === "" || Number(v) === 0) delete nuevo[t];
                                  else nuevo[t] = Number(v);
                                  return nuevo;
                                });
                              }}
                              type="number"
                              className="w-[48px] card px-1 py-1 text-[11.5px] outline-none text-center"
                            />
                          </div>
                        ))}
                      </div>
                      <div className="flex gap-2 justify-end">
                        <button
                          onClick={() => setCajaEditId(null)}
                          className="btn-secondary text-[11.5px] font-semibold px-3 py-1.5 rounded-lg"
                        >
                          Cancelar
                        </button>
                        <button
                          onClick={guardarEdicionCaja}
                          className="btn-primary text-[11.5px] font-semibold px-3 py-1.5 rounded-lg"
                        >
                          Guardar
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div
                      key={reg.id}
                      className="grid grid-cols-[110px_1fr_130px] gap-2 px-3 py-2 rounded-md bg-white/[0.03] items-center text-[12px]"
                    >
                      <span className="font-mono">{reg.caja}</span>
                      <span className="text-text-dim font-mono text-[11.5px]">
                        {formatoTallas(reg.tallas_detalle)}
                      </span>
                      <span className="flex items-center justify-end gap-2">
                        <button
                          onClick={() => abrirEditarCaja(reg)}
                          className="text-[11px] px-2 py-1 rounded-md bg-accent/[0.15] text-[#c4b8ff] hover:bg-accent/[0.25]"
                        >
                          Editar
                        </button>
                        <button
                          onClick={() => setCajaAEliminarId(reg.id)}
                          className="text-[11px] px-2 py-1 rounded-md bg-red/[0.15] text-[#fca5a5] hover:bg-red/[0.25]"
                        >
                          Eliminar
                        </button>
                      </span>
                    </div>
                  )
                )}
              </div>
            )}

            <p className="text-[10.5px] text-text-faint mt-2">
              Al editar o eliminar una caja, el total del código se recalcula automáticamente.
            </p>

            <div className="flex justify-end mt-3">
              <button
                onClick={() => setItemRevisarId(null)}
                className="btn-secondary text-[13px] font-semibold px-4 py-2 rounded-lg"
              >
                Cerrar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Unificar dos códigos que son el mismo producto */}
      {showUnificar && itemEnRevision && (
        <div className="fixed inset-0 bg-black/70 flex items-start justify-center z-[80] p-4 overflow-y-auto">
          <div className="card w-full max-w-[520px] my-6 p-6">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-[16px] font-semibold">Unificar códigos</h2>
              <button onClick={() => setShowUnificar(false)} className="text-text-faint hover:text-text">
                <X size={18} />
              </button>
            </div>
            <p className="text-[12px] text-text-dim mb-4">
              Úsalo cuando el proveedor mandó el mismo producto con otro código (por ejemplo, para
              completar un faltante). Busca ese otro código dentro de esta orden y elige cuál de los
              dos se queda como el código principal — el otro se fusiona dentro de él y desaparece.
            </p>

            {errorMsg && (
              <div className="mb-3 px-3 py-2 rounded-lg bg-red/10 border border-red/20 text-[12px] text-[#fca5a5]">
                {errorMsg}
              </div>
            )}

            {!codigoSecundarioId ? (
              <>
                <label className="text-[11.5px] text-text-faint block mb-1">
                  Busca el otro código (por código o descripción)
                </label>
                <input
                  value={busquedaUnificar}
                  onChange={(e) => setBusquedaUnificar(e.target.value)}
                  placeholder="Ej. AS1, o parte de la descripción…"
                  autoFocus
                  className="w-full card px-3 py-2 text-[13px] outline-none font-mono mb-2"
                />
                {busquedaUnificar.trim() && (
                  <div className="flex flex-col gap-1.5 max-h-[240px] overflow-y-auto">
                    {candidatosUnificar.length === 0 ? (
                      <p className="text-[12px] text-text-faint px-1 py-2">
                        Ningún código de esta orden coincide con la búsqueda.
                      </p>
                    ) : (
                      candidatosUnificar.map((c) => (
                        <button
                          key={c.id}
                          onClick={() => setCodigoSecundarioId(c.id)}
                          className="flex items-center justify-between px-3 py-2 rounded-lg bg-white/[0.03] hover:bg-white/[0.06] text-left"
                        >
                          <span>
                            <span className="font-medium text-[12.5px]">{c.codigo}</span>
                            <span className="text-[11px] text-text-faint ml-2">{c.descripcion}</span>
                          </span>
                          <span className="text-[11px] text-text-faint">
                            {c.cantidad_contada}/{c.cantidad_factura}
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                )}
              </>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-3 mb-4">
                  <div className="card p-3 bg-white/[0.02]">
                    <p className="text-[10px] text-text-faint mb-1">Código actual</p>
                    <p className="text-[13px] font-semibold">{itemEnRevision.codigo}</p>
                    <p className="text-[11px] text-text-dim">
                      Factura {itemEnRevision.cantidad_factura} · Contado {itemEnRevision.cantidad_contada}
                    </p>
                  </div>
                  <div className="card p-3 bg-white/[0.02]">
                    <p className="text-[10px] text-text-faint mb-1">Código a unir</p>
                    <p className="text-[13px] font-semibold">{codigoSecundario?.codigo}</p>
                    <p className="text-[11px] text-text-dim">
                      Factura {codigoSecundario?.cantidad_factura} · Contado{" "}
                      {codigoSecundario?.cantidad_contada}
                    </p>
                  </div>
                </div>

                <label className="text-[11.5px] text-text-faint block mb-1.5">
                  ¿Cuál de los dos se queda como el código principal?
                </label>
                <div className="flex gap-2 mb-4">
                  <button
                    onClick={() => setPrincipalElegido("actual")}
                    className={`flex-1 px-3 py-2 rounded-lg border text-[12.5px] font-medium ${
                      principalElegido === "actual"
                        ? "bg-accent/[0.2] text-[#c4b8ff] border-accent-2/40"
                        : "bg-white/[0.03] text-text-dim border-border"
                    }`}
                  >
                    {itemEnRevision.codigo}
                  </button>
                  <button
                    onClick={() => setPrincipalElegido("otro")}
                    className={`flex-1 px-3 py-2 rounded-lg border text-[12.5px] font-medium ${
                      principalElegido === "otro"
                        ? "bg-accent/[0.2] text-[#c4b8ff] border-accent-2/40"
                        : "bg-white/[0.03] text-text-dim border-border"
                    }`}
                  >
                    {codigoSecundario?.codigo}
                  </button>
                </div>

                <p className="text-[11px] text-[#fbbf24] mb-4">
                  ⚠ El código que NO elijas se eliminará; sus cajas, tallas y variantes se sumarán
                  al Contado del que elijas como principal (la Cantidad de Factura del principal se
                  mantiene tal cual, no se suma). Esta acción no se puede deshacer.
                </p>

                <div className="flex gap-2 justify-end">
                  <button
                    onClick={() => setCodigoSecundarioId(null)}
                    className="btn-secondary text-[13px] font-semibold px-4 py-2 rounded-lg"
                  >
                    ← Elegir otro código
                  </button>
                  <button
                    onClick={confirmarUnificar}
                    disabled={unificando}
                    className="btn-primary text-[13px] font-semibold px-4 py-2 rounded-lg disabled:opacity-50"
                  >
                    {unificando ? "Unificando…" : "Confirmar unión"}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      <ConfirmModal
        abierto={cajaAEliminarId !== null}
        titulo="¿Eliminar esta caja?"
        mensaje="Se eliminará el registro de esta caja y el total del código se recalculará sin ella."
        onConfirmar={confirmarEliminarCaja}
        onCancelar={() => setCajaAEliminarId(null)}
      />

      {/* Impresión rápida: etiquetas del palet elegido, caja por caja, para
          que el operario las imprima en orden sin perderse. */}
      {showImpresionRapida && (
        <div className="fixed inset-0 bg-black/60 flex items-start justify-center z-[70] p-4 overflow-y-auto">
          <div className="card w-full max-w-[480px] my-6 p-0 flex flex-col max-h-[calc(100vh-48px)] overflow-hidden">
            <div className="shrink-0 px-5 pt-5 pb-4 border-b border-border">
              <div className="flex items-center justify-between mb-1">
                <h2 className="text-[17px] font-semibold">Palet {paletSeleccionado} — Etiquetas</h2>
                <button onClick={() => setShowImpresionRapida(false)} className="text-text-faint hover:text-text">
                  <X size={18} />
                </button>
              </div>
              <p className="text-[11.5px] text-text-faint mb-3">
                {[resumenImpresionRapida.marca, resumenImpresionRapida.rangoCajas, resumenImpresionRapida.pais]
                  .filter(Boolean)
                  .join(" · ") || "—"}
              </p>
              <div className="h-[7px] rounded-full bg-white/[0.06] overflow-hidden mb-2">
                <div
                  className="h-full rounded-full bg-[#7c6cf0] transition-all"
                  style={{ width: `${resumenImpresionRapida.pct}%` }}
                />
              </div>
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11.5px] text-text-dim">
                  <b>{resumenImpresionRapida.hechos}</b> / <b>{resumenImpresionRapida.totalFilas}</b> renglones ·{" "}
                  <b>{resumenImpresionRapida.etiquetasHechas.toLocaleString("es-EC")}</b> etiquetas hechas
                </p>
                <button
                  onClick={reiniciarImpresionRapida}
                  className="shrink-0 text-[11px] px-2.5 py-1 rounded-full card text-text-faint hover:text-text"
                >
                  Reiniciar
                </button>
              </div>
            </div>

            <div className="overflow-y-auto px-5 py-4 flex-1">
              {gruposImpresionRapida.length === 0 ? (
                <p className="text-[12.5px] text-text-faint text-center py-10">
                  Este palet todavía no tiene cajas con información cargada.
                </p>
              ) : (
                gruposImpresionRapida.map((grupo) => {
                  const totalCaja = grupo.items.reduce((a, f) => a + f.cantidad, 0);
                  return (
                    <div key={grupo.numeroCaja} className="mb-5">
                      <div className="flex items-baseline gap-2 mb-2 px-0.5">
                        <span className="text-[13.5px] font-bold">Caja {grupo.numeroCaja}</span>
                        <span className="text-[11px] text-text-faint">
                          {totalCaja.toLocaleString("es-EC")} etiquetas · {grupo.items.length}{" "}
                          {grupo.items.length > 1 ? "códigos" : "código"}
                        </span>
                      </div>
                      <div className="flex flex-col gap-2">
                        {grupo.items.map((f) => (
                          <button
                            key={f.key}
                            type="button"
                            onClick={() => toggleImpresoRapida(f)}
                            className={`w-full text-left flex items-start gap-3 rounded-xl border p-3 transition-colors ${
                              f.yaImpreso ? "bg-green/[0.1] border-green/30" : "card hover:bg-white/[0.04]"
                            }`}
                          >
                            <span
                              className={`shrink-0 w-[22px] h-[22px] rounded-[7px] border-2 flex items-center justify-center mt-0.5 ${
                                f.yaImpreso ? "bg-[#22c55e] border-[#22c55e] text-white" : "border-white/20 text-transparent"
                              }`}
                            >
                              <Check size={14} />
                            </span>
                            <span className="flex-1 min-w-0">
                              <span className="flex items-baseline gap-2 flex-wrap">
                                <span className={`font-bold text-[14px] ${f.yaImpreso ? "line-through text-text-faint" : ""}`}>
                                  {f.codigo}
                                </span>
                                <span className="text-[11.5px] text-text-faint">{f.descripcion}</span>
                              </span>
                              <span className="block text-[12px] mt-0.5 text-text-dim">{f.composicion ?? "—"}</span>
                              <span className="inline-block mt-1.5 text-[11px] text-text-faint bg-white/[0.05] px-2 py-0.5 rounded-md">
                                {f.tallasTexto}
                              </span>
                              {f.notaDividido && (
                                <span className="block mt-1.5 text-[10.5px] text-amber bg-amber/[0.12] px-2 py-1 rounded-md">
                                  ⚠ {f.notaDividido}
                                </span>
                              )}
                              {f.notaVariante && (
                                <span className="block mt-1.5 text-[10.5px] text-amber bg-amber/[0.12] px-2 py-1 rounded-md">
                                  ⚠ Otro color del mismo código en esta caja — carga el que falte
                                </span>
                              )}
                              {f.alertaFactura && (
                                <span className="block mt-1.5 text-[10.5px] font-semibold text-[#fca5a5] bg-red/[0.12] px-2 py-1 rounded-md">
                                  ⚠ La factura de este código no cuadra con lo contado — revisa antes de imprimir
                                </span>
                              )}
                            </span>
                            <span className="shrink-0 text-right">
                              <span className="block text-[20px] font-extrabold leading-none">{f.cantidad}</span>
                              <span className="block text-[9px] text-text-faint uppercase mt-0.5 tracking-wide">etiq.</span>
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            <div className="shrink-0 px-5 py-3 border-t border-border text-[10.5px] text-text-faint text-center">
              Toca cada renglón al terminarlo (imprimir → armar juego → amarrar) · Total del palet:{" "}
              <b>{resumenImpresionRapida.totalEtiquetas.toLocaleString("es-EC")} etiquetas</b> en{" "}
              {gruposImpresionRapida.length} {gruposImpresionRapida.length === 1 ? "caja" : "cajas"}.
            </div>
          </div>
        </div>
      )}

      <Toast mensaje={toast} onCerrar={() => setToast(null)} />
    </div>
  );
}
