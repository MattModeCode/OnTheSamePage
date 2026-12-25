'use strict';

const MAX_LINK_TOKEN = 255;
// Fine-grained tokens start github_pat_, classic ones ghp_. The charset also keeps line breaks out of the header.
const LINK_TOKEN = /^(?:github_pat_|ghp_)[A-Za-z0-9_]+$/;

// GitHub's own form with the name, the one permission and the longest expiry filled in. The person still picks the repo.
const TOKEN_PAGE = 'https://github.com/settings/personal-access-tokens/new?name=OnTheSamePage+sync&description=Syncs+my+tickets+between+my+devices&expires_in=366&contents=write';

// Error text never repeats the input.
function validateLinkToken(input) {
  const token = typeof input === 'string' ? input.trim() : '';
  if (!token) throw new Error('Enter a GitHub token.');
  if (token.length > MAX_LINK_TOKEN) throw new Error(`A GitHub token is at most ${MAX_LINK_TOKEN} characters.`);
  if (!LINK_TOKEN.test(token)) throw new Error('That is not a GitHub token. It should start with github_pat_ or ghp_.');
  return token;
}

module.exports = { validateLinkToken, TOKEN_PAGE };
