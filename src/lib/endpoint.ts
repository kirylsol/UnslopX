/** Validate at both the settings UI and the network boundary. */
export function endpoint(value: string): URL {
  if (!URL.canParse(value)) throw new Error('Enter a full URL, such as http://localhost:11434/v1');
  const url = new URL(value);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:'))
    throw new Error('Use HTTPS for remote endpoints. HTTP is allowed only on localhost or loopback.');
  if (url.username || url.password || /[?#]/.test(url.href) || url.hostname.includes('*'))
    throw new Error('Use a specific host and path without credentials, query parameters or fragments.');
  return url;
}

/** Chrome host permission patterns omit the port. Credentials remain scoped to the full origin. */
export function endpointPermission(value: string) {
  const { protocol, hostname } = endpoint(value);
  return { origins: [`${protocol}//${hostname}/*`] };
}
