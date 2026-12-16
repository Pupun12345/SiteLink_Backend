const jwt = require('jsonwebtoken');
const User = require('../models/User');
const BlacklistedToken = require('../models/BlacklistedToken');
const { isVerifiedWorker, NOT_VERIFIED } = require('../utils/verification');
const { generateToken } = require('../utils/tokenUtils');

// jsonwebtoken ke errors — sirf inhi par "token bekaar" (401).
const JWT_ERRORS = new Set(['TokenExpiredError', 'JsonWebTokenError', 'NotBeforeError']);
// Itna purana token ho to naya bhejo (sliding session).
const REFRESH_AFTER_SEC = 7 * 24 * 60 * 60;

exports.protect = async (req, res, next) => {
  let token;

  if (
    req.headers.authorization &&
    req.headers.authorization.startsWith('Bearer')
  ) {
    token = req.headers.authorization.split(' ')[1];
  }

  if (!token) {
    return res.status(401).json({
      success: false,
      message: 'Not authorized to access this route',
    });
  }

  try {
    // CHECK IF TOKEN IS BLACKLISTED
    const blacklisted = await BlacklistedToken.findOne({ token });

    if (blacklisted) {
      return res.status(401).json({
        success: false,
        message: 'Token has been logged out',
      });
    }

    // Verify token
    const decoded = jwt.verify(token, process.env.JWT_SECRET);


    // Get regular user
    req.user = await User.findById(decoded.id);

    if (!req.user) {
      return res.status(401).json({
        success: false,
        message: 'User not found',
      });
    }

    if (req.user.isBlocked) {
      return res.status(403).json({
        success: false,
        message: 'Your account has been blocked....Please Contact SiteLink Support For More Updates".',
        isBlocked: true,
      });
    }

    // Sliding session: token 7 din se purana ho to naya (poore JWT_EXPIRE
    // ka) token header me bhej do — nayi app use chupchap save kar leti
    // hai. Jo roz app chalata hai uska session kabhi expire nahi hota.
    if (decoded.iat && Date.now() / 1000 - decoded.iat > REFRESH_AFTER_SEC) {
      try {
        res.setHeader('X-New-Token', generateToken(req.user._id));
      } catch (_) { /* naya token na bane to purana hi chale */ }
    }

    next();

  } catch (error) {
    // Sirf token ki galti par 401 (app ise logout maanti hai). Pehle har
    // error par 401 jaata tha — DB ka ek pal ka masla bhi user ko bahar
    // nikal deta tha ("token jaldi expire ho jaata hai").
    if (JWT_ERRORS.has(error?.name)) {
      return res.status(401).json({
        success: false,
        message: 'Invalid or expired token',
      });
    }
    console.error('[protect] auth check failed (not a token problem):', error?.message);
    return res.status(503).json({
      success: false,
      message: 'Server is busy, please try again.',
    });
  }
};


// Same as `protect` but never blocks the request — decodes the token if
// present/valid and sets req.user, otherwise proceeds as anonymous. Used on
// routes that are publicly browsable but want to personalize the response
// (e.g. GET /api/jobs marking which jobs the logged-in worker already applied to).
exports.optionalAuth = async (req, res, next) => {
  let token;

  if (
    req.headers.authorization &&
    req.headers.authorization.startsWith('Bearer')
  ) {
    token = req.headers.authorization.split(' ')[1];
  }

  if (!token) return next();

  try {
    const blacklisted = await BlacklistedToken.findOne({ token });
    if (blacklisted) return next();

    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const user = await User.findById(decoded.id);
    if (user && !user.isBlocked) {
      req.user = user;
    }
  } catch (error) {
    // Invalid/expired token — proceed as anonymous, don't block browsing.
  }

  next();
};

// Authorize specific roles
exports.authorize = (...roles) => {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        message: 'Not authorized to access this route',
      });
    }

    if (!roles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        message: `User role '${req.user.role}' is not authorized to access this route`,
      });
    }

    next();
  };
};

// Require the logged-in user to be an admin.
// Uses userType (not role — role gets overwritten with the user's skill/designation
// during profile creation, so it cannot be trusted for authorization).
exports.requireAdmin = (req, res, next) => {
  if (!req.user) {
    return res.status(401).json({
      success: false,
      message: 'Not authorized to access this route',
    });
  }

  if (req.user.userType !== 'admin') {
    return res.status(403).json({
      success: false,
      message: 'Admin access required',
    });
  }

  next();
};

// Sirf verified worker hi job apply kar sakta hai.
exports.applicable = async (req, res, next) => {
  try {
    const user = await User.findById(req.user.id);
    if (!user || user.userType !== 'worker') {
      return res.status(403).json({ success: false, message: 'Only workers can apply to jobs' });
    }
    if (!isVerifiedWorker(user)) {
      return res.status(403).json(NOT_VERIFIED);
    }
    next();
  } catch (error) {
    // Pehle try/catch nahi tha — DB error par request latki reh jaati thi.
    res.status(500).json({ success: false, message: 'Could not check verification' });
  }
}
