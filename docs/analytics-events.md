# Analytics Events

Alle Tracking-Events auf neckarshore.ai. DSGVO-konform: kein Cookie, kein Fingerprinting, kein PII.

## Events

| Event | Wann | Daten | Beispiel |
|-------|------|-------|----------|
| `page_view` | Seite geöffnet, auch ohne Neuladen (`next/link`) | `page`, `referrer`, `device` | `{page: "/", device: "mobile"}` |
| `scroll_depth` | Scroll-Schwelle erreicht | `depth` (25/50/75/100) | `{depth: 50}` |
| `cta_click` | Klick auf CTA-Button | `action` | `{action: "cta_click"}` |
| `nav_click` | Klick auf Nav-Link | `action` | `{action: "nav_services"}` |
| `section_view` | Section zu 40% sichtbar | `section` | `{section: "omnopsis"}` |

> **Note:** Bruch in der Zeitreihe am 2026-12-24. Vorher zählte `page_view` nur geladene Seiten;
> Klicks auf interne Links über `next/link` fehlten. Werte davor und danach sind nicht vergleichbar.
> `scroll_depth`, `section_view` und `web_vital` zählen weiter einmal pro geladener Seite.

## Nav-Links (nav_click)

| Action | Ziel |
|--------|------|
| `nav_services` | #services |
| `nav_why-nearshore` | #why-nearshore |
| `nav_omnopsis` | #omnopsis |
| `nav_founder` | #founder |

## Sections (section_view)

Feuert **einmal pro Session** wenn die Section zu 40% im Viewport ist:

`services`, `why-nearshore`, `omnopsis`, `founder`, `cta`, `faq`

## Daten abfragen

```bash
# Auth: GET requires Authorization: Bearer ${ANALYTICS_READ_TOKEN}
# Token is set in Vercel env-vars (production + preview separately).
# Generate locally: openssl rand -hex 32

# Heute
curl -H "Authorization: Bearer $ANALYTICS_READ_TOKEN" \
  "https://neckarshore.ai/api/track?day=2026-04-05"

# Letzte 7 Tage
curl -H "Authorization: Bearer $ANALYTICS_READ_TOKEN" \
  "https://neckarshore.ai/api/track?days=7"

# Inkl. Playwright-Test-Events
curl -H "Authorization: Bearer $ANALYTICS_READ_TOKEN" \
  "https://neckarshore.ai/api/track?days=1&include_test=true"
```

> **Note:** POST (visitor-ping via `navigator.sendBeacon`) stays public.
> Only GET (analytics read) requires the Bearer token.

**Response:**

```json
{
  "totalEvents": 42,
  "pageViews": 12,
  "days": 1,
  "data": {
    "2026-04-05": [...]
  }
}
```

## Architektur

| Komponente | Datei | Aufgabe |
|------------|-------|---------|
| `TrackerScript` | `src/components/TrackerScript.tsx` | Client-seitig: `sendBeacon()`, Scroll, Clicks, IntersectionObserver |
| API Route | `src/app/api/track/route.ts` | POST: validiert + speichert. GET: liest + filtert. |
| Storage | `src/lib/analytics-store.ts` | Upstash Redis in Frankfurt, je ein Speicher für Produktion und Vorschau (`VISITS_KV_REST_API_URL`, `VISITS_KV_REST_API_TOKEN`) / lokale JSON-Datei (Dev) |

## Source Tagging

Jedes Event hat ein `source`-Feld: `"browser"` (echte User) oder `"playwright"` (E2E Tests). Die GET-API filtert Playwright-Events standardmaessig raus.
