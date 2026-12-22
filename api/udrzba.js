// @ts-check
// Vercel Cron: jednou denně se zeptá serveru zálohy. Bezplatný projekt Supabase by se bez provozu po týdnu uspal.
import { BACKUP_ENDPOINT, GROUP_ENDPOINT } from '../js/data.js';

/** Platný tvar tokenu, pod kterým žádná záloha neexistuje: dotaz projde až do databáze a nic neprozradí. */
const EMPTY_TOKEN = '0'.repeat(64);

/**
 * @returns {Promise<Response>}
 */
export async function GET() {
    let ok = false;
    try {
        const res = await fetch(`${BACKUP_ENDPOINT}/stav`, {
            headers: { Authorization: `Bearer ${EMPTY_TOKEN}` },
            signal: AbortSignal.timeout(20000)
        });
        ok = res.ok;
        // Dosype koš smazaných záloh a smaže prošlé společné výpravy.
        for (const endpoint of [BACKUP_ENDPOINT, GROUP_ENDPOINT]) {
            const clean = await fetch(`${endpoint}/uklid`, { method: 'POST', signal: AbortSignal.timeout(25000) });
            ok = ok && clean.ok;
        }
    } catch {
        ok = false;
    }
    return Response.json({ ok }, { status: ok ? 200 : 502, headers: { 'Cache-Control': 'no-store' } });
}
