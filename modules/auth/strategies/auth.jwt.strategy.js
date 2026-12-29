/**
 * Module dependencies
 */
import passport from 'passport';
import { Strategy } from 'passport-jwt';

import AuthService from '../services/auth.service.js';
import UserService from '../../users/services/users.service.js';

const cookieExtractor = (req) => {
  let token = null;
  if (req && req.cookies) {
    token = req.cookies.TOKEN;
  }
  return token;
};

async function verifyCallback(jwtPayload, done) {
  try {
    const user = await UserService.getBrut({ id: jwtPayload.userId });
    if (!user || !AuthService.isSessionCurrent(user, jwtPayload)) return done(null, false);

    // Read back as `req.authInfo` by the routes that renew the session.
    return done(null, user, { iat: jwtPayload.iat });
  } catch (err) {
    return done(err, false);
  }
}

export default ({ jwt }) => {
  const opts = {};
  opts.jwtFromRequest = cookieExtractor;
  opts.secretOrKey = jwt.secret;
  const strategy = new Strategy(opts, verifyCallback);

  passport.use(strategy);
};
