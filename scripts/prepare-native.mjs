// @ts-check
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const WWW_DIR = join(ROOT, 'www');

rmSync(WWW_DIR, { recursive: true, force: true });
mkdirSync(WWW_DIR, { recursive: true });

const rootFiles = ['index.html', 'google.html', 'soukromi.html', 'manifest.webmanifest', 'sw.js'];
for (const file of rootFiles) {
    const src = join(ROOT, file);
    if (!existsSync(src)) {
        throw new Error(`Chybí povinný runtime soubor: ${file}`);
    }
    cpSync(src, join(WWW_DIR, file));
}

for (const dir of ['js', 'icons', 'vendor']) {
    const src = join(ROOT, dir);
    if (!existsSync(src)) {
        throw new Error(`Chybí povinný runtime adresář: ${dir}`);
    }
    cpSync(src, join(WWW_DIR, dir), { recursive: true });
}

const assetsTarget = join(WWW_DIR, 'assets');
mkdirSync(assetsTarget, { recursive: true });

const stylesCss = join(ROOT, 'assets', 'styles.css');
if (!existsSync(stylesCss)) {
    throw new Error('Chybí zkompilovaný assets/styles.css – spusťte nejprve npm run build:css.');
}
cpSync(stylesCss, join(assetsTarget, 'styles.css'));

for (const optionalAssetDir of ['fonts', 'data']) {
    const srcDir = join(ROOT, 'assets', optionalAssetDir);
    if (existsSync(srcDir)) {
        cpSync(srcDir, join(assetsTarget, optionalAssetDir), { recursive: true });
    }
}

const requiredOutputs = [
    'index.html',
    'manifest.webmanifest',
    'sw.js',
    'assets/styles.css',
    'assets/data/aopk-protected.json.gz',
    'js/aopk.js',
    'js/cluster.js',
    'js/haptics.js',
    'js/app.js'
];
for (const rel of requiredOutputs) {
    if (!existsSync(join(WWW_DIR, rel))) {
        throw new Error(`Ověření www/ selhalo – chybí ${rel}`);
    }
}

if (existsSync(join(WWW_DIR, 'assets', 'tailwind.input.css'))) {
    throw new Error('Vývojový soubor assets/tailwind.input.css nesmí být součástí www/.');
}

/**
 * @param {string} dirPath
 * @returns {{ count: number, bytes: number }}
 */
function measureDir(dirPath) {
    let count = 0;
    let bytes = 0;
    for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
        const full = join(dirPath, entry.name);
        if (entry.isDirectory()) {
            const sub = measureDir(full);
            count += sub.count;
            bytes += sub.bytes;
        } else if (entry.isFile()) {
            count++;
            bytes += statSync(full).size;
        }
    }
    return { count, bytes };
}

const summary = measureDir(WWW_DIR);
console.log(`Capacitor webDir www/ připraven (${summary.count} souborů, ${(summary.bytes / 1024).toFixed(1)} KiB).`);
