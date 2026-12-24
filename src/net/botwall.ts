// Recognise bot walls and challenge interstitials. The wire tier never tries to get past them; it
// reports the vendor so the runtime can decide (escalate a GET, or tell the agent).

export interface WallInput {
  status: number;
  headers: Record<string, string>;
  /** decoded body text (only the first ~64 KB are looked at) */
  text: string;
  mime: string;
}

const SCAN = 64 * 1024;

const CF_BODY = /<title>\s*(?:just a moment|attention required!? \| cloudflare|please wait\.\.\.|checking your browser)|_cf_chl_opt|\/cdn-cgi\/challenge-platform\/|cf-browser-verification|cf_chl_prog|id="cf-error-details"|cf-turnstile-wrapper|challenges\.cloudflare\.com\/turnstile/i;
const DATADOME_BODY = /(?:geo|ct)\.captcha-delivery\.com|datadome\.co\/captcha|dd=\{['"]?(?:rt|cid)['"]?\s*:/i;
const PX_BODY = /_pxCaptcha|px-captcha|window\._pxAppId|perimeterx|captcha\.px-cdn\.net|\/_px\d?\/|press\s*(?:&amp;|&)\s*hold/i;
const AKAMAI_BODY = /errors\.edgesuite\.net|<title>\s*access denied\s*<\/title>[^]*you don't have permission to access[^]*reference\s*#|ak_bmsc|bm-verify|_abck=/i;
const IMPERVA_BODY = /incapsula incident id|_incapsula_resource|\/_incapsula_|imperva|<iframe[^>]+src="[^"]*_Incapsula_Resource/i;
const CAPTCHA_WIDGET = /class="g-recaptcha|www\.google\.com\/recaptcha\/(?:api|enterprise)|class="h-captcha|hcaptcha\.com\/1\/api|class="cf-turnstile|challenges\.cloudflare\.com\/turnstile|arkoselabs\.com|funcaptcha|geetest|friendlycaptcha/i;
const HUMAN_CHECK = /verify (?:that )?you(?:'re| are) (?:a )?human|are you a (?:human|robot)|confirm you are not a robot|i(?:'m| am) not a robot|unusual traffic from your computer|automated (?:queries|requests|access)|please (?:complete|solve) the (?:security check|captcha)|security check to access|enable javascript and cookies to continue|bot (?:detection|protection|check)|access to this page has been denied|checking if the site connection is secure|ddos protection by|making sure you(?:'|&#39;|’)re not a bot/i;
const JS_REQUIRED = /enable javascript|javascript is (?:disabled|required)|requires javascript|turn on javascript/i;

const AKAMAI_INTERSTITIAL = /\/_sec\/verify\?provider=interstitial|http-equiv=["']?refresh["']?[^>]*[?&]bm-verify=/i;
const SUSPECT = /errors\.edgesuite\.net|access denied|just a moment|attention required|please wait|checking (?:your browser|if the site)|_cf_chl|challenge-platform|cf-browser-verification|cf-error-details|turnstile|captcha|_px|perimeterx|press\s*(?:&amp;|&)\s*hold|edgesuite|ak_bmsc|bm-verify|_abck|incapsula|imperva|awswaf|aws-waf|recaptcha|hcaptcha|arkoselabs|geetest|human|robot|unusual traffic|automated (?:queries|requests|access)|security check|enable javascript|javascript is|requires javascript|turn on javascript|bot (?:detection|protection|check)|has been denied|ddos protection|not a bot|dd=\{|access denied/i;

const visibleLength = (html: string) =>
  html.replace(/<(script|style|noscript)\b[^]*?<\/\1>/gi, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().length;

/** Returns the vendor name if the response is a bot wall, else undefined. */
export function detectBotWall(r: WallInput): string | undefined {
  const h = r.headers;
  const status = r.status;
  const t = r.text.length > SCAN ? r.text.slice(0, SCAN) : r.text;
  const server = (h.server ?? '').toLowerCase();

  // explicit vendor headers are the strongest signal
  if (h['cf-mitigated'] === 'challenge') return 'cloudflare';
  if (h['x-datadome'] || h['x-dd-b'] || (status >= 400 && /datadome/i.test(h['set-cookie'] ?? ''))) {
    if (status === 403 || status === 401 || status === 429 || DATADOME_BODY.test(t)) return 'datadome';
  }
  if (h['x-px-blocked'] || (status === 403 && h['x-px'])) return 'perimeterx';

  const challengeStatus = status === 403 || status === 429 || status === 503 || status === 401;
  // Akamai's refusal often carries no server header at all: its bot-manager cookies or its error page give it away
  if ((server.includes('akamaighost') || h['akamai-grn'] || h['x-akamai-transformed'] || /(?:^|[\s,;])(?:bm_s|bm_sz|bm_so|_abck|ak_bmsc)=/.test(h['set-cookie'] ?? '')) && status === 403) return 'akamai';
  if ((h['x-iinfo'] || /imperva|incapsula/i.test(h['x-cdn'] ?? '')) && challengeStatus) return 'imperva';
  if (h['x-amzn-waf-action'] === 'captcha' || h['x-amzn-waf-action'] === 'challenge') return 'aws waf';

  // a short 402 is the site refusing the request (Allrecipes answers Chromium this way). A long page
  // that merely came back 402 is a paywall with the article still on it, and is read as a page.
  if (status === 402 && visibleLength(t) < 1200) return '402 blocked';

  // one cheap pass first: almost every page has none of the body markers below
  // a 429 with none of them is the site rate limiting us, not a wall: the caller reports it as such
  if (!SUSPECT.test(t)) return undefined;

  if (server.includes('cloudflare') && challengeStatus && CF_BODY.test(t)) return 'cloudflare';
  if (CF_BODY.test(t) && (challengeStatus || /<title>\s*just a moment/i.test(t))) return 'cloudflare';
  if (DATADOME_BODY.test(t) && (challengeStatus || t.length < 20_000)) return 'datadome';
  if (PX_BODY.test(t) && (challengeStatus || /px-captcha|_pxCaptcha/i.test(t))) return 'perimeterx';
  if (AKAMAI_BODY.test(t) && challengeStatus) return 'akamai';
  // Akamai's interstitial (Amazon's bm-verify) comes with a 200 and a page that only posts a proof of work and reloads
  if (AKAMAI_INTERSTITIAL.test(t) && visibleLength(t) < 1500) return 'akamai';
  if (IMPERVA_BODY.test(t) && (challengeStatus || /incapsula incident id|_incapsula_resource/i.test(t))) return 'imperva';
  if (challengeStatus && /awswaf|aws-waf-token|token\.awswaf\.com/i.test(t)) return 'aws waf';

  // generic CAPTCHA interstitials: a captcha widget or a "prove you are human" line on a page
  // that has little else on it (a contact form with a reCAPTCHA is not a wall)
  const markup = r.mime === 'text/html' || r.mime === 'application/xhtml+xml';
  if (markup || r.mime.startsWith('text/')) {
    let small: boolean | undefined;
    const isSmall = () => (small ??= visibleLength(t) < 1500);
    if ((CAPTCHA_WIDGET.test(t) || HUMAN_CHECK.test(t)) && (challengeStatus || isSmall())) return 'captcha';
    if (status === 403 && JS_REQUIRED.test(t) && isSmall()) return '403 challenge';
  }
  return undefined;
}

// ───────────────────────────── what the agent is told ─────────────────────────────

/** Said by a check itself, to the visitor in front of it (not "we use a captcha", which any page may say). */
const CHECK_TEXT = /verify (?:that )?you(?:'|’)?(?:re| are) (?:a )?human|verifying you are human|are you a (?:human|robot)\?|confirm (?:that )?you(?:'|’)?(?:re| are) (?:not a (?:ro)?bot|(?:a )?human)|unusual traffic from your (?:computer|network)|checking (?:your browser before|if the site connection is secure)|enable javascript and cookies to continue|enable js and disable any ad blocker|press (?:and|&) hold|(?:complete|solve) the (?:security check|captcha|challenge) (?:to|below)|making sure you(?:'|’)re not a (?:ro)?bot|access to this page has been denied|enter the characters you see below/i;
const CHECK_TITLE = /^\s*(?:just a moment|making sure you(?:'|’)re not a bot|attention required|verify(?:ing)? you are human|are you a (?:human|robot)|robot check|checking your browser|(?:security check|captcha)\s*$)/i;

export interface Shown {
  status: number;
  title: string;
  /** the text of the page's content, without its menus */
  text: string;
  /** links and buttons on the whole page */
  acts: number;
  /** it has a form to sign in or to fill in */
  form: boolean;
}

/**
 * Is this page the site's refusal and not the page that was asked for? `wall`: what the engines recognised it by (a
 * vendor, a challenge's title), if they did. A page with its content on it is never one, whatever its status: a paywall
 * with the article (402), an application served with a 403, an article about captchas.
 */
export function refusal(p: Shown, wall?: string): 'check' | 'refused' | 'limited' | undefined {
  const no = p.status === 402 || p.status === 403 || p.status === 429;
  const says = CHECK_TITLE.test(p.title) || CHECK_TEXT.test(p.text);
  // Akamai's "Access Denied" and a bare 402 are refusals; there is nothing to check a visitor with
  const checks = says || (!!wall && wall !== '402 blocked' && wall !== 'akamai' && !/^access denied/i.test(wall));
  if (no) {
    if (p.text.length >= 1200 || (p.form && !says)) return undefined;
    return checks ? 'check' : p.status === 429 ? 'limited' : 'refused';
  }
  // with another status only a page that is nothing but the check: no content, no menus, no form
  if (p.text.length >= 600 || p.form) return undefined;
  if (wall && wall !== '402 blocked' && wall !== 'captcha') return checks ? 'check' : 'refused';
  return says && p.acts <= 6 ? 'check' : undefined;
}

/** The first line of a reply that ends on such a page. */
export function blockedLine(kind: 'check' | 'refused' | 'limited', status: number): string {
  const http = status >= 400 ? ` (HTTP ${status})` : '';
  if (kind === 'check') return `blocked: this site shows a bot check${http}, not the page`;
  return kind === 'limited' ? `blocked: this site is limiting requests${http}, it did not send the page` : `blocked: this site refused the page${http}`;
}
