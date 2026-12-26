function headerValue(headers, name) {
  const value = headers?.[name];
  return Array.isArray(value) ? value[0] ?? '' : value ?? '';
}

export function normalizeHostname(host) {
  const value = String(host ?? '').trim();
  if (!value) return '';
  try {
    return new URL(`http://${value}`).hostname.toLowerCase();
  } catch {
    return '';
  }
}

export function authorizeRequest(request, {
  tailscaleHostname = '',
  tailscaleAllowedLogins = [],
} = {}) {
  const expectedHostname = normalizeHostname(tailscaleHostname);
  const requestHostname = normalizeHostname(headerValue(request?.headers, 'host'));

  if (!expectedHostname || requestHostname !== expectedHostname) {
    return { allowed: true, mode: 'local', authenticated: false };
  }

  const login = String(headerValue(request?.headers, 'tailscale-user-login')).trim();
  if (!login) {
    return {
      allowed: false,
      mode: 'tailscale-serve',
      authenticated: false,
      statusCode: 401,
      message: 'Tailscale identity is required',
    };
  }

  const allowedLogins = new Set(tailscaleAllowedLogins.map((item) => item.trim().toLowerCase()));
  if (allowedLogins.size > 0 && !allowedLogins.has(login.toLowerCase())) {
    return {
      allowed: false,
      mode: 'tailscale-serve',
      authenticated: true,
      statusCode: 403,
      message: 'This Tailscale account is not allowed',
    };
  }

  return {
    allowed: true,
    mode: 'tailscale-serve',
    authenticated: true,
    login,
    displayName: String(headerValue(request?.headers, 'tailscale-user-name')).trim() || null,
  };
}
