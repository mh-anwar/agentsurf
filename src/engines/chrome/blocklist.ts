// Hosts that only serve ads, tracking, session recording or pop-ups over the page. Requests to them (and to their
// subdomains) are dropped: they cost time and memory and tell the agent nothing. A site's own hosts are never dropped on it.
//
// Not copied from anybody's list: read off what the front pages of 249 sites, drawn at random from the 10,000 most
// visited, load from elsewhere (docs/research/BLOCKING.md). Left out on purpose, because pages wait for them or agents use
// them: consent managers, tag managers of a site's own, A/B tests, bot checks, video players, chat, sign-in, maps.

export const TRACKER_HOSTS: readonly string[] = [
  'google-analytics.com',
  'googletagmanager.com',
  'googletagservices.com',
  'googlesyndication.com',
  'googleadservices.com',
  'doubleclick.net',
  'adservice.google.com',
  'connect.facebook.net',
  'analytics.twitter.com',
  'static.ads-twitter.com',
  'ads.linkedin.com',
  'snap.licdn.com',
  'bat.bing.com',
  'clarity.ms',
  'hotjar.com',
  'hotjar.io',
  'fullstory.com',
  'mouseflow.com',
  'crazyegg.com',
  'cdn.segment.com',
  'api.segment.io',
  'mixpanel.com',
  'cdn.amplitude.com',
  'api.amplitude.com',
  'api2.amplitude.com',
  'heapanalytics.com',
  'scorecardresearch.com',
  'quantserve.com',
  'chartbeat.com',
  'chartbeat.net',
  'criteo.com',
  'criteo.net',
  'taboola.com',
  'outbrain.com',
  'adnxs.com',
  'rubiconproject.com',
  'pubmatic.com',
  'openx.net',
  'casalemedia.com',
  'adsrvr.org',
  'amazon-adsystem.com',
  'moatads.com',
  'nr-data.net',
  'js-agent.newrelic.com',
  'browser-intake-datadoghq.com',
  'analytics.tiktok.com',
  'ads.pinterest.com',
  'ct.pinterest.com',
  'sc-static.net',
  'tr.snapchat.com',
  'stats.g.doubleclick.net',
  'plausible.io',
  'matomo.cloud',
  // ad exchanges, bidders and the ids they pass around
  'id5-sync.com', 'eu-1-id5-sync.com', 'id5-tech.io', '3lift.com', 'rlcdn.com', '33across.com', 'smartadserver.com', 'sascdn.com', 'onetag-sys.com',
  'media.net', 'stackadapt.com', 'lijit.com', 'dotomi.com', 'fwmrm.net', 'a-mo.net', 'a-mx.com', 'amxrtb.com', 'amx1.net', 'richaudience.com',
  'crwdcntrl.net', '360yield.com', '1rx.io', 'bidswitch.net', 'adform.net', 'smilewanted.com', 'everesttech.net', 'creativecdn.com', 'bidr.io',
  '2mdn.net', 'admanmedia.com', 't.adx.opera.com', 'mfadsrvr.com', 'liadm.com', 'smaato.net', 'adtrafficquality.google', 'ad-delivery.net',
  'btloader.com', 'loopme.me', 'krushmedia.com', 'yieldmo.com', 'sitescout.com', 'deepintent.com', 'ad.turn.com', 'd.turn.com', 'sonobi.com',
  'contextweb.com', 'sharethrough.com', 'ssp.disqus.com', 'mediagotechnology.com', 'seedtag.com', 'yellowblue.io', 'gumgum.com', 'postrelease.com',
  'cootlogix.com', 'ck-ie.com', 'ipredictive.com', 'mathtag.com', 'syncingbridge.com', 'adotmob.com', 'adkernel.com', 'iqm.com', 'omnitagjs.com',
  'agkn.com', 'plusoneads.com', 'minutemedia-prebid.com', 'eyeota.net', 'tapad.com', 'permutive.app', 'prmutv.co', 'trustedstack.com', 'bttrack.com',
  'bfmio.com', 'admixer.net', 'stickyadstv.com', 'axis-marketplace.com', 'programmaticx.ai', 'rtb-oveeo.com', 'sparteo.com', 'technoratimedia.com',
  'intentiq.com', 'copper6.com', 'presage.io', 'rfihub.com', 'pmbmonetize.live', 'hadronid.net', 'adrtb.live', 'adition.com', 'ctnsnet.com',
  'd.adroll.com', 's.adroll.com', 'relevant-digital.com', 'ups.analytics.yahoo.com', 'c2shb.pubgw.yahoo.com', 'pbs.yahoo.com',
  'the-ozone-project.com', 'tappx.com', 'teads.tv', 'ad.gt', 'rqtrk.eu', 'adscale.de', 'acuityplatform.com', 'indexww.com', 'pro-market.net',
  'adriver.ru', 'ad.mail.ru', 'concert.io', 'ingage.tech', 'merequartz.com',
  // ad checking
  'doubleverify.com', 'dv.tech', 'adsafeprotected.com', 'confiant-integrations.net', 'script.ac', 'webcontentassessor.com',
  // counting visitors
  'cloudflareinsights.com', 'go-mpulse.net', 'akstat.io', 'demdex.net', 'sc.omtrdc.net', 'mc.yandex.ru', 'mc.yandex.com', 'top-fwz1.mail.ru',
  'counter.yadro.ru', 'kraken.rambler.ru', 'st.top100.ru', 'tns-counter.ru', 'gemius.pl', 'imrworldwide.com', 'hm.baidu.com', 'stats.wp.com',
  'pixel.wp.com', 'cdn.parsely.com', 'p1.parsely.com', 'hs-analytics.net', 'hsadspixel.net', 'munchkin.marketo.net', 'mktoresp.com',
  'alb.reddit.com', 'pixel-config.reddit.com', 'pixels.spotify.com', 'pixel.byspotify.com', 'ml314.com', 'company-target.com', '6sc.co',
  'ws.zoominfo.com', 'ws-assets.zoominfo.com', 'zi-scripts.com', 'clickagy.com', 'analytics.ahrefs.com', 'cdn.eu.amplitude.com',
  'sr-client-cfg.amplitude.com', 'sr-client-cfg.eu.amplitude.com', 'jwpltx.com', 'mrf.io', 'pbstck.com',
  // errors and recordings of visits
  'ingest.sentry.io', 'ingest.us.sentry.io', 'ingest.de.sentry.io', 'sessions.bugsnag.com', 'bf.dynatrace.com', 'ingest.quantummetric.com',
  'cdn.quantummetric.com', 'gbqofs.com',
  // what pops up over the page: newsletters, surveys, push messages
  'bounceexchange.com', 'tag.wknd.ai', 'cdn.onesignal.com', 'siteintercept.qualtrics.com',
];

/** Build a matcher: true when `host` is one of the names or a subdomain of one. */
export function hostMatcher(hosts: readonly string[]): (host: string) => boolean {
  const set = new Set(hosts.map((h) => h.toLowerCase().replace(/^\.+/, '')));
  if (!set.size) return () => false;
  return (host: string) => {
    let h = host.toLowerCase();
    for (;;) {
      if (set.has(h)) return true;
      const dot = h.indexOf('.');
      if (dot === -1) return false;
      h = h.slice(dot + 1);
    }
  };
}
