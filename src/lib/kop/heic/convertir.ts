// src/lib/kop/heic/convertir.ts — hk1 · El motor de HEIC a JPG, en el navegador (4.3).
//
// TODO PASA EN EL NAVEGADOR: nada se sube. Una foto a la vez; cada imagen
// decodificada se suelta apenas se convierte y lo que queda guardado son Blob.
//
// Convertir, quedándose con el primer camino que funcione:
//   1. heic-to (libheif reciente; LGPL, sin modificar y cargado aparte con
//      import()). Decodifica en su propio worker: la pantalla no se congela;
//   2. el navegador mismo (Safari sabe abrir HEIC): createImageBitmap;
//   3. heic2any (ya estaba en el repo), como último recurso.
// El JPG sale con calidad 0,92 y las MISMAS medidas (sin achicar). La
// orientación va en los píxeles (la foto sale derecha) y el EXIF nuevo dice
// orientación 1, para que no salga girada dos veces. De un archivo con varias
// imágenes (Live Photo, ráfaga) sale la principal, quieta.
// Si ya era JPG, se deja tal cual. PNG, WebP y demás se convierten igual.
//
// Devuelve códigos, no textos (`no_compatible`, `no_se_pudo`): la página los traduce.

import { exifDeHeif, exifDeJpeg, marcaHeif, medidasJpeg, recetaJpeg, rehacerExif, segmentosJpeg, tieneGps } from "./exif";

export type CodigoHeic = "no_compatible" | "no_se_pudo";
export const CALIDAD = 0.92;

export interface Convertida {
  ok: true;
  /** El JPG sin datos (del canvas), o el archivo original si ya era JPG. */
  base: Blob;
  /** Los primeros bytes de `base`, hasta donde empieza la imagen (para armar el JPG con su EXIF sin copiar megas). */
  cabecera: Uint8Array;
  /** El EXIF del archivo de origen (TIFF), o null. */
  tiff: Uint8Array | null;
  /** Las medidas de la foto ya derecha: las que tiene que tener el JPG. */
  ancho: number;
  alto: number;
  yaEraJpg: boolean;
  /** Por cuál camino salió (para las pruebas): libheif, el navegador, heic2any, o no hizo falta. */
  via: "libheif" | "navegador" | "heic2any" | "igual";
  /** ¿Se supo cuánto medía el original? (con heic2any no: ese JPG no se puede dar por comprobado). */
  comprobable: boolean;
  nombre: string;
  fecha: number;
}
export type Resultado = Convertida | { ok: false; codigo: CodigoHeic };

type HeicTo = (o: { blob: Blob; type: "bitmap" }) => Promise<ImageBitmap>;
let heicTo: Promise<HeicTo> | null = null;
/** El conversor (libheif). Se carga una vez; si falla, se puede volver a intentar. */
const cargarHeicTo = () => (heicTo ||= import("heic-to").then((m) => m.heicTo as unknown as HeicTo).catch((e) => { heicTo = null; throw e; }));
type Heic2any = (o: { blob: Blob; toType: string; quality: number }) => Promise<Blob | Blob[]>;
let heic2any: Promise<Heic2any> | null = null;
const cargarHeic2any = () => (heic2any ||= import("heic2any").then((m) => m.default as unknown as Heic2any).catch((e) => { heic2any = null; throw e; }));

/** Baja el conversor para que funcione sin internet (la página lo llama cuando queda quieta). */
export function precargar() {
  cargarHeicTo().catch(() => undefined);
}

const leer = async (b: Blob, ini: number, fin: number) => new Uint8Array(await b.slice(ini, fin).arrayBuffer());

/** Los primeros bytes de un JPG, hasta el inicio de la imagen (SOS). Lee de a poco: casi siempre bastan 64 KB. */
async function cabeceraJpeg(b: Blob): Promise<Uint8Array | null> {
  for (const n of [64 * 1024, 1024 * 1024, 8 * 1024 * 1024]) {
    const cab = await leer(b, 0, Math.min(n, b.size));
    const s = segmentosJpeg(cab);
    if (!s) return null;
    // (con los 4 bytes del marcador donde empieza la imagen: así quien la lea sabe que la cabecera está completa)
    if (s.completo) return cab.subarray(0, s.finCabecera + 4);
    if (n >= b.size) return null;
  }
  return null;
}

