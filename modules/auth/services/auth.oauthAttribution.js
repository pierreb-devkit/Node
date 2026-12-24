/**
 * Module dependencies
 */
import UsersSchema from '../../users/models/users.schema.js';

/**
 * Longest record, once URL-encoded: the cookie and the other headers of the start response
 * must fit the 4 KB buffer a proxy may give them, else nobody can start the sign-in.
 */
const MAX_ENCODED_LENGTH = 2500;

/** A path of the site itself, never `//host` nor `/\host`. */
const OWN_PATH = /^\/(?![/\\])\S*$/;
const WEB_ADDRESS = /^https?:\/\/\S+$/i;

/**
 * @desc Read the first-touch attribution an OAuth signup carries through the provider's
 *   site. The value comes from the browser, both in the query of the start route and in
 *   the cookie of the callback: anything unexpected counts as absent, so it never fails a
 *   signup. It is only ever stored, never followed.
 * @param {*} raw - JSON text of the attribution (query param or cookie value)
 * @returns {Object|undefined} the valid attribution, undefined when there is none
 */
export const parseOAuthAttribution = (raw) => {
  if (typeof raw !== 'string') return undefined;
  try {
    const attribution = UsersSchema.User.shape.attribution.parse(JSON.parse(raw));
    if (!OWN_PATH.test(attribution.landingPath)) delete attribution.landingPath;
    if (!WEB_ADDRESS.test(attribution.referrer) || !URL.canParse(attribution.referrer)) delete attribution.referrer;
    // Measured on the text the start route writes in the cookie, so the callback agrees.
    if (encodeURIComponent(JSON.stringify(attribution)).length > MAX_ENCODED_LENGTH) return undefined;
    return Object.keys(attribution).length > 0 ? attribution : undefined;
  } catch {
    return undefined;
  }
};
