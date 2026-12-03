'use strict';

// The McMaster sites share one session, so one Microsoft sign-in (and one MFA
// approval) covers Avenue, Echo360 and Child's Math. LON-CAPA has its own login.
const PARTITION = 'persist:mcmaster';
const LONCAPA_HOST = 'loncapa.physics.mcmaster.ca';

const SITES = Object.freeze({
  avenue: Object.freeze({
    id: 'avenue', title: 'Avenue', partition: PARTITION,
    home: 'https://avenue.cllmcmaster.ca/d2l/home',
    hosts: ['avenue.cllmcmaster.ca', 'avenue.mcmaster.ca'],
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

module.exports = { PARTITION, LONCAPA_HOST, SITES, onSite, navigationAllowed };
