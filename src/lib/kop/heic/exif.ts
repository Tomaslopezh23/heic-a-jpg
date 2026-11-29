// src/lib/kop/heic/exif.ts — hk1 · Los datos de la foto (EXIF): sacarlos del HEIC y ponerlos en el JPG (4.3).
//
// Al convertir, el JPG sale de un canvas y pierde sus datos; con ellos se va la
// fecha, y la galería ordenaría mal las fotos. Este módulo:
//   1. lee el bloque EXIF del HEIC/HEIF/AVIF: el ítem de tipo «Exif» de la caja
//      `meta` (ISOBMFF: iinf dice qué ítems hay, iloc dónde están);
//   2. lo REESCRIBE entero (no lo parchea): la orientación queda en 1 (los
//      píxeles ya salen derechos), sin la miniatura (IFD1) y, si se pide, SIN el
//      bloque GPS: no se copia ni el puntero ni sus datos;
//   3. lo pone en el JPG como segmento APP1.
// También le quita la ubicación a un JPG que ya lo era (EXIF y, si la trae, XMP).
//
// Módulo propio, sin dependencias y sin DOM: corre igual en el navegador, en un
// worker y en Node (scripts/pruebas-kop-heic.mjs). Si algo del archivo no
// cuadra, devuelve null y el JPG sale sin datos: nunca rompe la conversión.

const LATIN = new TextDecoder("latin1");
const ASCII = (b: Uint8Array, i: number, n: number) => LATIN.decode(b.subarray(i, i + n));

// ───────────────────────── ISOBMFF (HEIC / HEIF / AVIF) ─────────────────────────

interface Caja { tipo: string; ini: number; fin: number }

/** Las cajas hijas de un tramo [ini, fin) del búfer. Tolera el tamaño 0 (hasta el final) y el de 64 bits. */
function cajas(b: Uint8Array, ini: number, fin: number): Caja[] {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const r: Caja[] = [];
  let p = ini;
  while (p + 8 <= fin) {
    let tam = v.getUint32(p);
    const tipo = ASCII(b, p + 4, 4);
    let cab = 8;
    if (tam === 1) {
      if (p + 16 > fin) break;
      const alto = v.getUint32(p + 8);
      if (alto) break; // más de 4 GB: no es una foto
      tam = v.getUint32(p + 12);
      cab = 16;
    } else if (tam === 0) tam = fin - p;
    if (tam < cab || p + tam > fin) break;
    r.push({ tipo, ini: p + cab, fin: p + tam });
    p += tam;
  }
  return r;
}

/** Lee `n` bytes (0, 4 u 8; también 1 y 2) como entero sin signo. */
function entero(v: DataView, p: number, n: number): number {
  if (n === 0) return 0;
  if (n === 1) return v.getUint8(p);
  if (n === 2) return v.getUint16(p);
  if (n === 4) return v.getUint32(p);
  if (n === 8) return v.getUint32(p) * 4294967296 + v.getUint32(p + 4);
  throw new Error("entero");
}

