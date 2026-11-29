# HEIC a JPG

**Koptiva: herramientas gratuitas para fotos, documentos y audios, sin cuenta ni anuncios.**

Es el motor de código abierto de **[koptiva.com/heic-a-jpg](https://koptiva.com/heic-a-jpg)**: es gratis e ilimitado, sin cuenta ni anuncios. Todo se procesa en tu dispositivo y **la foto no se sube a ningún servidor**, y este código lo demuestra: no hace ninguna petición de red con tus fotos. La única que puede hacer es bajar el conversor (`heic-to`, con libheif adentro) desde el mismo sitio donde está la página, la primera vez que hace falta.

*English: open-source engine behind koptiva.com/heic-a-jpg. It converts iPhone HEIC photos to JPG entirely in the browser, keeping the date and camera, fixing the orientation and optionally removing the location. Your photos are never uploaded.*

---

## Qué hace y qué no hace

| Hace | No hace |
|---|---|
| Convierte HEIC y HEIF a JPG (calidad 0,92), con las mismas medidas | Las Live Photos salen quietas: se queda la foto principal, sin el movimiento |
| Deja la foto derecha (la orientación va en los píxeles) | El JPG pesa más que el HEIC: es un formato menos eficiente |
| Conserva la fecha y la cámara | No sube nada ni usa un servidor |
| Quita la ubicación (GPS) si se lo pides | No toca los colores ni recorta |
| Si ya era JPG, lo deja tal cual (y puede quitarle la ubicación sin tocar la imagen) | |

## Uso

### En el navegador

```bash
npm install
npm run ejemplo      # sirve ejemplo/ en http://localhost:8000
```

```js
import { convertir, armar, comprobar } from "heic-a-jpg"; // o desde dist/index.js

const r = await convertir(archivo);        // un File de un <input type="file">
if (r.ok) {
  const jpg = armar(r, true);              // el JPG final; true = sin la ubicación
  const { completa } = await comprobar(jpg, r);
}
```

### API

- `convertir(file)` → `{ ok: true, ancho, alto, yaEraJpg, via, … }` o `{ ok: false, codigo }` (`no_compatible`, `no_se_pudo`). Nunca lanza.
- `armar(convertida, quitarUbicacion)` → el `File` JPG con su EXIF (fecha, cámara, orientación 1).
- `traeUbicacion(convertida)` → si la foto original tenía GPS.
- `comprobar(jpg, convertida)` → abre el JPG final y mira que tenga las medidas de la original.
- `precargar()` → baja el conversor antes de tiempo, para que funcione sin internet.

## Cómo funciona

1. Lee el EXIF directo del contenedor HEIF (`src/lib/kop/heic/exif.ts`), sin decodificar la imagen.
2. Decodifica con `heic-to` (libheif, en su propio worker). Si no puede, prueba con el navegador (Safari abre HEIC) y, al final, con `heic2any`.
3. Dibuja la imagen en un canvas y la guarda en JPG.
4. Arma el JPG final con un EXIF nuevo: la fecha y la cámara de la original, orientación 1 y, si lo pides, sin GPS.

El código fuente TypeScript está en `src/lib/kop/heic/`, tal como corre en koptiva.com. `dist/index.js` es la misma cosa compilada a JavaScript.

## Licencia

MIT © 2026 [Koptiva](https://koptiva.com), una empresa de software de Pereira, Colombia. Úsalo libremente; mantén el aviso de licencia.

Dependencias (no están copiadas aquí: se instalan con `npm install`):

| Paquete | Licencia |
|---|---|
| [`heic-to`](https://github.com/hoppergee/heic-to) (trae libheif y libde265) | LGPL-3.0. Se usa sin modificar y se carga aparte, con `import()` |
| [`heic2any`](https://github.com/alexcorvi/heic2any) | MIT |
