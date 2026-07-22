export function createFirebaseAuthMiddleware(getAuth) {
  return async function requireFirebaseUser(req, res, next) {
    const header = req.get('authorization') || '';
    const [, token] = header.match(/^Bearer\s+(.+)$/i) || [];
    if (!token) {
      res.status(401).json({
        error: 'AUTH_TOKEN_MISSING',
        message: 'Firebase ID token wajib disertakan.',
        ...(req.requestId ? { requestId: req.requestId } : {}),
      });
      return;
    }

    try {
      req.user = await getAuth().verifyIdToken(token);
      next();
    } catch {
      res.status(401).json({
        error: 'AUTH_TOKEN_INVALID',
        message: 'Firebase ID token tidak valid atau sudah kedaluwarsa.',
        ...(req.requestId ? { requestId: req.requestId } : {}),
      });
    }
  };
}
