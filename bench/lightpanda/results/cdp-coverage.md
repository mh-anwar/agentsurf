| method | used for | lightpanda | detail | chrome |
|---|---|---|---|---|
| Browser.getVersion | launch.ts:639 handshake | ok | Chrome/124.0.6367.29 / Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 | ok |
| Target.setAutoAttach | pool.ts:278 every page attached paused | ok | attachedToTarget fired, waitingForDebugger=false | ok |
| Target.createBrowserContext (x2 at once) | pool.ts:504 one isolated context per session | error | second context while the first is open: Cannot have more than one browser context at a time | ok |
| Target.createTarget (2 pages, 1 context) | popups / tabs() in one session | ok | second page in the same context | ok |
| Target.getTargets | engine.ts:898 tabs() | ok | 1 targets listed; the open page is listed, url http://127.0.0.1:37557/history | ok |
| Network.enable | page.ts:314 | ok |  | ok |
| Log.enable | page.ts:321 | ok |  | ok |
| Emulation.setFocusEmulationEnabled | page.ts:318 | ok | accepted | ok |
| Page.setInterceptFileChooserDialog | page.ts:319 | ok | accepted | ok |
| Page.addScriptToEvaluateOnNewDocument | page.ts:320 helper boot (isolated world) + probes | ok | main-world script ran before page script: true; worldName script visible in that world: number | ok |
| Page.removeScriptToEvaluateOnNewDocument | page.ts:763 setUA/extra scripts | ok | after removal the page saw __pre=undefined | ok |
| Page.createIsolatedWorld | page.ts:1292 all engine helpers run here | ok | world sees page global: false; DOM: Fixture page | ok |
| Runtime.evaluate (awaitPromise, returnByValue, userGesture) | page.ts:1304 | ok | {"a":[1,2]} | ok |
| Runtime.callFunctionOn / releaseObject / releaseObjectGroup | page.ts:979, engine.ts:537 | ok | Fixture page | ok |
| Runtime.consoleAPICalled | page.ts:448 console log for expect(console=0) | ok | consoleAPICalled: true; Log.entryAdded: false | ok |
| Runtime.exceptionThrown | page.ts:458 page errors | ok | Error: boom-uncaught at http://127.0.0.1:37557/err:1:115 | ok |
| Runtime.executionContextCreated/Destroyed/Cleared | page.ts:438-445 world bookkeeping | ok | created=true cleared=true destroyed=false | ok |
| Runtime.addBinding | not used today (would replace polling) | ok | payload=x | ok |
| Page lifecycle events | page.ts:346-403 settle / waiter | ok | all five events | ok |
| Page.navigatedWithinDocument | page.ts:394 SPA / hash navigation | ok | http://127.0.0.1:37557/history?pushed=1 | ok |
| Page.frameRequestedNavigation | page.ts:359 script-started navigation | ok | scriptInitiated | ok |
| Page.getNavigationHistory / navigateToHistoryEntry | engine.ts:501 back()/forward() | ok | entries=10 back -> /history | ok |
| Page.stopLoading | page.ts:1035 navigation timeout | ok | accepted | ok |
| Network events (requestWillBeSent/responseReceived/loadingFinished) | page.ts:488-541 settle + requests log | ok | requestWillBeSent=true (type Fetch) responseReceived=true status=200 loadingFinished=true | ok |
| Network.loadingFailed | page.ts:541 failed requests | ok | net::ERR_UNSAFE_PORT | ok |
| Network.getResponseBody | page.ts:947 non-HTML documents (JSON, text) | ok | {"real":true} | ok |
| Network.setExtraHTTPHeaders | page.ts:757 headers() | ok | header reached the server | ok |
| Emulation.setUserAgentOverride | page.ts:740 UA (agentweb sends a Chrome-like one) | ignored | Mozilla UA accepted, applied=false; plain UA applied=true (navigator.userAgent=agentweb-test/1) | ok |
| Network.setBlockedURLs | page.ts:790 tracker block list | error | MissingField | ok |
| Network.emulateNetworkConditions | page.ts:829 emulate(network=…) | ok | accepted | ok |
| Fetch.enable + requestPaused + continueRequest | page.ts:316/551 SSRF guard: every request paused in Node | ok | paused: Document:/sub, XHR:/api; page: api:{"real":true} | ok |
| Fetch.failRequest | page.ts:567 guard blocks a request | ok | page: failed:TypeError: fetch error; server hits for /api: 0 | ok |
| Fetch.failRequest (document) | page.ts:567 guard blocks a navigation | ok | navigate errorText=net::ERR_ACCESS_DENIED; server hits: 0 | ok |
| Fetch.fulfillRequest | page.ts:607 route() mocks | ok | page: api:{"mocked":1} | ok |
| Fetch.continueRequest (modified headers/url) | page.ts:632-660 POST reshaping, header changes | ok | header added | ok |
| Fetch.authRequired + continueWithAuth | page.ts:552/696 auth() | ok | authRequired fired=true; page: granted | ok |
| Fetch.enable (resourceType patterns) | intercept.ts:46 narrowed patterns (Document + dropped types) | ok | paused: Document:/sub (the fetch() to /api should not be) | ok |
| Storage.getCookies / setCookies (browserContextId) | page.ts:1411/1452 cookies(), session save/restore | ok | read: [js,srv]; set cookie sent to server: true | ok |
| Network.setCookies / getCookies / deleteCookies | page.ts:1447 cookie clearing | ok | set+get: true; deleted: true | ok |
| localStorage (via page) across navigation | session save/restore, sites that keep state | ok | after navigation: v1,v2 | ok |
| DOMStorage.getDOMStorageItems | not used today (session export) | error | 'DOMStorage.enable' wasn't found | ok |
| getBoundingClientRect (in page) | inpage.ts aim/rect: every click target, visibility, overflow | ok | {"box":[30,80,200,50],"btn":[30,150,120,40],"sw":3000,"iw":1280,"ih":800,"efp":"b"} | ok |
| getBoundingClientRect (normal flow, no explicit sizes) | inpage.ts aim/rect on real pages | wrong | {"iw":1280,"h2":[340,0,600,20],"p1":[340,20,600,135],"c1":[340,155,193,20],"c2":[543,155,193,20],"c3":[747,155,193,20],"btn":[340,175,19,20]} (chrome: {"iw":1280,"h2":[340,8,600,20],"p1":[340,28,600,120],"c1":[340,148,193,20],"c2":[543,148,193,20],"c3":[747,148,193,20],"btn":[340,168,34,21]}) | ok |
| getComputedStyle (external CSS, opacity, font-size, clip-path) | inpage visibility checks, audit contrast | wrong | {"s1":"none,1,16px,none,visible,0","s2":"block,0,16px,none,visible,20","s3":"block,1,0px,none,visible,5","s4":"block,1,16px,inset(100%),visible,20","s5":"block… (chrome: {"s1":"none,1,16px,none,visible,0","s2":"block,0,16px,none,visible,18","s3":"block,1,0px,none,visible,0","s4":"block,1,16px,inset(100%),visible,18","s5":"block…) | ok |
| Emulation.setDeviceMetricsOverride | page.ts:317/824 viewport, shot(widths=), overflow(widths=) | ok | innerWidth x innerHeight = 375 x 700 | ok |
| Emulation.setEmulatedMedia | page.ts:828 emulate(dark=1, print) | ignored | dark=false print=false | ok |
| Emulation.setLocaleOverride / setTimezoneOverride | page.ts:826-827 emulate(locale, timezone) | ignored | locale ok -> Intl locale=en-US; tz ok -> America/Toronto | ok |
| Emulation.setTouchEmulationEnabled | page.ts:825 emulate(device=…) | ignored | ontouchstart in window = false | ok |
| Emulation.setGeolocationOverride + Browser.grantPermissions | page.ts:835-839 emulate(geo=…) | ok | grantPermissions ok; page got: 48.85,2.35 | ok |
| Emulation.setCPUThrottlingRate | page.ts:830 emulate(cpu=…) | error | 'Emulation.setCPUThrottlingRate' wasn't found | ok |
| Page.getLayoutMetrics | engine.ts:585 screenshots, full-page size | wrong | contentSize 1280x800; viewport {"pageX":0,"pageY":0,"clientWidth":1280,"clientHeight":800} | ok |
| DOM.getBoxModel | not used today (aim uses getBoundingClientRect) | ok | content=[30,80,230,80,230,130,30,130] 200x50 | ok |
| Page.captureScreenshot | engine.ts:603 shot(), record() | error | jpeg: unsupported screenshot format.; png works: 10297 bytes | ok |
| Page.printToPDF | engine.ts:570 shot(pdf=1) | ok | 12021 bytes | ok |
| Page.startScreencast | record.ts:47 record() gif | error | 'Page.startScreencast' wasn't found | ok |
| Input.dispatchMouseEvent (click at x,y) | engine.ts:211 every click() | ok | button handler saw: [{"x":90,"y":170,"trusted":true}] | ok |
| Input.dispatchMouseEvent (miss: x,y off the button) | checks the hit test is real | ok | clicks registered on the button: 0 | ok |
| Input.dispatchMouseEvent (mouseWheel) | engine.ts:387 scroll(x,y) | ok | scrollY after wheel: 600 | ok |
| Input.insertText | engine.ts:339 fill() | ok | value=hello | ok |
| Input.dispatchKeyEvent | engine.ts:280 press(), fill(keys=1) | ok | value=a keydown seen=["a"] | ok |
| Input.dispatchKeyEvent (Enter submits) | press("Enter") in a search box | ok | now at /headers?q=zig | ok |
| Input.setInterceptDrags / dispatchDragEvent | engine.ts:230 drag() | ok | accepted | ok |
| DOM.setFileInputFiles (objectId) | engine.ts:536 upload() | ok | lp-cov-upload.txt:hello upload | ok |
| Page.fileChooserOpened | page.ts:431 upload() via a button | ignored | no event | ok |
| Browser.setDownloadBehavior + Page.downloadWillBegin | page.ts:323/425/858 download() | ignored | setDownloadBehavior ok; downloadWillBegin: false; page now at /download body="" | ok |
| Page.setDownloadBehavior | older API (not used) | error | 'Page.setDownloadBehavior' wasn't found | ok |
| Page.javascriptDialogOpening + handleJavaScriptDialog | page.ts:406 dialogs (confirm accepted) | wrong | dialog event: true; confirm() returned false | ok |
| Page.windowOpen / popup target | page.ts:417, pool.ts closePopup | ignored | windowOpen=false attached=false targetCreated=false (window.open() returned [object Window]) | error |
| iframes (same-origin + cross-origin) | inpage extract reads frames; aim into frames | wrong | same-origin text=null; cross-origin contentDocument=null; frame tree children=0; window.frames.length=0; OOPIF target=false | error |
| Real page (news.ycombinator.com) | open() on the live web | ok | 30 stories | ok |
| Target.detachFromTarget / closeTarget / disposeBrowserContext | pool.ts:196 session end | ok | target still listed: false | ok |
| Many contexts in sequence (20) | pool.ts: a session per agent, created and disposed all day | ok | 99 ms per create+open+dispose | ok |
