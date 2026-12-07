"use client";

import { useEffect, useState, useCallback, useMemo } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { Sidebar } from "@/components/Sidebar";
import { Topbar } from "@/components/Topbar";
import { createClient } from "@/lib/supabase-browser";
import {
  ArrowLeft, Package, Building2, Plus, Upload, Trash2, RefreshCw, X, Users, BarChart3, FileText,
  Check, HelpCircle, Pencil, History, Layers,
} from "lucide-react";
import { ConfirmModal, Toast } from "@/components/Feedback";
import { BuscadorCatalogo } from "@/components/BuscadorCatalogo";
import * as XLSX from "xlsx";

export const dynamic = "force-dynamic";

type EtqOrden = {
  id: string; numero_etq: string; origen: "etyecu" | "externo";
  cliente_nombre: string | null; tipo_producto: string | null;
  estado: string; observaciones: string | null; fecha: string;
  concluida_en: string | null;
  tallas: string[] | null;
  proveedor_factura: string | null;
  bodega_proceso: string | null;
  reglamento_tecnico: string | null;
  supervisora: string | null;
  producto_informe: string | null;
  // Datos de contacto del cliente (para la cabecera del informe): pueden venir
  // del cliente de etiquetado externo, o del cliente de la orden DAP (ETYECU)
  ruc_cliente: string | null;
  direccion_cliente: string | null;
};

type Item = {
  id: string;
  palet: string | null;
  codigo: string | null;
  descripcion: string | null;
  marca: string | null;
  color: string | null;
  composicion: string | null;
  pais: string | null;
  tienda: string | null;
  tallas: string | null;
  tallas_detalle: Record<string, number> | null;
  cajas: string | null;
  cantidad_contada: number;
  cantidad_factura: number;
  tipo_etiqueta: string | null;
  novedad: string | null;
  tiene_codigo: boolean | null;
  tiene_talla: boolean | null;
  codigo_nuevo: boolean | null;
  inen_marquilla: "inen" | "marquilla" | null;
};

const TALLAS_ROPA = ["XS", "S", "M", "L", "XL", "XXL"];
const TALLAS_CALZADO = ["35", "36", "37", "38", "39", "40", "41", "42", "43", "44", "45", "46"];

type Mesa = {
  id: string;
  nombre: string;
  integrantes: string[] | null;
  activa: boolean;
};

type Variante = {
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
  inen_marquilla: "inen" | "marquilla" | null;
};

// Un registro de etq_variantes_historial: qué se hizo (creó/editó/eliminó)
// a una variante, con los valores de antes y después, para poder auditar
// si alguien pregunta por qué cambió un total.
type HistorialVarianteEntry = {
  id: string;
  variante_id: string | null;
  accion: "creada" | "editada" | "eliminada";
  valores_antes: Record<string, unknown> | null;
  valores_despues: Record<string, unknown> | null;
  mesa_id: string | null;
  creado_en: string;
};

// Snapshots usados por los "deshacer" (Ctrl+Z) de cada modal: cada uno
// guarda TODOS los campos de su formulario en un momento dado, para poder
// restaurarlos completos de un solo golpe, en el orden en que se fueron
// cambiando durante esa sesión del modal.
type SnapshotCodigo = {
  fPalet: string; fCodigo: string; fDescripcion: string; fMarca: string; fColor: string;
  fComposicion: string; fPais: string; fTienda: string; fCajas: string; fFactura: string;
  fTipoEtiqueta: string; fNovedad: string; fTallas: Record<string, number>;
  fTieneCodigo: boolean | null; fTieneTalla: boolean | null; fCodigoNuevo: boolean;
  fInenMarquilla: "inen" | "marquilla" | null;
};

type SnapshotVariante = {
  vPalet: string; vColor: string; vComposicion: string; vPais: string; vCajas: string;
  vTallas: Record<string, number>; vTieneCodigo: boolean | null; vTieneTalla: boolean | null;
  vCodigoNuevo: boolean; vInenMarquilla: "inen" | "marquilla" | null;
};

type SnapshotTallas = {
  cajaNuevaTallas: string;
  tallasNuevas: Record<string, number>;
  paletCajaNueva: string;
};

// Suma lo que está dentro de paréntesis: "164(24) 165(24)" -> 48
// También maneja rangos de calzado "179 A 182(96)" -> 96
function sumarCajas(texto: string | null | undefined): number {
  if (!texto) return 0;
  const nums = String(texto).match(/\((\d+)\)/g);
  if (!nums) return 0;
  return nums.reduce((a, n) => a + Number(n.replace(/[()]/g, "")), 0);
}

// Suma las cantidades del desglose por talla
function sumarTallas(detalle: Record<string, number> | null | undefined): number {
  if (!detalle) return 0;
  return Object.values(detalle).reduce((a, n) => a + Number(n || 0), 0);
}

// Descompone el texto de cajas en sus cajas físicas individuales, con la
// cantidad de cada una: "160(6) 162(42)" -> [{caja:"160(6)", numeroCaja:"160",
// cantidad:6}, {caja:"162(42)", numeroCaja:"162", cantidad:42}].
function extraerCajasIndividuales(
  cajasTexto: string | null | undefined
): { caja: string; numeroCaja: string; cantidad: number }[] {
  if (!cajasTexto) return [];
  const tokens = cajasTexto.match(/\d+\s*A\s*\d+\s*\(\d+\)|\d+\s*\(\d+\)/gi) ?? [];
  return tokens
    .map((t) => ({
      caja: t.trim(),
      numeroCaja: t.match(/\d+/)?.[0] ?? "",
      cantidad: sumarCajas(t),
    }))
    .filter((c) => c.numeroCaja);
}

