// Copying text to the clipboard, wherever the dashboard is opened.
//
// navigator.clipboard only exists on https and on localhost. The dashboard
// is usually opened at http://<server's address>:8888, where it isn't there
// at all, so the older way (select a hidden text box, "copy") is tried next.
// Resolves to true when the text was copied, false when the browser refused.

export async function copyText(text, doc = typeof document !== 'undefined' ? document : null, nav = typeof navigator !== 'undefined' ? navigator : null, secure = typeof window !== 'undefined' && window.isSecureContext) {
  const value = String(text ?? '');
  if (nav && nav.clipboard && typeof nav.clipboard.writeText === 'function' && secure) {
    try {
      await nav.clipboard.writeText(value);
      return true;
    } catch {
      // permission refused: try the older way
    }
  }
  if (!doc || !doc.body) return false;
  const area = doc.createElement('textarea');
  area.value = value;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.top = '0';
  area.style.left = '0';
  area.style.opacity = '0';
  doc.body.appendChild(area);
  const active = doc.activeElement;
  let ok = false;
  try {
    area.focus();
    area.select();
    area.setSelectionRange(0, value.length);
    ok = doc.execCommand('copy') === true;
  } catch {
    ok = false;
  } finally {
    doc.body.removeChild(area);
    if (active && typeof active.focus === 'function') active.focus();
  }
  return ok;
}