/** Dónde está el ítem Exif dentro del archivo: [desplazamiento, largo], o `enMeta` si vive dentro de la caja idat. */
function ubicarExif(meta: Uint8Array): { ini: number; largo: number; enIdat: Uint8Array | null } | null {
  const v = new DataView(meta.buffer, meta.byteOffset, meta.byteLength);
  // `meta` es una FullBox: 4 bytes de versión y banderas antes de sus hijas.
  const hijas = cajas(meta, 4, meta.length);
  const iinf = hijas.find((c) => c.tipo === "iinf");
  const iloc = hijas.find((c) => c.tipo === "iloc");
  if (!iinf || !iloc) return null;

  // iinf → el id del ítem cuyo tipo es «Exif».
  let idExif = -1;
  {
    const ver = v.getUint8(iinf.ini);
    const ini = iinf.ini + 4 + (ver === 0 ? 2 : 4);
    for (const c of cajas(meta, ini, iinf.fin)) {
      if (c.tipo !== "infe") continue;
      const vi = v.getUint8(c.ini);
      if (vi < 2) continue; // las versiones 0 y 1 no llevan tipo de ítem
      let p = c.ini + 4;
      const id = vi === 2 ? v.getUint16(p) : v.getUint32(p);
      p += vi === 2 ? 2 : 4;
      p += 2; // item_protection_index
      if (ASCII(meta, p, 4) === "Exif") { idExif = id; break; }
    }
  }
  if (idExif < 0) return null;

  // iloc → dónde está ese ítem.
  const ver = v.getUint8(iloc.ini);
  let p = iloc.ini + 4;
  const a = v.getUint8(p), c2 = v.getUint8(p + 1);
  const tOff = a >> 4, tLar = a & 15, tBase = c2 >> 4, tInd = ver === 1 || ver === 2 ? c2 & 15 : 0;
  p += 2;
  const cuantos = ver < 2 ? v.getUint16(p) : v.getUint32(p);
  p += ver < 2 ? 2 : 4;
  for (let i = 0; i < cuantos && p < iloc.fin; i++) {
    const id = ver < 2 ? v.getUint16(p) : v.getUint32(p);
    p += ver < 2 ? 2 : 4;
    let metodo = 0;
    if (ver === 1 || ver === 2) { metodo = v.getUint16(p) & 15; p += 2; }
    p += 2; // data_reference_index
    const base = entero(v, p, tBase);
    p += tBase;
    const tramos = v.getUint16(p);
    p += 2;
    let ini = -1, largo = 0;
    for (let k = 0; k < tramos; k++) {
      p += tInd;
      const off = entero(v, p, tOff);
      p += tOff;
      const lar = entero(v, p, tLar);
      p += tLar;
      if (k === 0) { ini = base + off; largo = lar; }
      else if (id === idExif) return null; // el Exif partido en varios tramos no se da en fotos; mejor sin datos que mal
    }
    if (id !== idExif) continue;
    if (ini < 0 || largo < 12 || largo > 4 * 1024 * 1024) return null;
    if (metodo === 1) {
      const idat = hijas.find((x) => x.tipo === "idat");
      if (!idat || idat.ini + ini + largo > idat.fin) return null;
      return { ini, largo, enIdat: meta.subarray(idat.ini + ini, idat.ini + ini + largo) };
    }
    if (metodo !== 0) return null;
    return { ini, largo, enIdat: null };
  }
  return null;
}

/** Del ítem Exif (4 bytes con el desplazamiento del TIFF + quizá «Exif\0\0» + el TIFF) al TIFF limpio. */
function tiffDelItem(item: Uint8Array): Uint8Array | null {
  if (item.length < 12) return null;
  const salto = new DataView(item.buffer, item.byteOffset, item.byteLength).getUint32(0);
  const ini = 4 + salto;
  if (ini + 8 > item.length) return null;
  const t = item.subarray(ini);
  return esTiff(t) ? t : null;
}

const esTiff = (t: Uint8Array) => t.length >= 8 && ((t[0] === 0x49 && t[1] === 0x49 && t[2] === 42 && t[3] === 0) || (t[0] === 0x4d && t[1] === 0x4d && t[2] === 0 && t[3] === 42));

/** ¿El archivo es un contenedor HEIF (HEIC, HEIF, AVIF)? Mira la caja `ftyp` de los primeros bytes. */
export function marcaHeif(cabecera: Uint8Array): "heic" | "avif" | null {
  if (cabecera.length < 12 || ASCII(cabecera, 4, 4) !== "ftyp") return null;
  const tam = Math.min(new DataView(cabecera.buffer, cabecera.byteOffset, cabecera.byteLength).getUint32(0), cabecera.length);
  const marcas: string[] = [ASCII(cabecera, 8, 4)];
  for (let p = 16; p + 4 <= tam; p += 4) marcas.push(ASCII(cabecera, p, 4));
  if (marcas.some((m) => /^(heic|heix|heim|heis|hevc|hevx|hevm|hevs)$/.test(m))) return "heic";
  if (marcas.some((m) => m === "avif" || m === "avis")) return "avif";
  if (marcas.some((m) => m === "mif1" || m === "msf1")) return "heic";
  return null;
}

/**
 * El bloque EXIF (el TIFF, desde «II» o «MM») de un HEIC/HEIF/AVIF, o null si no trae o no se puede leer.
 * Lee solo lo necesario del archivo: la caja `meta` y el tramo del ítem.
 */
