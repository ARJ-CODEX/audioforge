'use strict';
/* AudioForge UI smoke by A.R.J: renders every view at desktop/tablet/
   phone sizes with hostile seeded data, checks horizontal overflow
   (including at large font size), preview/confirm/cancel journeys,
   navigation with Back/Close, XSS escaping, reduced motion, the
   speaker-test controls, and that the microphone stays off until the
   explicit start button is pressed (it is never pressed here).
   Run: xvfb-run -a npx electron tools/ui-smoke.js */
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

const sleep = ms => new Promise(r => setTimeout(r, ms));
let failures = 0, checks = 0;
function check(name, cond, detail = '') {
  checks++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
  if (!cond) failures++;
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1180, height: 860, show: true,
    webPreferences: {
      preload: path.join(__dirname, 'ui-stub-preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true,
    },
  });
  await win.loadFile(path.join(__dirname, '..', 'index.html'));
  await sleep(900);
  const js = code => win.webContents.executeJavaScript(code);

  check('overview renders defaults and sample rate',
    await js(`document.body.innerText.includes('Built-in Audio Analog Stereo') &&
              document.body.innerText.includes('48 kHz')`));
  check('no script injection from hostile names',
    await js(`!document.querySelector('main script') &&
              document.body.innerText.includes('<script>alert(1)</script>')`));
  check('microphone is off before any click',
    await js(`document.querySelector('#micMsg').textContent.includes('Microphone is off') &&
              !document.querySelector('#micStart').disabled`));

  const sizes = [[1180, 860], [860, 900], [700, 900], [420, 850], [360, 740]];
  const views = ['overview', 'devices', 'streams', 'cards', 'test', 'guide', 'settings', 'pro'];
  for (const [w, h] of sizes) {
    win.setSize(w, h);
    await sleep(220);
    for (const v of views) {
      await js(`document.querySelector('[data-view="${v}"]').click()`);
      await sleep(130);
      const overflow = await js(
        `Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - document.documentElement.clientWidth`);
      check(`no horizontal overflow ${v} @${w}px`, overflow <= 1, `overflow ${overflow}px`);
    }
  }
  win.setSize(420, 850); await sleep(220);
  await js(`document.documentElement.style.fontSize = '22px'`);
  for (const v of views) {
    await js(`document.querySelector('[data-view="${v}"]').click()`);
    await sleep(130);
    const overflow = await js(
      `Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - document.documentElement.clientWidth`);
    check(`no horizontal overflow ${v} @420px large font`, overflow <= 1, `overflow ${overflow}px`);
  }
  await js(`document.documentElement.style.fontSize = ''`);

  // Devices: slider -> Apply -> preview modal -> Cancel changes nothing.
  win.setSize(1180, 860); await sleep(250);
  await js(`document.querySelector('[data-view="devices"]').click()`);
  await sleep(250);
  check('devices render sinks, sources, monitor hidden',
    await js(`document.body.innerText.includes('Built-in Microphone') &&
              !document.body.innerText.includes('Monitor of Built-in Audio') &&
              document.body.innerText.includes('1 monitor hidden')`));
  await js(`(() => { const s = document.querySelector('#sinkList input[type=range]');
    s.value = '80'; s.dispatchEvent(new Event('input', {bubbles:true})); })()`);
  await sleep(150);
  check('apply enables after slider move',
    await js(`!document.querySelector('#sinkList .vol-controls .btn.primary').disabled`));
  await js(`document.querySelector('#sinkList .vol-controls .btn.primary').click()`);
  await sleep(300);
  check('preview modal shows summary and command',
    await js(`!document.querySelector('#modalWrap').hidden &&
              document.querySelector('#modalSummary').textContent.includes('80%') &&
              document.querySelector('#modalDetail').textContent.includes('pactl')`));
  await js(`document.querySelector('#modalCancel').click()`);
  await sleep(250);
  check('cancel closes modal and reports nothing changed',
    await js(`document.querySelector('#modalWrap').hidden &&
              document.querySelector('#toast').textContent.includes('Nothing was changed')`));

  // Confirm path applies and re-renders with the new volume.
  await js(`document.querySelector('#sinkList .vol-controls .btn.primary').click()`);
  await sleep(300);
  await js(`document.querySelector('#modalConfirm').click()`);
  await sleep(350);
  check('confirm applies volume and re-renders',
    await js(`document.querySelector('#toast').textContent.includes('Done') &&
              document.querySelector('#sinkList input[type=number]').value === '80'`));

  // Make-default journey.
  await js(`[...document.querySelectorAll('#sinkList button')]
    .find(b => b.textContent.includes('Make default')).click()`);
  await sleep(300);
  await js(`document.querySelector('#modalConfirm').click()`);
  await sleep(350);
  check('make default applies',
    await js(`document.querySelector('#toast').textContent.includes('Done')`));

  // Streams and cards render.
  await js(`document.querySelector('[data-view="streams"]').click()`);
  await sleep(250);
  check('streams render app and media',
    await js(`document.body.innerText.includes('Music Player') &&
              document.body.innerText.includes('Song One')`));
  await js(`document.querySelector('[data-view="cards"]').click()`);
  await sleep(250);
  check('cards render profile and ports',
    await js(`document.body.innerText.includes('Analog Stereo Duplex') &&
              document.body.innerText.includes('Speakers')`));

  // Speaker test controls exist; tone plays and stops (headless audio may
  // be silent, but the control state machine must work).
  await js(`document.querySelector('[data-view="test"]').click()`);
  await sleep(250);
  await js(`document.querySelector('#tonePlay').click()`);
  await sleep(400);
  const toneState = await js(`document.querySelector('#toneMsg').textContent`);
  check('tone play reports capped gain or honest error',
    /Playing 440 Hz.*10% gain|Could not play/.test(toneState), toneState);
  await js(`if (!document.querySelector('#toneStop').disabled) document.querySelector('#toneStop').click()`);
  await sleep(200);
  check('tone stop re-enables play',
    await js(`!document.querySelector('#tonePlay').disabled`));
  check('microphone still off (never started)',
    await js(`document.querySelector('#micMsg').textContent.includes('Microphone is off')`));

  // Hamburger, drawer Close, Back at phone size.
  win.setSize(380, 800); await sleep(280);
  await js(`document.querySelector('#hamburger').click()`);
  await sleep(300);
  check('drawer opens', await js(`!document.querySelector('#drawer').hidden`));
  await js(`document.querySelector('#drawerClose').click()`);
  await sleep(200);
  check('drawer Close button closes', await js(`document.querySelector('#drawer').hidden`));
  await js(`document.querySelector('#hamburger').click()`);
  await sleep(250);
  await js(`document.querySelector('[data-view="guide"]').click()`);
  await sleep(250);
  check('drawer closes after navigation, guide renders', await js(
    `document.querySelector('#drawer').hidden && document.body.innerText.includes('Data safety')`));
  await js(`document.querySelector('#backBtn').click()`);
  await sleep(250);
  check('Back returns to previous view', await js(
    `!document.querySelector('#view-test').hidden`));

  // Rapid view switching + frame budget.
  win.setSize(1180, 860); await sleep(250);
  const frames = await js(`new Promise(resolve => {
    const times = []; let last = performance.now();
    function tick(now) { times.push(now - last); last = now;
      if (times.length < 60) requestAnimationFrame(tick); else resolve(times); }
    requestAnimationFrame(tick);
    const views = ['devices','streams','cards','test','guide','overview','devices','overview'];
    views.forEach((v, i) => setTimeout(() =>
      document.querySelector('[data-view="' + v + '"]')?.click(), i * 90));
  })`);
  const idle = await js(`new Promise(resolve => {
    const times = []; let last = performance.now();
    function tick(now) { times.push(now - last); last = now;
      if (times.length < 60) requestAnimationFrame(tick); else resolve(times); }
    requestAnimationFrame(tick);
  })`);
  const p95 = a => [...a].sort((x, y) => x - y)[Math.floor(a.length * 0.95)];
  console.log(`      idle frame p95 ${p95(idle).toFixed(1)}ms (headless baseline)`);
  check('rapid view-switch frames within 2.5x idle baseline',
    p95(frames) < Math.max(50, p95(idle) * 2.5),
    `p95 ${p95(frames).toFixed(1)}ms vs idle ${p95(idle).toFixed(1)}ms, max ${Math.max(...frames).toFixed(1)}ms`);

  // Pause/resume and reduced motion.
  await js(`document.querySelector('#pauseBtn').click()`);
  await sleep(150);
  check('pause toggles', await js(`document.querySelector('#pauseBtn').textContent === 'Resume'`));
  await js(`document.querySelector('#pauseBtn').click()`);
  await js(`document.querySelector('[data-view="settings"]').click()`);
  await sleep(200);
  await js(`document.querySelector('#optMotion').click(); document.querySelector('#saveSettings').click()`);
  await sleep(300);
  check('reduced-motion class applied and saved', await js(
    `document.body.classList.contains('reduced-motion') && document.querySelector('#settingsMsg').textContent.includes('saved')`));

  win.setSize(1180, 860);
  await js(`document.querySelector('[data-view="overview"]').click()`);
  await sleep(600);
  const img = await win.capturePage();
  const shot = path.join(__dirname, '..', 'ui-smoke-overview.png');
  fs.writeFileSync(shot, img.toPNG());
  console.log(`screenshot: ${shot}`);

  console.log(failures ? `\nUI smoke: ${failures}/${checks} FAILURES` : `\nUI smoke: all ${checks} checks passed`);
  app.exit(failures ? 1 : 0);
});
