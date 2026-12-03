'use strict';

const CLIENT_KEYS = ['OTS_GOOGLE_CLIENT_ID', 'OTS_GOOGLE_DESKTOP_CLIENT_SECRET', 'OTS_MICROSOFT_CLIENT_ID', 'OTS_TEAMS_CLIENT_ID'];

const GRAPH = 'https://graph.microsoft.com/v1.0/';
const GOOGLE = 'https://www.googleapis.com/calendar/v3/';

function providers(env = process.env) {
  const microsoft = (name, clientId, tenant, scopes) => ({
    name, clientId, scopes: `offline_access User.Read ${scopes}`, base: GRAPH,
    authorize: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`,
    token: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,
    authParams: { prompt: 'select_account' },
  });
  return {
    google: {
      name: 'Google Calendar', clientId: env.OTS_GOOGLE_CLIENT_ID, clientSecret: env.OTS_GOOGLE_DESKTOP_CLIENT_SECRET, base: GOOGLE,
      authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token',
      scopes: 'openid email https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendars',
      authParams: { access_type: 'offline', prompt: 'consent' },
    },
    outlook: microsoft('Outlook Calendar', env.OTS_MICROSOFT_CLIENT_ID, 'common', 'Calendars.ReadWrite'),
    teams: microsoft('Microsoft Teams', env.OTS_TEAMS_CLIENT_ID || env.OTS_MICROSOFT_CLIENT_ID, 'organizations', 'Team.ReadBasic.All Channel.ReadBasic.All ChannelMessage.Read.All'),
  };
}

module.exports = { providers, CLIENT_KEYS };