/** De la imagen decodificada al JPG. Suelta el mapa de bits y el canvas apenas termina. */
async function aJpeg(bmp: ImageBitmap, fondoBlanco: boolean): Promise<{ blob: Blob; ancho: number; alto: number } | null> {
  const ancho = bmp.width, alto = bmp.height;
  const c = document.createElement("canvas");
  c.width = ancho;
  c.height = alto;
  try {
    // Sin copia cuando se puede (una foto de 12 megapíxeles son 48 MB por copia). Con transparencia, fondo blanco: el JPG no la tiene.
    const directo = !fondoBlanco ? c.getContext("bitmaprenderer") : null;
    if (directo) directo.transferFromImageBitmap(bmp);
    else {
      const x = c.getContext("2d");
      if (!x) return null;
      x.fillStyle = "#fff";
      x.fillRect(0, 0, ancho, alto);
      x.drawImage(bmp, 0, 0);
    }
    const blob = await new Promise<Blob | null>((ok) => c.toBlob(ok, "image/jpeg", CALIDAD));
    return blob && blob.size > 0 ? { blob, ancho, alto } : null;
  } finally {
    bmp.close?.();
    c.width = c.height = 0;
  }
}

const nombreJpg = (n: string) => (n.replace(/\.[^.\\/]+$/, "") || "foto") + ".jpg";

