// Content Security Policy shared between Electron main and update security tests.

export const UPDATES_API_URL = "https://api.github.com/repos/m8/sash/releases/latest";

export const PROD_CSP =
  `default-src 'self' blob: data:; script-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; worker-src 'self' blob:; connect-src 'self' ${UPDATES_API_URL}; frame-src 'none'`;

export const DEV_CSP =
  `default-src 'self' blob: data:; script-src 'self' 'unsafe-inline' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; worker-src 'self' blob:; connect-src 'self' ${UPDATES_API_URL} ws://localhost:1420 http://localhost:1420; frame-src 'none'`;
