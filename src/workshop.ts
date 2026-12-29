// The field guide is deliberately broken. Only the explicit --workshop starter writes it.
export const workshopFiles = {
  'quiz.html': String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Low Tide · Field guide</title>
<style>
  * { box-sizing: border-box }
  :root { --ink:#0c383a; --paper:#fffdf4; --muted:#48625f; --ocean:#15716d }
  body { margin:0; background:#ebe9d9; color:var(--ink); font:16px/1.48 system-ui,sans-serif }
  main { width:min(1120px,92%); margin:auto; padding:clamp(18px,4vh,44px) 0 }
  header, .brand, .label, .pick, .meta { display:flex; align-items:center }
  header, .meta { justify-content:space-between; gap:14px }
  header { margin:0 3px 22px }
  .brand { font:700 29px Georgia,serif; letter-spacing:-1px; gap:10px }
  .brand svg { width:36px; height:36px; color:var(--ocean) }
  .label, .series { font-weight:750; text-transform:uppercase; letter-spacing:.15em; font-size:12px }
  .series { color:var(--muted) }
  .card { background:var(--paper); border-radius:26px; display:grid; grid-template-columns:1.15fr 1fr; overflow:hidden; box-shadow:0 12px 32px #26342210 }
  figure { margin:0; background:#0d4147; min-width:0; position:relative; display:grid; overflow:hidden }
  figure svg { display:block; width:100%; height:100%; position:absolute; inset:0 }
  .label { color:var(--ocean); gap:9px }
  .label:before { content:""; width:22px; height:2px; background:currentColor }
  .panel { padding:clamp(28px,4vw,55px); min-width:0; align-self:center }
  h1, p { margin:0 }
  h1 { font:normal clamp(36px,4vw,52px)/1.04 Georgia,serif; letter-spacing:-.05em; margin:17px 0 12px; text-wrap:balance }
  .intro, .feedback p { color:var(--muted) }
  .choices { display:grid; gap:10px; margin:26px 0 18px }
  button { cursor:pointer; color:inherit; font:inherit }
  .pick { gap:16px; font-size:17px; font-weight:650; width:100%; background:transparent; border:1px solid #bfd1c8; border-radius:13px; padding:12px 16px; text-align:left }
  .pick span { font:700 14px system-ui,sans-serif; display:grid; place-items:center; width:32px; height:32px; border-radius:50%; background:#ebefe5 }
  .pick:after { content:""; margin-left:auto; width:14px; height:14px; border:1px solid #87a39b; border-radius:50% }
  .pick:hover { background:#eef4e9; border-color:var(--ocean) }
  .pick[data-state=miss] { background:#ffebdb; border-color:#c45937; color:#8b331e }
  .pick[data-state=miss] span { background:#ffd0b4 }
  .pick[data-state=hit] { background:#d6f1df; border-color:#187753; color:#104d37 }
  .pick[data-state=hit] span { background:#a9dec0 }
  .pick[data-state]:after { background:currentColor; box-shadow:inset 0 0 0 3px var(--paper); border-color:currentColor }
  button:focus-visible { outline:3px solid #14787d; outline-offset:3px }
  .feedback { min-height:80px; border-top:1px solid #dbe0d3; padding-top:16px }
  .feedback h2 { margin:0 0 3px; font-size:17px }
  .feedback p { font-size:15px }
  .meta { margin:14px 4px 0; color:var(--muted); font-size:14px }
  #reset { padding:8px 0; background:none; border:0; font-weight:650; text-decoration:underline; text-underline-offset:4px }
  @media(max-width:850px) {
    main { max-width:560px } header { margin-bottom:14px } .brand { font-size:24px }
    .card { grid-template-columns:1fr; border-radius:20px } figure { aspect-ratio:1.32 }
    .panel { padding:22px 24px 17px } h1 { margin:10px 0 8px; font-size:36px }
    .choices { gap:7px; margin:16px 0 } .pick { padding:8px 12px; font-size:16px }
    .feedback { padding-top:12px; min-height:68px } .label, .series { font-size:10px }
    .meta { margin-top:5px; font-size:12px } .intro { font-size:15px }
  }
</style>
</head>
<body>
<main>
  <header>
    <div class="brand">
      <svg viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="20" fill="currentColor"/>
        <g stroke="#fbffef" fill="none" stroke-width="2.3" stroke-linecap="round">
          <path d="M8 19q5-4 12 0t12 0M8 25q5-4 12 0t12 0"/>
          <path d="M14 13a6 6 0 0 1 12 0"/>
        </g>
      </svg>
      Low Tide
    </div>
    <div class="series">Field guide &nbsp; / &nbsp; 01</div>
  </header>
  <div class="card">
    <figure>
      <svg viewBox="0 0 600 600" preserveAspectRatio="xMidYMid slice" role="img" aria-label="An orange sea creature with curling, sucker-lined arms in a rocky pool">
        <defs>
          <radialGradient id="water" cx=".74" cy="0" r="1.1"><stop stop-color="#8dd6c3"/><stop offset=".51" stop-color="#1e817d"/><stop offset="1" stop-color="#0a3b49"/></radialGradient>
          <linearGradient id="ray" x2="0" y2="1"><stop stop-color="#e5ffc7" stop-opacity=".36"/><stop offset="1" stop-color="#cbfff0" stop-opacity="0"/></linearGradient>
          <radialGradient id="mantle" cx=".32" cy=".21" r=".83"><stop stop-color="#ffbb68"/><stop offset=".46" stop-color="#fa8242"/><stop offset="1" stop-color="#cb422b"/></radialGradient>
          <linearGradient id="arm" x2=".25" y2="1"><stop stop-color="#ff9148"/><stop offset="1" stop-color="#ec5533"/></linearGradient>
          <g id="kelp">
            <path d="M0 0Q-13-83 16-170M0-14Q30-78 61-91M-2-62Q-6-105-35-125" fill="none" stroke="currentColor" stroke-width="6"/>
            <g fill="currentColor">
              <path d="M3-112Q-33-151 28-210Q13-166 3-112M-3-79Q15-142 63-148Q43-103-3-79M-8-47Q-54-42-56-101Q-17-87-8-47"/>
              <path d="M26-61Q17-103 83-111Q66-74 26-61M-23-106Q-66-111-65-158Q-30-145-23-106M6-16Q22-63 80-50Q42-17 6-16"/>
            </g>
          </g>
          <g id="eye"><ellipse rx="31" ry="34" fill="#ffd39b"/><ellipse cx="-3" cy="1" rx="23" ry="25" fill="#142e36"/><circle cx="-10" cy="-7" r="7" fill="#fffef0"/><circle cx="6" cy="11" r="3.5" fill="#a3e3d9"/></g>
          <path id="fish" d="M-22 0Q-4-17 15-2L28-10L26 10L15 2Q-4 17-22 0"/>
          <g id="star" fill="#ffcd79"><path d="M0-19L6-6L19-5L8 4L11 17L0 10L-14 16L-10 3L-20-6L-6-7Z"/><circle r="4" fill="#e99456"/></g>
        </defs>
        <path fill="url(#water)" d="M0 0H600V600H0Z"/>
        <path fill="url(#ray)" d="M170 0H233L25 359H-26ZM261 0H313L120 460H35ZM435 0H552L345 456H202ZM578 0H610L494 396H411Z"/>
        <g fill="none" stroke="#dcfff3" opacity=".44">
          <path stroke-width="5" d="M0 31Q180 50 309 21T600 12M196 62Q359 47 460 62T650 42"/>
          <path stroke-width="3" d="M-4 60Q98 75 204 49M284 84Q493 51 655 101"/>
        </g>
        <g fill="#0e5158" opacity=".7">
          <use href="#fish" transform="translate(469 126) rotate(-8) scale(.8)"/>
          <use href="#fish" transform="translate(540 105) rotate(-4) scale(.62)"/>
          <use href="#fish" transform="translate(513 151) rotate(-15) scale(.51)"/>
          <use href="#fish" transform="translate(100 200) scale(-.6 .6)"/>
          <use href="#fish" transform="translate(151 179) scale(-.85 .85)"/>
        </g>
        <g fill="none" stroke="#b4f9eb" stroke-width="2.3" opacity=".72">
          <circle cx="175" cy="102" r="8"/><circle cx="158" cy="134" r="13"/><circle cx="182" cy="145" r="5"/>
          <circle cx="446" cy="202" r="7"/><circle cx="474" cy="218" r="14"/><circle cx="458" cy="252" r="5"/>
          <circle cx="494" cy="351" r="8"/><circle cx="87" cy="241" r="6"/>
        </g>
        <path fill="#15545a" d="M0 335Q107 274 202 396L406 472Q491 305 600 257V600H0Z"/>
        <g color="#3a9991"><use href="#kelp" transform="translate(30 407) rotate(-12)"/><use href="#kelp" transform="translate(590 441) rotate(-4) scale(1.38)"/></g>
        <path fill="#0b4149" d="M0 377Q87 428 168 418T413 451Q512 395 600 348V600H0Z"/>
        <g fill="none" stroke-linecap="round">
          <path stroke="#b54330" stroke-width="24" d="M274 295C232 310 202 222 159 257S200 306 194 275M323 301C382 302 374 225 423 241S406 292 408 263"/>
          <path stroke="#ec6638" stroke-width="33" d="M266 316C199 328 175 381 124 352S85 272 121 289Q141 298 128 316M340 320C405 325 440 394 488 345S510 268 482 285Q462 298 475 310"/>
          <path stroke="#ffc080" stroke-width="6" stroke-dasharray="1 13" d="M219 327C187 348 150 382 112 351S97 274 122 296M392 340C432 366 464 382 493 348S504 273 477 301"/>
          <path stroke="#e75235" stroke-width="37" d="M260 328C185 343 245 447 154 430S119 367 141 392M339 323C414 329 377 463 458 428S482 369 451 392"/>
          <path stroke="#ffba72" stroke-width="7" stroke-dasharray="1 15" d="M232 356C219 393 225 452 153 433Q108 420 119 392M387 347C408 385 389 455 458 429Q494 411 478 388"/>
        </g>
        <path fill="url(#mantle)" d="M237 310C224 292 205 273 203 237C195 166 237 113 308 111C390 109 430 196 387 270C371 298 358 313 368 341Q305 393 228 340Z"/>
        <path fill="none" stroke="#ffcf8b" stroke-width="9" stroke-linecap="round" d="M230 201Q242 154 283 145" opacity=".79"/>
        <g fill="#ffe1a0" opacity=".7"><circle cx="326" cy="145" r="9"/><circle cx="348" cy="159" r="6"/><circle cx="323" cy="170" r="5"/><circle cx="306" cy="154" r="3"/><circle cx="364" cy="184" r="4"/></g>
        <g fill="#bf432d"><circle cx="251" cy="259" r="42"/><circle cx="352" cy="259" r="42"/></g>
        <use href="#eye" x="251" y="255"/><use href="#eye" x="352" y="255"/>
        <path stroke="#772d2a" stroke-width="6" fill="none" stroke-linecap="round" d="M285 300Q302 316 318 300"/>
        <g stroke="url(#arm)" fill="none" stroke-linecap="round" stroke-width="34">
          <path d="M278 344C269 393 312 469 244 472C194 474 203 429 229 441"/>
          <path d="M328 344C340 395 299 470 363 476C413 481 408 430 380 442"/>
        </g>
        <path stroke="#ffca8a" stroke-width="6" stroke-linecap="round" stroke-dasharray="1 13" fill="none" d="M269 369Q296 472 244 474Q219 474 219 453M338 368Q312 469 360 477Q391 484 394 453"/>
        <path fill="#082e40" d="M0 429Q69 414 127 499T307 525Q411 481 469 489T600 424V600H0Z"/>
        <g color="#64b7a0"><use href="#kelp" transform="translate(20 531) rotate(11) scale(.65)"/><use href="#kelp" transform="translate(577 545) rotate(-9) scale(.87)"/></g>
        <g color="#134f56"><use href="#kelp" transform="translate(96 621) rotate(8) scale(.87)"/><use href="#kelp" transform="translate(485 630) rotate(15) scale(.73)"/></g>
        <use href="#star" transform="translate(144 496) rotate(18)"/><use href="#star" transform="translate(446 515) rotate(-13) scale(1.4)"/>
        <g fill="#9ed9c1" opacity=".6">
          <circle cx="236" cy="519" r="3"/><circle cx="305" cy="538" r="4"/><circle cx="297" cy="501" r="2"/><circle cx="342" cy="545" r="2"/>
          <circle cx="417" cy="502" r="3"/><circle cx="120" cy="466" r="2"/><circle cx="68" cy="316" r="2"/><circle cx="559" cy="331" r="3"/>
        </g>
      </svg>
    </figure>
    <section class="panel" aria-labelledby="question">
      <div class="label">Rocky shore</div>
      <h1 id="question">Who’s hiding in the tide pool?</h1>
      <p class="intro">Choose the animal in the middle.</p>
      <div class="choices">
        <button class="pick" data-id="moon-jelly"><span aria-hidden="true">A</span> Moon jelly</button>
        <button class="pick" data-id="octopus"><span aria-hidden="true">B</span> Octopus</button>
        <button class="pick" data-id="sea-star"><span aria-hidden="true">C</span> Sea star</button>
      </div>
      <div aria-live="polite" class="feedback">
        <h2>Field note</h2>
        <p>Study the shapes of the arms and eyes.</p>
      </div>
    </section>
  </div>
  <div class="meta"><span>Coastal wildlife quiz</span><button id="reset">Start over</button></div>
</main>
<script>
  const hints = {
    'jellyfish': 'Look for the rows of suckers.',
    'sea-star': 'Count the arms on the animal in the middle.'
  };
  const answers = document.querySelectorAll('.pick');
  const title = document.querySelector('.feedback h2');
  const note = document.querySelector('.feedback p');
  function reset() {
    answers.forEach(answer => delete answer.dataset.state);
    title.textContent = 'Field note';
    note.textContent = 'Study the shapes of the arms and eyes.';
  }
  document.querySelector('#reset').onclick = reset;
  for (const answer of answers) {
    answer.onclick = () => {
      reset();
      const id = answer.dataset.id;
      const match = id === 'octopus';
      answer.dataset.state = match ? 'hit' : 'miss';
      title.textContent = match ? 'Correct!' : 'Try again';
      if (match) {
        note.textContent = 'An octopus has eight flexible arms.';
      } else {
        note.textContent = hints[id] || 'No hint found for this choice.';
        if (!hints[id]) console.error('Missing hint for ' + id + '. Known keys: ' + Object.keys(hints).join(', '));
      }
    };
  }
</script>
</body>
</html>
`,
  'field-guide.aw': String.raw`# engine: chrome
# expect-timeout: 1s

## Recognize the octopus
open('file:./quiz.html')
click('Octopus')
expect('Correct!')
expect('An octopus has eight flexible arms.')

## Offer a hint after a wrong answer
open('file:./quiz.html')
shot(widths='390,1280', full=1, attach='Before answering')
click('Moon jelly')
expect('Try again')
expect('Look for the rows of suckers.')
`,
  'README.md': `# Low Tide field guide

**One test fails on purpose.** The quiz recognizes the octopus, but choosing **Moon jelly** should reveal a hint.

The example runs offline with Chrome or Chromium. If you used npx to create the workshop, replace \`agentsurf\` with \`npx --offline -y agentsurf\` below. From the example folder, generate the first report.

\`\`\`sh
agentsurf test field-guide.aw --report-file report.html
\`\`\`

Expect one failure, one pass and exit code 1. Open [report.html](report.html) in a browser.

## Follow the failure

1. Start with **Offer a hint after a wrong answer**. It opens automatically. The two **Before answering** screenshots show the same question at 390 and 1280 pixels wide. Select a picture to enlarge it or save the original.
2. Check **Final screen**. The quiz says “No hint found for this choice.” The failed assertion is on line 15 of [field-guide.aw](field-guide.aw).
3. Read **Evidence**. The button uses \`moon-jelly\` on line 142 of [quiz.html](quiz.html). The hint list uses \`jellyfish\` on line 156.
4. Choose **Passed** and expand **Recognize the octopus** to see the fourth screenshot and the correct answer. You can also open the quiz directly and try all three choices.

## Make both tests pass

In \`quiz.html\`, change only the hint key on line 156 from \`'jellyfish'\` to \`'moon-jelly'\`. Keep the assertion as written.

\`\`\`sh
agentsurf test field-guide.aw --report-file after.html
\`\`\`

Both tests should pass. The original report stays intact. The quiz uses inline artwork and scripts, with no external assets.
`,
};
