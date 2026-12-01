// The single edit point for the admin UI: import, remove, or reorder views here.
// Every view is self-contained under views/<id>/index.js.

import overview from './views/overview/index.js';
import traffic from './views/traffic/index.js';
import peers from './views/peers/index.js';
import peerDetail from './views/peer-detail/index.js';
import interfaces from './views/interfaces/index.js';
import access from './views/access/index.js';
import activity from './views/activity/index.js';
import settings from './views/settings/index.js';
import setup from './views/setup/index.js';
import { buildRoutes } from './core/view.js';

export const VIEWS = [
  overview,
  traffic,
  peers,
  peerDetail,
  interfaces,
  access,
  activity,
  settings,
  setup,
];

export const NAV_VIEWS = VIEWS.filter((view) => view.nav !== false && !view.footer);
export const FOOTER_VIEWS = VIEWS.filter((view) => view.footer === true && view.nav !== false);
export const ROUTES = buildRoutes(VIEWS);
