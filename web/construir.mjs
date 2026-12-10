// Compila SCSS a CSS y copia HTML, módulos JS e imágenes a publico/, que nginx sirve tal cual.
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { compile } from 'sass';

const raiz = new URL('./', import.meta.url);
const destino = new URL('publico/', raiz);

await mkdir(new URL('css/', destino), { recursive: true });
// El banner se antepone al CSS: una BOM emitida por Sass quedaría en mitad del
// archivo y haría que el selector :root no coincidiera. La salida sigue en UTF-8.
const { css } = compile(fileURLToPath(new URL('src/scss/app.scss', raiz)), {
  style: 'compressed', charset: false,
});
const html = await readFile(new URL('src/index.html', raiz), 'utf8');
const huella = createHash('sha256').update(css).update(html);
async function incluirModulos(carpeta) {
  for (const entrada of (await readdir(carpeta, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const ruta = new URL(entrada.name + (entrada.isDirectory() ? '/' : ''), carpeta);
    if (entrada.isDirectory()) await incluirModulos(ruta);
    else huella.update(ruta.pathname.slice(raiz.pathname.length)).update(await readFile(ruta));
  }
}
await incluirModulos(new URL('src/js/', raiz));
// Los cambios de iconos e imágenes también producen una revisión nueva del frontend.
await incluirModulos(new URL('src/img/', raiz));
const revision = huella.digest('hex').slice(0, 12);
const contenidoCss = `/* Generado desde src/scss con construir.mjs; no editar. */\n${css}\n`;
await writeFile(new URL('css/app.css', destino), contenidoCss);
await writeFile(new URL(`css/app.${revision}.css`, destino), contenidoCss);
// Cada revisión usa URLs nuevas en todo el grafo JS; sus imports siguen siendo relativos.
// Se conservan las rutas anteriores para compatibilidad y vuelta atrás.
const htmlVersionado = html
  .replace('href="/css/app.css"', `href="/css/app.${revision}.css"`)
  .replace('src="/js/app.mjs"', `src="/js/${revision}/app.mjs"`);
await writeFile(new URL('index.html', destino), htmlVersionado);
await cp(new URL('src/js/', raiz), new URL('js/', destino), { recursive: true });
await cp(new URL('src/js/', raiz), new URL(`js/${revision}/`, destino), { recursive: true });
await cp(new URL('src/img/', raiz), new URL('img/', destino), { recursive: true });
await writeFile(new URL('version.json', destino), `${JSON.stringify({ revision, css: `/css/app.${revision}.css`, entrada: `/js/${revision}/app.mjs` }, null, 2)}\n`);
console.log(`publico/ actualizado; revisión ${revision}`);
