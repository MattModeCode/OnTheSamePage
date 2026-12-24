'use strict';

// The McMaster sites share one session, so one Microsoft sign-in (and one MFA
// approval) covers Brightspace, Echo360 and Child's Math. LON-CAPA has its own login.
const PARTITION = 'persist:mcmaster';
const LONCAPA_HOST = 'loncapa.physics.mcmaster.ca';
// McMaster's Brightspace, Avenue to Learn. The site's id stays 'avenue' because saved boards and settings use it.
const AVENUE_HOST = 'avenue.cllmcmaster.ca';

// The school's Brightspace, from settings. Until one is chosen it is McMaster's.
let brightspaceHost = AVENUE_HOST;
function setBrightspaceHost(host) { brightspaceHost = host || AVENUE_HOST; }

const SITES = Object.freeze({
  avenue: Object.freeze({
    id: 'avenue', title: 'Brightspace', partition: PARTITION,
    get home() { return `https://${brightspaceHost}/d2l/home`; },
    get hosts() { return brightspaceHost === AVENUE_HOST ? [AVENUE_HOST, 'avenue.mcmaster.ca'] : [brightspaceHost]; },
  }),
  echo: Object.freeze({
    id: 'echo', title: 'Echo360', partition: PARTITION,
    home: 'https://echo360.ca/courses',
    hosts: ['echo360.ca'],
  }),
  childsmath: Object.freeze({
    id: 'childsmath', title: "Child's Math", partition: PARTITION,
    home: 'https://www.childsmath.ca/childsa/forms/main_intro.php',
    hosts: ['www.childsmath.ca', 'childsmath.ca'],
  }),
  loncapa: Object.freeze({
    id: 'loncapa', title: 'LON-CAPA', partition: 'persist:loncapa',
    home: `https://${LONCAPA_HOST}/adm/roles`,
    hosts: [LONCAPA_HOST],
  }),
});

// McMaster's Microsoft sign-in is scripted. Every other school has its own (Okta, Shibboleth, Duo, Google,
// Brightspace's own form), so there the person signs in on the school's pages and no password passes through the app.
const usesOwnPages = (site) => site === 'avenue' && brightspaceHost !== AVENUE_HOST;

// Which sign-in a site belongs to: LON-CAPA's own, another school's Brightspace, or McMaster's Microsoft account.
const accountFor = (site) => (site === 'loncapa' ? 'loncapa' : usesOwnPages(site) ? 'brightspace' : 'mcmaster');

// True when the URL is on the site itself rather than a sign-in hop.
function onSite(site, url) {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === 'https:' && site.hosts.some((host) => hostname === host || hostname.endsWith(`.${host}`));
  } catch { return false; }
}

// Sign-in passes through hosts we can't list in advance, so any https page may load.
function navigationAllowed(url) {
  try { return new URL(url).protocol === 'https:'; } catch { return false; }
}

module.exports = { PARTITION, LONCAPA_HOST, AVENUE_HOST, SITES, setBrightspaceHost, usesOwnPages, accountFor, onSite, navigationAllowed };
