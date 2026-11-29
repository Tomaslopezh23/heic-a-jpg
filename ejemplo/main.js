// Elige fotos HEIC: cada una sale en JPG, derecha, con su fecha y sin la ubicación.
import { convertir, armar, comprobar } from "../src/lib/kop/heic/convertir.ts";

const salida = document.getElementById("salida");
document.querySelector("input").addEventListener("change", async (e) => {
  for (const archivo of e.target.files) {
    const r = await convertir(archivo);
    if (!r.ok) { salida.textContent += `${archivo.name}: ${r.codigo}\n`; continue; }
    const jpg = armar(r, true); // true: sin la ubicación
    const { completa } = await comprobar(jpg, r);
    salida.textContent += `${archivo.name} → ${jpg.name} (${r.ancho} × ${r.alto}, ${completa ? "comprobada" : "sin comprobar"})\n`;
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(jpg), download: jpg.name, textContent: "Descargar " + jpg.name });
    salida.append(a, "\n");
  }
});
