// Runs in the document's isolated world. Chrome remembers a failed @font-face even after
// requests have been enabled. Reassign the original src descriptor to ask Chrome to retry
// it with the same stylesheet base, font selection, CSP and request policy. Never navigate.
export function retryFonts(win: any, skipped: string[]): boolean {
  const doc = win.document;
  const pending = new Set(skipped);
  let budget = 10_000;
  function visit(sheet: any, depth: number): void {
    if (depth > 8 || !pending.size || budget <= 0) return;
    // An opaque stylesheet cannot be inspected. Leave the fallback warning in place.
    let rules;
    try { rules = sheet.cssRules; } catch { return; }
    if (!rules) return;
    for (const rule of rules) {
      if (--budget < 0 || !pending.size) return;
      if (rule.type !== win.CSSRule.FONT_FACE_RULE) {
        if (rule.type === win.CSSRule.IMPORT_RULE && rule.styleSheet) visit(rule.styleSheet, depth + 1);
        else if (rule.cssRules) visit(rule, depth + 1);
        continue;
      }
      const style = rule.style;
      const src = style.getPropertyValue('src');
      // Only retry the single source Chrome actually requested. Avoid advancing a fallback list.
      const url = /^url\("([^"\\]+)"\)(?:\s+(?:format|tech)\([^)]*\))*$/i.exec(src)?.[1];
      if (!url) continue;
      try {
        const address = new URL(url, rule.parentStyleSheet.href || doc.baseURI);
        address.hash = '';
        if (!pending.has(address.href) || address.origin !== win.location.origin) continue;
        const priority = style.getPropertyPriority('src');
        style.removeProperty('src');
        style.setProperty('src', src, priority);
        pending.delete(address.href);
      } catch {
        // A read-only rule or invalid address stays on the warning path.
      }
    }
  }
  for (const sheet of doc.styleSheets) visit(sheet, 0);
  // Start layout before the caller waits on document.fonts.ready alongside the pictures.
  if (pending.size < skipped.length) void doc.documentElement.offsetHeight;
  return !pending.size;
}