export async function exifDeHeif(archivo: Blob): Promise<Uint8Array | null> {
  try {
    const leer = async (ini: number, fin: number) => new Uint8Array(await archivo.slice(ini, fin).arrayBuffer());
    // Las cajas de arriba: ftyp, meta, mdat… `meta` suele ir justo después de ftyp.
    let p = 0;
    for (let vueltas = 0; vueltas < 16 && p + 8 <= archivo.size; vueltas++) {
      const cab = await leer(p, p + 16);
      const v = new DataView(cab.buffer);
      let tam = v.getUint32(0), ccab = 8;
      const tipo = ASCII(cab, 4, 4);
      if (tam === 1) { if (v.getUint32(8)) return null; tam = v.getUint32(12); ccab = 16; }
      else if (tam === 0) tam = archivo.size - p;
      if (tam < ccab) return null;
      if (tipo === "meta") {
        if (tam > 8 * 1024 * 1024) return null;
        const meta = await leer(p + ccab, p + tam);
        const u = ubicarExif(meta);
        if (!u) return null;
        const item = u.enIdat ?? (await leer(u.ini, u.ini + u.largo));
        if (item.length !== u.largo) return null;
        return tiffDelItem(item);
      }
      p += tam;
    }
    return null;
  } catch {
    return null;
  }
}

// ───────────────────────── TIFF / EXIF: leer y reescribir ─────────────────────────

const TAM_TIPO = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4];
const T_ORIENTACION = 0x0112, T_EXIF = 0x8769, T_GPS = 0x8825, T_INTEROP = 0xa005;

interface Entrada { tag: number; tipo: number; cuenta: number; datos: Uint8Array }

function leerIFD(t: Uint8Array, v: DataView, le: boolean, off: number): { entradas: Entrada[]; siguiente: number } | null {
  if (off < 8 || off + 2 > t.length) return null;
  const n = v.getUint16(off, le);
  if (n > 512 || off + 2 + n * 12 + 4 > t.length + 4) return null;
  const entradas: Entrada[] = [];
  for (let i = 0; i < n; i++) {
    const p = off + 2 + i * 12;
    if (p + 12 > t.length) return null;
    const tag = v.getUint16(p, le), tipo = v.getUint16(p + 2, le), cuenta = v.getUint32(p + 4, le);
    const tam = TAM_TIPO[tipo];
    if (!tam) continue; // tipo desconocido: esa entrada no se copia
    const bytes = tam * cuenta;
    if (bytes > 1024 * 1024) continue;
    let ini = p + 8;
    if (bytes > 4) {
      ini = v.getUint32(p + 8, le);
      if (ini + bytes > t.length) continue; // apunta fuera: no se copia
    }
    entradas.push({ tag, tipo, cuenta, datos: t.slice(ini, ini + bytes) });
  }
  const pSig = off + 2 + n * 12;
  const siguiente = pSig + 4 <= t.length ? v.getUint32(pSig, le) : 0;
  return { entradas, siguiente };
}

const puntero = (e: Entrada | undefined, le: boolean): number =>
  e && e.datos.length >= 4 && (e.tipo === 4 || e.tipo === 13) ? new DataView(e.datos.buffer, e.datos.byteOffset, 4).getUint32(0, le) : 0;

export interface OpcionesExif {
  /** true: el bloque GPS no se copia (ni el puntero ni sus datos). */
  quitarUbicacion: boolean;
  /** «uno»: la orientación queda en 1 (los píxeles ya están derechos). «igual»: se deja como venía (un JPG que no se tocó). */
  orientacion: "uno" | "igual";
}

/** ¿Este EXIF trae bloque GPS? */
export function tieneGps(tiff: Uint8Array | null): boolean {
  if (!tiff || !esTiff(tiff)) return false;
  const le = tiff[0] === 0x49;
  const v = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  const ifd0 = leerIFD(tiff, v, le, v.getUint32(4, le));
  return !!ifd0 && puntero(ifd0.entradas.find((e) => e.tag === T_GPS), le) > 0;
}

/**
 * Reescribe el EXIF entero: IFD0, el sub-IFD Exif (con su Interop) y, salvo que se quite, el GPS. Sin IFD1 (la
 * miniatura). Devuelve el TIFF nuevo, o null si no se puede (y entonces el JPG sale sin datos).
 */