/** Convierte una foto. Nunca lanza: devuelve el resultado o su código de error. */
export async function convertir(archivo: File): Promise<Resultado> {
  try {
    const cab = await leer(archivo, 0, 64);
    const fecha = archivo.lastModified || Date.now();
    const esJpeg = cab[0] === 0xff && cab[1] === 0xd8 && cab[2] === 0xff;

    // Ya era JPG (el iPhone a veces lo convierte solo al elegirlo de la galería): se deja tal cual.
    if (esJpeg) {
      const cabecera = await cabeceraJpeg(archivo);
      const m = cabecera && medidasJpeg(cabecera);
      if (!cabecera || !m) return { ok: false, codigo: "no_se_pudo" };
      return { ok: true, base: archivo, cabecera, tiff: exifDeJpeg(cabecera), ancho: m.ancho, alto: m.alto, yaEraJpg: true, via: "igual", comprobable: true, nombre: /\.jpe?g$/i.test(archivo.name) ? archivo.name : nombreJpg(archivo.name), fecha };
    }

    const heif = marcaHeif(cab) || (/\.(heic|heif)$/i.test(archivo.name) ? "heic" : null);
    const otra = !heif && (/^image\//.test(archivo.type) || /\.(png|webp|gif|bmp|avif|tiff?)$/i.test(archivo.name));
    if (!heif && !otra) return { ok: false, codigo: "no_compatible" };

    let jpg: { blob: Blob; ancho: number; alto: number } | null = null;
    let comprobable = true;
    let via: Convertida["via"] = "libheif";
    if (heif) {
      // 1. libheif.
      try {
        const f = await cargarHeicTo();
        jpg = await aJpeg(await f({ blob: archivo, type: "bitmap" }), false);
      } catch {
        jpg = null;
      }
    }
    if (!jpg) {
      // 2. El navegador mismo (Safari abre HEIC; todos abren PNG, WebP…).
      try {
        via = "navegador";
        jpg = await aJpeg(await createImageBitmap(archivo), !heif);
      } catch {
        jpg = null;
      }
    }
    if (!jpg && heif) {
      // 3. heic2any.
      try {
        const f = await cargarHeic2any();
        const r = await f({ blob: archivo, toType: "image/jpeg", quality: CALIDAD });
        const blob = Array.isArray(r) ? r[0] : r;
        const m = medidasJpeg(await leer(blob, 0, 64 * 1024));
        if (m) { jpg = { blob, ...m }; comprobable = false; via = "heic2any"; }
      } catch {
        jpg = null;
      }
    }
    if (!jpg) return { ok: false, codigo: heif ? "no_se_pudo" : "no_compatible" };

    const cabecera = await cabeceraJpeg(jpg.blob);
    if (!cabecera) return { ok: false, codigo: "no_se_pudo" };
    const tiff = heif ? await exifDeHeif(archivo) : null;
    return { ok: true, base: jpg.blob, cabecera, tiff, ancho: jpg.ancho, alto: jpg.alto, yaEraJpg: false, via, comprobable, nombre: nombreJpg(archivo.name), fecha };
  } catch {
    return { ok: false, codigo: "no_se_pudo" };
  }
}

/**
 * El archivo final: el JPG con sus datos (fecha, cámara) y, según la casilla, sin la ubicación. Solo cambia el EXIF:
 * no hay que volver a convertir. No copia la imagen: arma un Blob con cortes del JPG base.
 */
export function armar(c: Convertida, quitarUbicacion: boolean): File {
  const opciones = { type: "image/jpeg", lastModified: c.fecha };
  if (c.yaEraJpg) {
    // Tal cual, salvo que haya que quitarle la ubicación (EXIF y, si la menciona, XMP). La imagen no se toca.
    if (!quitarUbicacion) return new File([c.base], c.nombre, opciones);
    const tiff = tieneGps(c.tiff) ? rehacerExif(c.tiff, { quitarUbicacion: true, orientacion: "igual" }) : c.tiff;
    const receta = recetaJpeg(c.cabecera, c.base.size, tiff, { quitarXmpConGps: true });
    if (!receta) return new File([c.base], c.nombre, opciones);
    return new File(receta.partes.map((p) => (Array.isArray(p) ? c.base.slice(p[0], p[1]) : (p as BlobPart))), c.nombre, opciones);
  }
  const tiff = rehacerExif(c.tiff, { quitarUbicacion, orientacion: "uno" });
  const receta = recetaJpeg(c.cabecera, c.base.size, tiff, { quitarJfif: true });
  if (!receta) return new File([c.base], c.nombre, opciones);
  return new File(receta.partes.map((p) => (Array.isArray(p) ? c.base.slice(p[0], p[1]) : (p as BlobPart))), c.nombre, opciones);
}

/** ¿Alguna trae datos de ubicación? (si ninguna, la casilla no cambia nada y no se muestra). */
export const traeUbicacion = (c: Convertida) => tieneGps(c.tiff);

/**
 * La comprobación final: el JPG de salida se vuelve a abrir, se confirma que es un JPG válido y que mide lo mismo que
 * el original. De paso deja la miniatura (360 px) para la vista previa: se abre una sola vez.
 */
export async function comprobar(salida: Blob, c: Convertida): Promise<{ completa: boolean; miniatura: string | null }> {
  try {
    const bmp = await createImageBitmap(salida);
    const w = bmp.width, h = bmp.height;
    // Un JPG que ya lo era puede venir acostado con su marca de rotación: el navegador lo abre derecho.
    const mide = (w === c.ancho && h === c.alto) || (c.yaEraJpg && w === c.alto && h === c.ancho);
    const mw = Math.min(360, w), mh = Math.max(1, Math.round((h * mw) / w));
    const lienzo = document.createElement("canvas");
    lienzo.width = mw;
    lienzo.height = mh;
    lienzo.getContext("2d")?.drawImage(bmp, 0, 0, mw, mh);
    bmp.close?.();
    const miniatura = await new Promise<string | null>((ok) => lienzo.toBlob((b) => ok(b ? URL.createObjectURL(b) : null), "image/jpeg", 0.82));
    lienzo.width = lienzo.height = 0;
    return { completa: mide && c.comprobable, miniatura };
  } catch {
    return { completa: false, miniatura: null };
  }
}

/** Al cambiar la casilla solo cambia el EXIF: basta mirar la cabecera del JPG nuevo (válido y con las mismas medidas). */
export async function comprobarCabecera(salida: Blob, c: Convertida): Promise<boolean> {
  try {
    const cab = await cabeceraJpeg(salida);
    const m = cab && medidasJpeg(cab);
    return !!m && ((m.ancho === c.ancho && m.alto === c.alto) || (c.yaEraJpg && m.ancho === c.alto && m.alto === c.ancho) || c.yaEraJpg);
  } catch {
    return false;
  }
}
