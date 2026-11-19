/* AppForge – rich text sanitizer (#34). Shared by the server (cleans what is saved) and the browser (cleans again
   before display). Only a small set of formatting tags survives, with no attributes except a safe href on links;
   everything else is escaped as text, and <script>/<style>/… are dropped with their content. Output is always
   well-formed, so it can't break out of the element it is placed in. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AFRich = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const ALLOWED = new Set(['p', 'br', 'b', 'strong', 'i', 'em', 'u', 's', 'ul', 'ol', 'li', 'h2', 'h3', 'h4', 'blockquote', 'a', 'code', 'pre', 'div', 'span']);
  const VOID = new Set(['br']);
  const DROP = new Set(['script', 'style', 'iframe', 'object', 'embed', 'template', 'noscript', 'textarea', 'title', 'svg', 'math', 'xmp', 'noembed', 'noframes']);
  const MAX = 100000;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', colon: ':', tab: '\t', newline: '\n' };
  const decode = (s) => String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);?/gi, (m, e) => {
    if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ''; }
    return NAMED[e.toLowerCase()] ?? m;
  });
  // Text between tags: keep valid entities, escape stray &, < and >.
  const text = (s) => s.replace(/&(?!(#x[0-9a-f]+|#\d+|[a-z]+);)/gi, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const safeHref = (raw) => {
    const v = decode(raw).replace(/[\u0000- \u007f-\u009f]/g, '');
    return /^(https?:\/\/|mailto:)/i.test(v) ? v : null;
  };

  function sanitize(html) {
    html = String(html ?? '').slice(0, MAX).replace(/<!--[\s\S]*?(-->|$)/g, '');
    let out = ''; const stack = []; let i = 0;
    const re = /<\s*(\/?)\s*([a-zA-Z][a-zA-Z0-9]*)([^>]*)>/g; let m;
    while ((m = re.exec(html))) {
      out += text(html.slice(i, m.index)); i = re.lastIndex;
      const closing = !!m[1], tag = m[2].toLowerCase();
      if (DROP.has(tag) && !closing) {                       // skip everything up to the matching close tag
        const end = new RegExp(`<\\s*/\\s*${tag}\\s*>`, 'i'); const rest = html.slice(i); const e = end.exec(rest);
        i = e ? i + e.index + e[0].length : html.length; re.lastIndex = i; continue;
      }
      if (!ALLOWED.has(tag)) continue;
      if (closing) {
        const at = stack.lastIndexOf(tag);
        if (at < 0) continue;
        while (stack.length > at) out += `</${stack.pop()}>`;
        continue;
      }
      if (VOID.has(tag)) { out += `<${tag}>`; continue; }
      if (tag === 'a') {
        const h = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(m[3]);
        const href = h && safeHref(h[1] ?? h[2] ?? h[3]);
        out += href ? `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">` : '<a>';
      } else out += `<${tag}>`;
      stack.push(tag);
    }
    out += text(html.slice(i));
    while (stack.length) out += `</${stack.pop()}>`;
    return out;
  }
  // Plain text (for CSV, search previews and emails).
  const toText = (html) => decode(sanitize(html).replace(/<(br|\/p|\/div|\/li|\/h[2-4])>/gi, '\n').replace(/<[^>]+>/g, '')).replace(/\n{3,}/g, '\n\n').trim();
  return { sanitize, toText };
});
