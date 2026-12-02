/**
 * Consent page shown in the browser of whoever starts the OAuth flow (e.g. Claude).
 * It never grants anything itself: the owner approves the request inside Aline on a
 * paired device after comparing the check number. The page then forwards the code.
 */
import type { Request, Response } from 'express';
import type { AlineOAuthProvider } from './auth.ts';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export const CONSENT_TEXT =
  'Claude darf sich mit diesem MCP-Server verbinden. Derzeit sind keine Tools und keine Zugriffe auf persönliche App-Daten freigegeben. Werden später Tools ergänzt, wird über deren Berechtigungen gesondert entschieden.';

function page(title: string, body: string): string {
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer"><title>${esc(title)}</title>
<style>
:root{color-scheme:light dark;--bg:#F7F8FA;--card:#fff;--fg:#1C1C24;--muted:#5c5c6b;--accent:#5B5BD6;--line:#e4e4ea}
@media (prefers-color-scheme:dark){:root{--bg:#121218;--card:#1c1c24;--fg:#ececf1;--muted:#a0a0b0;--line:#2e2e38}}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 -apple-system,BlinkMacSystemFont,"Inter",system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;padding:16px;box-sizing:border-box}
main{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:24px;max-width:440px;width:100%}
h1{font-size:19px;margin:0 0 12px}p{margin:0 0 12px;color:var(--muted)}dl{display:grid;grid-template-columns:auto 1fr;gap:6px 12px;margin:0 0 16px}dt{color:var(--muted)}dd{margin:0;word-break:break-all}
.code{font:600 28px/1 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.12em;text-align:center;padding:14px;border-radius:12px;background:color-mix(in srgb,var(--accent) 10%,transparent);margin:0 0 16px}
.note{font-size:13px}
</style></head><body><main>${body}</main></body></html>`;
}

export function consentPage(provider: AlineOAuthProvider) {
  return (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'");
    const id = typeof req.query.request === 'string' ? req.query.request : '';
    const r = id ? provider.pendingRequest(id) : null;
    if (!r || r.status !== 'pending') {
      res.status(400).send(page('Anfrage ungültig', '<h1>Anfrage nicht mehr gültig</h1><p>Diese Verbindungsanfrage ist abgelaufen oder wurde bereits beantwortet. Starte die Verbindung in Claude neu.</p>'));
      return;
    }
    res.send(
      page(
        'Claude mit Aline verbinden',
        `<h1>Verbindung mit Aline bestätigen</h1>
<p>${esc(CONSENT_TEXT)}</p>
<dl><dt>Client</dt><dd>${esc(r.clientName)} <span class="note">(Angabe des Clients, nicht überprüft)</span></dd><dt>Rückleitung an</dt><dd>${esc(r.redirectHost)}</dd></dl>
<p>Öffne Aline auf einem gekoppelten Gerät: <strong>Einstellungen → Claude / MCP</strong>. Bestätige dort die Anfrage mit dieser Prüfnummer:</p>
<div class="code" aria-label="Prüfnummer">${esc(r.verifyCode.replace(/(\d{3})(\d{3})/, '$1 $2'))}</div>
<p class="note" id="s" role="status">Warte auf Bestätigung …</p>
<script>
(function(){var id=${JSON.stringify(id)};function poll(){fetch('/oauth/consent/status?request='+encodeURIComponent(id),{cache:'no-store'}).then(function(r){return r.json()}).then(function(j){if(j.redirect){document.getElementById('s').textContent='Bestätigt. Weiterleitung …';location.replace(j.redirect)}else if(j.state==='invalid'){document.getElementById('s').textContent='Die Anfrage ist nicht mehr gültig.'}else setTimeout(poll,2000)}).catch(function(){setTimeout(poll,4000)})}poll()})();
</script>`,
      ),
    );
  };
}

export function consentStatus(provider: AlineOAuthProvider) {
  return (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const id = typeof req.query.request === 'string' ? req.query.request : '';
    const r = id ? provider.completeRequest(id) : { state: 'invalid' as const };
    if (r.state === 'redirect') res.json({ redirect: r.url });
    else res.json({ state: r.state });
  };
}
