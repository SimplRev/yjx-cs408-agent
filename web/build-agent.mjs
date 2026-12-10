import {existsSync} from 'node:fs';
import {mkdir, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = process.argv[2] ? resolve(process.argv[2]) : root;
const assets = join(output, 'assets');

await mkdir(assets, {recursive: true});
const {outputFiles} = await build({
    entryPoints: [join(root, 'web', 'app.jsx')],
    outfile: join(assets, 'app.js'),
    bundle: true,
    write: false,
    format: 'iife',
    jsx: 'automatic',
    loader: {'.woff2': 'dataurl', '.woff': 'dataurl', '.ttf': 'dataurl'},
    define: {'process.env.NODE_ENV': '"production"', __HAS_READER__: JSON.stringify(existsSync(join(root, 'index.html')))},
    legalComments: 'inline',
    target: ['chrome107', 'edge107', 'safari16'],
});
// Match the reader's self-contained assets so the same bundle works offline.
const css = outputFiles.find(file => file.path.endsWith('.css')).text;
const js = outputFiles.find(file => file.path.endsWith('.js')).text;
const style = 'document.head.appendChild(document.createElement("style")).textContent = ' + JSON.stringify(css) + ';\n';
await writeFile(join(assets, 'app.js'), style + js);
