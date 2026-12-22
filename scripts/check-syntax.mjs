// @ts-check
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

/**
 * @param {string} dirPath
 * @returns {string[]}
 */
function collectJsFiles(dirPath) {
    if (!existsSync(dirPath)) return [];
    /** @type {string[]} */
    const out = [];
    for (const entry of readdirSync(dirPath, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const full = join(dirPath, entry.name);
        if (entry.isDirectory()) {
            out.push(...collectJsFiles(full));
        } else if (entry.isFile() && (entry.name.endsWith('.js') || entry.name.endsWith('.mjs'))) {
            out.push(full);
        }
    }
    return out;
}

/** @type {string[]} */
const files = [
    ...collectJsFiles(join(ROOT, 'js')),
    ...collectJsFiles(join(ROOT, 'api')),
    ...(existsSync(join(ROOT, 'sw.js')) ? [join(ROOT, 'sw.js')] : []),
    ...collectJsFiles(join(ROOT, 'scripts')),
    ...readdirSync(join(ROOT, 'tests'), { withFileTypes: true })
        .filter((e) => e.isFile() && (e.name.endsWith('.js') || e.name.endsWith('.mjs')))
        .map((e) => join(ROOT, 'tests', e.name))
        .sort((a, b) => a.localeCompare(b))
];

if (!files.length) {
    console.error('Nebyly nalezeny žádné JS/MJS soubory ke kontrole syntaxe.');
    process.exit(1);
}

for (const file of files) {
    try {
        execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
    } catch (err) {
        console.error(`Syntaktická chyba v ${relative(ROOT, file)}:`);
        if (err && typeof err === 'object' && 'stderr' in err && err.stderr) {
            console.error(String(err.stderr));
        }
        process.exit(1);
    }
}

console.log(`Kontrola syntaxe OK (${files.length} souborů: ${files.map((f) => relative(ROOT, f)).join(', ')})`);