// Reparte un desglose de tallas entre varias cajas físicas, proporcional a
// la cantidad de cada una — es el mismo criterio que se usa para corregir a
// mano un código cuyas tallas se cargaron todas juntas en vez de caja por
// caja (ej. 78 unidades en S/M/L repartidas entre una caja de 60 y una de
// 18: a la de 60 le toca 60/78 de cada talla, a la de 18 el resto). La
// última caja se lleva el residuo de cada talla para que la suma por talla
// siempre cuadre exacto, aunque el reparto no sea perfectamente divisible.
function repartirTallasPorCaja(
  tallas: Record<string, number>,
  cajas: { caja: string; numeroCaja: string; cantidad: number }[]
): { caja: string; numeroCaja: string; tallas: Record<string, number> }[] {
  const totalCajas = cajas.reduce((acc, c) => acc + c.cantidad, 0);
  if (totalCajas === 0 || cajas.length === 0) return [];
  const resultado = cajas.map((c) => ({ caja: c.caja, numeroCaja: c.numeroCaja, tallas: {} as Record<string, number> }));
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

// Orden lógico conocido de tallas de ropa. JSONB de Postgres NO garantiza
// conservar el orden en que se ingresaron las claves de un objeto — por
// eso las tallas podían verse mezcladas (ej. "L M S" en vez de "S M L",
// aunque se hubieran escrito en ese orden). Se ordena explícitamente según
// esta secuencia conocida; cualquier talla que no esté en la lista
// (numeración de calzado, tallas especiales, etc.) se ordena numérica o
// alfabéticamente como respaldo.
const ORDEN_TALLAS = ["XXS", "XS", "S", "M", "L", "XL", "XXL", "XXXL", "3XL", "4XL"];

function ordenarClavesDeTallas(claves: string[]): string[] {
  return [...claves].sort((a, b) => {
    const ia = ORDEN_TALLAS.indexOf(a.toUpperCase());
    const ib = ORDEN_TALLAS.indexOf(b.toUpperCase());
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    const na = Number(a);
    const nb = Number(b);
    if (!isNaN(na) && !isNaN(nb)) return na - nb;
    return a.localeCompare(b);
  });
}

// Extrae la "categoría" de una descripción tomando su primera palabra útil:
// se salta números/medidas sueltas (ej. "7", "5") y abreviaturas técnicas
// con barra (ej. "W/LINER", "W/CUT"), para que "7\" STRETCH WOVEN SHORT..."
// agrupe como "STRETCH" y no como "7" o "W/LINER". Así, por ejemplo,
// "BLUSA KIMONO", "BLUSA LARGA" y "BLUSA" se agrupan todas bajo "BLUSA".
function categoriaDeDescripcion(descripcion: string): string {
  const palabras = descripcion.trim().split(/\s+/);
  for (const p of palabras) {
    const limpio = p.replace(/^[()"'.,;:]+|[()"'.,;:]+$/g, "");
    if (limpio.length === 0) continue;
    if (/^\d+$/.test(limpio)) continue; // solo dígitos (medidas: 7, 5...)
    if (/^W\//i.test(limpio)) continue; // abreviaturas técnicas: W/LINER, W/CUT...
    if (limpio.length === 1 && p.endsWith(".")) continue; // inicial/abreviatura: "F.", "N."...
    return limpio.toUpperCase();
  }
  return (palabras[0] ?? "SIN CATEGORÍA").toUpperCase();
}

// Botón de 3 estados: null (gris, sin definir) -> true (verde, Sí) -> false
// (rojo, No) -> vuelve a null. Un clic avanza al siguiente estado.
function BotonTresEstados({
  label,
  valor,
  onChange,
}: {
  label: string;
  valor: boolean | null;
  onChange: (v: boolean | null) => void;
}) {
  function siguienteEstado() {
    if (valor === null) onChange(true);
    else if (valor === true) onChange(false);
    else onChange(null);
  }

  const estilos =
    valor === true
      ? "bg-green/[0.18] text-[#6ee7b7] border-green/30"
      : valor === false
      ? "bg-red/[0.18] text-[#fca5a5] border-red/30"
      : "bg-white/[0.04] text-text-faint border-border";

  return (
    <button
      type="button"
      onClick={siguienteEstado}
      className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[11.5px] font-medium transition-colors ${estilos}`}
      title="Clic para cambiar: sin definir → Sí → No"
    >
      {valor === true ? <Check size={13} /> : valor === false ? <X size={13} /> : <HelpCircle size={13} />}
      {label}
    </button>
  );
}

// Botón de 3 estados para Inen/Marquilla: gris (sin definir) -> amarillo
// (Inen) -> rojo (Marquilla) -> vuelve a gris. A diferencia de
// BotonTresEstados, aquí no es un Sí/No sino dos opciones mutuamente
// excluyentes (o es Inen, o es Marquilla, o no se ha definido).
function BotonInenMarquilla({
  valor,
  onChange,
}: {
  valor: "inen" | "marquilla" | null;
  onChange: (v: "inen" | "marquilla" | null) => void;
}) {
  function siguienteEstado() {
    if (valor === null) onChange("inen");
    else if (valor === "inen") onChange("marquilla");
    else onChange(null);
  }

  const estilos =
    valor === "inen"
      ? "bg-amber/[0.18] text-[#fbbf24] border-amber/30"
      : valor === "marquilla"
      ? "bg-red/[0.18] text-[#fca5a5] border-red/30"
      : "bg-white/[0.04] text-text-faint border-border";

  const texto = valor === "inen" ? "Inen" : valor === "marquilla" ? "Marquilla" : "Inen/Marquilla";

  return (
    <button
      type="button"
      onClick={siguienteEstado}
      className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[11.5px] font-medium transition-colors ${estilos}`}
      title="Clic para cambiar: sin definir → Inen → Marquilla"
    >
      {valor === "inen" || valor === "marquilla" ? <Check size={13} /> : <HelpCircle size={13} />}
      {texto}
    </button>
  );
}

// Buscador con autocompletado contra un catálogo normalizado (Composición,
// Marca, etc.) — evita que un mismo valor se escriba de muchas formas
// distintas (ej. "100% Poliéster" vs "10O %poliester"), que era lo que hacía
// inútil el filtro al imprimir. Si el texto escrito no existe en el catálogo,
// muestra un botón para agregarlo de una vez, sin bloquear la captura.
// Multiplica los valores YA escritos en las tallas por un factor (×2, ×3,
// ×4...) — útil cuando se captura la primera caja y las siguientes son
// iguales en la misma proporción, sin tener que reescribir cada talla a
// mano. Pide confirmación antes de aplicar; si te arrepientes, el botón
// "↩ Deshacer" general del formulario (arriba del modal) revierte esto
// igual que cualquier otro cambio.
function MultiplicadorTallas({
  tallas,
  onAplicar,
}: {
  tallas: Record<string, number>;
  onAplicar: (nuevo: Record<string, number>) => void;
}) {
  const hayValores = Object.keys(tallas).length > 0;

  function multiplicarPor(factor: number) {
    const nuevo: Record<string, number> = {};
    Object.entries(tallas).forEach(([talla, cant]) => {
      nuevo[talla] = Math.round(Number(cant || 0) * factor);
    });
    onAplicar(nuevo);
  }

  if (!hayValores) return null;

  return (
    <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
      <span className="text-[10.5px] text-text-faint">Multiplicar por:</span>
      {[2, 3, 4, 5].map((factor) => (
        <button
          key={factor}
          type="button"
          onClick={() => {
            if (confirm(`¿Multiplicar todas las tallas actuales por ${factor}?`)) {
              multiplicarPor(factor);
            }
          }}
          className="px-2 py-0.5 rounded-md bg-accent/[0.12] text-[#c4b8ff] text-[11px] font-medium hover:bg-accent/[0.22]"
        >
          ×{factor}
        </button>
      ))}
    </div>
  );
}

// Botón + input inline para agregar una talla que no está en la lista
// configurada de la orden, sin tener que salir a reconfigurar todo. Al
// confirmar, la talla queda disponible de inmediato en el formulario
// actual (útil sobre todo para calzado, donde a veces aparece una
// numeración puntual que no estaba prevista).
function BotonNuevaTalla({ onAgregar }: { onAgregar: (talla: string) => void }) {
  const [abierto, setAbierto] = useState(false);
  const [valor, setValor] = useState("");

  if (!abierto) {
    return (
      <button
        type="button"
        onClick={() => setAbierto(true)}
        className="flex flex-col items-center justify-end h-full text-[10px] text-[#c4b8ff] hover:underline px-1"
      >
        + Nueva talla
      </button>
    );
  }

  return (
    <div className="flex flex-col items-center">
      <span className="text-[10px] text-text-faint mb-0.5">Nueva</span>
      <div className="flex gap-1">
        <input
          value={valor}
          onChange={(e) => setValor(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && valor.trim()) {
              onAgregar(valor.trim());
              setValor("");
              setAbierto(false);
            }
            if (e.key === "Escape") setAbierto(false);
          }}
          autoFocus
          placeholder="ej. 45.5"
          className="w-[60px] card px-1.5 py-1.5 text-[11px] outline-none text-center"
        />
      </div>
    </div>
  );
}

// Check de 2 estados: false (gris, sin marcar) -> true (verde, Sí) -> false.
// Se usa para "Código Nuevo", que a diferencia de Tiene Código/Tiene Talla
// no necesita un tercer estado "No" — solo importa marcarlo cuando aplica.
function CheckDosEstados({
  label,
  valor,
  onChange,
}: {
  label: string;
  valor: boolean;
  onChange: (v: boolean) => void;
}) {
  const estilos = valor
    ? "bg-green/[0.18] text-[#6ee7b7] border-green/30"
    : "bg-white/[0.04] text-text-faint border-border";

  return (
    <button
      type="button"
      onClick={() => onChange(!valor)}
      className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[11.5px] font-medium transition-colors ${estilos}`}
      title="Clic para marcar/desmarcar"
    >
      {valor ? <Check size={13} /> : <HelpCircle size={13} />}
      {label}
    </button>
  );
}

export default function DetalleEtiquetadoPage() {
  const supabase = createClient();
  const params = useParams();
  const id = params?.id as string;

  const [orden, setOrden] = useState<EtqOrden | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [variantes, setVariantes] = useState<Variante[]>([]);
  const [itemExpandidoId, setItemExpandidoId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [avisoExcel, setAvisoExcel] = useState<string | null>(null);

  // Barra de captura rápida (código -> caja -> enter)
  const [qCodigo, setQCodigo] = useState("");
  const [qCaja, setQCaja] = useState("");
  const [capturandoRapido, setCapturandoRapido] = useState(false);
  const [sugerencias, setSugerencias] = useState<Item[]>([]);
  const [flashId, setFlashId] = useState<string | null>(null);

  const [showForm, setShowForm] = useState(false);
  const [editId, setEditId] = useState<string | undefined>();
  const [fPalet, setFPalet] = useState("");
  const [fCodigo, setFCodigo] = useState("");
  const [fDescripcion, setFDescripcion] = useState("");
  const [fMarca, setFMarca] = useState("");
  const [fColor, setFColor] = useState("");
  const [fComposicion, setFComposicion] = useState("");
  const [fPais, setFPais] = useState("");
  const [fTienda, setFTienda] = useState("");
  const [fCajas, setFCajas] = useState("");
  const [fFactura, setFFactura] = useState("");
  const [fTipoEtiqueta, setFTipoEtiqueta] = useState("COSIDO");
  const [fNovedad, setFNovedad] = useState("");
  const [fTallas, setFTallas] = useState<Record<string, number>>({});
  const [fTieneCodigo, setFTieneCodigo] = useState<boolean | null>(null);
  const [fTieneTalla, setFTieneTalla] = useState<boolean | null>(null);
  const [fCodigoNuevo, setFCodigoNuevo] = useState(false);
  const [fInenMarquilla, setFInenMarquilla] = useState<"inen" | "marquilla" | null>(null);
  // Historial de TODOS los campos de este formulario durante la sesión
  // actual (se resetea al abrir o guardar), para poder deshacer (como
  // Ctrl+Z) cualquier cambio, no solo el de "Cajas".
  const [historialForm, setHistorialForm] = useState<SnapshotCodigo[]>([]);

  // Modal "Agregar tallas": suma tallas de una caja NUEVA al total existente
  // del código, sin tener que recalcular a mano lo que ya había.
  const [showAgregarTallas, setShowAgregarTallas] = useState(false);
  const [itemAgregarTallas, setItemAgregarTallas] = useState<Item | null>(null);
  const [cajaNuevaTallas, setCajaNuevaTallas] = useState("");
  const [tallasNuevas, setTallasNuevas] = useState<Record<string, number>>({});
  // Palet de la caja puntual que se está agregando/corrigiendo — solo hace
  // falta llenarlo cuando ese código tiene cajas repartidas en MÁS de un
  // palet (ej. tras unificar dos códigos que venían de palets distintos);
  // si se deja vacío, esa caja queda con el palet general del código.
  const [paletCajaNueva, setPaletCajaNueva] = useState("");
  // Historial de TODOS los campos de este modal, para el "↩ Deshacer" general.
  const [historialTallas, setHistorialTallas] = useState<SnapshotTallas[]>([]);

  // Modal "+ Variante": agrega una variante de color/composición distinta
  // del mismo código, sin descuadrar el total contra factura.
  const [showAgregarVariante, setShowAgregarVariante] = useState(false);
  const [itemVarianteId, setItemVarianteId] = useState<string | null>(null);
  const [vPalet, setVPalet] = useState("");
  const [vColor, setVColor] = useState("");
  const [vComposicion, setVComposicion] = useState("");
  const [vPais, setVPais] = useState("");
  const [vCajas, setVCajas] = useState("");
  const [vTallas, setVTallas] = useState<Record<string, number>>({});
  const [vTieneCodigo, setVTieneCodigo] = useState<boolean | null>(null);
  const [vTieneTalla, setVTieneTalla] = useState<boolean | null>(null);
  const [vCodigoNuevo, setVCodigoNuevo] = useState(false);
  const [vInenMarquilla, setVInenMarquilla] = useState<"inen" | "marquilla" | null>(null);
  // Historial de TODOS los campos de este modal, para el "↩ Deshacer" general.
  const [historialVariante, setHistorialVariante] = useState<SnapshotVariante[]>([]);

  // Modal "Editar variante": corrige una variante ya creada (palet, color,
  // composición, cajas, tallas, impresión). Al guardar se reemplaza la caja
  // vieja de esta variante dentro del total del código padre (no se suma
  // de nuevo) y queda un registro en etq_variantes_historial para poder
  // auditar qué cambió.
  const [showEditarVariante, setShowEditarVariante] = useState(false);
  const [itemEditarVarianteId, setItemEditarVarianteId] = useState<string | null>(null);
  const [varianteEditId, setVarianteEditId] = useState<string | null>(null);
  const [edvPalet, setEdvPalet] = useState("");
  const [edvColor, setEdvColor] = useState("");
  const [edvComposicion, setEdvComposicion] = useState("");
  const [edvPais, setEdvPais] = useState("");
  const [edvCajas, setEdvCajas] = useState("");
  const [edvTallas, setEdvTallas] = useState<Record<string, number>>({});
  const [edvTieneCodigo, setEdvTieneCodigo] = useState<boolean | null>(null);
  const [edvTieneTalla, setEdvTieneTalla] = useState<boolean | null>(null);
  const [edvCodigoNuevo, setEdvCodigoNuevo] = useState(false);
  const [edvInenMarquilla, setEdvInenMarquilla] = useState<"inen" | "marquilla" | null>(null);
  const [historialEditarVariante, setHistorialEditarVariante] = useState<SnapshotVariante[]>([]);

  // Variante marcada para eliminar (con su código padre, para el mensaje de
  // confirmación) y el modal con el historial de cambios de variantes.
  const [varianteAEliminar, setVarianteAEliminar] = useState<{ item: Item; variante: Variante } | null>(null);
  const [showHistorialVariantes, setShowHistorialVariantes] = useState(false);
  const [itemHistorialId, setItemHistorialId] = useState<string | null>(null);
  const [historialVariantesCargado, setHistorialVariantesCargado] = useState<HistorialVarianteEntry[]>([]);

  // Configuración de tallas de la orden
  const [showTallasConfig, setShowTallasConfig] = useState(false);

  // Datos del informe final (proveedor/factura, bodega, reglamento, supervisora)
  const [showDatosInforme, setShowDatosInforme] = useState(false);
  const [fProveedorFactura, setFProveedorFactura] = useState("");
  const [fBodegaProceso, setFBodegaProceso] = useState("");
  const [fReglamento, setFReglamento] = useState("");
  const [fSupervisora, setFSupervisora] = useState("");
  const [fProductoInforme, setFProductoInforme] = useState("");
  const [showInforme, setShowInforme] = useState(false);
  // Tres formatos de Informe Final: General (el de siempre), Básico (igual
  // pero solo Descripción + Total de etiquetas) y Licores (formato propio
  // para vinos/licores, con fotos de "novedades encontradas").
  const [formatoInforme, setFormatoInforme] = useState<"general" | "basico" | "licores">("general");
  const [showMenuInforme, setShowMenuInforme] = useState(false);
  const [showGestionFotosLicores, setShowGestionFotosLicores] = useState(false);
  const [fotosLicores, setFotosLicores] = useState<{ id: string; foto_url: string }[]>([]);
  const [subiendoFotoLicores, setSubiendoFotoLicores] = useState(false);
  const [tallasOrden, setTallasOrden] = useState<string[]>([]);
  const [tallasInput, setTallasInput] = useState("");

  // Mesas del día y mesa activa para capturar
  const [mesas, setMesas] = useState<Mesa[]>([]);
  const [mesaActivaId, setMesaActivaId] = useState<string>("");
  const [showMesas, setShowMesas] = useState(false);
  const [nuevaMesaNombre, setNuevaMesaNombre] = useState("");
  const [nuevaMesaIntegrantes, setNuevaMesaIntegrantes] = useState("");
  // Edición de una mesa existente (nombre / integrantes), inline en la lista.
  const [mesaEditId, setMesaEditId] = useState<string | null>(null);
  const [editMesaNombre, setEditMesaNombre] = useState("");
  const [editMesaIntegrantes, setEditMesaIntegrantes] = useState("");

  // Fase de trabajo activa (inventario vs etiquetado). Se adjunta a cada
  // movimiento registrado, para que los reportes puedan medir por separado
  // cuánto tiempo llevó cada fase. Se recuerda por navegador (localStorage)
  // para no tener que reelegirla en cada recarga.
  const [faseActiva, setFaseActiva] = useState<"inventario" | "etiquetado">("inventario");
  useEffect(() => {
    try {
      const guardada = localStorage.getItem("etq_fase_activa");
      // eslint-disable-next-line react-hooks/set-state-in-effect -- se lee tras montar para no romper la hidratación SSR
      if (guardada === "inventario" || guardada === "etiquetado") setFaseActiva(guardada);
    } catch {
      /* localStorage no disponible: se queda con el valor por defecto */
    }
  }, []);
  function cambiarFase(f: "inventario" | "etiquetado") {
    setFaseActiva(f);
    try {
      localStorage.setItem("etq_fase_activa", f);
    } catch {
      /* sin persistencia si localStorage falla */
    }
  }

  // Concluir / reabrir la orden (registra concluida_en para medir el tiempo
  // total del proceso en los reportes)
  const [showConcluir, setShowConcluir] = useState(false);
  const [concluyendo, setConcluyendo] = useState(false);

  const [aEliminar, setAEliminar] = useState<string | null>(null);

  // Catálogo de composiciones normalizado — global, no depende de la
  // orden (las composiciones se repiten entre distintas cargas/clientes).
  const [catalogoComposiciones, setCatalogoComposiciones] = useState<string[]>([]);

  const cargarCatalogoComposiciones = useCallback(async () => {
    const { data } = await supabase
      .from("etq_composiciones_catalogo")
      .select("composicion")
      .order("composicion");
    setCatalogoComposiciones((data ?? []).map((d: { composicion: string }) => d.composicion));
  }, [supabase]);

  useEffect(() => {
    cargarCatalogoComposiciones();
  }, [cargarCatalogoComposiciones]);

  // Agrega una composición nueva al catálogo (si no existe ya) — para
  // cuando alguien escribe algo que no está en la lista, sin bloquear su
  // trabajo: se agrega de una vez y queda disponible para la próxima vez.
  async function agregarComposicionAlCatalogo(texto: string) {
    const limpio = texto.trim();
    if (!limpio) return;
    const { error } = await supabase
      .from("etq_composiciones_catalogo")
      .insert({ composicion: limpio })
      .select()
      .maybeSingle();
    // Si ya existía (conflicto de unicidad), no es un error real — solo
    // refrescamos el catálogo por si acaso.
    if (error && !error.message.includes("duplicate")) {
      setErrorMsg(`No se pudo agregar la composición al catálogo: ${error.message}`);
    }
    cargarCatalogoComposiciones();
  }

  // Catálogo de marcas normalizado — mismo patrón que composiciones, global
  // (las marcas se repiten entre distintas cargas/clientes).
  const [catalogoMarcas, setCatalogoMarcas] = useState<string[]>([]);

  const cargarCatalogoMarcas = useCallback(async () => {
    const { data } = await supabase
      .from("etq_marcas_catalogo")
      .select("marca")
      .order("marca");
    setCatalogoMarcas((data ?? []).map((d: { marca: string }) => d.marca));
  }, [supabase]);

  useEffect(() => {
    cargarCatalogoMarcas();
  }, [cargarCatalogoMarcas]);

  async function agregarMarcaAlCatalogo(texto: string) {
    const limpio = texto.trim();
    if (!limpio) return;
    const { error } = await supabase
      .from("etq_marcas_catalogo")
      .insert({ marca: limpio })
      .select()
      .maybeSingle();
    if (error && !error.message.includes("duplicate")) {
      setErrorMsg(`No se pudo agregar la marca al catálogo: ${error.message}`);
    }
    cargarCatalogoMarcas();
  }

  // Catálogo de países — mismo patrón que marcas/composiciones: lista
  // compartida, y si el país que necesitan no está, se agrega de una vez.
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

  const cargar = useCallback(async () => {
    if (!id) return;
    const { data: ord } = await supabase.from("etq_ordenes").select("*").eq("id", id).single();
    const ordTyped = (ord as EtqOrden) ?? null;

    // Traer RUC/dirección del cliente según el origen (etq_clientes o clientes vía orden DAP)
    if (ordTyped) {
      if (ordTyped.origen === "externo") {
        const { data: etqCli } = await supabase
          .from("etq_clientes")
          .select("ruc_ci, direccion")
          .eq("id", (ord as { etq_cliente_id: string | null }).etq_cliente_id ?? "")
          .single();
        ordTyped.ruc_cliente = etqCli?.ruc_ci ?? null;
        ordTyped.direccion_cliente = etqCli?.direccion ?? null;
      } else {
        const { data: ordenDap } = await supabase
          .from("ordenes_dap")
          .select("clientes(ruc_ci, direccion)")
          .eq("id", (ord as { orden_dap_id: string | null }).orden_dap_id ?? "")
          .single();
        const clienteDap = (
          ordenDap as unknown as {
            clientes: { ruc_ci: string | null; direccion: string | null } | null;
          }
        )?.clientes;
        ordTyped.ruc_cliente = clienteDap?.ruc_ci ?? null;
        ordTyped.direccion_cliente = clienteDap?.direccion ?? null;
      }
    }

    setOrden(ordTyped);
    setTallasOrden(ordTyped?.tallas ?? []);
    const { data: it } = await supabase
      .from("etq_items").select("*").eq("orden_id", id).order("orden_fila");
    const itemsData = (it as Item[]) ?? [];
    setItems(itemsData);

    // Variantes de todos los items de esta orden (para el desglose por color)
    const idsItems = itemsData.map((i) => i.id);
    if (idsItems.length > 0) {
      const { data: vars } = await supabase
        .from("etq_variantes")
        .select("*")
        .in("item_id", idsItems)
        .order("creado_en");
      setVariantes((vars as Variante[]) ?? []);
    } else {
      setVariantes([]);
    }

    const { data: ms } = await supabase
      .from("etq_mesas").select("*").eq("orden_id", id).order("nombre");
    const mesasData = (ms as Mesa[]) ?? [];
    setMesas(mesasData);
    // Si no hay mesa activa elegida, tomar la primera activa
    setMesaActivaId((prev) => {
      if (prev && mesasData.some((m) => m.id === prev)) return prev;
      return mesasData.find((m) => m.activa)?.id ?? "";
    });

    setLoading(false);
  }, [supabase, id]);

  async function agregarMesa() {
    if (!nuevaMesaNombre.trim()) return;
    const integrantes = nuevaMesaIntegrantes
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const { error } = await supabase.from("etq_mesas").insert({
      orden_id: id,
      nombre: nuevaMesaNombre.trim(),
      integrantes,
    });
    if (error) { setErrorMsg(error.message); return; }
    setNuevaMesaNombre("");
    setNuevaMesaIntegrantes("");
    setToast("Mesa agregada.");
    cargar();
  }

  async function eliminarMesa(mesaId: string) {
    await supabase.from("etq_mesas").delete().eq("id", mesaId);
    setToast("Mesa eliminada.");
    cargar();
  }

  function abrirEditarMesa(m: Mesa) {
    setMesaEditId(m.id);
    setEditMesaNombre(m.nombre);
    setEditMesaIntegrantes((m.integrantes ?? []).join(", "));
  }

  function cancelarEditarMesa() {
    setMesaEditId(null);
    setEditMesaNombre("");
    setEditMesaIntegrantes("");
  }

  async function guardarEditarMesa() {
    if (!mesaEditId || !editMesaNombre.trim()) return;
    const integrantes = editMesaIntegrantes
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const { error } = await supabase
      .from("etq_mesas")
      .update({ nombre: editMesaNombre.trim(), integrantes })
      .eq("id", mesaEditId);
    if (error) { setErrorMsg(error.message); return; }
    cancelarEditarMesa();
    setToast("Mesa actualizada.");
    cargar();
  }

  // Sugerir tallas por defecto según tipo de producto
  function tallasSugeridas(): string[] {
    if (orden?.tipo_producto === "calzado") return TALLAS_CALZADO;
    if (orden?.tipo_producto === "ropa") return TALLAS_ROPA;
    return TALLAS_ROPA;
  }

  function abrirConfigTallas() {
    // Si ya hay tallas configuradas, el cuadro de texto arranca vacío (es
    // solo para AGREGAR nuevas — las ya existentes se ven como chips arriba,
    // con su propia ✕ para quitarlas). Si todavía no hay ninguna, se
    // pre-llena con una sugerencia para no arrancar de cero.
    setTallasInput(tallasOrden.length ? "" : tallasSugeridas().join(", "));
    setShowTallasConfig(true);
  }

  // Las tallas de la orden son UNA lista compartida por TODAS las mesas que
  // trabajan esa orden a la vez (cada una en su propio palet, a veces con
  // tallas distintas). Guardar reemplazando la lista completa hacía que la
  // mesa que guardaba de último borrara sin darse cuenta las tallas que
  // OTRA mesa ya había configurado para su propio palet — por eso se
  // relee la lista actual de la base de datos y se UNE (no se reemplaza)
  // con lo que esta mesa quiere, igual que ya se corrigió para "+Tallas".
  async function guardarTallasOrden() {
    const arr = tallasInput
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
    const { data: ordenActual } = await supabase
      .from("etq_ordenes")
      .select("tallas")
      .eq("id", id)
      .single();
    const tallasActuales = (ordenActual?.tallas as string[] | null) ?? [];
    const unidas = [...tallasActuales];
    arr.forEach((t) => {
      if (!unidas.some((u) => u.toLowerCase() === t.toLowerCase())) unidas.push(t);
    });
    const { error } = await supabase.from("etq_ordenes").update({ tallas: unidas }).eq("id", id);
    if (error) { setErrorMsg(error.message); return; }
    setTallasOrden(unidas);
    setShowTallasConfig(false);
    setToast("Tallas configuradas.");
  }

  // Agrega UNA talla nueva a la lista de tallas de la orden, sin tener que
  // reconfigurar toda la lista — para cuando aparece una talla que no
  // estaba prevista (ej. una numeración de calzado puntual). Esto evita
  // que alguien tenga que "improvisar" escribiendo el valor en un campo
  // equivocado, que fue la causa real de datos corruptos en tallas.
  // Igual que arriba, se relee la lista actual de la base de datos antes
  // de agregar, para no pisar lo que otra mesa haya agregado mientras
  // tanto (el mismo problema de lectura vieja que "+Tallas").
  async function agregarTallaNueva(nombreTalla: string) {
    const limpio = nombreTalla.trim();
    if (!limpio) return;
    const { data: ordenActual } = await supabase
      .from("etq_ordenes")
      .select("tallas")
      .eq("id", id)
      .single();
    const tallasActuales = (ordenActual?.tallas as string[] | null) ?? [];
    if (tallasActuales.some((t) => t.toLowerCase() === limpio.toLowerCase())) {
      setToast(`La talla "${limpio}" ya está en la lista.`);
      setTallasOrden(tallasActuales);
      return;
    }
    const nuevoArr = [...tallasActuales, limpio];
    const { error } = await supabase.from("etq_ordenes").update({ tallas: nuevoArr }).eq("id", id);
    if (error) { setErrorMsg(error.message); return; }
    setTallasOrden(nuevoArr);
    setToast(`Talla "${limpio}" agregada.`);
  }

  // Quita UNA talla puntual de la lista (ej. se agregó por error), releyendo
  // primero la lista actual de la base de datos — mismo motivo que agregar:
  // no pisar tallas que otra mesa haya sumado mientras tanto.
  async function eliminarTallaOrden(talla: string) {
    const { data: ordenActual } = await supabase
      .from("etq_ordenes")
      .select("tallas")
      .eq("id", id)
      .single();
    const tallasActuales = (ordenActual?.tallas as string[] | null) ?? [];
    const nuevoArr = tallasActuales.filter((t) => t.toLowerCase() !== talla.toLowerCase());
    const { error } = await supabase.from("etq_ordenes").update({ tallas: nuevoArr }).eq("id", id);
    if (error) { setErrorMsg(error.message); return; }
    setTallasOrden(nuevoArr);
    setToast(`Talla "${talla}" eliminada.`);
  }

  function abrirDatosInforme() {
    setFProveedorFactura(orden?.proveedor_factura ?? "");
    setFBodegaProceso(orden?.bodega_proceso ?? "");
    setFReglamento(orden?.reglamento_tecnico ?? "");
    setFSupervisora(orden?.supervisora ?? "Isabel Garcia");
    setFProductoInforme(orden?.producto_informe ?? "");
    setShowDatosInforme(true);
  }

  async function guardarDatosInforme() {
    const { error } = await supabase
      .from("etq_ordenes")
      .update({
        proveedor_factura: fProveedorFactura.trim() || null,
        bodega_proceso: fBodegaProceso.trim() || null,
        reglamento_tecnico: fReglamento.trim() || null,
        supervisora: fSupervisora.trim() || null,
        producto_informe: fProductoInforme.trim() || null,
      })
      .eq("id", id);
    if (error) { setErrorMsg(error.message); return; }
    setShowDatosInforme(false);
    setToast("Datos del informe actualizados.");
    cargar();
  }

  // Carga las fotos guardadas del Informe Licores para esta orden.
  const cargarFotosLicores = useCallback(async () => {
    const { data } = await supabase
      .from("etq_informe_fotos")
      .select("id, foto_url")
      .eq("orden_id", id)
      .order("orden", { ascending: true });
    setFotosLicores((data as { id: string; foto_url: string }[]) ?? []);
  }, [supabase, id]);

  async function subirFotosLicores(e: React.ChangeEvent<HTMLInputElement>) {
    const archivos = Array.from(e.target.files ?? []);
    if (archivos.length === 0) return;
    setSubiendoFotoLicores(true);
    setErrorMsg(null);
    try {
      let siguienteOrden = fotosLicores.length;
      for (const archivo of archivos) {
        if (!archivo.type.startsWith("image/")) continue;
        const nombreArchivo = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}_${archivo.name.replace(/\s+/g, "_")}`;
        const { error: uploadError } = await supabase.storage
          .from("informe-licores-fotos")
          .upload(nombreArchivo, archivo);
        if (uploadError) {
          setErrorMsg(uploadError.message);
          continue;
        }
        const { data: urlData } = supabase.storage.from("informe-licores-fotos").getPublicUrl(nombreArchivo);
        await supabase.from("etq_informe_fotos").insert({
          orden_id: id,
          foto_url: urlData.publicUrl,
          orden: siguienteOrden,
        });
        siguienteOrden += 1;
      }
      cargarFotosLicores();
    } finally {
      setSubiendoFotoLicores(false);
      e.target.value = "";
    }
  }

  async function eliminarFotoLicores(fotoId: string) {
    await supabase.from("etq_informe_fotos").delete().eq("id", fotoId);
    cargarFotosLicores();
  }

  useEffect(() => { cargar(); }, [cargar]);

  // Al abrir el informe final, dispara la impresión — pero solo después de
  // que el navegador termine de calcular el layout real (esperando a que
  // cargue el logo) y con un margen mayor, para que Chrome "vea" el
  // contenido completo antes de calcular cuántas páginas hacen falta.
  useEffect(() => {
    if (!showInforme) return;

    let cancelado = false;

    async function esperarImagenesYImprimir() {
      // Espera a que el navegador pinte el nuevo contenido en el DOM
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

      const contenedor = document.querySelector(".print-area");
      const imagenes = contenedor ? Array.from(contenedor.querySelectorAll("img")) : [];
      await Promise.all(
        imagenes.map(
          (img) =>
            new Promise<void>((resolve) => {
              if (img.complete) return resolve();
              img.addEventListener("load", () => resolve(), { once: true });
              img.addEventListener("error", () => resolve(), { once: true });
            })
        )
      );

      if (!cancelado) {
        setTimeout(() => window.print(), 150);
      }
    }

    esperarImagenesYImprimir();
    return () => {
      cancelado = true;
    };
  }, [showInforme]);

  // Búsqueda inteligente de códigos mientras se escribe
  useEffect(() => {
    const q = qCodigo.trim().toLowerCase();
    if (!q) { setSugerencias([]); return; }
    setSugerencias(
      items
        .filter((it) => (it.codigo ?? "").toLowerCase().includes(q))
        .slice(0, 6)
    );
  }, [qCodigo, items]);

  // Agregar una caja a un código existente (le suma la caja al texto)
  async function sumarCajaAExistente(it: Item, cajaTxt: string) {
    const nuevasCajas = ((it.cajas ?? "") + " " + cajaTxt).trim();
    const { error } = await supabase
      .from("etq_items")
      .update({ cajas: nuevasCajas, cantidad_contada: sumarCajas(nuevasCajas), actualizado_en: new Date().toISOString() })
      .eq("id", it.id);
    if (error) { setErrorMsg(error.message); return; }
    // Registrar el movimiento para medir producción por mesa
    await supabase.from("etq_movimientos").insert({
      orden_id: id,
      item_id: it.id,
      mesa_id: mesaActivaId || null,
      fase: faseActiva,
      codigo: it.codigo,
      caja: cajaTxt,
      cantidad: sumarCajas(cajaTxt),
    });
    setFlashId(it.id);
    setTimeout(() => setFlashId(null), 900);
  }

  // Crear un código nuevo al vuelo con su primera caja
  async function crearCodigoRapido(codigo: string, cajaTxt: string) {
    const { data, error } = await supabase
      .from("etq_items")
      .insert({
        orden_id: id,
        codigo: codigo.trim(),
        cajas: cajaTxt || null,
        cantidad_contada: sumarCajas(cajaTxt),
        cantidad_factura: 0,
        orden_fila: items.length,
      })
      .select()
      .single();
    if (error) { setErrorMsg(error.message); return; }
    if (data) {
      await supabase.from("etq_movimientos").insert({
        orden_id: id,
        item_id: data.id,
        mesa_id: mesaActivaId || null,
        fase: faseActiva,
        codigo: codigo.trim(),
        caja: cajaTxt,
        cantidad: sumarCajas(cajaTxt),
      });
      setFlashId(data.id);
      setTimeout(() => setFlashId(null), 900);
    }
  }

  // Al dar ENTER en la barra de captura
  async function capturaRapida() {
    // Protección contra doble envío: si ya hay una captura en curso (por
    // ejemplo, por auto-repeat del teclado al soltar Enter, o un doble
    // clic accidental en "Agregar"), se ignora la segunda llamada hasta
    // que la primera termine. Esto era lo que causaba que un mismo código
    // quedara registrado dos veces con la misma cantidad, a milisegundos
    // de diferencia.
    if (capturandoRapido) return;
    setCapturandoRapido(true);
    setErrorMsg(null);
    try {
      const codigo = qCodigo.trim();
      const caja = qCaja.trim();
      if (!codigo) { setErrorMsg("Escribe un código."); return; }
      if (!caja) { setErrorMsg("Escribe la caja con su cantidad, ej. 183(24)."); return; }
      if (sumarCajas(caja) === 0) {
        setErrorMsg("La caja debe llevar la cantidad en paréntesis, ej. 183(24).");
        return;
      }

      // ¿Ya existe el código (exacto, sin importar mayúsculas)?
      const existente = items.find(
        (it) => (it.codigo ?? "").toLowerCase() === codigo.toLowerCase()
      );
      if (existente) {
        await sumarCajaAExistente(existente, caja);
        setToast(`Caja sumada a ${existente.codigo}.`);
      } else {
        await crearCodigoRapido(codigo, caja);
        setToast(`Código ${codigo} creado.`);
      }

      setQCodigo("");
      setQCaja("");
      setSugerencias([]);
      await cargar();
      // devolver el foco al campo de código para seguir capturando
      setTimeout(() => document.getElementById("q-codigo")?.focus(), 50);
    } finally {
      setCapturandoRapido(false);
    }
  }

  function elegirSugerencia(it: Item) {
    setQCodigo(it.codigo ?? "");
    setSugerencias([]);
    setTimeout(() => document.getElementById("q-caja")?.focus(), 30);
  }

  // Estado de cada item: contado (suma cajas) vs factura
  function estadoItem(it: Item): { texto: string; clase: string; dif: number } {
    const contado = it.cantidad_contada;
    const factura = it.cantidad_factura;
    const dif = contado - factura;
    if (factura === 0) return { texto: "Sin factura", clase: "bg-white/[0.05] text-text-faint border border-border", dif };
    if (dif === 0) return { texto: "Completo", clase: "bg-green/15 text-[#6ee7b7] border border-green/25", dif };
    if (dif < 0) return { texto: `Faltan ${Math.abs(dif)}`, clase: "bg-red/15 text-[#fca5a5] border border-red/25", dif };
    return { texto: `Sobran ${dif}`, clase: "bg-amber/15 text-[#fbbf24] border border-amber/25", dif };
  }

  const totalContado = items.reduce((a, it) => a + Number(it.cantidad_contada || 0), 0);
  const totalFactura = items.reduce((a, it) => a + Number(it.cantidad_factura || 0), 0);
  const completos = items.filter((it) => estadoItem(it).texto === "Completo").length;
  const conProblema = items.filter((it) => {
    const e = estadoItem(it);
    return e.texto.startsWith("Faltan") || e.texto.startsWith("Sobran");
  }).length;

  function normalizar(s: string) {
    return String(s).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");
  }

  async function cargarExcel(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setAvisoExcel(null);
    try {
      const buffer = await file.arrayBuffer();
      const wb = XLSX.read(buffer, { type: "array" });
      const ws = wb.Sheets["INVENTARIO"] ?? wb.Sheets[wb.SheetNames[0]];
      const filas = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { defval: "" });
      if (filas.length === 0) { setAvisoExcel("El archivo está vacío."); return; }

      const headers = Object.keys(filas[0]);
      const mapa: Record<string, string> = {};
      headers.forEach((h) => {
        const n = normalizar(h);
        if (n === "palet" || n === "pallet") mapa.palet = h;
        else if (n === "caja") mapa.cajas = h;
        else if (n === "codigo") mapa.codigo = h;
        else if (n.includes("descrip")) mapa.descripcion = h;
        else if (n === "marca") mapa.marca = h;
        else if (n.includes("composicion")) mapa.composicion = h;
        else if (n === "pais" || n.includes("paisorigen")) mapa.pais = h;
        else if (n === "tienda" || n.includes("nombretienda")) mapa.tienda = h;
        else if (n.includes("cantidadfactura") || n === "cantidaddefactura") mapa.factura = h;
        else if (n.includes("tipodeetiqueta") || n === "tipoetiqueta") mapa.tipo = h;
        else if (n.includes("novedad")) mapa.novedad = h;
      });

      if (!mapa.cajas && !mapa.codigo) {
        setAvisoExcel("No se reconoció el formato. El Excel debe tener columnas CAJA y CODIGO.");
        return;
      }

      const nuevos = filas
        .filter((f) => String(f[mapa.codigo ?? ""] ?? "").trim() !== "" || String(f[mapa.cajas ?? ""] ?? "").trim() !== "")
        .map((f, i) => {
          const cajasTxt = mapa.cajas ? String(f[mapa.cajas] ?? "") : "";
          return {
            orden_id: id,
            palet: mapa.palet ? String(f[mapa.palet] ?? "") : null,
            codigo: mapa.codigo ? String(f[mapa.codigo] ?? "") : null,
            descripcion: mapa.descripcion ? String(f[mapa.descripcion] ?? "") : null,
            marca: mapa.marca ? String(f[mapa.marca] ?? "") : null,
            composicion: mapa.composicion ? String(f[mapa.composicion] ?? "") : null,
            pais: mapa.pais ? String(f[mapa.pais] ?? "") : null,
            tienda: mapa.tienda ? String(f[mapa.tienda] ?? "") : null,
            cajas: cajasTxt || null,
            cantidad_contada: sumarCajas(cajasTxt),
            cantidad_factura: mapa.factura ? Number(f[mapa.factura]) || 0 : 0,
            tipo_etiqueta: mapa.tipo ? String(f[mapa.tipo] ?? "") : null,
            novedad: mapa.novedad ? String(f[mapa.novedad] ?? "") : null,
            orden_fila: items.length + i,
          };
        });

      if (nuevos.length === 0) { setAvisoExcel("No se encontraron renglones con código o cajas."); return; }
      const { error } = await supabase.from("etq_items").insert(nuevos);
      if (error) { setAvisoExcel(error.message); return; }
      setAvisoExcel(
        `✓ Se cargaron ${nuevos.length} códigos desde el inventario.`
      );
      cargar();
    } catch {
      setAvisoExcel("No se pudo leer el archivo. Verifica que sea un Excel válido.");
    } finally {
      e.target.value = "";
    }
  }

  function limpiar() {
    setEditId(undefined); setFPalet(""); setFCodigo(""); setFDescripcion("");
    setFMarca(""); setFColor(""); setFComposicion(""); setFPais(""); setFTienda("");
    setFCajas(""); setFFactura("");
    setFTipoEtiqueta("COSIDO"); setFNovedad(""); setFTallas({});
    setFTieneCodigo(null); setFTieneTalla(null); setFCodigoNuevo(false); setFInenMarquilla(null); setErrorMsg(null);
    setHistorialForm([]);
  }

  // Guarda el estado ACTUAL de todos los campos del formulario de código
  // en el historial, antes de aplicar un cambio — así "Deshacer" puede
  // restaurarlos tal como estaban justo antes de ese cambio.
  function registrarHistorialForm() {
    setHistorialForm((h) => [
      ...h,
      {
        fPalet, fCodigo, fDescripcion, fMarca, fColor, fComposicion, fPais, fTienda,
        fCajas, fFactura, fTipoEtiqueta, fNovedad, fTallas, fTieneCodigo, fTieneTalla,
        fCodigoNuevo, fInenMarquilla,
      },
    ]);
  }

  function deshacerForm() {
    setHistorialForm((h) => {
      if (h.length === 0) return h;
      const nuevo = h.slice(0, -1);
      const anterior = h[h.length - 1];
      setFPalet(anterior.fPalet);
      setFCodigo(anterior.fCodigo);
      setFDescripcion(anterior.fDescripcion);
      setFMarca(anterior.fMarca);
      setFColor(anterior.fColor);
      setFComposicion(anterior.fComposicion);
      setFPais(anterior.fPais);
      setFTienda(anterior.fTienda);
      setFCajas(anterior.fCajas);
      setFFactura(anterior.fFactura);
      setFTipoEtiqueta(anterior.fTipoEtiqueta);
      setFNovedad(anterior.fNovedad);
      setFTallas(anterior.fTallas);
      setFTieneCodigo(anterior.fTieneCodigo);
      setFTieneTalla(anterior.fTieneTalla);
      setFCodigoNuevo(anterior.fCodigoNuevo);
      setFInenMarquilla(anterior.fInenMarquilla);
      return nuevo;
    });
  }

  function abrirNuevo() { limpiar(); setShowForm(true); }

  function abrirEditar(it: Item) {
    limpiar();
    setEditId(it.id);
    setFPalet(it.palet ?? ""); setFCodigo(it.codigo ?? ""); setFDescripcion(it.descripcion ?? "");
    setFMarca(it.marca ?? ""); setFColor(it.color ?? ""); setFCajas(it.cajas ?? "");
    setFComposicion(it.composicion ?? ""); setFPais(it.pais ?? ""); setFTienda(it.tienda ?? "");
    setFFactura(it.cantidad_factura ? String(it.cantidad_factura) : "");
    setFTipoEtiqueta(it.tipo_etiqueta ?? "COSIDO"); setFNovedad(it.novedad ?? "");
    setFTallas(it.tallas_detalle ?? {});
    setFTieneCodigo(it.tiene_codigo ?? null); setFTieneTalla(it.tiene_talla ?? null);
    setFCodigoNuevo(it.codigo_nuevo ?? false);
    setFInenMarquilla(it.inen_marquilla ?? null);
    setShowForm(true);
  }

  async function guardar() {
    if (!fCodigo.trim() && !fCajas.trim()) {
      setErrorMsg("Ingresa al menos el código o las cajas.");
      return;
    }
    // Cantidad contada ANTES de guardar (para saber cuánto se agregó realmente,
    // así el movimiento que se registra refleja el incremento neto, no el total)
    const cantidadAntes = editId ? items.find((it) => it.id === editId)?.cantidad_contada ?? 0 : 0;
    const cantidadNueva = sumarCajas(fCajas);
    const incremento = cantidadNueva - cantidadAntes;

    // Si se está editando un código existente y el campo "Cajas" ya no
    // incluye alguna caja que antes tenía su propio desglose de tallas
    // guardado (ej. se corrigió el número de una caja mal ingresada), ese
    // desglose quedaba huérfano — seguía sumado dentro del total del
    // código aunque esa caja ya no existiera ahí (caso detectado: código
    // FD14656 de la orden ETQ-2026-01-116, una caja "15" que se reemplazó
    // por las cajas de sus variantes, pero sus tallas se quedaron sumadas
    // de más). Se limpia el huérfano y se recalculan las tallas propias
    // del código a partir de lo que realmente queda.
    let tallasAGuardar = fTallas;
    let cajasLimpiadas = 0;
    if (editId) {
      const numerosCajaActuales = new Set(extraerCajasIndividuales(fCajas).map((c) => c.numeroCaja));
      const { data: registrosPropios } = await supabase
        .from("etq_tallas_por_caja")
        .select("id, numero_caja, tallas_detalle")
        .eq("item_id", editId)
        .is("variante_id", null);
      const huerfanos = (registrosPropios ?? []).filter(
        (r) => r.numero_caja && !numerosCajaActuales.has(r.numero_caja)
      );
      if (huerfanos.length > 0) {
        await supabase.from("etq_tallas_por_caja").delete().in("id", huerfanos.map((r) => r.id));
        const restantes = (registrosPropios ?? []).filter((r) => !huerfanos.includes(r));
        const recalculado: Record<string, number> = {};
        restantes.forEach((r) => {
          Object.entries(r.tallas_detalle ?? {}).forEach(([talla, cant]) => {
            recalculado[talla] = (recalculado[talla] ?? 0) + Number(cant || 0);
          });
        });
        tallasAGuardar = recalculado;
        cajasLimpiadas = huerfanos.length;
      }
    }

    const payload = {
      orden_id: id,
      palet: fPalet.trim() || null,
      codigo: fCodigo.trim() || null,
      descripcion: fDescripcion.trim() || null,
      marca: fMarca.trim() || null,
      color: fColor.trim() || null,
      composicion: fComposicion.trim() || null,
      pais: fPais.trim() || null,
      tienda: fTienda.trim() || null,
      cajas: fCajas.trim() || null,
      cantidad_contada: cantidadNueva,
      tipo_etiqueta: fTipoEtiqueta.trim() || null,
      novedad: fNovedad.trim() || null,
      tallas_detalle: tallasAGuardar,
      tiene_codigo: fTieneCodigo,
      tiene_talla: fTieneTalla,
      codigo_nuevo: fCodigoNuevo,
      inen_marquilla: fInenMarquilla,
      actualizado_en: new Date().toISOString(),
    };
    let itemId = editId;
    if (editId) {
      // La cantidad_factura NUNCA se toca al editar un código ya creado —
      // se mantiene lo que se guardó al ingresarlo la primera vez, aunque
      // el formulario visual tenga el campo bloqueado (esto es una segunda
      // capa de protección, por si el input se manipulara de algún modo).
      const { error } = await supabase.from("etq_items").update(payload).eq("id", editId);
      if (error) { setErrorMsg(error.message); return; }
    } else {
      const { data, error } = await supabase
        .from("etq_items")
        .insert({ ...payload, cantidad_factura: Number(fFactura) || 0, orden_fila: items.length })
        .select()
        .single();
      if (error) { setErrorMsg(error.message); return; }
      itemId = data?.id;
    }

    // Registrar el movimiento (mesa + hora) si hubo un incremento real de unidades
    if (itemId && incremento > 0) {
      await supabase.from("etq_movimientos").insert({
        orden_id: id,
        item_id: itemId,
        mesa_id: mesaActivaId || null,
        fase: faseActiva,
        codigo: fCodigo.trim() || null,
        caja: fCajas.trim() || null,
        cantidad: incremento,
      });
    }

    // Registrar el desglose de tallas por caja. Si el código tiene una sola
    // caja, se sabe con certeza que todo el total es de esa caja. Si tiene
    // varias cajas y todavía no existe NINGÚN desglose guardado para este
    // código (nadie lo cargó caja por caja todavía), se reparte el total
    // proporcional al tamaño de cada caja — mismo criterio que se usa para
    // corregir a mano estos casos cuando se reportan — así el filtro por
    // caja nunca se queda sin desglose. Si YA existe algún desglose real
    // (alguien lo cargó caja por caja con "+Tallas"), no se toca nada para
    // no pisar ese dato real con un reparto adivinado.
    if (itemId && fCajas.trim() && sumarTallas(tallasAGuardar) > 0) {
      const cajasIndividuales = extraerCajasIndividuales(fCajas);
      if (cajasIndividuales.length === 1) {
        const [unica] = cajasIndividuales;
        const { data: filaExistente } = await supabase
          .from("etq_tallas_por_caja")
          .select("id")
          .eq("item_id", itemId)
          .is("variante_id", null)
          .eq("numero_caja", unica.numeroCaja)
          .maybeSingle();
        if (filaExistente) {
          await supabase
            .from("etq_tallas_por_caja")
            .update({ caja: unica.caja, tallas_detalle: tallasAGuardar })
            .eq("id", filaExistente.id);
        } else {
          await supabase.from("etq_tallas_por_caja").insert({
            item_id: itemId,
            variante_id: null,
            caja: unica.caja,
            numero_caja: unica.numeroCaja,
            tallas_detalle: tallasAGuardar,
          });
        }
      } else if (cajasIndividuales.length > 1) {
        const { data: existentes } = await supabase
          .from("etq_tallas_por_caja")
          .select("id")
          .eq("item_id", itemId)
          .is("variante_id", null);
        if (!existentes || existentes.length === 0) {
          const reparto = repartirTallasPorCaja(tallasAGuardar, cajasIndividuales);
          await supabase.from("etq_tallas_por_caja").insert(
            reparto.map((r) => ({
              item_id: itemId,
              variante_id: null,
              caja: r.caja,
              numero_caja: r.numeroCaja,
              tallas_detalle: r.tallas,
            }))
          );
        }
      }
    }

    setShowForm(false);
    setToast(
      cajasLimpiadas > 0
        ? `Código actualizado — se limpiaron ${cajasLimpiadas} caja(s) que ya no estaban en este código y se recalcularon sus tallas.`
        : editId
        ? "Código actualizado."
        : "Código agregado."
    );
    cargar();
  }

  async function confirmarEliminar() {
    if (!aEliminar) return;
    await supabase.from("etq_items").delete().eq("id", aEliminar);
    setAEliminar(null);
    setToast("Código eliminado.");
    cargar();
  }

  // Marca la orden como CONCLUIDA (estado 'cerrada' + fecha/hora de conclusión)
  // para poder medir el tiempo total del proceso en los reportes. Si ya estaba
  // concluida, la reabre (vuelve a 'abierta' y limpia concluida_en).
  async function alternarConcluida() {
    if (!orden) return;
    const yaConcluida = !!orden.concluida_en;
    setConcluyendo(true);
    setErrorMsg(null);
    try {
      const { error } = await supabase
        .from("etq_ordenes")
        .update(
          yaConcluida
            ? { estado: "abierta", concluida_en: null }
            : { estado: "cerrada", concluida_en: new Date().toISOString() }
        )
        .eq("id", orden.id);
      if (error) {
        setErrorMsg(error.message);
        return;
      }
      setShowConcluir(false);
      setToast(yaConcluida ? "Orden reabierta." : "Orden concluida.");
      cargar();
    } finally {
      setConcluyendo(false);
    }
  }

  function abrirAgregarTallas(it: Item) {
    setItemAgregarTallas(it);
    setCajaNuevaTallas("");
    setTallasNuevas({});
    setPaletCajaNueva("");
    setHistorialTallas([]);
    setErrorMsg(null);
    setShowAgregarTallas(true);
  }

  // Guarda el estado ACTUAL de los campos del modal "Agregar tallas" en el
  // historial, antes de aplicar un cambio — igual que registrarHistorialForm.
  function registrarHistorialTallas() {
    setHistorialTallas((h) => [...h, { cajaNuevaTallas, tallasNuevas, paletCajaNueva }]);
  }

  function deshacerTallas() {
    setHistorialTallas((h) => {
      if (h.length === 0) return h;
      const nuevo = h.slice(0, -1);
      const anterior = h[h.length - 1];
      setCajaNuevaTallas(anterior.cajaNuevaTallas);
      setTallasNuevas(anterior.tallasNuevas);
      setPaletCajaNueva(anterior.paletCajaNueva);
      return nuevo;
    });
  }

  async function guardarAgregarTallas() {
    if (!itemAgregarTallas) return;
    const sumaTallasNuevas = sumarTallas(tallasNuevas);
    if (sumaTallasNuevas === 0) {
      setErrorMsg("Ingresa al menos una talla con cantidad.");
      return;
    }

    const cajaTexto = cajaNuevaTallas.trim();
    const matchNumero = cajaTexto.match(/^\s*(\d+)/);
    const numeroCaja = matchNumero ? matchNumero[1] : null;

    // Se relee el código DIRECTO de la base de datos (no del estado que el
    // navegador cargó cuando se abrió este modal): si otra mesa guardó una
    // caja de este mismo código mientras el modal seguía abierto acá, el
    // estado local queda desactualizado y sumar/restar sobre ese total
    // viejo termina borrando silenciosamente el aporte de la otra mesa —
    // esto fue justo lo que pasó con T04026-UR-10-26 (126 en cajas/factura
    // pero solo 48 en tallas: una mesa pisó, sin darse cuenta, la caja que
    // ya había guardado la otra).
    const { data: itemActual, error: errorItemActual } = await supabase
      .from("etq_items")
      .select("tallas_detalle, cajas, cantidad_contada")
      .eq("id", itemAgregarTallas.id)
      .single();
    if (errorItemActual || !itemActual) {
      setErrorMsg(errorItemActual?.message ?? "No se pudo leer el código actual.");
      return;
    }

    // ¿Esa caja ya tiene un desglose guardado de antes? Si sí, esto es una
    // CORRECCIÓN de esa misma caja (no una caja nueva que se suma aparte) —
    // evita duplicar el registro y descuadrar el total del código.
    let filaExistente: { id: string; caja: string | null; tallas_detalle: Record<string, number> | null } | null = null;
    if (cajaTexto && numeroCaja) {
      const { data } = await supabase
        .from("etq_tallas_por_caja")
        .select("id, caja, tallas_detalle")
        .eq("item_id", itemAgregarTallas.id)
        .is("variante_id", null)
        .eq("numero_caja", numeroCaja)
        .maybeSingle();
      filaExistente = data;
    }

    // Sumar las tallas nuevas a las que ya tenía el código — si es una
    // corrección, primero se le resta lo viejo de esa caja para no contarlo
    // dos veces, y luego se suma lo nuevo.
    const tallasCombinadas: Record<string, number> = { ...(itemActual.tallas_detalle ?? {}) };
    if (filaExistente?.tallas_detalle) {
      Object.entries(filaExistente.tallas_detalle).forEach(([talla, cant]) => {
        const restante = (tallasCombinadas[talla] ?? 0) - Number(cant || 0);
        if (restante > 0) tallasCombinadas[talla] = restante;
        else delete tallasCombinadas[talla];
      });
    }
    Object.entries(tallasNuevas).forEach(([talla, cant]) => {
      tallasCombinadas[talla] = (tallasCombinadas[talla] ?? 0) + cant;
    });

    // Cajas: si es corrección, se reemplaza el texto viejo de esa caja por el
    // nuevo (no se suma otra vez); si es una caja realmente nueva, se agrega.
    let nuevasCajas = itemActual.cajas ?? "";
    let nuevaCantidadContada = itemActual.cantidad_contada;
    if (cajaTexto) {
      const cajaVieja = filaExistente?.caja?.trim();
      nuevasCajas =
        cajaVieja && nuevasCajas.includes(cajaVieja)
          ? nuevasCajas.replace(cajaVieja, cajaTexto).replace(/\s+/g, " ").trim()
          : (nuevasCajas + " " + cajaTexto).trim();
      nuevaCantidadContada = sumarCajas(nuevasCajas);
    }

    // Se guarda PRIMERO el desglose de esta caja puntual (antes que el total
    // del código), para poder usarlo enseguida abajo.
    if (cajaTexto) {
      if (filaExistente) {
        await supabase
          .from("etq_tallas_por_caja")
          .update({ caja: cajaTexto, numero_caja: numeroCaja, tallas_detalle: tallasNuevas })
          .eq("id", filaExistente.id);
      } else {
        await supabase.from("etq_tallas_por_caja").insert({
          item_id: itemAgregarTallas.id,
          variante_id: null,
          caja: cajaTexto,
          numero_caja: numeroCaja,
          tallas_detalle: tallasNuevas,
        });
      }

      // Palet real de esta caja puntual: si Isabel lo dejó vacío, se asume
      // el palet general del código (caso normal, todas las cajas del mismo
      // palet). Solo hace falta llenarlo cuando el código quedó repartido
      // en más de un palet (ej. tras unificar dos códigos duplicados).
      const paletDeEstaCaja = paletCajaNueva.trim() || itemAgregarTallas.palet || null;
      const { data: paletExistente } = await supabase
        .from("etq_cajas_palet")
        .select("id")
        .eq("item_id", itemAgregarTallas.id)
        .is("variante_id", null)
        .eq("numero_caja", numeroCaja)
        .maybeSingle();
      if (paletExistente) {
        await supabase
          .from("etq_cajas_palet")
          .update({ caja: cajaTexto, palet: paletDeEstaCaja })
          .eq("id", paletExistente.id);
      } else {
        await supabase.from("etq_cajas_palet").insert({
          item_id: itemAgregarTallas.id,
          variante_id: null,
          caja: cajaTexto,
          numero_caja: numeroCaja,
          palet: paletDeEstaCaja,
        });
      }
    }

    // Si TODAS las cajas del código ya tienen su propio desglose guardado
    // (una por una suman igual que el total de cajas), se recalcula el total
    // sumando ese desglose completo, en vez de sumar/restar sobre el total
    // anterior — así el código se autocorrige solo si un descuadre viejo se
    // venía arrastrando, en vez de perpetuarlo indefinidamente.
    const { data: todasLasCajas } = await supabase
      .from("etq_tallas_por_caja")
      .select("caja, tallas_detalle")
      .eq("item_id", itemAgregarTallas.id)
      .is("variante_id", null);
    const cajasRastreadas = todasLasCajas ?? [];
    const cantidadRastreada = cajasRastreadas.reduce((acc, c) => acc + sumarCajas(c.caja), 0);
    let tallasFinal = tallasCombinadas;
    if (cajasRastreadas.length > 0 && cantidadRastreada === nuevaCantidadContada) {
      const suma: Record<string, number> = {};
      cajasRastreadas.forEach((c) => {
        Object.entries(c.tallas_detalle ?? {}).forEach(([talla, cant]) => {
          suma[talla] = (suma[talla] ?? 0) + Number(cant || 0);
        });
      });
      tallasFinal = suma;
    }

    const { error } = await supabase
      .from("etq_items")
      .update({
        tallas_detalle: tallasFinal,
        cajas: nuevasCajas,
        cantidad_contada: nuevaCantidadContada,
        actualizado_en: new Date().toISOString(),
      })
      .eq("id", itemAgregarTallas.id);

    if (error) {
      setErrorMsg(error.message);
      return;
    }

    // Registrar el movimiento (mesa + hora) si se agregó o corrigió una caja
    if (cajaTexto) {
      await supabase.from("etq_movimientos").insert({
        orden_id: id,
        item_id: itemAgregarTallas.id,
        mesa_id: mesaActivaId || null,
        fase: faseActiva,
        codigo: itemAgregarTallas.codigo,
        caja: cajaTexto,
        cantidad: sumarCajas(cajaTexto),
      });
    }

    setShowAgregarTallas(false);
    setToast(`Tallas sumadas a ${itemAgregarTallas.codigo}.`);
    cargar();
  }

  function abrirAgregarVariante(it: Item) {
    setItemVarianteId(it.id);
    setVPalet(it.palet ?? "");
    setVColor("");
    setVComposicion("");
    setVPais(it.pais ?? "");
    setVCajas("");
    setVTallas({});
    setVTieneCodigo(null);
    setVTieneTalla(null);
    setVCodigoNuevo(false);
    setVInenMarquilla(null);
    setHistorialVariante([]);
    setErrorMsg(null);
    setShowAgregarVariante(true);
  }

  // Guarda el estado ACTUAL de los campos del modal "Agregar variante" en el
  // historial, antes de aplicar un cambio — igual que registrarHistorialForm.
  function registrarHistorialVariante() {
    setHistorialVariante((h) => [
      ...h,
      { vPalet, vColor, vComposicion, vPais, vCajas, vTallas, vTieneCodigo, vTieneTalla, vCodigoNuevo, vInenMarquilla },
    ]);
  }

  function deshacerVariante() {
    setHistorialVariante((h) => {
      if (h.length === 0) return h;
      const nuevo = h.slice(0, -1);
      const anterior = h[h.length - 1];
      setVPalet(anterior.vPalet);
      setVColor(anterior.vColor);
      setVComposicion(anterior.vComposicion);
      setVPais(anterior.vPais);
      setVCajas(anterior.vCajas);
      setVTallas(anterior.vTallas);
      setVTieneCodigo(anterior.vTieneCodigo);
      setVTieneTalla(anterior.vTieneTalla);
      setVCodigoNuevo(anterior.vCodigoNuevo);
      setVInenMarquilla(anterior.vInenMarquilla);
      return nuevo;
    });
  }

  async function guardarAgregarVariante() {
    if (!itemVarianteId) return;
    const cantidadVariante = sumarCajas(vCajas);
    if (cantidadVariante === 0) {
      setErrorMsg("Ingresa la caja de esta variante con su cantidad, ej. 245(12).");
      return;
    }

    const item = items.find((i) => i.id === itemVarianteId);
    if (!item) return;

    // 1. Guardar la variante con su propia caja, composición, color y tallas
    const { data: varianteCreada, error: errVar } = await supabase
      .from("etq_variantes")
      .insert({
        item_id: itemVarianteId,
        palet: vPalet.trim() || null,
        color: vColor.trim() || null,
        composicion: vComposicion.trim() || null,
        pais: vPais.trim() || null,
        cajas: vCajas.trim(),
        cantidad: cantidadVariante,
        tallas_detalle: vTallas,
        tiene_codigo: vTieneCodigo,
        tiene_talla: vTieneTalla,
        codigo_nuevo: vCodigoNuevo,
        inen_marquilla: vInenMarquilla,
      })
      .select()
      .single();
    if (errVar) {
      setErrorMsg(errVar.message);
      return;
    }

    // 2. Sumar esa cantidad al TOTAL del código (lo que se cuadra contra factura).
    // Se relee "cajas" DIRECTO de la base (no del estado que el navegador
    // cargó al abrir este modal): si entre medio se agregó otra caja al
    // código (ej. con "+Tallas") y acá se sigue armando el texto sobre el
    // estado viejo, esa caja se pierde en silencio — mismo caso ya detectado
    // en "+Tallas" (T04026-UR-10-26) y que repitió este modal con 12351255
    // (orden ETQ-2026-01-116): se perdió la caja 92(90) al crear una variante.
    const { data: itemActualAV } = await supabase
      .from("etq_items")
      .select("cajas")
      .eq("id", itemVarianteId)
      .single();
    const nuevasCajas = ((itemActualAV?.cajas ?? item.cajas ?? "") + " " + vCajas.trim()).trim();
    const { error: errItem } = await supabase
      .from("etq_items")
      .update({
        cajas: nuevasCajas,
        cantidad_contada: sumarCajas(nuevasCajas),
        actualizado_en: new Date().toISOString(),
      })
      .eq("id", itemVarianteId);
    if (errItem) {
      setErrorMsg(errItem.message);
      return;
    }

    // Registrar el movimiento (mesa + hora) para la medición de producción
    await supabase.from("etq_movimientos").insert({
      orden_id: id,
      item_id: itemVarianteId,
      mesa_id: mesaActivaId || null,
      fase: faseActiva,
      codigo: item.codigo,
      caja: vCajas.trim(),
      cantidad: cantidadVariante,
    });

    // Registrar el desglose de tallas por caja de la variante. Si trae una
    // sola caja, el total es de esa caja. Si trae varias (ej. "245(12)
    // 250(6)"), se reparte proporcional al tamaño de cada una — antes se
    // guardaba TODO el total bajo la primera caja nada más, dejando las
    // demás sin desglose.
    const cajasVariante = extraerCajasIndividuales(vCajas);
    if (cajasVariante.length === 1) {
      await supabase.from("etq_tallas_por_caja").insert({
        item_id: itemVarianteId,
        variante_id: varianteCreada?.id ?? null,
        caja: cajasVariante[0].caja,
        numero_caja: cajasVariante[0].numeroCaja,
        tallas_detalle: vTallas,
      });
    } else if (cajasVariante.length > 1) {
      const repartoVariante = repartirTallasPorCaja(vTallas, cajasVariante);
      await supabase.from("etq_tallas_por_caja").insert(
        repartoVariante.map((r) => ({
          item_id: itemVarianteId,
          variante_id: varianteCreada?.id ?? null,
          caja: r.caja,
          numero_caja: r.numeroCaja,
          tallas_detalle: r.tallas,
        }))
      );
    }

    // Dejar registro en el historial, para poder auditar más adelante
    // cuándo se creó esta variante y con qué valores.
    await supabase.from("etq_variantes_historial").insert({
      variante_id: varianteCreada?.id ?? null,
      item_id: itemVarianteId,
      orden_id: id,
      codigo: item.codigo,
      accion: "creada",
      valores_antes: null,
      valores_despues: {
        palet: vPalet.trim() || null,
        color: vColor.trim() || null,
        composicion: vComposicion.trim() || null,
        pais: vPais.trim() || null,
        cajas: vCajas.trim(),
        cantidad: cantidadVariante,
        tallas_detalle: vTallas,
        tiene_codigo: vTieneCodigo,
        tiene_talla: vTieneTalla,
        codigo_nuevo: vCodigoNuevo,
        inen_marquilla: vInenMarquilla,
      },
      mesa_id: mesaActivaId || null,
    });

    setShowAgregarVariante(false);
    setToast(`Variante agregada a ${item.codigo}.`);
    setItemExpandidoId(itemVarianteId);
    cargar();
  }

  function abrirEditarVariante(item: Item, v: Variante) {
    setItemEditarVarianteId(item.id);
    setVarianteEditId(v.id);
    setEdvPalet(v.palet ?? "");
    setEdvColor(v.color ?? "");
    setEdvComposicion(v.composicion ?? "");
    setEdvPais(v.pais ?? "");
    setEdvCajas(v.cajas ?? "");
    setEdvTallas(v.tallas_detalle ?? {});
    setEdvTieneCodigo(v.tiene_codigo ?? null);
    setEdvTieneTalla(v.tiene_talla ?? null);
    setEdvCodigoNuevo(v.codigo_nuevo ?? false);
    setEdvInenMarquilla(v.inen_marquilla ?? null);
    setHistorialEditarVariante([]);
    setErrorMsg(null);
    setShowEditarVariante(true);
  }

  function registrarHistorialEditarVariante() {
    setHistorialEditarVariante((h) => [
      ...h,
      {
        vPalet: edvPalet, vColor: edvColor, vComposicion: edvComposicion, vPais: edvPais, vCajas: edvCajas,
        vTallas: edvTallas, vTieneCodigo: edvTieneCodigo, vTieneTalla: edvTieneTalla,
        vCodigoNuevo: edvCodigoNuevo, vInenMarquilla: edvInenMarquilla,
      },
    ]);
  }

  function deshacerEditarVariante() {
    setHistorialEditarVariante((h) => {
      if (h.length === 0) return h;
      const nuevo = h.slice(0, -1);
      const anterior = h[h.length - 1];
      setEdvPalet(anterior.vPalet);
      setEdvColor(anterior.vColor);
      setEdvComposicion(anterior.vComposicion);
      setEdvPais(anterior.vPais);
      setEdvCajas(anterior.vCajas);
      setEdvTallas(anterior.vTallas);
      setEdvTieneCodigo(anterior.vTieneCodigo);
      setEdvTieneTalla(anterior.vTieneTalla);
      setEdvCodigoNuevo(anterior.vCodigoNuevo);
      setEdvInenMarquilla(anterior.vInenMarquilla);
      return nuevo;
    });
  }

  // Guarda los cambios de una variante existente. Como su caja ya estaba
  // sumada dentro del campo Cajas del código padre, si la caja cambió hay
  // que REEMPLAZAR el texto viejo por el nuevo ahí (no sumarla de nuevo),
  // y recalcular el contado. Deja además un registro de auditoría con los
  // valores de antes y después.
  async function guardarEditarVariante() {
    if (!itemEditarVarianteId || !varianteEditId) return;
    const cantidadVariante = sumarCajas(edvCajas);
    if (cantidadVariante === 0) {
      setErrorMsg("Ingresa la caja de esta variante con su cantidad, ej. 245(12).");
      return;
    }

    const item = items.find((i) => i.id === itemEditarVarianteId);
    const varianteOriginal = variantes.find((v) => v.id === varianteEditId);
    if (!item || !varianteOriginal) return;

    const valoresAntes = {
      palet: varianteOriginal.palet,
      color: varianteOriginal.color,
      composicion: varianteOriginal.composicion,
      pais: varianteOriginal.pais,
      cajas: varianteOriginal.cajas,
      cantidad: varianteOriginal.cantidad,
      tallas_detalle: varianteOriginal.tallas_detalle,
      tiene_codigo: varianteOriginal.tiene_codigo,
      tiene_talla: varianteOriginal.tiene_talla,
      codigo_nuevo: varianteOriginal.codigo_nuevo,
      inen_marquilla: varianteOriginal.inen_marquilla,
    };
    const valoresDespues = {
      palet: edvPalet.trim() || null,
      color: edvColor.trim() || null,
      composicion: edvComposicion.trim() || null,
      pais: edvPais.trim() || null,
      cajas: edvCajas.trim(),
      cantidad: cantidadVariante,
      tallas_detalle: edvTallas,
      tiene_codigo: edvTieneCodigo,
      tiene_talla: edvTieneTalla,
      codigo_nuevo: edvCodigoNuevo,
      inen_marquilla: edvInenMarquilla,
    };

    const { error: errVar } = await supabase
      .from("etq_variantes")
      .update(valoresDespues)
      .eq("id", varianteEditId);
    if (errVar) {
      setErrorMsg(errVar.message);
      return;
    }

    // Si cambió el texto de la caja, reemplazarlo dentro del total de cajas
    // del código padre (la caja vieja de esta variante ya estaba ahí sumada).
    // Igual que en guardarAgregarVariante: se relee "cajas" fresco de la
    // base antes de recalcular, para no pisar una caja que se haya agregado
    // (ej. con "+Tallas") después de que este modal cargó su estado.
    const cajaVieja = (varianteOriginal.cajas ?? "").trim();
    const cajaNueva = edvCajas.trim();
    if (cajaVieja !== cajaNueva) {
      const { data: itemActualEV } = await supabase
        .from("etq_items")
        .select("cajas")
        .eq("id", item.id)
        .single();
      const cajasActuales = itemActualEV?.cajas ?? item.cajas ?? "";
      const nuevasCajasItem = (
        cajaVieja && cajasActuales.includes(cajaVieja)
          ? cajasActuales.replace(cajaVieja, cajaNueva)
          : (cajasActuales + " " + cajaNueva)
      ).replace(/\s+/g, " ").trim();
      const { error: errItem } = await supabase
        .from("etq_items")
        .update({
          cajas: nuevasCajasItem,
          cantidad_contada: sumarCajas(nuevasCajasItem),
          actualizado_en: new Date().toISOString(),
        })
        .eq("id", item.id);
      if (errItem) {
        setErrorMsg(errItem.message);
        return;
      }
    }

    // Recalcular el desglose de tallas-por-caja de esta variante desde cero
    // (se borra lo que tenía y se vuelve a armar con los valores nuevos) —
    // así cubre tanto una sola caja como varias ("245(12) 250(6)"), que
    // antes quedaban todas bajo la primera caja nada más.
    await supabase.from("etq_tallas_por_caja").delete().eq("variante_id", varianteEditId);
    const cajasEdvVariante = extraerCajasIndividuales(cajaNueva);
    if (cajasEdvVariante.length === 1) {
      await supabase.from("etq_tallas_por_caja").insert({
        item_id: item.id,
        variante_id: varianteEditId,
        caja: cajasEdvVariante[0].caja,
        numero_caja: cajasEdvVariante[0].numeroCaja,
        tallas_detalle: edvTallas,
      });
    } else if (cajasEdvVariante.length > 1) {
      const repartoEdvVariante = repartirTallasPorCaja(edvTallas, cajasEdvVariante);
      await supabase.from("etq_tallas_por_caja").insert(
        repartoEdvVariante.map((r) => ({
          item_id: item.id,
          variante_id: varianteEditId,
          caja: r.caja,
          numero_caja: r.numeroCaja,
          tallas_detalle: r.tallas,
        }))
      );
    }

    await supabase.from("etq_variantes_historial").insert({
      variante_id: varianteEditId,
      item_id: item.id,
      orden_id: id,
      codigo: item.codigo,
      accion: "editada",
      valores_antes: valoresAntes,
      valores_despues: valoresDespues,
      mesa_id: mesaActivaId || null,
    });

    setShowEditarVariante(false);
    setToast(`Variante de ${item.codigo} actualizada.`);
    cargar();
  }

  // Quita la caja de la variante del total del código padre, borra su
  // desglose de tallas-por-caja y la variante misma, dejando registro en
  // el historial con los valores que tenía antes de eliminarla.
  async function confirmarEliminarVariante() {
    if (!varianteAEliminar) return;
    const { item, variante: v } = varianteAEliminar;

    const cajaVariante = (v.cajas ?? "").trim();
    const cajasActuales = item.cajas ?? "";
    const nuevasCajasItem = (
      cajaVariante && cajasActuales.includes(cajaVariante)
        ? cajasActuales.replace(cajaVariante, "")
        : cajasActuales
    ).replace(/\s+/g, " ").trim();

    const { error: errItem } = await supabase
      .from("etq_items")
      .update({
        cajas: nuevasCajasItem,
        cantidad_contada: sumarCajas(nuevasCajasItem),
        actualizado_en: new Date().toISOString(),
      })
      .eq("id", item.id);
    if (errItem) {
      setErrorMsg(errItem.message);
      setVarianteAEliminar(null);
      return;
    }

    await supabase.from("etq_tallas_por_caja").delete().eq("variante_id", v.id);

    await supabase.from("etq_variantes_historial").insert({
      variante_id: v.id,
      item_id: item.id,
      orden_id: id,
      codigo: item.codigo,
      accion: "eliminada",
      valores_antes: {
        palet: v.palet, color: v.color, composicion: v.composicion, cajas: v.cajas,
        cantidad: v.cantidad, tallas_detalle: v.tallas_detalle, tiene_codigo: v.tiene_codigo,
        tiene_talla: v.tiene_talla, codigo_nuevo: v.codigo_nuevo, inen_marquilla: v.inen_marquilla,
      },
      valores_despues: null,
      mesa_id: mesaActivaId || null,
    });

    await supabase.from("etq_variantes").delete().eq("id", v.id);

    setVarianteAEliminar(null);
    setToast(`Variante eliminada de ${item.codigo}.`);
    cargar();
  }

  // Trae y muestra el historial de auditoría de variantes de un código
  // (creaciones, ediciones y eliminaciones), con sus valores de antes/después.
  async function abrirHistorialVariantes(item: Item) {
    setItemHistorialId(item.id);
    setShowHistorialVariantes(true);
    const { data } = await supabase
      .from("etq_variantes_historial")
      .select("*")
      .eq("item_id", item.id)
      .order("creado_en", { ascending: false });
    setHistorialVariantesCargado((data as HistorialVarianteEntry[]) ?? []);
  }

  // Vista previa de la suma mientras se escribe
  const previewSuma = sumarCajas(fCajas);

  // Variantes ya registradas de este código (si se está editando uno
  // existente), para mostrarlas separadas del formulario y no confundir
  // sus tallas con las del código base al comparar contra las cajas.
  const variantesDelCodigoEnEdicion = editId ? variantes.filter((v) => v.item_id === editId) : [];
  const sumaTallasVariantesEnEdicion = variantesDelCodigoEnEdicion.reduce(
    (acc, v) => acc + sumarTallas(v.tallas_detalle),
    0
  );

  // Resumen agrupado por descripción, para el Informe Final (lo que factura contabilidad)
  const resumenPorDescripcion = useMemo(() => {
    const grupos = new Map<
      string,
      {
        descripcion: string;
        cantidadFactura: number;
        cantidadInventario: number;
        totalEtiquetas: number;
      }
    >();
    items.forEach((it) => {
      const textoOriginal = (it.descripcion ?? it.codigo ?? "Sin descripción").trim() || "Sin descripción";
      // Clave normalizada SOLO para agrupar: mismo texto en mayúsculas y con
      // espacios múltiples colapsados a uno solo, para que "BATA DE 2 PIEZAS",
      // "Bata de 2 Piezas" y "BATA DE  2 PIEZAS" se unifiquen en una sola fila
      // aunque vengan escritas con capitalización o espacios distintos.
      const clave = textoOriginal.toUpperCase().replace(/\s+/g, " ");
      const actual = grupos.get(clave) ?? {
        descripcion: textoOriginal, // se conserva el primer texto tal como vino
        cantidadFactura: 0,
        cantidadInventario: 0,
        totalEtiquetas: 0,
      };
      actual.cantidadFactura += Number(it.cantidad_factura || 0);
      actual.cantidadInventario += Number(it.cantidad_contada || 0);

      // Total de etiquetas = suma de tallas del código MÁS las de cada una
      // de sus variantes de color/composición (nunca en vez de — el
      // desglose propio del código, it.tallas_detalle, siempre representa
      // solo SU porción, ya sin lo que corresponde a las variantes, igual
      // que en el reporte de Inventario). Antes, si el código tenía alguna
      // variante, se descartaba por completo su propia porción y el total
      // de etiquetas salía más bajo que el real — descuadre detectado al
      // comparar el Informe Final contra el Excel de Inventario (orden
      // ETQ-2026-01-079: 32790 en el informe vs 36951 en el Excel).
      actual.totalEtiquetas += sumarTallas(it.tallas_detalle);
      const variantesDelItem = variantes.filter((v) => v.item_id === it.id);
      variantesDelItem.forEach((v) => {
        actual.totalEtiquetas += sumarTallas(v.tallas_detalle);
      });

      grupos.set(clave, actual);
    });
    return Array.from(grupos.values()).sort((a, b) => a.descripcion.localeCompare(b.descripcion));
  }, [items, variantes]);

  // Unifica las descripciones por categoría (primera palabra útil): por
  // ejemplo "BLUSA KIMONO", "BLUSA LARGA" y "BLUSA" se suman en una sola
  // fila "BLUSA". Se calcula sobre resumenPorDescripcion, que ya sumó por
  // descripción exacta — aquí solo se agrupa un nivel más.
  const resumenPorCategoria = useMemo(() => {
    const grupos = new Map<
      string,
      { descripcion: string; cantidadFactura: number; cantidadInventario: number; totalEtiquetas: number }
    >();
    resumenPorDescripcion.forEach((g) => {
      const categoria = categoriaDeDescripcion(g.descripcion);
      const actual = grupos.get(categoria) ?? {
        descripcion: categoria,
        cantidadFactura: 0,
        cantidadInventario: 0,
        totalEtiquetas: 0,
      };
      actual.cantidadFactura += g.cantidadFactura;
      actual.cantidadInventario += g.cantidadInventario;
      actual.totalEtiquetas += g.totalEtiquetas;
      grupos.set(categoria, actual);
    });
    return Array.from(grupos.values()).sort((a, b) => a.descripcion.localeCompare(b.descripcion));
  }, [resumenPorDescripcion]);

  // Alterna entre ver el detalle completo (por descripción exacta) o el
  // resumen unificado (por categoría). Por defecto, el resumen unificado
  // para ropa/calzado (es lo que se pidió para esas órdenes), pero para
  // cualquier otro tipo de producto (ej. vinos, bazar) arranca en detalle
  // exacto — agrupar por "primera palabra útil" no tiene sentido ahí y
  // termina mezclando productos distintos bajo una categoría inventada.
  // `overrideVerCategoria` solo se llena si el usuario le da clic al botón
  // de alternar; mientras esté en null, se usa el valor por defecto según
  // el tipo de producto de la orden.
  const [overrideVerCategoria, setOverrideVerCategoria] = useState<boolean | null>(null);
  const verInformePorCategoria =
    overrideVerCategoria ?? (orden?.tipo_producto === "ropa" || orden?.tipo_producto === "calzado");
  const setVerInformePorCategoria = (actualizar: (v: boolean) => boolean) =>
    setOverrideVerCategoria(actualizar(verInformePorCategoria));
  const filasInforme = verInformePorCategoria ? resumenPorCategoria : resumenPorDescripcion;
  const totalesInformeFilas = filasInforme.reduce(
    (acc, g) => ({
      factura: acc.factura + g.cantidadFactura,
      inventario: acc.inventario + g.cantidadInventario,
      etiquetas: acc.etiquetas + g.totalEtiquetas,
    }),
    { factura: 0, inventario: 0, etiquetas: 0 }
  );

  const totalesInforme = resumenPorDescripcion.reduce(
    (acc, g) => ({
      factura: acc.factura + g.cantidadFactura,
      inventario: acc.inventario + g.cantidadInventario,
      etiquetas: acc.etiquetas + g.totalEtiquetas,
    }),
    { factura: 0, inventario: 0, etiquetas: 0 }
  );

  // Producción por mesa (para el reporte del día)
  const [movimientos, setMovimientos] = useState<{ mesa_id: string | null; cantidad: number; creado_en: string }[]>([]);
  const [showReporte, setShowReporte] = useState(false);
  const [diaReporte, setDiaReporte] = useState(new Date().toISOString().slice(0, 10));

  async function cargarReporte() {
    const { data } = await supabase
      .from("etq_movimientos")
      .select("mesa_id, cantidad, creado_en")
      .eq("orden_id", id);
    setMovimientos(data ?? []);
    setShowReporte(true);
  }

  // Días que realmente tienen movimientos (para el selector)
  const diasConMovimientos = Array.from(
    new Set(movimientos.map((m) => m.creado_en.slice(0, 10)))
  ).sort((a, b) => b.localeCompare(a));

  function produccionMesa(mesaId: string) {
    const movs = movimientos.filter(
      (m) => m.mesa_id === mesaId && m.creado_en.slice(0, 10) === diaReporte
    );
    const unidades = movs.reduce((a, m) => a + Number(m.cantidad || 0), 0);
    const cajas = movs.length;
    let minutos = 0;
    if (movs.length >= 2) {
      const fechas = movs.map((m) => new Date(m.creado_en).getTime()).sort((a, b) => a - b);
      minutos = Math.round((fechas[fechas.length - 1] - fechas[0]) / 60000);
    }
    return { unidades, cajas, minutos };
  }

  return (
    <div className="flex min-h-screen">
      <Sidebar activePath="/etiquetado" />
      <main className="flex-1 min-w-0">
        <Topbar />
        <div className="px-6.5 pt-5.5 pb-10 max-w-[1120px]">
          <Link href="/etiquetado" className="inline-flex items-center gap-1.5 text-[12.5px] text-text-faint hover:text-text mb-4">
            <ArrowLeft size={14} /> Volver a etiquetado
          </Link>

          {loading ? (
            <p className="text-[13px] text-text-faint">Cargando…</p>
          ) : !orden ? (
            <div className="card p-8 text-center"><p className="text-[13px] text-text-faint">No se encontró la orden.</p></div>
          ) : (
            <>
              <div className="flex items-center gap-3 mb-5 flex-wrap">
                <h1 className="text-[21px] font-semibold">{orden.numero_etq}</h1>
                <span
                  className={`text-[10.5px] px-2 py-0.5 rounded-full capitalize ${
                    orden.concluida_en
                      ? "bg-green/15 text-[#6ee7b7]"
                      : "bg-accent/[0.18] text-[#c4b8ff]"
                  }`}
                >
                  {orden.estado}
                </span>
                {orden.concluida_en && (
                  <span className="text-[11px] text-text-faint">
                    Concluida el {new Date(orden.concluida_en).toLocaleString("es-EC")}
                  </span>
                )}
                <span className="flex items-center gap-1.5 text-[12.5px] text-text-dim">
                  {orden.origen === "etyecu" ? <Package size={14} /> : <Building2 size={14} />}
                  {orden.cliente_nombre} · <span className="capitalize">{orden.tipo_producto}</span>
                </span>
                <div className="ml-auto flex gap-2">
                  <button
                    onClick={() => setShowConcluir(true)}
                    className={`text-[11.5px] font-semibold px-3 py-1.5 rounded-lg ${
                      orden.concluida_en
                        ? "btn-secondary"
                        : "bg-green/[0.18] text-[#6ee7b7] hover:bg-green/[0.28]"
                    }`}
                  >
                    {orden.concluida_en ? "Reabrir orden" : "Concluir orden"}
                  </button>
                  <button
                    onClick={abrirDatosInforme}
                    className="btn-secondary text-[11.5px] font-semibold px-3 py-1.5 rounded-lg"
                  >
                    Datos del informe
                  </button>
                  <div className="relative">
                    <button
                      onClick={() => setShowMenuInforme((v) => !v)}
                      className="btn-primary flex items-center gap-1 text-[11.5px] font-semibold px-3 py-1.5 rounded-lg"
                    >
                      <FileText size={13} /> Generar informe final
                    </button>
                    {showMenuInforme && (
                      <>
                        <div className="fixed inset-0 z-10" onClick={() => setShowMenuInforme(false)} />
                        <div className="absolute right-0 top-[calc(100%+4px)] z-20 w-[220px] card p-1.5">
                          <button
                            onClick={() => {
                              setShowMenuInforme(false);
                              setFormatoInforme("general");
                              setShowInforme(true);
                            }}
                            className="w-full text-left px-3 py-2 rounded-md text-[12.5px] hover:bg-white/[0.06]"
                          >
                            Informe General
                            <span className="block text-[10.5px] text-text-faint">Detalle completo (factura, inventario, etiquetas)</span>
                          </button>
                          <button
                            onClick={() => {
                              setShowMenuInforme(false);
                              setFormatoInforme("basico");
                              setShowInforme(true);
                            }}
                            className="w-full text-left px-3 py-2 rounded-md text-[12.5px] hover:bg-white/[0.06]"
                          >
                            Informe Básico
                            <span className="block text-[10.5px] text-text-faint">Solo descripción y total de etiquetas</span>
                          </button>
                          <button
                            onClick={() => {
                              setShowMenuInforme(false);
                              setFormatoInforme("licores");
                              cargarFotosLicores();
                              setShowGestionFotosLicores(true);
                            }}
                            className="w-full text-left px-3 py-2 rounded-md text-[12.5px] hover:bg-white/[0.06]"
                          >
                            Informe Licores
                            <span className="block text-[10.5px] text-text-faint">Formato de novedades con fotografías</span>
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                </div>
              </div>

              {errorMsg && <div className="mb-4 px-4 py-2.5 rounded-lg bg-red/10 border border-red/20 text-[12px] text-[#fca5a5]">{errorMsg}</div>}

              <div className="grid grid-cols-4 gap-3 mb-5">
                <div className="card p-4"><p className="text-[11px] uppercase tracking-wide text-text-faint mb-1">Factura</p><p className="text-[20px] font-semibold">{totalFactura}</p></div>
                <div className="card p-4"><p className="text-[11px] uppercase tracking-wide text-text-faint mb-1">Contado (etiquetas)</p><p className="text-[20px] font-semibold">{totalContado}</p></div>
                <div className="card p-4"><p className="text-[11px] uppercase tracking-wide text-text-faint mb-1">Completos</p><p className="text-[20px] font-semibold text-[#6ee7b7]">{completos}<span className="text-[13px] text-text-faint">/{items.length}</span></p></div>
                <div className="card p-4"><p className="text-[11px] uppercase tracking-wide text-text-faint mb-1">Con problema</p><p className="text-[20px] font-semibold text-[#fca5a5]">{conProblema}</p></div>
              </div>

              {/* Barra de captura rápida: código -> caja -> ENTER */}
              <div className="card p-3 mb-3 bg-accent/[0.04] border-accent-2/25">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-[11px] uppercase tracking-wide text-[#c4b8ff] font-semibold px-1">
                    Captura rápida
                  </span>
                  {/* Selector de mesa activa */}
                  <select
                    value={mesaActivaId}
                    onChange={(e) => setMesaActivaId(e.target.value)}
                    className="card px-2.5 py-2 text-[12px] outline-none"
                    title="Mesa que está capturando"
                  >
                    <option value="">Sin mesa</option>
                    {mesas.map((m) => (
                      <option key={m.id} value={m.id}>{m.nombre}</option>
                    ))}
                  </select>
                  <button
                    onClick={() => setShowMesas(true)}
                    className="card px-2.5 py-2 text-[11.5px] text-text-dim hover:text-text"
                    title="Gestionar mesas"
                  >
                    <Users size={14} />
                  </button>
                  {/* Fase de trabajo: se guarda en cada movimiento para medir
                      por separado el tiempo de inventario y el de etiquetado */}
                  <div
                    className="flex items-center gap-0.5 card p-0.5"
                    title="Fase que se está registrando (para los reportes de tiempo)"
                  >
                    {(["inventario", "etiquetado"] as const).map((f) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => cambiarFase(f)}
                        className={`text-[11px] font-semibold px-2.5 py-1.5 rounded-md capitalize transition-colors ${
                          faseActiva === f
                            ? f === "inventario"
                              ? "bg-amber/[0.22] text-[#fbbf24]"
                              : "bg-accent/[0.22] text-[#c4b8ff]"
                            : "text-text-faint hover:text-text"
                        }`}
                      >
                        {f}
                      </button>
                    ))}
                  </div>
                  <div className="relative flex-1 min-w-[180px]">
                    <input
                      id="q-codigo"
                      value={qCodigo}
                      onChange={(e) => setQCodigo(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          document.getElementById("q-caja")?.focus();
                        }
                      }}
                      placeholder="Código (busca o crea)…"
                      autoComplete="off"
                      className="w-full card px-3 py-2 text-[13px] outline-none font-mono"
                    />
                    {sugerencias.length > 0 && (
                      <div className="absolute z-20 mt-1 w-full card border border-border-strong rounded-lg overflow-hidden shadow-xl">
                        {sugerencias.map((s) => {
                          const est = estadoItem(s);
                          return (
                            <div
                              key={s.id}
                              className="w-full flex items-center justify-between gap-2 px-3 py-2 text-[12px] hover:bg-white/[0.04] border-b border-border last:border-b-0 flex-wrap"
                            >
                              <button
                                onClick={() => elegirSugerencia(s)}
                                className="flex-1 flex items-center gap-2 text-left"
                              >
                                <span className="font-mono font-medium">{s.codigo}</span>
                                <span className="text-text-faint truncate">{s.descripcion ?? ""}</span>
                              </button>
                              <span className="flex items-center gap-2 shrink-0">
                                <span className="text-text-faint">{s.cantidad_contada}/{s.cantidad_factura}</span>
                                <span className={`text-[9.5px] px-1.5 py-0.5 rounded-full ${est.clase}`}>{est.texto}</span>
                                {variantes.some((v) => v.item_id === s.id) && (
                                  <button
                                    onClick={() => {
                                      setSugerencias([]);
                                      setQCodigo("");
                                      setItemExpandidoId(s.id);
                                      setTimeout(() => {
                                        document
                                          .getElementById(`fila-item-${s.id}`)
                                          ?.scrollIntoView({ behavior: "smooth", block: "center" });
                                      }, 50);
                                      setFlashId(s.id);
                                      setTimeout(() => setFlashId(null), 1500);
                                    }}
                                    className="flex items-center gap-0.5 text-[10.5px] px-1.5 py-0.5 rounded-md bg-accent/[0.18] text-[#c4b8ff] hover:bg-accent/[0.28]"
                                    title="Ver variantes de este código"
                                  >
                                    <Layers size={11} />
                                    {variantes.filter((v) => v.item_id === s.id).length}
                                  </button>
                                )}
                                <button
                                  onClick={() => {
                                    setSugerencias([]);
                                    setQCodigo("");
                                    abrirAgregarVariante(s);
                                  }}
                                  className="text-[10.5px] px-2 py-0.5 rounded-md bg-amber/[0.15] text-[#fbbf24] hover:bg-amber/[0.25]"
                                  title="Agregar variante de color/composición"
                                >
                                  + Variante
                                </button>
                                <button
                                  onClick={() => {
                                    setSugerencias([]);
                                    setQCodigo("");
                                    abrirAgregarTallas(s);
                                  }}
                                  className="text-[10.5px] px-2 py-0.5 rounded-md bg-green/[0.15] text-[#6ee7b7] hover:bg-green/[0.25]"
                                  title="Agregar tallas de una caja nueva"
                                >
                                  + Tallas
                                </button>
                                <button
                                  onClick={() => {
                                    setSugerencias([]);
                                    setQCodigo("");
                                    abrirEditar(s);
                                  }}
                                  className="text-[10.5px] px-2 py-0.5 rounded-md bg-accent/[0.15] text-[#c4b8ff] hover:bg-accent/[0.25]"
                                >
                                  Editar
                                </button>
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                  <div className="w-[160px]">
                    <input
                      id="q-caja"
                      value={qCaja}
                      onChange={(e) => setQCaja(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          capturaRapida();
                        }
                      }}
                      placeholder="Caja ej. 183(24)"
                      autoComplete="off"
                      className="w-full card px-3 py-2 text-[13px] outline-none font-mono"
                    />
                  </div>
                  <button
                    onClick={capturaRapida}
                    disabled={capturandoRapido}
                    className="btn-primary text-[12.5px] font-semibold px-4 py-2 rounded-lg disabled:opacity-50"
                  >
                    Agregar
                  </button>
                </div>
                <p className="text-[10.5px] text-text-faint mt-1.5 px-1">
                  Escribe el código y presiona Enter, luego la caja con su cantidad y Enter otra vez. Si el código ya existe le suma la caja; si no, lo crea.
                </p>
              </div>

              <div className="flex items-center justify-between mb-2">
                <h2 className="text-[14px] font-semibold">Inventario por código</h2>
                <div className="flex gap-2">
                  <label className="btn-secondary flex items-center gap-1 text-[11.5px] font-semibold px-2.5 py-1.5 rounded-lg cursor-pointer">
                    <Upload size={13} /> Cargar Excel
                    <input type="file" accept=".xlsx,.xls,.xlsm" onChange={cargarExcel} className="hidden" />
                  </label>
                  <button onClick={abrirNuevo} className="btn-secondary flex items-center gap-1 text-[11.5px] font-semibold px-2.5 py-1.5 rounded-lg"><Plus size={13} /> Agregar código</button>
                  <button onClick={cargar} className="btn-secondary flex items-center gap-1 text-[11.5px] font-semibold px-2.5 py-1.5 rounded-lg" title="Refrescar"><RefreshCw size={13} /> Refrescar</button>
                  <button onClick={cargarReporte} className="btn-secondary flex items-center gap-1 text-[11.5px] font-semibold px-2.5 py-1.5 rounded-lg" title="Producción por mesa"><BarChart3 size={13} /> Reporte del día</button>
                </div>
              </div>

              {avisoExcel && <div className={`mb-3 px-3 py-2 rounded-lg text-[11.5px] ${avisoExcel.startsWith("✓") ? "bg-green/10 border border-green/20 text-[#6ee7b7]" : "bg-amber/10 border border-amber/20 text-[#fbbf24]"}`}>{avisoExcel}</div>}

              {items.length === 0 ? (
                <div className="card p-8 text-center border-dashed">
                  <p className="text-[13px] text-text-faint">Aún no hay inventario. Carga el Excel de inventario o agrega códigos a mano.</p>
                </div>
              ) : (
                <div className="card overflow-hidden">
                  <div className="grid grid-cols-[45px_105px_1fr_120px_75px_75px_105px_260px] gap-2 px-4 py-2.5 text-[10.5px] uppercase tracking-wide text-text-faint border-b border-border">
                    <span>Palet</span><span>Código</span><span>Cajas (cantidad)</span><span>Descripción</span>
                    <span className="text-right">Factura</span><span className="text-right">Contado</span>
                    <span className="text-center">Estado</span><span className="text-right">Acción</span>
                  </div>
                  {items.map((it) => {
                    const est = estadoItem(it);
                    const variantesDelItem = variantes.filter((v) => v.item_id === it.id);
                    const expandido = itemExpandidoId === it.id;
                    return (
                      <div key={it.id} id={`fila-item-${it.id}`}>
                        <div className={`grid grid-cols-[45px_105px_1fr_120px_75px_75px_105px_260px] gap-2 px-4 py-2.5 items-center border-b border-border last:border-b-0 text-[12px] transition-colors ${flashId === it.id ? "bg-green/[0.12]" : ""}`}>
                          <span className="text-text-dim">{it.palet ?? "—"}</span>
                          <span className="font-medium truncate">{it.codigo ?? "—"}</span>
                          <span className="text-text-dim truncate" title={it.cajas ?? ""}>{it.cajas ?? "—"}</span>
                          <span className="text-text-dim truncate">{it.descripcion ?? "—"}</span>
                          <span className="text-right">{it.cantidad_factura}</span>
                          <span className="text-right font-medium">{it.cantidad_contada}</span>
                          <span className="flex justify-center"><span className={`text-[10px] px-2 py-0.5 rounded-full ${est.clase}`}>{est.texto}</span></span>
                          <span className="flex items-center justify-end gap-1 flex-wrap">
                            {variantesDelItem.length > 0 && (
                              <button
                                onClick={() => setItemExpandidoId(expandido ? null : it.id)}
                                className="flex items-center gap-0.5 text-[11px] px-1.5 py-1 rounded-md bg-accent/[0.18] text-[#c4b8ff] hover:bg-accent/[0.28] whitespace-nowrap font-medium"
                                title="Ver variantes de este código"
                              >
                                <Layers size={12} />{variantesDelItem.length}
                              </button>
                            )}
                            <button onClick={() => abrirAgregarVariante(it)} className="text-[11px] px-2 py-1 rounded-md bg-amber/[0.15] text-[#fbbf24] hover:bg-amber/[0.25] whitespace-nowrap">+ Variante</button>
                            <button onClick={() => abrirAgregarTallas(it)} className="text-[11px] px-2 py-1 rounded-md bg-green/[0.15] text-[#6ee7b7] hover:bg-green/[0.25] whitespace-nowrap">+ Tallas</button>
                            <button onClick={() => abrirEditar(it)} className="text-[11px] px-2 py-1 rounded-md bg-accent/[0.15] text-[#c4b8ff] hover:bg-accent/[0.25] whitespace-nowrap">Editar</button>
                            <button onClick={() => setAEliminar(it.id)} className="text-text-faint hover:text-red-300 shrink-0 pl-1"><Trash2 size={13} /></button>
                          </span>
                        </div>

                        {/* Fila expandida: variantes de color/composición de este código */}
                        {expandido && variantesDelItem.length > 0 && (
                          <div className="px-4 py-2 bg-white/[0.02] border-b border-border last:border-b-0">
                            <div className="flex items-center justify-between mb-1.5 pl-1">
                              <p className="text-[10px] uppercase tracking-wide text-text-faint">
                                Variantes de {it.codigo}
                              </p>
                              <button
                                type="button"
                                onClick={() => abrirHistorialVariantes(it)}
                                className="flex items-center gap-1 text-[10.5px] text-[#c4b8ff] hover:underline"
                                title="Ver historial de cambios de las variantes de este código"
                              >
                                <History size={11} /> Historial
                              </button>
                            </div>
                            <div className="flex flex-col gap-1">
                              {variantesDelItem.map((v) => (
                                <div
                                  key={v.id}
                                  className="grid grid-cols-[70px_100px_85px_1fr_1fr_70px_75px] gap-2 px-2 py-1.5 rounded-md bg-white/[0.03] text-[11.5px] items-start"
                                >
                                  <span className="text-text-faint" title="Palet de esta variante">{v.palet ?? it.palet ?? "—"}</span>
                                  <span className="font-medium">{v.color ?? "—"}</span>
                                  <span className="text-text-dim truncate" title="País de esta variante">{v.pais ?? it.pais ?? "—"}</span>
                                  <span className="text-text-dim">{v.composicion ?? "—"}</span>
                                  <span className="text-text-dim font-mono text-[10.5px]">{v.cajas ?? "—"}</span>
                                  <span className="text-text-dim font-mono text-[10.5px]">
                                    {v.tallas_detalle && Object.keys(v.tallas_detalle).length > 0
                                      ? ordenarClavesDeTallas(Object.keys(v.tallas_detalle))
                                          .map((t) => `${t}:${(v.tallas_detalle ?? {})[t]}`)
                                          .join(" ")
                                      : "—"}
                                  </span>
                                  <span className="text-right font-medium">{v.cantidad}</span>
                                  <span className="flex items-center justify-end gap-2">
                                    <button
                                      type="button"
                                      onClick={() => abrirEditarVariante(it, v)}
                                      className="text-text-faint hover:text-[#c4b8ff]"
                                      title="Editar esta variante"
                                    >
                                      <Pencil size={13} />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setVarianteAEliminar({ item: it, variante: v })}
                                      className="text-text-faint hover:text-red-300"
                                      title="Eliminar esta variante"
                                    >
                                      <Trash2 size={13} />
                                    </button>
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      </main>

      {showForm && (
        <div className="fixed inset-0 bg-black/60 flex items-start justify-center z-50 p-4 overflow-y-auto">
          <div className="card w-full max-w-[600px] my-6 p-6">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-[16px] font-semibold">{editId ? "Editar código" : "Agregar código"}</h2>
              <div className="flex items-center gap-3">
                {historialForm.length > 0 && (
                  <button
                    type="button"
                    onClick={deshacerForm}
                    className="text-[11.5px] text-[#c4b8ff] hover:underline font-medium"
                  >
                    ↩ Deshacer
                  </button>
                )}
                <button onClick={() => setShowForm(false)} className="text-text-faint hover:text-text"><X size={18} /></button>
              </div>
            </div>
            {errorMsg && <div className="mb-4 px-4 py-2.5 rounded-lg bg-red/10 border border-red/20 text-[12px] text-[#fca5a5]">{errorMsg}</div>}
            <div className="grid grid-cols-2 gap-3 mb-4">
              <div><label className="text-[11.5px] text-text-faint block mb-1">Palet</label><input value={fPalet} onChange={(e) => { registrarHistorialForm(); setFPalet(e.target.value); }} className="w-full card px-3 py-2 text-[13px] outline-none" /></div>
              <div><label className="text-[11.5px] text-text-faint block mb-1">Código</label><input value={fCodigo} onChange={(e) => { registrarHistorialForm(); setFCodigo(e.target.value); }} placeholder="EL001" className="w-full card px-3 py-2 text-[13px] outline-none" /></div>
              <div className="col-span-2"><label className="text-[11.5px] text-text-faint block mb-1">Descripción</label><input value={fDescripcion} onChange={(e) => { registrarHistorialForm(); setFDescripcion(e.target.value); }} className="w-full card px-3 py-2 text-[13px] outline-none" /></div>
              <div>
                <label className="text-[11.5px] text-text-faint block mb-1">Marca</label>
                <BuscadorCatalogo
                  valor={fMarca}
                  onChange={(v) => { registrarHistorialForm(); setFMarca(v); }}
                  catalogo={catalogoMarcas}
                  onAgregarAlCatalogo={agregarMarcaAlCatalogo}
                  placeholder="Ej. Nike, Adidas…"
                />
              </div>
              <div><label className="text-[11.5px] text-text-faint block mb-1">Color</label><input value={fColor} onChange={(e) => { registrarHistorialForm(); setFColor(e.target.value); }} className="w-full card px-3 py-2 text-[13px] outline-none" /></div>
              <div>
                <label className="text-[11.5px] text-text-faint block mb-1">País de origen</label>
                <BuscadorCatalogo
                  valor={fPais}
                  onChange={(v) => { registrarHistorialForm(); setFPais(v); }}
                  catalogo={catalogoPaises}
                  onAgregarAlCatalogo={agregarPaisAlCatalogo}
                  placeholder="Ej. CHINA"
                />
              </div>
              <div><label className="text-[11.5px] text-text-faint block mb-1">Tienda</label><input value={fTienda} onChange={(e) => { registrarHistorialForm(); setFTienda(e.target.value); }} className="w-full card px-3 py-2 text-[13px] outline-none" /></div>
              <div className="col-span-2">
                <label className="text-[11.5px] text-text-faint block mb-1">Composición</label>
                <BuscadorCatalogo
                  valor={fComposicion}
                  onChange={(v) => { registrarHistorialForm(); setFComposicion(v); }}
                  catalogo={catalogoComposiciones}
                  onAgregarAlCatalogo={agregarComposicionAlCatalogo}
                  placeholder="Ej. 95% Algodón, 5% Elastano"
                />
              </div>
              <div className="col-span-2">
                <label className="text-[11.5px] text-text-faint block mb-1">Cajas (con cantidad en paréntesis)</label>
                <input
                  value={fCajas}
                  onChange={(e) => { registrarHistorialForm(); setFCajas(e.target.value); }}
                  placeholder="164(24) 165(24) 166(24)"
                  className="w-full card px-3 py-2 text-[13px] outline-none font-mono"
                />
                <p className="text-[11px] text-[#6ee7b7] mt-1">Suma automática: {previewSuma} unidades</p>
              </div>

              {variantesDelCodigoEnEdicion.length > 0 && (
                <div className="col-span-2 px-3 py-2 rounded-lg bg-amber/[0.08] border border-amber/20">
                  <p className="text-[10.5px] uppercase tracking-wide text-[#fbbf24] mb-1">
                    Este código tiene {variantesDelCodigoEnEdicion.length} variante(s) — sus cajas ya están
                    incluidas arriba, pero sus tallas se guardan aparte
                  </p>
                  <div className="flex flex-col gap-1">
                    {variantesDelCodigoEnEdicion.map((v) => (
                      <p key={v.id} className="text-[11.5px] text-text-dim">
                        Palet {v.palet ?? fPalet ?? "—"} · {v.color ?? "—"} · {v.pais ?? fPais ?? "—"} · Caja {v.cajas ?? "—"}
                        {v.tallas_detalle && Object.keys(v.tallas_detalle).length > 0 && (
                          <> · {ordenarClavesDeTallas(Object.keys(v.tallas_detalle)).map((t) => `${t}:${(v.tallas_detalle ?? {})[t]}`).join(" ")}</>
                        )}
                      </p>
                    ))}
                  </div>
                </div>
              )}

              {/* Grid de tallas */}
              <div className="col-span-2">
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11.5px] text-text-faint">Cantidad por talla</label>
                  <button
                    type="button"
                    onClick={abrirConfigTallas}
                    className="text-[10.5px] text-[#c4b8ff] hover:underline"
                  >
                    Configurar tallas
                  </button>
                </div>
                {tallasOrden.length === 0 ? (
                  <p className="text-[11px] text-amber">
                    No hay tallas configuradas para esta orden.{" "}
                    <button type="button" onClick={abrirConfigTallas} className="text-[#c4b8ff] hover:underline">
                      Configúralas aquí.
                    </button>
                  </p>
                ) : (
                  <>
                    <div className="flex flex-wrap gap-2">
                      {tallasOrden.map((t) => (
                        <div key={t} className="flex flex-col items-center">
                          <span className="text-[10px] text-text-faint mb-0.5">{t}</span>
                          <input
                            value={fTallas[t] ?? ""}
                            onChange={(e) => {
                              registrarHistorialForm();
                              const v = e.target.value;
                              setFTallas((prev) => {
                                const nuevo = { ...prev };
                                if (v === "" || Number(v) === 0) delete nuevo[t];
                                else nuevo[t] = Number(v);
                                return nuevo;
                              });
                            }}
                            type="number"
                            className="w-[52px] card px-1.5 py-1.5 text-[12px] outline-none text-center"
                          />
                        </div>
                      ))}
                      <BotonNuevaTalla onAgregar={agregarTallaNueva} />
                    </div>
                    <MultiplicadorTallas tallas={fTallas} onAplicar={(nuevo) => { registrarHistorialForm(); setFTallas(nuevo); }} />
                    {/* Aviso visual si tallas no cuadran con cajas — se compara contra
                        las tallas del código MÁS las de sus variantes, ya que las cajas
                        de las variantes vienen incluidas en el total de arriba. */}
                    {(() => {
                      const sumaTallas = sumarTallas(fTallas) + sumaTallasVariantesEnEdicion;
                      if (sumaTallas === 0) return null;
                      if (sumaTallas === previewSuma) {
                        return (
                          <p className="text-[11px] text-[#6ee7b7] mt-1.5">
                            ✓ Tallas cuadran con las cajas ({sumaTallas}
                            {sumaTallasVariantesEnEdicion > 0 ? `, incluye ${sumaTallasVariantesEnEdicion} de variante(s)` : ""}).
                          </p>
                        );
                      }
                      return (
                        <p className="text-[11px] text-[#fbbf24] mt-1.5">
                          ⚠ Las tallas suman {sumaTallas}
                          {sumaTallasVariantesEnEdicion > 0 ? ` (incluye ${sumaTallasVariantesEnEdicion} de variante(s))` : ""} pero las
                          cajas suman {previewSuma}. Revisa (puedes guardar igual).
                        </p>
                      );
                    })()}
                  </>
                )}
              </div>
              <div>
                <label className="text-[11.5px] text-text-faint block mb-1">
                  Cantidad de factura {editId && <span className="text-amber">(bloqueado tras crear el código)</span>}
                </label>
                <input
                  value={fFactura}
                  onChange={(e) => { registrarHistorialForm(); setFFactura(e.target.value); }}
                  type="number"
                  disabled={!!editId}
                  title={editId ? "No se puede editar la factura de un código ya creado" : undefined}
                  className="w-full card px-3 py-2 text-[13px] outline-none disabled:opacity-50 disabled:cursor-not-allowed"
                />
              </div>
              <div><label className="text-[11.5px] text-text-faint block mb-1">Tipo de etiqueta</label>
                <select value={fTipoEtiqueta} onChange={(e) => { registrarHistorialForm(); setFTipoEtiqueta(e.target.value); }} className="w-full card px-3 py-2 text-[13px] outline-none">
                  <option value="COSIDO">Cosido</option><option value="TERMOFIJADO">Termofijado</option><option value="ADHESIVA">Adhesiva</option>
                </select>
              </div>
              <div className="col-span-2"><label className="text-[11.5px] text-text-faint block mb-1">Novedad (ej. DOBLE, CONJUNTO)</label><input value={fNovedad} onChange={(e) => { registrarHistorialForm(); setFNovedad(e.target.value); }} className="w-full card px-3 py-2 text-[13px] outline-none" /></div>
              <div className="col-span-2">
                <label className="text-[11.5px] text-text-faint block mb-1.5">Para impresión de etiqueta</label>
                <div className="flex gap-2">
                  <BotonTresEstados label="Tiene código" valor={fTieneCodigo} onChange={(v) => { registrarHistorialForm(); setFTieneCodigo(v); }} />
                  <BotonTresEstados label="Tiene talla" valor={fTieneTalla} onChange={(v) => { registrarHistorialForm(); setFTieneTalla(v); }} />
                  <CheckDosEstados label="Código nuevo" valor={fCodigoNuevo} onChange={(v) => { registrarHistorialForm(); setFCodigoNuevo(v); }} />
                  <BotonInenMarquilla valor={fInenMarquilla} onChange={(v) => { registrarHistorialForm(); setFInenMarquilla(v); }} />
                </div>
              </div>
            </div>
            {/* Vista previa del estado en vivo */}
            {fFactura.trim() && (
              <div className="mb-4 text-[12px] text-text-dim">
                Estado: {(() => {
                  const dif = previewSuma - (Number(fFactura) || 0);
                  if (dif === 0) return <span className="text-[#6ee7b7]">Completo</span>;
                  if (dif < 0) return <span className="text-[#fca5a5]">Faltan {Math.abs(dif)}</span>;
                  return <span className="text-[#fbbf24]">Sobran {dif}</span>;
                })()}
              </div>
            )}
            <div className="flex gap-2 justify-end">
              <button onClick={() => setShowForm(false)} className="btn-secondary text-[13px] font-semibold px-4 py-2 rounded-lg">Cancelar</button>
              <button onClick={guardar} className="btn-primary text-[13px] font-semibold px-4 py-2 rounded-lg">{editId ? "Guardar" : "Agregar"}</button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: gestionar mesas del día */}
      {showMesas && (
        <div className="fixed inset-0 bg-black/60 flex items-start justify-center z-[60] p-4 overflow-y-auto">
          <div className="card w-full max-w-[560px] my-6 p-6">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-[16px] font-semibold">Mesas del día</h2>
              <button onClick={() => { setShowMesas(false); cancelarEditarMesa(); }} className="text-text-faint hover:text-text"><X size={18} /></button>
            </div>

            {/* Lista de mesas */}
            {mesas.length > 0 && (
              <div className="flex flex-col gap-2 mb-4">
                {mesas.map((m) =>
                  mesaEditId === m.id ? (
                    <div key={m.id} className="card p-3 bg-white/[0.02]">
                      <div className="grid grid-cols-[110px_1fr] gap-2 mb-2">
                        <input
                          value={editMesaNombre}
                          onChange={(e) => setEditMesaNombre(e.target.value)}
                          placeholder="Mesa 1"
                          className="card px-3 py-2 text-[13px] outline-none"
                        />
                        <input
                          value={editMesaIntegrantes}
                          onChange={(e) => setEditMesaIntegrantes(e.target.value)}
                          placeholder="Integrantes separados por coma: Juan, Pedro, María"
                          className="card px-3 py-2 text-[13px] outline-none"
                        />
                      </div>
                      <div className="flex gap-2 justify-end">
                        <button onClick={cancelarEditarMesa} className="btn-secondary text-[12px] font-semibold px-3 py-1.5 rounded-lg">
                          Cancelar
                        </button>
                        <button onClick={guardarEditarMesa} className="btn-primary text-[12px] font-semibold px-3 py-1.5 rounded-lg">
                          Guardar
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div key={m.id} className="card p-3 flex items-center justify-between bg-white/[0.02]">
                      <div>
                        <p className="text-[13px] font-medium">{m.nombre}</p>
                        <p className="text-[11.5px] text-text-faint">
                          {m.integrantes && m.integrantes.length > 0 ? m.integrantes.join(", ") : "Sin integrantes"}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <button onClick={() => abrirEditarMesa(m)} className="text-text-faint hover:text-[#c4b8ff]" title="Editar mesa">
                          <Pencil size={14} />
                        </button>
                        <button onClick={() => eliminarMesa(m.id)} className="text-text-faint hover:text-red-300" title="Eliminar mesa">
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>
                  )
                )}
              </div>
            )}

            {/* Agregar mesa */}
            <div className="border-t border-border pt-3">
              <p className="text-[11.5px] font-semibold text-text-dim mb-2">Agregar mesa</p>
              <div className="grid grid-cols-[110px_1fr] gap-2 mb-2">
                <input
                  value={nuevaMesaNombre}
                  onChange={(e) => setNuevaMesaNombre(e.target.value)}
                  placeholder="Mesa 1"
                  className="card px-3 py-2 text-[13px] outline-none"
                />
                <input
                  value={nuevaMesaIntegrantes}
                  onChange={(e) => setNuevaMesaIntegrantes(e.target.value)}
                  placeholder="Integrantes separados por coma: Juan, Pedro, María"
                  className="card px-3 py-2 text-[13px] outline-none"
                />
              </div>
              <button onClick={agregarMesa} className="btn-primary text-[12.5px] font-semibold px-4 py-2 rounded-lg">
                Agregar mesa
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: reporte de producción del día por mesa */}
      {showReporte && (
        <div className="fixed inset-0 bg-black/60 flex items-start justify-center z-[60] p-4 overflow-y-auto">
          <div className="card w-full max-w-[620px] my-6 p-6">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-[16px] font-semibold">Producción por mesa</h2>
              <button onClick={() => setShowReporte(false)} className="text-text-faint hover:text-text"><X size={18} /></button>
            </div>

            {/* Selector de día: muestra solo la producción de esa fecha */}
            <div className="flex items-center gap-2 mb-4">
              <label className="text-[11.5px] text-text-faint">Día:</label>
              <select
                value={diaReporte}
                onChange={(e) => setDiaReporte(e.target.value)}
                className="card px-2.5 py-1.5 text-[12.5px] outline-none"
              >
                {!diasConMovimientos.includes(diaReporte) && (
                  <option value={diaReporte}>{diaReporte} (sin datos)</option>
                )}
                {diasConMovimientos.map((d) => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
            </div>

            {mesas.length === 0 ? (
              <p className="text-[12.5px] text-text-faint">
                No hay mesas configuradas. Agrégalas para medir la producción.
              </p>
            ) : (
              <div className="card overflow-hidden">
                <div className="grid grid-cols-[1fr_90px_90px_90px] gap-2 px-4 py-2.5 text-[10.5px] uppercase tracking-wide text-text-faint border-b border-border">
                  <span>Mesa / integrantes</span>
                  <span className="text-right">Unidades</span>
                  <span className="text-right">Cajas</span>
                  <span className="text-right">Tiempo</span>
                </div>
                {mesas.map((m) => {
                  const p = produccionMesa(m.id);
                  return (
                    <div key={m.id} className="grid grid-cols-[1fr_90px_90px_90px] gap-2 px-4 py-3 items-center border-b border-border last:border-b-0 text-[12px]">
                      <div>
                        <p className="font-medium">{m.nombre}</p>
                        <p className="text-[10.5px] text-text-faint">
                          {m.integrantes && m.integrantes.length > 0 ? m.integrantes.join(", ") : "—"}
                        </p>
                      </div>
                      <span className="text-right font-medium">{p.unidades}</span>
                      <span className="text-right text-text-dim">{p.cajas}</span>
                      <span className="text-right text-text-dim">{p.minutos > 0 ? `${p.minutos} min` : "—"}</span>
                    </div>
                  );
                })}
              </div>
            )}
            <p className="text-[10.5px] text-text-faint mt-3">
              El tiempo se calcula entre el primer y último movimiento de cada mesa. Unidades = suma de cajas capturadas por esa mesa.
            </p>
          </div>
        </div>
      )}

      {/* Modal: agregar variante (color/composición distinta del mismo código) */}
      {showAgregarVariante && itemVarianteId && (() => {
        const item = items.find((i) => i.id === itemVarianteId);
        const sumaTallasVariante = sumarTallas(vTallas);
        const sumaCajaVariante = sumarCajas(vCajas);
        const variantesExistentes = variantes.filter((v) => v.item_id === itemVarianteId);
        return (
          <div className="fixed inset-0 bg-black/60 flex items-start justify-center z-[60] p-4 overflow-y-auto">
            <div className="card w-full max-w-[520px] my-6 p-6">
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-[16px] font-semibold">Agregar variante</h2>
                <div className="flex items-center gap-3">
                  {historialVariante.length > 0 && (
                    <button
                      type="button"
                      onClick={deshacerVariante}
                      className="text-[11.5px] text-[#c4b8ff] hover:underline font-medium"
                    >
                      ↩ Deshacer
                    </button>
                  )}
                  <button onClick={() => setShowAgregarVariante(false)} className="text-text-faint hover:text-text"><X size={18} /></button>
                </div>
              </div>
              <p className="text-[12.5px] text-text-dim mb-3">
                Código <span className="font-medium text-text">{item?.codigo}</span> — usa esto cuando el
                mismo código viene en otro color o composición. Se suma al total contra factura, pero
                queda registrado por separado para el informe.
              </p>

              {variantesExistentes.length > 0 && (
                <div className="mb-3 px-3 py-2 rounded-lg bg-amber/[0.08] border border-amber/20">
                  <p className="text-[10.5px] uppercase tracking-wide text-[#fbbf24] mb-1">
                    Este código ya tiene {variantesExistentes.length} variante(s) registrada(s)
                  </p>
                  <div className="flex flex-col gap-1">
                    {variantesExistentes.map((v) => (
                      <p key={v.id} className="text-[11.5px] text-text-dim">
                        Palet {v.palet ?? item?.palet ?? "—"} · {v.color ?? "—"} · {v.pais ?? item?.pais ?? "—"} · Caja {v.cajas ?? "—"}
                        {v.tallas_detalle && Object.keys(v.tallas_detalle).length > 0 && (
                          <> · {ordenarClavesDeTallas(Object.keys(v.tallas_detalle)).map((t) => `${t}:${(v.tallas_detalle ?? {})[t]}`).join(" ")}</>
                        )}
                      </p>
                    ))}
                  </div>
                </div>
              )}

              {errorMsg && <div className="mb-3 px-3 py-2 rounded-lg bg-red/10 border border-red/20 text-[12px] text-[#fca5a5]">{errorMsg}</div>}

              <div className="grid grid-cols-3 gap-3 mb-3">
                <div>
                  <label className="text-[11.5px] text-text-faint block mb-1">Palet</label>
                  <input
                    value={vPalet}
                    onChange={(e) => {
                      registrarHistorialVariante();
                      setVPalet(e.target.value);
                    }}
                    placeholder={item?.palet ?? ""}
                    className="w-full card px-3 py-2 text-[13px] outline-none"
                  />
                  <p className="text-[10.5px] text-text-faint mt-1">Déjalo así si esta variante viene en el mismo palet que el código.</p>
                </div>
                <div>
                  <label className="text-[11.5px] text-text-faint block mb-1">Color</label>
                  <input
                    value={vColor}
                    onChange={(e) => {
                      registrarHistorialVariante();
                      setVColor(e.target.value);
                    }}
                    className="w-full card px-3 py-2 text-[13px] outline-none"
                  />
                </div>
                <div>
                  <label className="text-[11.5px] text-text-faint block mb-1">País de origen</label>
                  <BuscadorCatalogo
                    valor={vPais}
                    onChange={(v) => {
                      registrarHistorialVariante();
                      setVPais(v);
                    }}
                    catalogo={catalogoPaises}
                    onAgregarAlCatalogo={agregarPaisAlCatalogo}
                    placeholder={item?.pais ?? "Ej. CHINA"}
                  />
                  <p className="text-[10.5px] text-text-faint mt-1">Déjalo así si esta variante viene del mismo país que el código.</p>
                </div>
                <div className="col-span-3">
                  <label className="text-[11.5px] text-text-faint block mb-1">Composición</label>
                  <BuscadorCatalogo
                    valor={vComposicion}
                    onChange={(v) => {
                      registrarHistorialVariante();
                      setVComposicion(v);
                    }}
                    catalogo={catalogoComposiciones}
                    onAgregarAlCatalogo={agregarComposicionAlCatalogo}
                    placeholder="Ej. 95% Algodón, 5% Elastano"
                  />
                </div>
              </div>

              <div className="mb-3">
                <label className="text-[11.5px] text-text-faint block mb-1">Caja(s) de esta variante *</label>
                <input
                  value={vCajas}
                  onChange={(e) => {
                    registrarHistorialVariante();
                    setVCajas(e.target.value);
                  }}
                  placeholder="245(12)"
                  className="w-full card px-3 py-2 text-[13px] outline-none font-mono"
                />
                <p className="text-[11px] text-[#6ee7b7] mt-1">Suma automática: {sumaCajaVariante} unidades</p>
              </div>

              <label className="text-[11.5px] text-text-faint block mb-1">Tallas de esta variante (opcional)</label>
              {tallasOrden.length === 0 ? (
                <p className="text-[11px] text-amber mb-2">Esta orden no tiene tallas configuradas todavía.</p>
              ) : (
                <div className="flex flex-wrap gap-2 mb-2">
                  {tallasOrden.map((t) => (
                    <div key={t} className="flex flex-col items-center">
                      <span className="text-[10px] text-text-faint mb-0.5">{t}</span>
                      <input
                        value={vTallas[t] ?? ""}
                        onChange={(e) => {
                          const v = e.target.value;
                          registrarHistorialVariante();
                          setVTallas((prev) => {
                            const nuevo = { ...prev };
                            if (v === "" || Number(v) === 0) delete nuevo[t];
                            else nuevo[t] = Number(v);
                            return nuevo;
                          });
                        }}
                        type="number"
                        className="w-[52px] card px-1.5 py-1.5 text-[12px] outline-none text-center"
                      />
                    </div>
                  ))}
                  <BotonNuevaTalla onAgregar={agregarTallaNueva} />
                </div>
              )}
              <MultiplicadorTallas
                tallas={vTallas}
                onAplicar={(t) => {
                  registrarHistorialVariante();
                  setVTallas(t);
                }}
              />

              {sumaTallasVariante > 0 && sumaCajaVariante > 0 && (
                sumaTallasVariante === sumaCajaVariante ? (
                  <p className="text-[11px] text-[#6ee7b7] mb-3">✓ Las tallas cuadran con la caja ({sumaTallasVariante}).</p>
                ) : (
                  <p className="text-[11px] text-[#fbbf24] mb-3">
                    ⚠ Las tallas suman {sumaTallasVariante} pero la caja trae {sumaCajaVariante}. Revisa (puedes guardar igual).
                  </p>
                )
              )}

              <label className="text-[11.5px] text-text-faint block mb-1.5">Para impresión de etiqueta</label>
              <div className="flex gap-2 mb-3">
                <BotonTresEstados
                  label="Tiene código"
                  valor={vTieneCodigo}
                  onChange={(v) => {
                    registrarHistorialVariante();
                    setVTieneCodigo(v);
                  }}
                />
                <BotonTresEstados
                  label="Tiene talla"
                  valor={vTieneTalla}
                  onChange={(v) => {
                    registrarHistorialVariante();
                    setVTieneTalla(v);
                  }}
                />
                <CheckDosEstados
                  label="Código nuevo"
                  valor={vCodigoNuevo}
                  onChange={(v) => {
                    registrarHistorialVariante();
                    setVCodigoNuevo(v);
                  }}
                />
                <BotonInenMarquilla
                  valor={vInenMarquilla}
                  onChange={(v) => {
                    registrarHistorialVariante();
                    setVInenMarquilla(v);
                  }}
                />
              </div>

              <div className="flex gap-2 justify-end mt-2">
                <button onClick={() => setShowAgregarVariante(false)} className="btn-secondary text-[13px] font-semibold px-4 py-2 rounded-lg">Cancelar</button>
                <button onClick={guardarAgregarVariante} className="btn-primary text-[13px] font-semibold px-4 py-2 rounded-lg">Agregar variante</button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Modal: editar una variante ya creada */}
      {showEditarVariante && itemEditarVarianteId && varianteEditId && (() => {
        const item = items.find((i) => i.id === itemEditarVarianteId);
        const otrasVariantes = variantes.filter(
          (v) => v.item_id === itemEditarVarianteId && v.id !== varianteEditId
        );
        const sumaTallasVariante = sumarTallas(edvTallas);
        const sumaCajaVariante = sumarCajas(edvCajas);
        return (
          <div className="fixed inset-0 bg-black/60 flex items-start justify-center z-[60] p-4 overflow-y-auto">
            <div className="card w-full max-w-[520px] my-6 p-6">
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-[16px] font-semibold">Editar variante</h2>
                <div className="flex items-center gap-3">
                  {historialEditarVariante.length > 0 && (
                    <button
                      type="button"
                      onClick={deshacerEditarVariante}
                      className="text-[11.5px] text-[#c4b8ff] hover:underline font-medium"
                    >
                      ↩ Deshacer
                    </button>
                  )}
                  <button onClick={() => setShowEditarVariante(false)} className="text-text-faint hover:text-text"><X size={18} /></button>
                </div>
              </div>
              <p className="text-[12.5px] text-text-dim mb-3">
                Código <span className="font-medium text-text">{item?.codigo}</span> — si cambias la caja,
                el total del código padre se ajusta automáticamente (se reemplaza la caja vieja por la nueva).
              </p>

              {otrasVariantes.length > 0 && (
                <div className="mb-3 px-3 py-2 rounded-lg bg-amber/[0.08] border border-amber/20">
                  <p className="text-[10.5px] uppercase tracking-wide text-[#fbbf24] mb-1">
                    Este código tiene otra(s) {otrasVariantes.length} variante(s)
                  </p>
                  <div className="flex flex-col gap-1">
                    {otrasVariantes.map((v) => (
                      <p key={v.id} className="text-[11.5px] text-text-dim">
                        Palet {v.palet ?? item?.palet ?? "—"} · {v.color ?? "—"} · {v.pais ?? item?.pais ?? "—"} · Caja {v.cajas ?? "—"}
                      </p>
                    ))}
                  </div>
                </div>
              )}

              {errorMsg && <div className="mb-3 px-3 py-2 rounded-lg bg-red/10 border border-red/20 text-[12px] text-[#fca5a5]">{errorMsg}</div>}

              <div className="grid grid-cols-3 gap-3 mb-3">
                <div>
                  <label className="text-[11.5px] text-text-faint block mb-1">Palet</label>
                  <input
                    value={edvPalet}
                    onChange={(e) => {
                      registrarHistorialEditarVariante();
                      setEdvPalet(e.target.value);
                    }}
                    placeholder={item?.palet ?? ""}
                    className="w-full card px-3 py-2 text-[13px] outline-none"
                  />
                </div>
                <div>
                  <label className="text-[11.5px] text-text-faint block mb-1">Color</label>
                  <input
                    value={edvColor}
                    onChange={(e) => {
                      registrarHistorialEditarVariante();
                      setEdvColor(e.target.value);
                    }}
                    className="w-full card px-3 py-2 text-[13px] outline-none"
                  />
                </div>
                <div>
                  <label className="text-[11.5px] text-text-faint block mb-1">País de origen</label>
                  <BuscadorCatalogo
                    valor={edvPais}
                    onChange={(v) => {
                      registrarHistorialEditarVariante();
                      setEdvPais(v);
                    }}
                    catalogo={catalogoPaises}
                    onAgregarAlCatalogo={agregarPaisAlCatalogo}
                    placeholder={item?.pais ?? "Ej. CHINA"}
                  />
                </div>
                <div className="col-span-3">
                  <label className="text-[11.5px] text-text-faint block mb-1">Composición</label>
                  <BuscadorCatalogo
                    valor={edvComposicion}
                    onChange={(v) => {
                      registrarHistorialEditarVariante();
                      setEdvComposicion(v);
                    }}
                    catalogo={catalogoComposiciones}
                    onAgregarAlCatalogo={agregarComposicionAlCatalogo}
                    placeholder="Ej. 95% Algodón, 5% Elastano"
                  />
                </div>
              </div>

              <div className="mb-3">
                <label className="text-[11.5px] text-text-faint block mb-1">Caja(s) de esta variante *</label>
                <input
                  value={edvCajas}
                  onChange={(e) => {
                    registrarHistorialEditarVariante();
                    setEdvCajas(e.target.value);
                  }}
                  placeholder="245(12)"
                  className="w-full card px-3 py-2 text-[13px] outline-none font-mono"
                />
                <p className="text-[11px] text-[#6ee7b7] mt-1">Suma automática: {sumaCajaVariante} unidades</p>
              </div>

              <label className="text-[11.5px] text-text-faint block mb-1">Tallas de esta variante (opcional)</label>
              {tallasOrden.length === 0 ? (
                <p className="text-[11px] text-amber mb-2">Esta orden no tiene tallas configuradas todavía.</p>
              ) : (
                <div className="flex flex-wrap gap-2 mb-2">
                  {tallasOrden.map((t) => (
                    <div key={t} className="flex flex-col items-center">
                      <span className="text-[10px] text-text-faint mb-0.5">{t}</span>
                      <input
                        value={edvTallas[t] ?? ""}
                        onChange={(e) => {
                          const v = e.target.value;
                          registrarHistorialEditarVariante();
                          setEdvTallas((prev) => {
                            const nuevo = { ...prev };
                            if (v === "" || Number(v) === 0) delete nuevo[t];
                            else nuevo[t] = Number(v);
                            return nuevo;
                          });
                        }}
                        type="number"
                        className="w-[52px] card px-1.5 py-1.5 text-[12px] outline-none text-center"
                      />
                    </div>
                  ))}
                  <BotonNuevaTalla onAgregar={agregarTallaNueva} />
                </div>
              )}
              <MultiplicadorTallas
                tallas={edvTallas}
                onAplicar={(t) => {
                  registrarHistorialEditarVariante();
                  setEdvTallas(t);
                }}
              />

              {sumaTallasVariante > 0 && sumaCajaVariante > 0 && (
                sumaTallasVariante === sumaCajaVariante ? (
                  <p className="text-[11px] text-[#6ee7b7] mb-3">✓ Las tallas cuadran con la caja ({sumaTallasVariante}).</p>
                ) : (
                  <p className="text-[11px] text-[#fbbf24] mb-3">
                    ⚠ Las tallas suman {sumaTallasVariante} pero la caja trae {sumaCajaVariante}. Revisa (puedes guardar igual).
                  </p>
                )
              )}

              <label className="text-[11.5px] text-text-faint block mb-1.5">Para impresión de etiqueta</label>
              <div className="flex gap-2 mb-3">
                <BotonTresEstados
                  label="Tiene código"
                  valor={edvTieneCodigo}
                  onChange={(v) => {
                    registrarHistorialEditarVariante();
                    setEdvTieneCodigo(v);
                  }}
                />
                <BotonTresEstados
                  label="Tiene talla"
                  valor={edvTieneTalla}
                  onChange={(v) => {
                    registrarHistorialEditarVariante();
                    setEdvTieneTalla(v);
                  }}
                />
                <CheckDosEstados
                  label="Código nuevo"
                  valor={edvCodigoNuevo}
                  onChange={(v) => {
                    registrarHistorialEditarVariante();
                    setEdvCodigoNuevo(v);
                  }}
                />
                <BotonInenMarquilla
                  valor={edvInenMarquilla}
                  onChange={(v) => {
                    registrarHistorialEditarVariante();
                    setEdvInenMarquilla(v);
                  }}
                />
              </div>

              <div className="flex gap-2 justify-end mt-2">
                <button onClick={() => setShowEditarVariante(false)} className="btn-secondary text-[13px] font-semibold px-4 py-2 rounded-lg">Cancelar</button>
                <button onClick={guardarEditarVariante} className="btn-primary text-[13px] font-semibold px-4 py-2 rounded-lg">Guardar cambios</button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Modal: historial de auditoría de variantes de un código */}
      {showHistorialVariantes && itemHistorialId && (() => {
        const item = items.find((i) => i.id === itemHistorialId);
        return (
          <div className="fixed inset-0 bg-black/60 flex items-start justify-center z-[60] p-4 overflow-y-auto">
            <div className="card w-full max-w-[560px] my-6 p-6">
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-[16px] font-semibold">Historial de variantes</h2>
                <button onClick={() => setShowHistorialVariantes(false)} className="text-text-faint hover:text-text"><X size={18} /></button>
              </div>
              <p className="text-[12.5px] text-text-dim mb-3">
                Código <span className="font-medium text-text">{item?.codigo}</span>
              </p>
              {historialVariantesCargado.length === 0 ? (
                <p className="text-[12px] text-text-faint">Todavía no hay cambios registrados.</p>
              ) : (
                <div className="flex flex-col gap-2 max-h-[420px] overflow-y-auto">
                  {historialVariantesCargado.map((h) => (
                    <div key={h.id} className="card px-3 py-2.5 text-[12px]">
                      <div className="flex items-center justify-between mb-1">
                        <span
                          className={`text-[10px] px-1.5 py-0.5 rounded-full uppercase tracking-wide ${
                            h.accion === "creada"
                              ? "bg-green/[0.15] text-[#6ee7b7]"
                              : h.accion === "editada"
                              ? "bg-accent/[0.15] text-[#c4b8ff]"
                              : "bg-red/[0.15] text-[#fca5a5]"
                          }`}
                        >
                          {h.accion}
                        </span>
                        <span className="text-text-faint text-[10.5px]">
                          {new Date(h.creado_en).toLocaleString("es-EC")}
                        </span>
                      </div>
                      {h.accion === "editada" && h.valores_antes && h.valores_despues && (
                        <p className="text-text-dim text-[11.5px]">
                          Caja: <span className="font-mono">{String((h.valores_antes as { cajas?: string }).cajas ?? "—")}</span>
                          {" → "}
                          <span className="font-mono">{String((h.valores_despues as { cajas?: string }).cajas ?? "—")}</span>
                        </p>
                      )}
                      {h.accion === "creada" && h.valores_despues && (
                        <p className="text-text-dim text-[11.5px]">
                          Palet {String((h.valores_despues as { palet?: string }).palet ?? "—")} · Caja{" "}
                          <span className="font-mono">{String((h.valores_despues as { cajas?: string }).cajas ?? "—")}</span>
                        </p>
                      )}
                      {h.accion === "eliminada" && h.valores_antes && (
                        <p className="text-text-dim text-[11.5px]">
                          Palet {String((h.valores_antes as { palet?: string }).palet ?? "—")} · Caja{" "}
                          <span className="font-mono">{String((h.valores_antes as { cajas?: string }).cajas ?? "—")}</span>
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              )}
              <div className="flex justify-end mt-4">
                <button onClick={() => setShowHistorialVariantes(false)} className="btn-secondary text-[13px] font-semibold px-4 py-2 rounded-lg">Cerrar</button>
              </div>
            </div>
          </div>
        );
      })()}

      <ConfirmModal
        abierto={varianteAEliminar !== null}
        titulo="¿Eliminar esta variante?"
        mensaje={
          varianteAEliminar
            ? `Se restará del total de ${varianteAEliminar.item.codigo} la caja ${varianteAEliminar.variante.cajas ?? "—"}.`
            : ""
        }
        onConfirmar={confirmarEliminarVariante}
        onCancelar={() => setVarianteAEliminar(null)}
      />

      {/* Modal: agregar tallas de una caja nueva (suma al total del código) */}
      {showAgregarTallas && itemAgregarTallas && (
        <div className="fixed inset-0 bg-black/60 flex items-start justify-center z-[60] p-4 overflow-y-auto">
          <div className="card w-full max-w-[480px] my-6 p-6">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-[16px] font-semibold">Agregar tallas</h2>
              <div className="flex items-center gap-3">
                {historialTallas.length > 0 && (
                  <button
                    type="button"
                    onClick={deshacerTallas}
                    className="text-[11.5px] text-[#c4b8ff] hover:underline font-medium"
                  >
                    ↩ Deshacer
                  </button>
                )}
                <button onClick={() => setShowAgregarTallas(false)} className="text-text-faint hover:text-text"><X size={18} /></button>
              </div>
            </div>
            <p className="text-[12.5px] text-text-dim mb-3">
              Código <span className="font-medium text-text">{itemAgregarTallas.codigo}</span> — escribe
              solo las tallas de la caja nueva que acabas de contar. El sistema las suma al total que
              ya tenía este código, no hace falta calcular nada a mano.
            </p>

            {errorMsg && <div className="mb-3 px-3 py-2 rounded-lg bg-red/10 border border-red/20 text-[12px] text-[#fca5a5]">{errorMsg}</div>}

            {Object.keys(itemAgregarTallas.tallas_detalle ?? {}).length > 0 && (
              <p className="text-[11px] text-text-faint mb-3">
                Ya tenía: {ordenarClavesDeTallas(Object.keys(itemAgregarTallas.tallas_detalle ?? {})).map((t) => `${t}:${(itemAgregarTallas.tallas_detalle ?? {})[t]}`).join(" ")}
              </p>
            )}

            <div className="mb-3 flex gap-2">
              <div className="flex-1">
                <label className="text-[11.5px] text-text-faint block mb-1">
                  Caja nueva (opcional, se suma a las cajas del código)
                </label>
                <input
                  value={cajaNuevaTallas}
                  onChange={(e) => {
                    registrarHistorialTallas();
                    setCajaNuevaTallas(e.target.value);
                  }}
                  placeholder="Ej. 245(12)"
                  className="w-full card px-3 py-2 text-[13px] outline-none font-mono"
                />
              </div>
              <div className="w-[110px]">
                <label className="text-[11.5px] text-text-faint block mb-1" title="Solo si esta caja viene de un palet distinto al del código">
                  Palet de esta caja
                </label>
                <input
                  value={paletCajaNueva}
                  onChange={(e) => {
                    registrarHistorialTallas();
                    setPaletCajaNueva(e.target.value);
                  }}
                  placeholder={itemAgregarTallas.palet ?? "—"}
                  className="w-full card px-3 py-2 text-[13px] outline-none"
                />
              </div>
            </div>
            <p className="text-[10.5px] text-text-faint mb-3 -mt-1.5">
              Déjalo vacío si esta caja viene del mismo palet de siempre ({itemAgregarTallas.palet ?? "sin palet"}).
              Llénalo solo si este código está repartido en varios palets y esta caja puntual es de otro.
            </p>

            <label className="text-[11.5px] text-text-faint block mb-1">Tallas de esta caja</label>
            {tallasOrden.length === 0 ? (
              <p className="text-[11px] text-amber mb-2">
                Esta orden no tiene tallas configuradas todavía.
              </p>
            ) : (
              <div className="flex flex-wrap gap-2 mb-2">
                {tallasOrden.map((t) => (
                  <div key={t} className="flex flex-col items-center">
                    <span className="text-[10px] text-text-faint mb-0.5">{t}</span>
                    <input
                      value={tallasNuevas[t] ?? ""}
                      onChange={(e) => {
                        const v = e.target.value;
                        registrarHistorialTallas();
                        setTallasNuevas((prev) => {
                          const nuevo = { ...prev };
                          if (v === "" || Number(v) === 0) delete nuevo[t];
                          else nuevo[t] = Number(v);
                          return nuevo;
                        });
                      }}
                      type="number"
                      className="w-[52px] card px-1.5 py-1.5 text-[12px] outline-none text-center"
                    />
                  </div>
                ))}
                <BotonNuevaTalla onAgregar={agregarTallaNueva} />
              </div>
            )}
            <MultiplicadorTallas
              tallas={tallasNuevas}
              onAplicar={(t) => {
                registrarHistorialTallas();
                setTallasNuevas(t);
              }}
            />

            {/* Aviso de cuadre: tallas de la caja nueva vs cantidad de la caja nueva */}
            {(() => {
              const sumaTallasNuevas = sumarTallas(tallasNuevas);
              const sumaCajaNueva = sumarCajas(cajaNuevaTallas);
              if (sumaTallasNuevas === 0 || sumaCajaNueva === 0) return null;
              if (sumaTallasNuevas === sumaCajaNueva) {
                return <p className="text-[11px] text-[#6ee7b7] mb-3">✓ Las tallas cuadran con la caja ({sumaTallasNuevas}).</p>;
              }
              return (
                <p className="text-[11px] text-[#fbbf24] mb-3">
                  ⚠ Las tallas suman {sumaTallasNuevas} pero la caja nueva trae {sumaCajaNueva}. Revisa
                  (puedes guardar igual).
                </p>
              );
            })()}

            <div className="flex gap-2 justify-end mt-2">
              <button onClick={() => setShowAgregarTallas(false)} className="btn-secondary text-[13px] font-semibold px-4 py-2 rounded-lg">Cancelar</button>
              <button onClick={guardarAgregarTallas} className="btn-primary text-[13px] font-semibold px-4 py-2 rounded-lg">Sumar al código</button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: configurar tallas de la orden */}
      {showTallasConfig && (
        <div className="fixed inset-0 bg-black/60 flex items-start justify-center z-[60] p-4 overflow-y-auto">
          <div className="card w-full max-w-[480px] my-6 p-6">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-[16px] font-semibold">Configurar tallas de la orden</h2>
              <button onClick={() => setShowTallasConfig(false)} className="text-text-faint hover:text-text"><X size={18} /></button>
            </div>
            <p className="text-[12px] text-text-dim mb-3">
              Escribe las tallas separadas por coma para AGREGAR nuevas. Para quitar una talla que ya
              no se necesita (ej. se agregó por error), usa la ✕ junto a ella.
            </p>
            {tallasOrden.length > 0 && (
              <div className="flex flex-wrap gap-2 mb-3">
                {tallasOrden.map((t) => (
                  <span
                    key={t}
                    className="flex items-center gap-1 text-[11.5px] font-mono card px-2 py-1 rounded-md"
                  >
                    {t}
                    <button
                      type="button"
                      onClick={() => eliminarTallaOrden(t)}
                      title={`Quitar talla ${t}`}
                      className="text-text-faint hover:text-red-400"
                    >
                      <X size={11} />
                    </button>
                  </span>
                ))}
              </div>
            )}
            <input
              value={tallasInput}
              onChange={(e) => setTallasInput(e.target.value)}
              placeholder="S, M, L, XL"
              className="w-full card px-3 py-2 text-[13px] outline-none mb-2 font-mono"
            />
            <div className="flex gap-2 mb-4">
              <button
                type="button"
                onClick={() => setTallasInput(TALLAS_ROPA.join(", "))}
                className="text-[11px] px-2 py-1 rounded-md card text-text-dim hover:text-text"
              >
                Usar tallas de ropa
              </button>
              <button
                type="button"
                onClick={() => setTallasInput(TALLAS_CALZADO.join(", "))}
                className="text-[11px] px-2 py-1 rounded-md card text-text-dim hover:text-text"
              >
                Usar tallas de calzado
              </button>
            </div>
            <div className="flex gap-2 justify-end">
              <button onClick={() => setShowTallasConfig(false)} className="btn-secondary text-[13px] font-semibold px-4 py-2 rounded-lg">Cancelar</button>
              <button onClick={guardarTallasOrden} className="btn-primary text-[13px] font-semibold px-4 py-2 rounded-lg">Guardar tallas</button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: datos del informe final */}
      {showDatosInforme && (
        <div className="fixed inset-0 bg-black/60 flex items-start justify-center z-[60] p-4 overflow-y-auto">
          <div className="card w-full max-w-[560px] my-6 p-6">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-[16px] font-semibold">Datos del informe final</h2>
              <button onClick={() => setShowDatosInforme(false)} className="text-text-faint hover:text-text"><X size={18} /></button>
            </div>
            <p className="text-[12px] text-text-dim mb-3">
              Estos datos aparecen en el Informe Final de etiquetado (el que usa contabilidad para facturar).
            </p>
            <div className="flex flex-col gap-3 mb-4">
              <div>
                <label className="text-[11.5px] text-text-faint block mb-1">Proveedor y N° de factura</label>
                <input
                  value={fProveedorFactura}
                  onChange={(e) => setFProveedorFactura(e.target.value)}
                  placeholder="Ej. C&J CLARK LATIN AMERICA"
                  className="w-full card px-3 py-2 text-[13px] outline-none"
                />
              </div>
              <div>
                <label className="text-[11.5px] text-text-faint block mb-1">Bodega del proceso</label>
                <input
                  value={fBodegaProceso}
                  onChange={(e) => setFBodegaProceso(e.target.value)}
                  placeholder="Ej. ETYECU Km 11 Vía Daule, Lot. Parque Industrial El Sauce Galpón #4"
                  className="w-full card px-3 py-2 text-[13px] outline-none"
                />
              </div>
              <div>
                <label className="text-[11.5px] text-text-faint block mb-1">Reglamento técnico aplicado</label>
                <input
                  value={fReglamento}
                  onChange={(e) => setFReglamento(e.target.value)}
                  placeholder="Ej. RTE INEN 2107 para el etiquetado de calzado y marroquinería"
                  className="w-full card px-3 py-2 text-[13px] outline-none"
                />
              </div>
              <div>
                <label className="text-[11.5px] text-text-faint block mb-1">Supervisora</label>
                <input
                  value={fSupervisora}
                  onChange={(e) => setFSupervisora(e.target.value)}
                  className="w-full card px-3 py-2 text-[13px] outline-none"
                />
              </div>
              <div>
                <label className="text-[11.5px] text-text-faint block mb-1">
                  Producto (solo para el Informe Licores)
                </label>
                <input
                  value={fProductoInforme}
                  onChange={(e) => setFProductoInforme(e.target.value)}
                  placeholder="Ej. VINOS"
                  className="w-full card px-3 py-2 text-[13px] outline-none"
                />
              </div>
            </div>
            <div className="flex gap-2 justify-end">
              <button onClick={() => setShowDatosInforme(false)} className="btn-secondary text-[13px] font-semibold px-4 py-2 rounded-lg">Cancelar</button>
              <button onClick={guardarDatosInforme} className="btn-primary text-[13px] font-semibold px-4 py-2 rounded-lg">Guardar</button>
            </div>
          </div>
        </div>
      )}

      {/* Gestionar fotos del Informe Licores antes de generarlo */}
      {showGestionFotosLicores && (
        <div className="fixed inset-0 bg-black/60 flex items-start justify-center z-[60] p-4 overflow-y-auto">
          <div className="card w-full max-w-[560px] my-6 p-6">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-[16px] font-semibold">Fotos del Informe Licores</h2>
              <button onClick={() => setShowGestionFotosLicores(false)} className="text-text-faint hover:text-text"><X size={18} /></button>
            </div>
            <p className="text-[12px] text-text-dim mb-3">
              Las fotos aparecen en el informe en el mismo orden en que las agregas, como
              &quot;CARGA ETIQUETADA&quot;. Quedan guardadas para esta orden, puedes agregar más o
              quitarlas cuando quieras.
            </p>

            {errorMsg && <div className="mb-3 px-3 py-2 rounded-lg bg-red/10 border border-red/20 text-[12px] text-[#fca5a5]">{errorMsg}</div>}

            {fotosLicores.length > 0 && (
              <div className="grid grid-cols-3 gap-2 mb-4">
                {fotosLicores.map((f) => (
                  <div key={f.id} className="relative">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={f.foto_url} alt="Carga etiquetada" className="w-full h-[90px] object-cover rounded-lg" />
                    <button
                      onClick={() => eliminarFotoLicores(f.id)}
                      className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-red text-white flex items-center justify-center text-[11px]"
                      title="Quitar foto"
                    >
                      <X size={11} />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <label className="btn-secondary inline-flex items-center gap-1.5 text-[12.5px] font-semibold px-3 py-2 rounded-lg cursor-pointer">
              <Upload size={14} /> {subiendoFotoLicores ? "Subiendo…" : "Agregar fotos"}
              <input
                type="file"
                accept="image/*"
                multiple
                onChange={subirFotosLicores}
                disabled={subiendoFotoLicores}
                className="hidden"
              />
            </label>

            <div className="flex gap-2 justify-end mt-5">
              <button onClick={() => setShowGestionFotosLicores(false)} className="btn-secondary text-[13px] font-semibold px-4 py-2 rounded-lg">Cerrar</button>
              <button
                onClick={() => {
                  setShowGestionFotosLicores(false);
                  setShowInforme(true);
                }}
                className="btn-primary text-[13px] font-semibold px-4 py-2 rounded-lg"
              >
                Generar informe
              </button>
            </div>
          </div>
        </div>
      )}

      {/* PDF: Informe Final de Etiquetado (lo que factura contabilidad) */}
      {showInforme && orden && (
        <div className="fixed inset-0 z-[70] print:static print:z-auto print-static-container">
          <div className="print:hidden fixed top-4 right-4 z-10">
            <button
              onClick={() => setShowInforme(false)}
              className="bg-white text-black rounded-lg px-3 py-2 text-[13px] font-semibold shadow-lg"
            >
              Cerrar
            </button>
          </div>
          {formatoInforme !== "licores" ? (
            <div className="print-area hidden print:block text-black bg-white p-10">
              <div className="max-w-[720px] mx-auto">
                <div className="flex items-center justify-center gap-3 mb-1">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src="/logo-etyecu.png" alt="ETYECU" className="h-14" />
                </div>
                <p className="text-[14px] font-bold text-center mb-0.5">ETIQUETADO EN ECUADOR</p>
                <p className="text-[11px] text-center mb-5">Según Res. 16049</p>

                <table className="w-full text-[10.5px] border border-black/50 border-collapse mb-4">
                  <tbody>
                    <tr>
                      <td className="border border-black/40 p-1.5 font-bold w-[170px]">Número de Orden:</td>
                      <td className="border border-black/40 p-1.5 w-[200px]">{orden.numero_etq}</td>
                      <td className="border border-black/40 p-1.5 font-bold w-[170px]">Fecha de Emisión:</td>
                      <td className="border border-black/40 p-1.5">
                        {new Date().toISOString().slice(0, 10)}
                      </td>
                    </tr>
                    <tr>
                      <td className="border border-black/40 p-1.5 font-bold">Importador:</td>
                      <td className="border border-black/40 p-1.5" colSpan={3}>{orden.cliente_nombre ?? "—"}</td>
                    </tr>
                    <tr>
                      <td className="border border-black/40 p-1.5 font-bold">RUC:</td>
                      <td className="border border-black/40 p-1.5">{orden.ruc_cliente ?? "—"}</td>
                      <td className="border border-black/40 p-1.5 font-bold">Dirección:</td>
                      <td className="border border-black/40 p-1.5">{orden.direccion_cliente ?? "—"}</td>
                    </tr>
                    <tr>
                      <td className="border border-black/40 p-1.5 font-bold">Proveedor y Factura N°:</td>
                      <td className="border border-black/40 p-1.5" colSpan={3}>
                        {orden.proveedor_factura ?? "—"}
                      </td>
                    </tr>
                    <tr>
                      <td className="border border-black/40 p-1.5 font-bold">Bodega del Proceso:</td>
                      <td className="border border-black/40 p-1.5" colSpan={3}>
                        {orden.bodega_proceso ?? "—"}
                      </td>
                    </tr>
                  </tbody>
                </table>

                <p className="text-[11px] font-bold mb-1">REGLAMENTOS ETIQUETADOS DURANTE EL PROCESO</p>
                <p className="text-[10.5px] border border-black/40 p-2 mb-4">
                  {orden.reglamento_tecnico ?? "—"}
                </p>

                <p className="text-[10.5px] mb-3">
                  Hemos procedido a realizar el etiquetado de su mercadería, correspondiente a los
                  reglamentos señalados en el párrafo anterior. A continuación detallamos el total de
                  prendas etiquetadas:
                </p>

                <button
                  type="button"
                  onClick={() => setVerInformePorCategoria((v) => !v)}
                  className="print:hidden text-[11px] text-[#c4b8ff] hover:underline mb-2"
                >
                  {verInformePorCategoria
                    ? "Ver detalle completo por descripción exacta"
                    : "Ver resumen unificado por categoría"}
                </button>

                <table className="w-full text-[10px] border border-black/50 border-collapse mb-2">
                  <thead>
                    <tr className="bg-gray-100">
                      <th className="border border-black/40 p-1.5 text-left">DESCRIPCIÓN</th>
                      {formatoInforme === "general" && (
                        <>
                          <th className="border border-black/40 p-1.5 text-right w-[110px]">CANTIDAD DE FACTURA</th>
                          <th className="border border-black/40 p-1.5 text-right w-[120px]">CANTIDAD DE INVENTARIO</th>
                        </>
                      )}
                      <th className="border border-black/40 p-1.5 text-right w-[110px]">TOTAL DE ETIQUETAS</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filasInforme.map((g) => (
                      <tr key={g.descripcion}>
                        <td className="border border-black/40 p-1.5">{g.descripcion}</td>
                        {formatoInforme === "general" && (
                          <>
                            <td className="border border-black/40 p-1.5 text-right">{g.cantidadFactura}</td>
                            <td className="border border-black/40 p-1.5 text-right">{g.cantidadInventario}</td>
                          </>
                        )}
                        <td className="border border-black/40 p-1.5 text-right">{g.totalEtiquetas}</td>
                      </tr>
                    ))}
                    <tr className="font-bold">
                      <td className="border border-black/40 p-1.5 bg-gray-100">TOTALES</td>
                      {formatoInforme === "general" && (
                        <>
                          <td className="border border-black/40 p-1.5 text-right">{totalesInformeFilas.factura}</td>
                          <td className="border border-black/40 p-1.5 text-right">{totalesInformeFilas.inventario}</td>
                        </>
                      )}
                      <td className="border border-black/40 p-1.5 text-right">{totalesInformeFilas.etiquetas}</td>
                    </tr>
                  </tbody>
                </table>

                <div className="mt-16 grid grid-cols-2 gap-10 text-center text-[10.5px] break-inside-avoid">
                  <div>
                    <div className="border-t border-black pt-1">Realizado por</div>
                    <p className="mt-0.5">{orden.supervisora ?? "—"}</p>
                    <p>Etiquetado@etyecu.ec</p>
                  </div>
                  <div>
                    <div className="border-t border-black pt-1">Supervisado por</div>
                    <p className="mt-0.5">Isabel Garcia</p>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="print-area hidden print:block text-black bg-white p-10">
              <div className="max-w-[720px] mx-auto">
                <div className="flex items-start justify-between mb-3">
                  <div className="text-[10.5px] font-bold leading-snug">
                    <p>FECHA: {new Date().toLocaleDateString("es-EC")}</p>
                    <p>ORDEN: {orden.numero_etq}</p>
                  </div>
                  <p className="text-[14px] font-bold text-center flex-1">
                    INFORME DE NOVEDADES
                    <br />
                    DE PROCESO DE ETIQUETADO
                  </p>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src="/logo-etyecu.png" alt="ETYECU" className="h-12" />
                </div>

                <table className="w-full text-[10.5px] border border-black/50 border-collapse mb-4">
                  <tbody>
                    <tr>
                      <td className="border border-black/40 p-1.5 font-bold w-[170px]">CLIENTE:</td>
                      <td className="border border-black/40 p-1.5">{orden.cliente_nombre ?? "—"}</td>
                      <td className="border border-black/40 p-1.5 font-bold w-[110px]">RUC:</td>
                      <td className="border border-black/40 p-1.5 w-[160px]">{orden.ruc_cliente ?? "—"}</td>
                    </tr>
                    <tr>
                      <td className="border border-black/40 p-1.5 font-bold">PRODUCTO:</td>
                      <td className="border border-black/40 p-1.5">{orden.producto_informe ?? "—"}</td>
                      <td className="border border-black/40 p-1.5 font-bold">FACTURA:</td>
                      <td className="border border-black/40 p-1.5">{orden.proveedor_factura ?? "—"}</td>
                    </tr>
                    <tr>
                      <td className="border border-black/40 p-1.5 font-bold">CANTIDAD:</td>
                      <td className="border border-black/40 p-1.5" colSpan={3}>
                        {totalesInformeFilas.inventario} UNIDADES
                      </td>
                    </tr>
                  </tbody>
                </table>

                {/* El Informe Licores usa la cantidad de inventario (cantidad_contada),
                    no la suma de tallas: un licor no tiene tallas (S/M/L), así que
                    "totalEtiquetas" (pensado para ropa/calzado) siempre da 0 aquí. */}
                <table className="w-full text-[10px] border border-black/50 border-collapse mb-5">
                  <thead>
                    <tr className="bg-yellow-300">
                      <th className="border border-black/40 p-1.5 text-left">DESCRIPCION</th>
                      <th className="border border-black/40 p-1.5 text-right w-[160px]">CANTIDAD ETIQUETADA</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filasInforme.map((g) => (
                      <tr key={g.descripcion}>
                        <td className="border border-black/40 p-1.5">{g.descripcion}</td>
                        <td className="border border-black/40 p-1.5 text-right">{g.cantidadInventario}</td>
                      </tr>
                    ))}
                    <tr className="font-bold">
                      <td className="border border-black/40 p-1.5">TOTAL</td>
                      <td className="border border-black/40 p-1.5 text-right">{totalesInformeFilas.inventario}</td>
                    </tr>
                  </tbody>
                </table>

                {fotosLicores.length > 0 && (
                  <>
                    <p className="text-[11px] font-bold text-center mb-2">DETALLE DE NOVEDADES ENCONTRADAS</p>
                    <div className="grid grid-cols-2 gap-3 mb-6">
                      {fotosLicores.map((f) => (
                        <div key={f.id} className="border border-black/40 break-inside-avoid">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={f.foto_url} alt="Carga etiquetada" className="w-full h-[220px] object-cover" />
                          <p className="text-[10px] font-bold text-center py-1 border-t border-black/40">
                            CARGA ETIQUETADA
                          </p>
                        </div>
                      ))}
                    </div>
                  </>
                )}

                <div className="mt-10 text-[10.5px] break-inside-avoid">
                  <p className="font-bold">Isabel Garcia</p>
                  <p className="font-bold">Supervisora ETYECU S.A.</p>
                  <p>Etiquetado@etyecu.ec</p>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      <ConfirmModal abierto={aEliminar !== null} titulo="¿Eliminar este código?" mensaje="Se eliminará el renglón del inventario." onConfirmar={confirmarEliminar} onCancelar={() => setAEliminar(null)} />
      <ConfirmModal
        abierto={showConcluir}
        peligro={!!orden?.concluida_en}
        textoConfirmar={
          concluyendo
            ? "Guardando…"
            : orden?.concluida_en
            ? "Sí, reabrir"
            : "Sí, concluir"
        }
        titulo={orden?.concluida_en ? "¿Reabrir esta orden?" : "¿Concluir esta orden?"}
        mensaje={
          orden?.concluida_en
            ? "La orden volverá a estado 'abierta' y se borrará su fecha de conclusión (el tiempo total del proceso dejará de contar)."
            : "Se marcará la orden como concluida con la fecha y hora de ahora. Con esto los reportes calculan el tiempo total del proceso. Podrás reabrirla si lo necesitas."
        }
        onConfirmar={concluyendo ? () => {} : alternarConcluida}
        onCancelar={() => setShowConcluir(false)}
      />
      <Toast mensaje={toast} onCerrar={() => setToast(null)} />
    </div>
  );
}
