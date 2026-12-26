// LR_FILM_APP_NAME: lets several LR film instances carry their own name.

function escapeHtmlText(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

/** index.html / manifest with LR_FILM_APP_NAME in place of "LR film"; null when unchanged. */
export function brandedStatic(requested, text, appName) {
  if (appName === 'LR film') return null;
  if (requested === '/index.html') {
    const name = escapeHtmlText(appName);
    // Function replacers: a name containing "$&" or "$1" must stay literal.
    return text.replace('<title>LR film</title>', () => `<title>${name}</title>`)
      .replace(/(<h1>[\s\S]*?)LR film(<\/h1>)/u, (_match, before, after) => `${before}${name}${after}`);
  }
  if (requested === '/manifest.webmanifest') {
    const manifest = JSON.parse(text);
    manifest.name = appName;
    manifest.short_name = appName;
    return JSON.stringify(manifest, null, 2);
  }
  return null;
}
