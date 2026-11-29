// ../kop-repos/heic-a-jpg/src/lib/kop/heic/exif.ts
var LATIN = new TextDecoder("latin1");
var ASCII = (b, i, n) => LATIN.decode(b.subarray(i, i + n));
function cajas(b, ini, fin) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const r = [];
  let p = ini;
  while (p + 8 <= fin) {
    let tam = v.getUint32(p);
    const tipo = ASCII(b, p + 4, 4);
    let cab = 8;
    if (tam === 1) {
      if (p + 16 > fin) break;
      const alto = v.getUint32(p + 8);
      if (alto) break;
      tam = v.getUint32(p + 12);
      cab = 16;
    } else if (tam === 0) tam = fin - p;
    if (tam < cab || p + tam > fin) break;
    r.push({ tipo, ini: p + cab, fin: p + tam });
    p += tam;
  }
  return r;
}
function entero(v, p, n) {
  if (n === 0) return 0;
  if (n === 1) return v.getUint8(p);
  if (n === 2) return v.getUint16(p);
  if (n === 4) return v.getUint32(p);
  if (n === 8) return v.getUint32(p) * 4294967296 + v.getUint32(p + 4);
  throw new Error("entero");
}
function ubicarExif(meta) {
  const v = new DataView(meta.buffer, meta.byteOffset, meta.byteLength);
  const hijas = cajas(meta, 4, meta.length);
  const iinf = hijas.find((c) => c.tipo === "iinf");
  const iloc = hijas.find((c) => c.tipo === "iloc");
  if (!iinf || !iloc) return null;
  let idExif = -1;
  {
    const ver2 = v.getUint8(iinf.ini);
    const ini = iinf.ini + 4 + (ver2 === 0 ? 2 : 4);
    for (const c of cajas(meta, ini, iinf.fin)) {
      if (c.tipo !== "infe") continue;
      const vi = v.getUint8(c.ini);
      if (vi < 2) continue;
      let p2 = c.ini + 4;
      const id = vi === 2 ? v.getUint16(p2) : v.getUint32(p2);
      p2 += vi === 2 ? 2 : 4;
      p2 += 2;
      if (ASCII(meta, p2, 4) === "Exif") {
        idExif = id;
        break;
      }
    }
  }
  if (idExif < 0) return null;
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
    if (ver === 1 || ver === 2) {
      metodo = v.getUint16(p) & 15;
      p += 2;
    }
    p += 2;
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
      if (k === 0) {
        ini = base + off;
        largo = lar;
      } else if (id === idExif) return null;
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
function tiffDelItem(item) {
  if (item.length < 12) return null;
  const salto = new DataView(item.buffer, item.byteOffset, item.byteLength).getUint32(0);
  const ini = 4 + salto;
  if (ini + 8 > item.length) return null;
  const t = item.subarray(ini);
  return esTiff(t) ? t : null;
}
var esTiff = (t) => t.length >= 8 && (t[0] === 73 && t[1] === 73 && t[2] === 42 && t[3] === 0 || t[0] === 77 && t[1] === 77 && t[2] === 0 && t[3] === 42);
function marcaHeif(cabecera) {
  if (cabecera.length < 12 || ASCII(cabecera, 4, 4) !== "ftyp") return null;
  const tam = Math.min(new DataView(cabecera.buffer, cabecera.byteOffset, cabecera.byteLength).getUint32(0), cabecera.length);
  const marcas = [ASCII(cabecera, 8, 4)];
  for (let p = 16; p + 4 <= tam; p += 4) marcas.push(ASCII(cabecera, p, 4));
  if (marcas.some((m) => /^(heic|heix|heim|heis|hevc|hevx|hevm|hevs)$/.test(m))) return "heic";
  if (marcas.some((m) => m === "avif" || m === "avis")) return "avif";
  if (marcas.some((m) => m === "mif1" || m === "msf1")) return "heic";
  return null;
}
async function exifDeHeif(archivo) {
  try {
    const leer2 = async (ini, fin) => new Uint8Array(await archivo.slice(ini, fin).arrayBuffer());
    let p = 0;
    for (let vueltas = 0; vueltas < 16 && p + 8 <= archivo.size; vueltas++) {
      const cab = await leer2(p, p + 16);
      const v = new DataView(cab.buffer);
      let tam = v.getUint32(0), ccab = 8;
      const tipo = ASCII(cab, 4, 4);
      if (tam === 1) {
        if (v.getUint32(8)) return null;
        tam = v.getUint32(12);
        ccab = 16;
      } else if (tam === 0) tam = archivo.size - p;
      if (tam < ccab) return null;
      if (tipo === "meta") {
        if (tam > 8 * 1024 * 1024) return null;
        const meta = await leer2(p + ccab, p + tam);
        const u = ubicarExif(meta);
        if (!u) return null;
        const item = u.enIdat ?? await leer2(u.ini, u.ini + u.largo);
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
var TAM_TIPO = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4];
var T_ORIENTACION = 274;
var T_EXIF = 34665;
var T_GPS = 34853;
var T_INTEROP = 40965;
function leerIFD(t, v, le, off) {
  if (off < 8 || off + 2 > t.length) return null;
  const n = v.getUint16(off, le);
  if (n > 512 || off + 2 + n * 12 + 4 > t.length + 4) return null;
  const entradas = [];
  for (let i = 0; i < n; i++) {
    const p = off + 2 + i * 12;
    if (p + 12 > t.length) return null;
    const tag = v.getUint16(p, le), tipo = v.getUint16(p + 2, le), cuenta = v.getUint32(p + 4, le);
    const tam = TAM_TIPO[tipo];
    if (!tam) continue;
    const bytes = tam * cuenta;
    if (bytes > 1024 * 1024) continue;
    let ini = p + 8;
    if (bytes > 4) {
      ini = v.getUint32(p + 8, le);
      if (ini + bytes > t.length) continue;
    }
    entradas.push({ tag, tipo, cuenta, datos: t.slice(ini, ini + bytes) });
  }
  const pSig = off + 2 + n * 12;
  const siguiente = pSig + 4 <= t.length ? v.getUint32(pSig, le) : 0;
  return { entradas, siguiente };
}
var puntero = (e, le) => e && e.datos.length >= 4 && (e.tipo === 4 || e.tipo === 13) ? new DataView(e.datos.buffer, e.datos.byteOffset, 4).getUint32(0, le) : 0;
function tieneGps(tiff) {
  if (!tiff || !esTiff(tiff)) return false;
  const le = tiff[0] === 73;
  const v = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  const ifd0 = leerIFD(tiff, v, le, v.getUint32(4, le));
  return !!ifd0 && puntero(ifd0.entradas.find((e) => e.tag === T_GPS), le) > 0;
}
function rehacerExif(tiff, opc) {
  try {
    if (!tiff || !esTiff(tiff)) return null;
    const le = tiff[0] === 73;
    const v = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
    const ifd0 = leerIFD(tiff, v, le, v.getUint32(4, le));
    if (!ifd0) return null;
    const pExif = puntero(ifd0.entradas.find((e) => e.tag === T_EXIF), le);
    const pGps = puntero(ifd0.entradas.find((e) => e.tag === T_GPS), le);
    const exif = pExif ? leerIFD(tiff, v, le, pExif) : null;
    const pInterop = exif ? puntero(exif.entradas.find((e) => e.tag === T_INTEROP), le) : 0;
    const interop = pInterop ? leerIFD(tiff, v, le, pInterop) : null;
    const gps = pGps && !opc.quitarUbicacion ? leerIFD(tiff, v, le, pGps) : null;
    const base = ifd0.entradas.filter((e) => e.tag !== T_EXIF && e.tag !== T_GPS);
    if (opc.orientacion === "uno") {
      const o = base.find((e) => e.tag === T_ORIENTACION);
      const uno = new Uint8Array(2);
      new DataView(uno.buffer).setUint16(0, 1, le);
      if (o) {
        o.tipo = 3;
        o.cuenta = 1;
        o.datos = uno;
      }
    }
    const ptr = (tag) => ({ tag, tipo: 4, cuenta: 1, datos: new Uint8Array(4) });
    const eExif = exif ? exif.entradas.filter((e) => e.tag !== T_INTEROP) : null;
    if (eExif && interop) eExif.push(ptr(T_INTEROP));
    if (eExif) base.push(ptr(T_EXIF));
    if (gps) base.push(ptr(T_GPS));
    const orden = (l) => l.sort((a, b) => a.tag - b.tag);
    const listas = [{ entradas: orden(base), off: 0 }];
    if (eExif) listas.push({ entradas: orden(eExif), off: 0 });
    if (interop) listas.push({ entradas: orden(interop.entradas), off: 0 });
    if (gps) listas.push({ entradas: orden(gps.entradas), off: 0 });
    const iExif = eExif ? 1 : -1, iInterop = interop ? eExif ? 2 : -1 : -1, iGps = gps ? listas.length - 1 : -1;
    if (interop && !eExif) return null;
    const par = (n) => n + (n & 1);
    let off = 8;
    for (const l of listas) {
      l.off = off;
      off += 2 + l.entradas.length * 12 + 4;
      for (const e of l.entradas) if (e.datos.length > 4) off += par(e.datos.length);
    }
    const total = off;
    if (total > 65e3) return null;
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
      w.setUint32(p, 0, le);
    }
    return sal;
  } catch {
    return null;
  }
}
var EXIF_ID = [69, 120, 105, 102, 0, 0];
var XMP_ID = "http://ns.adobe.com/xap/1.0/";
function segmentosJpeg(b) {
  if (b.length < 4 || b[0] !== 255 || b[1] !== 216) return null;
  const segmentos = [];
  let p = 2;
  for (; ; ) {
    if (p + 4 > b.length) return { segmentos, finCabecera: p, completo: false };
    if (b[p] !== 255) return null;
    const marca = b[p + 1];
    if (marca === 255) {
      p++;
      continue;
    }
    if (marca === 218 || marca === 217) return { segmentos, finCabecera: p, completo: true };
    const largo = b[p + 2] << 8 | b[p + 3];
    if (largo < 2) return null;
    if (p + 2 + largo > b.length) return { segmentos, finCabecera: p, completo: false };
    segmentos.push({ marca, ini: p, fin: p + 2 + largo });
    p += 2 + largo;
  }
}
var esExif = (b, s) => s.marca === 225 && s.fin - s.ini >= 10 && EXIF_ID.every((x, i) => b[s.ini + 4 + i] === x);
var esXmp = (b, s) => s.marca === 225 && s.fin - s.ini > 4 + XMP_ID.length && ASCII(b, s.ini + 4, XMP_ID.length) === XMP_ID;
var esJfif = (b, s) => s.marca === 224 && ASCII(b, s.ini + 4, 4) === "JFIF";
function exifDeJpeg(cabecera) {
  const s = segmentosJpeg(cabecera);
  const e = s?.segmentos.find((x) => esExif(cabecera, x));
  if (!e) return null;
  const t = cabecera.subarray(e.ini + 10, e.fin);
  return esTiff(t) ? t : null;
}
function medidasJpeg(cabecera) {
  const s = segmentosJpeg(cabecera);
  if (!s) return null;
  for (const x of s.segmentos) {
    if (x.marca >= 192 && x.marca <= 207 && x.marca !== 196 && x.marca !== 200 && x.marca !== 204) {
      return { alto: cabecera[x.ini + 5] << 8 | cabecera[x.ini + 6], ancho: cabecera[x.ini + 7] << 8 | cabecera[x.ini + 8] };
    }
  }
  return null;
}
function app1(tiff) {
  const largo = 2 + 6 + tiff.length;
  const s = new Uint8Array(2 + largo);
  s[0] = 255;
  s[1] = 225;
  s[2] = largo >> 8;
  s[3] = largo & 255;
  s.set(EXIF_ID, 4);
  s.set(tiff, 10);
  return s;
}
function recetaJpeg(cabecera, tamano, tiff, opc = {}) {
  const s = segmentosJpeg(cabecera);
  if (!s || !s.completo) return null;
  const partes = [new Uint8Array([255, 216])];
  if (tiff) partes.push(app1(tiff));
  let desde = 2;
  const cortar = (hasta) => {
    if (hasta > desde) partes.push([desde, hasta]);
  };
  for (const x of s.segmentos) {
    const fuera = esExif(cabecera, x) || opc.quitarJfif && tiff && esJfif(cabecera, x) || opc.quitarXmpConGps && esXmp(cabecera, x) && /GPS/i.test(ASCII(cabecera, x.ini + 4, Math.min(x.fin - x.ini - 4, 6e4)));
    if (fuera) {
      cortar(x.ini);
      desde = x.fin;
    }
  }
  cortar(tamano);
  return { partes, conExif: !!tiff };
}

// ../kop-repos/heic-a-jpg/src/lib/kop/heic/convertir.ts
var CALIDAD = 0.92;
var heicTo = null;
var cargarHeicTo = () => heicTo || (heicTo = import("heic-to").then((m) => m.heicTo).catch((e) => {
  heicTo = null;
  throw e;
}));
var heic2any = null;
var cargarHeic2any = () => heic2any || (heic2any = import("heic2any").then((m) => m.default).catch((e) => {
  heic2any = null;
  throw e;
}));
function precargar() {
  cargarHeicTo().catch(() => void 0);
}
var leer = async (b, ini, fin) => new Uint8Array(await b.slice(ini, fin).arrayBuffer());
async function cabeceraJpeg(b) {
  for (const n of [64 * 1024, 1024 * 1024, 8 * 1024 * 1024]) {
    const cab = await leer(b, 0, Math.min(n, b.size));
    const s = segmentosJpeg(cab);
    if (!s) return null;
    if (s.completo) return cab.subarray(0, s.finCabecera + 4);
    if (n >= b.size) return null;
  }
  return null;
}
async function aJpeg(bmp, fondoBlanco) {
  const ancho = bmp.width, alto = bmp.height;
  const c = document.createElement("canvas");
  c.width = ancho;
  c.height = alto;
  try {
    const directo = !fondoBlanco ? c.getContext("bitmaprenderer") : null;
    if (directo) directo.transferFromImageBitmap(bmp);
    else {
      const x = c.getContext("2d");
      if (!x) return null;
      x.fillStyle = "#fff";
      x.fillRect(0, 0, ancho, alto);
      x.drawImage(bmp, 0, 0);
    }
    const blob = await new Promise((ok) => c.toBlob(ok, "image/jpeg", CALIDAD));
    return blob && blob.size > 0 ? { blob, ancho, alto } : null;
  } finally {
    bmp.close?.();
    c.width = c.height = 0;
  }
}
var nombreJpg = (n) => (n.replace(/\.[^.\\/]+$/, "") || "foto") + ".jpg";
async function convertir(archivo) {
  try {
    const cab = await leer(archivo, 0, 64);
    const fecha = archivo.lastModified || Date.now();
    const esJpeg = cab[0] === 255 && cab[1] === 216 && cab[2] === 255;
    if (esJpeg) {
      const cabecera2 = await cabeceraJpeg(archivo);
      const m = cabecera2 && medidasJpeg(cabecera2);
      if (!cabecera2 || !m) return { ok: false, codigo: "no_se_pudo" };
      return { ok: true, base: archivo, cabecera: cabecera2, tiff: exifDeJpeg(cabecera2), ancho: m.ancho, alto: m.alto, yaEraJpg: true, via: "igual", comprobable: true, nombre: /\.jpe?g$/i.test(archivo.name) ? archivo.name : nombreJpg(archivo.name), fecha };
    }
    const heif = marcaHeif(cab) || (/\.(heic|heif)$/i.test(archivo.name) ? "heic" : null);
    const otra = !heif && (/^image\//.test(archivo.type) || /\.(png|webp|gif|bmp|avif|tiff?)$/i.test(archivo.name));
    if (!heif && !otra) return { ok: false, codigo: "no_compatible" };
    let jpg = null;
    let comprobable = true;
    let via = "libheif";
    if (heif) {
      try {
        const f = await cargarHeicTo();
        jpg = await aJpeg(await f({ blob: archivo, type: "bitmap" }), false);
      } catch {
        jpg = null;
      }
    }
    if (!jpg) {
      try {
        via = "navegador";
        jpg = await aJpeg(await createImageBitmap(archivo), !heif);
      } catch {
        jpg = null;
      }
    }
    if (!jpg && heif) {
      try {
        const f = await cargarHeic2any();
        const r = await f({ blob: archivo, toType: "image/jpeg", quality: CALIDAD });
        const blob = Array.isArray(r) ? r[0] : r;
        const m = medidasJpeg(await leer(blob, 0, 64 * 1024));
        if (m) {
          jpg = { blob, ...m };
          comprobable = false;
          via = "heic2any";
        }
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
function armar(c, quitarUbicacion) {
  const opciones = { type: "image/jpeg", lastModified: c.fecha };
  if (c.yaEraJpg) {
    if (!quitarUbicacion) return new File([c.base], c.nombre, opciones);
    const tiff2 = tieneGps(c.tiff) ? rehacerExif(c.tiff, { quitarUbicacion: true, orientacion: "igual" }) : c.tiff;
    const receta2 = recetaJpeg(c.cabecera, c.base.size, tiff2, { quitarXmpConGps: true });
    if (!receta2) return new File([c.base], c.nombre, opciones);
    return new File(receta2.partes.map((p) => Array.isArray(p) ? c.base.slice(p[0], p[1]) : p), c.nombre, opciones);
  }
  const tiff = rehacerExif(c.tiff, { quitarUbicacion, orientacion: "uno" });
  const receta = recetaJpeg(c.cabecera, c.base.size, tiff, { quitarJfif: true });
  if (!receta) return new File([c.base], c.nombre, opciones);
  return new File(receta.partes.map((p) => Array.isArray(p) ? c.base.slice(p[0], p[1]) : p), c.nombre, opciones);
}
var traeUbicacion = (c) => tieneGps(c.tiff);
async function comprobar(salida, c) {
  try {
    const bmp = await createImageBitmap(salida);
    const w = bmp.width, h = bmp.height;
    const mide = w === c.ancho && h === c.alto || c.yaEraJpg && w === c.alto && h === c.ancho;
    const mw = Math.min(360, w), mh = Math.max(1, Math.round(h * mw / w));
    const lienzo = document.createElement("canvas");
    lienzo.width = mw;
    lienzo.height = mh;
    lienzo.getContext("2d")?.drawImage(bmp, 0, 0, mw, mh);
    bmp.close?.();
    const miniatura = await new Promise((ok) => lienzo.toBlob((b) => ok(b ? URL.createObjectURL(b) : null), "image/jpeg", 0.82));
    lienzo.width = lienzo.height = 0;
    return { completa: mide && c.comprobable, miniatura };
  } catch {
    return { completa: false, miniatura: null };
  }
}
async function comprobarCabecera(salida, c) {
  try {
    const cab = await cabeceraJpeg(salida);
    const m = cab && medidasJpeg(cab);
    return !!m && (m.ancho === c.ancho && m.alto === c.alto || c.yaEraJpg && m.ancho === c.alto && m.alto === c.ancho || c.yaEraJpg);
  } catch {
    return false;
  }
}
export {
  CALIDAD,
  armar,
  comprobar,
  comprobarCabecera,
  convertir,
  precargar,
  traeUbicacion
};