export function rehacerExif(tiff: Uint8Array | null, opc: OpcionesExif): Uint8Array | null {
  try {
    if (!tiff || !esTiff(tiff)) return null;
    const le = tiff[0] === 0x49;
    const v = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
    const ifd0 = leerIFD(tiff, v, le, v.getUint32(4, le));
    if (!ifd0) return null;
    const pExif = puntero(ifd0.entradas.find((e) => e.tag === T_EXIF), le);
    const pGps = puntero(ifd0.entradas.find((e) => e.tag === T_GPS), le);
    const exif = pExif ? leerIFD(tiff, v, le, pExif) : null;
    const pInterop = exif ? puntero(exif.entradas.find((e) => e.tag === T_INTEROP), le) : 0;
    const interop = pInterop ? leerIFD(tiff, v, le, pInterop) : null;
    const gps = pGps && !opc.quitarUbicacion ? leerIFD(tiff, v, le, pGps) : null;

    // Las entradas que quedan en cada IFD (los punteros se rellenan al final).
    const base = ifd0.entradas.filter((e) => e.tag !== T_EXIF && e.tag !== T_GPS);
    if (opc.orientacion === "uno") {
      const o = base.find((e) => e.tag === T_ORIENTACION);
      const uno = new Uint8Array(2);
      new DataView(uno.buffer).setUint16(0, 1, le);
      if (o) { o.tipo = 3; o.cuenta = 1; o.datos = uno; }
    }
    const ptr = (tag: number): Entrada => ({ tag, tipo: 4, cuenta: 1, datos: new Uint8Array(4) });
    const eExif = exif ? exif.entradas.filter((e) => e.tag !== T_INTEROP) : null;
    if (eExif && interop) eExif.push(ptr(T_INTEROP));
    if (eExif) base.push(ptr(T_EXIF));
    if (gps) base.push(ptr(T_GPS));
    const orden = (l: Entrada[]) => l.sort((a, b) => a.tag - b.tag);
    const listas: { entradas: Entrada[]; off: number }[] = [{ entradas: orden(base), off: 0 }];
    if (eExif) listas.push({ entradas: orden(eExif), off: 0 });
    if (interop) listas.push({ entradas: orden(interop.entradas), off: 0 });
    if (gps) listas.push({ entradas: orden(gps.entradas), off: 0 });
    const iExif = eExif ? 1 : -1, iInterop = interop ? (eExif ? 2 : -1) : -1, iGps = gps ? listas.length - 1 : -1;
    if (interop && !eExif) return null;

    // Dónde cae cada IFD: cabecera (8) + cada IFD con sus datos largos detrás.
    const par = (n: number) => n + (n & 1);
    let off = 8;
    for (const l of listas) {
      l.off = off;
      off += 2 + l.entradas.length * 12 + 4;
      for (const e of l.entradas) if (e.datos.length > 4) off += par(e.datos.length);
    }
    const total = off;
    if (total > 65000) return null; // no cabe en un APP1

    const sal = new Uint8Array(total);
    const w = new DataView(sal.buffer);
    sal.set(tiff.subarray(0, 4), 0);
    w.setUint32(4, 8, le);
    for (const l of listas) {
      let p = l.off;
      w.setUint16(p, l.entradas.length, le);
      p += 2;
      let pd = l.off + 2 + l.entradas.length * 12 + 4;
      for (const e of l.entradas) {
        w.setUint16(p, e.tag, le);
        w.setUint16(p + 2, e.tipo, le);
        w.setUint32(p + 4, e.cuenta, le);
        const esPtr = e.datos.length === 4 && e.tipo === 4 && (e.tag === T_EXIF || e.tag === T_GPS || e.tag === T_INTEROP);
        if (esPtr) {
          const a = e.tag === T_EXIF ? iExif : e.tag === T_GPS ? iGps : iInterop;
          w.setUint32(p + 8, listas[a].off, le);
        } else if (e.datos.length <= 4) {
          sal.set(e.datos, p + 8);
        } else {
          w.setUint32(p + 8, pd, le);
          sal.set(e.datos, pd);
          pd += par(e.datos.length);
        }
        p += 12;
      }
      w.setUint32(p, 0, le); // sin IFD siguiente (sin miniatura)
    }
    return sal;
  } catch {
    return null;
  }
}

// ───────────────────────── JPEG: segmentos ─────────────────────────

const EXIF_ID = [0x45, 0x78, 0x69, 0x66, 0, 0]; // «Exif\0\0»
const XMP_ID = "http://ns.adobe.com/xap/1.0/";

interface Segmento { marca: number; ini: number; fin: number }

/** Los segmentos de la cabecera de un JPEG, hasta el SOS (que no entra). `finCabecera` es donde empieza lo que no se toca. */
export function segmentosJpeg(b: Uint8Array): { segmentos: Segmento[]; finCabecera: number; completo: boolean } | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  const segmentos: Segmento[] = [];
  let p = 2;
  for (;;) {
    if (p + 4 > b.length) return { segmentos, finCabecera: p, completo: false };
    if (b[p] !== 0xff) return null;
    const marca = b[p + 1];
    if (marca === 0xff) { p++; continue; } // relleno
    if (marca === 0xda || marca === 0xd9) return { segmentos, finCabecera: p, completo: true };
    const largo = (b[p + 2] << 8) | b[p + 3];
    if (largo < 2) return null;
    if (p + 2 + largo > b.length) return { segmentos, finCabecera: p, completo: false };
    segmentos.push({ marca, ini: p, fin: p + 2 + largo });
    p += 2 + largo;
  }
}

