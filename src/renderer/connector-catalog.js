'use strict';

// Connector presentation shared by onboarding and settings: which group a connector sits in, its display name,
// and its logo tile. Data and drawing only; connecting, status and actions stay with the callers.
// The logos are drawn stand-ins. Replace each symbol with the vendor's official asset before release.
(() => {
  const GROUPS = Object.freeze([
    Object.freeze({ id: 'course', title: 'Course sites', ids: Object.freeze(['avenue', 'echo', 'childsmath', 'loncapa']) }),
    Object.freeze({ id: 'calendar', title: 'Calendars', ids: Object.freeze(['apple', 'icloud', 'google', 'outlook']) }),
    Object.freeze({ id: 'chat', title: 'Chat', ids: Object.freeze(['teams']) }),
  ]);
  const NAMES = Object.freeze({
    avenue: 'Avenue', echo: 'Echo360', childsmath: 'Child\u2019s Math', loncapa: 'LON-CAPA',
    apple: 'Apple Calendar', icloud: 'iCloud Calendar', google: 'Google Calendar', outlook: 'Outlook Calendar', teams: 'Microsoft Teams',
  });
  const SPRITE = "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"0\" height=\"0\" style=\"position:absolute\" aria-hidden=\"true\"><symbol id=\"lg-avenue\" viewBox=\"0 0 36 36\"><rect width=\"36\" height=\"36\" rx=\"9\" fill=\"#5E8F6B\"/><path d=\"M8 12.5c3.2-1.6 6.4-1.4 10 .8v12.6c-3.6-2.2-6.8-2.4-10-.8zM28 12.5c-3.2-1.6-6.4-1.4-10 .8v12.6c3.6-2.2 6.8-2.4 10-.8z\" fill=\"#fff\"/></symbol><symbol id=\"lg-echo\" viewBox=\"0 0 36 36\"><rect width=\"36\" height=\"36\" rx=\"9\" fill=\"#2F8C8C\"/><circle cx=\"18\" cy=\"18\" r=\"9\" fill=\"none\" stroke=\"#fff\" stroke-width=\"2.4\"/><path d=\"M15.5 13.5v9l7-4.5z\" fill=\"#fff\"/></symbol><symbol id=\"lg-childsmath\" viewBox=\"0 0 36 36\"><rect width=\"36\" height=\"36\" rx=\"9\" fill=\"#3F6FC4\"/><path d=\"M8.5 19.5l3.2 3.2L16.5 11.5h11\" fill=\"none\" stroke=\"#fff\" stroke-width=\"2.6\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/><path d=\"M19.5 18l5 6M24.5 18l-5 6\" stroke=\"#fff\" stroke-width=\"2.2\" stroke-linecap=\"round\"/></symbol><symbol id=\"lg-loncapa\" viewBox=\"0 0 36 36\"><rect width=\"36\" height=\"36\" rx=\"9\" fill=\"#7C5CCB\"/><g fill=\"none\" stroke=\"#fff\" stroke-width=\"1.8\"><ellipse cx=\"18\" cy=\"18\" rx=\"11\" ry=\"4.5\"/><ellipse cx=\"18\" cy=\"18\" rx=\"11\" ry=\"4.5\" transform=\"rotate(60 18 18)\"/><ellipse cx=\"18\" cy=\"18\" rx=\"11\" ry=\"4.5\" transform=\"rotate(120 18 18)\"/></g><circle cx=\"18\" cy=\"18\" r=\"2.4\" fill=\"#fff\"/></symbol><symbol id=\"lg-apple\" viewBox=\"0 0 36 36\"><rect width=\"36\" height=\"36\" rx=\"9\" fill=\"#fff\"/><rect x=\".5\" y=\".5\" width=\"35\" height=\"35\" rx=\"8.5\" fill=\"none\" stroke=\"#D9D8CF\"/><path d=\"M0 9a9 9 0 0 1 9-9h18a9 9 0 0 1 9 9v5H0z\" fill=\"#E5484D\"/><text x=\"18\" y=\"10.6\" font-size=\"6.5\" font-weight=\"700\" fill=\"#fff\" text-anchor=\"middle\" font-family=\"-apple-system,system-ui,sans-serif\">DEC</text><text x=\"18\" y=\"29.5\" font-size=\"15\" font-weight=\"600\" fill=\"#222\" text-anchor=\"middle\" font-family=\"-apple-system,system-ui,sans-serif\">9</text></symbol><symbol id=\"lg-google\" viewBox=\"0 0 36 36\"><rect width=\"36\" height=\"36\" rx=\"9\" fill=\"#fff\"/><rect x=\".5\" y=\".5\" width=\"35\" height=\"35\" rx=\"8.5\" fill=\"none\" stroke=\"#D9D8CF\"/><rect x=\"9\" y=\"9\" width=\"18\" height=\"18\" rx=\"3\" fill=\"none\" stroke=\"#4285F4\" stroke-width=\"2.6\"/><path d=\"M12 27h12\" stroke=\"#34A853\" stroke-width=\"2.6\" stroke-linecap=\"round\"/><path d=\"M27 12v12\" stroke=\"#FBBC04\" stroke-width=\"2.6\" stroke-linecap=\"round\"/><path d=\"M23.5 9H27v3.5\" fill=\"none\" stroke=\"#EA4335\" stroke-width=\"2.6\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/><text x=\"18\" y=\"23\" font-size=\"11.5\" font-weight=\"700\" fill=\"#4285F4\" text-anchor=\"middle\" font-family=\"-apple-system,system-ui,sans-serif\">9</text></symbol><symbol id=\"lg-outlook\" viewBox=\"0 0 36 36\"><rect width=\"36\" height=\"36\" rx=\"9\" fill=\"#0F6CBD\"/><rect x=\"8\" y=\"9\" width=\"20\" height=\"19\" rx=\"3\" fill=\"#fff\"/><path d=\"M8 12a3 3 0 0 1 3-3h14a3 3 0 0 1 3 3v3H8z\" fill=\"#BBD7F1\"/><g fill=\"#0F6CBD\"><circle cx=\"13\" cy=\"20\" r=\"1.5\"/><circle cx=\"18\" cy=\"20\" r=\"1.5\"/><circle cx=\"23\" cy=\"20\" r=\"1.5\"/><circle cx=\"13\" cy=\"24.5\" r=\"1.5\"/><circle cx=\"18\" cy=\"24.5\" r=\"1.5\"/></g></symbol><symbol id=\"lg-teams\" viewBox=\"0 0 36 36\"><rect width=\"36\" height=\"36\" rx=\"9\" fill=\"#5B5FC7\"/><circle cx=\"25.5\" cy=\"12.5\" r=\"3.2\" fill=\"#fff\" opacity=\".85\"/><path d=\"M10 14h12v3h-4.5v10h-3V17H10z\" fill=\"#fff\"/><path d=\"M23.5 17.5H29v6.5a3 3 0 0 1-3 3h-2.5z\" fill=\"#fff\" opacity=\".85\"/></symbol><symbol id=\"lg-icloud\" viewBox=\"0 0 36 36\"><rect width=\"36\" height=\"36\" rx=\"9\" fill=\"#EAF3FD\"/><path d=\"M12 25a5 5 0 0 1-.6-9.96A7 7 0 0 1 25 13.6 5.4 5.4 0 0 1 24.4 25z\" fill=\"#3B9BF5\"/></symbol></svg>";
  let mounted = false;

  function mountSprite() {
    if (mounted) return;
    mounted = true;
    document.body.insertAdjacentHTML('afterbegin', SPRITE);
  }

  // A 34px logo tile for a connector id, as an <svg> that points at the sprite.
  function logo(id, size = 34) {
    mountSprite();
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('aria-hidden', 'true');
    svg.classList.add('connector-logo');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `#lg-${id}`);
    svg.append(use);
    return svg;
  }

  const groupOf = (id) => GROUPS.find((group) => group.ids.includes(id)) || null;
  window.connectorCatalog = Object.freeze({ GROUPS, NAMES, logo, groupOf });
})();