const esExif = (b: Uint8Array, s: Segmento) => s.marca === 0xe1 && s.fin - s.ini >= 10 && EXIF_ID.every((x, i) => b[s.ini + 4 + i] === x);
const esXmp = (b: Uint8Array, s: Segmento) => s.marca === 0xe1 && s.fin - s.ini > 4 + XMP_ID.length && ASCII(b, s.ini + 4, XMP_ID.length) === XMP_ID;
const esJfif = (b: Uint8Array, s: Segmento) => s.marca === 0xe0 && ASCII(b, s.ini + 4, 4) === "JFIF";

/** El EXIF (TIFF) de un JPEG, o null. */
export function exifDeJpeg(cabecera: Uint8Array): Uint8Array | null {
  const s = segmentosJpeg(cabecera);
  const e = s?.segmentos.find((x) => esExif(cabecera, x));
  if (!e) return null;
  const t = cabecera.subarray(e.ini + 10, e.fin);
  return esTiff(t) ? t : null;
}

/** Ancho y alto de un JPEG, de su marcador SOF. */
export function medidasJpeg(cabecera: Uint8Array): { ancho: number; alto: number } | null {
  const s = segmentosJpeg(cabecera);
  if (!s) return null;
  for (const x of s.segmentos) {
    if (x.marca >= 0xc0 && x.marca <= 0xcf && x.marca !== 0xc4 && x.marca !== 0xc8 && x.marca !== 0xcc) {
      return { alto: (cabecera[x.ini + 5] << 8) | cabecera[x.ini + 6], ancho: (cabecera[x.ini + 7] << 8) | cabecera[x.ini + 8] };
    }
  }
  return null;
}

/** El segmento APP1 con un TIFF adentro. */
function app1(tiff: Uint8Array): Uint8Array {
  const largo = 2 + 6 + tiff.length;
  const s = new Uint8Array(2 + largo);
  s[0] = 0xff; s[1] = 0xe1; s[2] = largo >> 8; s[3] = largo & 255;
  s.set(EXIF_ID, 4);
  s.set(tiff, 10);
  return s;
}

export interface Receta {
  /** Los trozos del JPG nuevo, en orden: bytes nuevos, o [ini, fin) del archivo de origen. */
  partes: (Uint8Array | [number, number])[];
  /** ¿El JPG nuevo lleva EXIF? */
  conExif: boolean;
}

/**
 * Cómo armar el JPG con este EXIF (o sin ninguno, con `tiff` null): quita el EXIF que traiga y pone el nuevo justo
 * después del inicio. `quitarXmpConGps`: además quita el paquete XMP si menciona GPS (un JPG que ya lo era).
 * `quitarJfif`: quita la cabecera JFIF del canvas (como los JPG de cámara, que llevan solo EXIF).
 * Devuelve trozos y no el archivo armado, para no copiar megas: quien llama hace new Blob([...]) con cortes del original.
 * `cabecera` son los primeros bytes del JPG (tienen que alcanzar hasta el SOS); `tamano`, el del archivo entero.
 */
export function recetaJpeg(cabecera: Uint8Array, tamano: number, tiff: Uint8Array | null, opc: { quitarXmpConGps?: boolean; quitarJfif?: boolean } = {}): Receta | null {
  const s = segmentosJpeg(cabecera);
  if (!s || !s.completo) return null;
  const partes: Receta["partes"] = [new Uint8Array([0xff, 0xd8])];
  if (tiff) partes.push(app1(tiff));
  let desde = 2;
  const cortar = (hasta: number) => { if (hasta > desde) partes.push([desde, hasta]); };
  for (const x of s.segmentos) {
    const fuera = esExif(cabecera, x) || (opc.quitarJfif && tiff && esJfif(cabecera, x)) || (opc.quitarXmpConGps && esXmp(cabecera, x) && /GPS/i.test(ASCII(cabecera, x.ini + 4, Math.min(x.fin - x.ini - 4, 60000))));
    if (fuera) { cortar(x.ini); desde = x.fin; }
  }
  cortar(tamano);
  return { partes, conExif: !!tiff };
}
