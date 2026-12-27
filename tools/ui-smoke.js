'use strict';
/* AudioForge UI smoke — A.R.J: renders every view at desktop/tablet/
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
  // xvfb window-size race: poll until the renderer really has the width.
  const waitInnerWidth = async w => {
    for (let i = 0; i < 24; i++) {
      await sleep(150);
      if (await js('innerWidth') >= w - 2) return;
    }
  };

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
  const views = ['overview', 'devices', 'streams', 'cards', 'presets', 'test', 'guide', 'settings', 'pro'];
  for (const [w, h] of sizes) {
    win.setSize(w, h); await waitInnerWidth(w);
    for (const v of views) {
      await js(`document.querySelector('[data-view="${v}"]').click()`);
      await sleep(130);
      const overflow = await js(
        `Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - document.documentElement.clientWidth`);
      check(`no horizontal overflow ${v} @${w}px`, overflow <= 1, `overflow ${overflow}px`);
    }
  }
  win.setSize(420, 850); await waitInnerWidth(420);
  await js(`document.documentElement.style.fontSize = '22px'`);
  for (const v of views) {
    await js(`document.querySelector('[data-view="${v}"]').click()`);
    await sleep(130);
    const overflow = await js(
      `Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - document.documentElement.clientWidth`);
    check(`no horizontal overflow ${v} @420px large font`, overflow <= 1, `overflow ${overflow}px`);
  }
  await js(`document.documentElement.style.fontSize = ''`);

  // --- Overflow audit (2026-12-17): 800x600 / 1024x768 / 1280x800, each at
  // default root font and root font-size 22px, every view, hostile stub data.
  // Asserts doc scrollWidth<=clientWidth+1, no visible bbox beyond viewport
  // horizontally (scroll/ellipsis wrappers allowed), text containers not
  // overflowing, and big numbers/gauges inside their cards.
  // Failure screenshots: ~/workspace/desktop-overflow-audit-2026-12-17-shots/<app>/
  {
    const auditJs = `(() => {
      const vw = innerWidth, viol = [];
      const docOver = Math.max(document.documentElement.scrollWidth,
        document.body.scrollWidth) - document.documentElement.clientWidth;
      if (docOver > 1) viol.push('doc-overflow ' + docOver + 'px vw=' + vw);
      const clipped = el => {
        for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
          const o = getComputedStyle(a).overflowX;
          if (o === 'auto' || o === 'scroll' || o === 'hidden') {
            const r = a.getBoundingClientRect();
            if (r.left >= -1 && r.right <= vw + 1) return true;
          }
        } return false;
      };
      const desc = el => {
        const r = el.getBoundingClientRect();
        const id = el.id ? '#' + el.id : '';
        const cls = (typeof el.className === 'string' && el.className)
          ? '.' + el.className.trim().split(/\\s+/).join('.') : '';
        const txt = (el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 48);
        return el.tagName.toLowerCase() + id + cls + ' [' +
          Math.round(r.left) + '..' + Math.round(r.right) + 'x' +
          Math.round(r.width) + '] "' + txt + '"';
      };
      for (const el of document.querySelectorAll('body *')) {
        if (el.closest('[hidden]')) continue;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        const r = el.getBoundingClientRect();
        if (r.width <= 2 || r.height <= 2) continue; // sr-only / collapsed
        if ((r.left < -1 || r.right > vw + 1) && !clipped(el))
          viol.push('bbox-out ' + desc(el));
        const direct = [...el.childNodes].some(
          n => n.nodeType === 3 && n.textContent.trim());
        if (direct && cs.display !== 'inline' &&
            el.scrollWidth > el.clientWidth + 2 &&
            cs.textOverflow !== 'ellipsis' &&
            !['auto', 'scroll', 'hidden'].includes(cs.overflowX) && !clipped(el))
          viol.push('text-overflow sw=' + el.scrollWidth + ' cw=' +
            el.clientWidth + ' ' + desc(el));
        const big = (direct && parseFloat(cs.fontSize) >= 28) ||
          el.matches('svg,canvas,progress,meter,.bar,[class*="gauge"],[class*="meter"]');
        if (big) {
          const card = el.closest('.card,.panel,.tip,[class*="card"]');
          if (card && card !== el) {
            const cr = card.getBoundingClientRect();
            if (r.left < cr.left - 2 || r.right > cr.right + 2)
              viol.push('big-outside-card ' + desc(el) +
                ' card[' + Math.round(cr.left) + '..' + Math.round(cr.right) + ']');
          }
        }
        if (viol.length >= 14) break;
      }
      return viol;
    })()`;
    const appName = path.basename(path.join(__dirname, '..'));
    const shotDir = process.env.OVERFLOW_SHOT_DIR ||
      path.join(__dirname, '..', '..',
        'desktop-overflow-audit-2026-12-17-shots', appName);
    for (const rootFont of ['', '22px']) {
      await js("document.documentElement.style.fontSize = '" + rootFont + "'");
      for (const [w, h] of [[800, 600], [1024, 768], [1280, 800]]) {
        win.setSize(w, h); await waitInnerWidth(w);
        for (const v of views) {
          await js(`document.querySelector('[data-view="${v}"]')?.click()`);
          await sleep(170);
          const viol = await js(auditJs);
          check(`overflow-audit ${v} @${w}x${h}${rootFont ? ' root22px' : ''}`,
            viol.length === 0, viol.join(' | '));
          if (viol.length) {
            try {
              fs.mkdirSync(shotDir, { recursive: true });
              const img = await win.capturePage();
              fs.writeFileSync(path.join(shotDir,
                `${v}-${w}x${h}${rootFont ? '-root22px' : ''}.png`), img.toPNG());
            } catch (e) { console.log('screenshot failed: ' + e.message); }
          }
        }
      }
    }
    await js(`document.documentElement.style.fontSize = ''`);
  }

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

  // Balance, port, search controls (paid-feature upgrade).
  check('balance controls show reported L/R',
    await js(`document.body.innerText.includes('Balance 70% / 60%') &&
              !!document.querySelector('#sinkList .balance-controls')`));
  check('port selector lists unavailable port disabled',
    await js(`(() => { const sel = document.querySelector('#sinkList .select-controls select');
      return !!sel && [...sel.options].some(o => o.disabled && o.textContent.includes('unavailable')); })()`));
  await js(`(() => { const q = document.querySelector('#deviceSearch');
    q.value = 'suspended'; q.dispatchEvent(new Event('input', {bubbles:true})); })()`);
  await sleep(200);
  check('device search filters and counts honestly',
    await js(`document.querySelector('#sinkCount').textContent.includes('1 of 2') &&
              !document.querySelector('#sinkList').innerText.includes('Built-in Audio Analog Stereo XXX')`));
  await js(`(() => { const q = document.querySelector('#deviceSearch');
    q.value = ''; q.dispatchEvent(new Event('input', {bubbles:true})); })()`);
  await sleep(200);

  // Streams and cards render.
  await js(`document.querySelector('[data-view="streams"]').click()`);
  await sleep(250);
  check('streams render app and media',
    await js(`document.body.innerText.includes('Music Player') &&
              document.body.innerText.includes('Song One')`));
  check('move-stream selector offers other outputs',
    await js(`[...document.querySelectorAll('#streamList button')]
      .some(b => b.textContent.includes('Move stream'))`));
  await js(`document.querySelector('[data-view="cards"]').click()`);
  await sleep(250);
  check('cards render profile and ports',
    await js(`document.body.innerText.includes('Analog Stereo Duplex') &&
              document.body.innerText.includes('Speakers')`));

  // Presets: save current, apply through preview modal, confirm.
  await js(`document.querySelector('[data-view="presets"]').click()`);
  await sleep(250);
  check('presets view explains local storage',
    await js(`document.body.innerText.includes('stored only on this device')`));
  await js(`(() => { document.querySelector('#presetName').value = 'Evening';
    document.querySelector('#presetSave').click(); })()`);
  await sleep(300);
  check('preset saved and listed',
    await js(`document.querySelector('#presetList').innerText.includes('Evening') &&
              document.querySelector('#presetMsg').textContent.includes('saved')`));
  await js(`[...document.querySelectorAll('#presetList button')]
    .find(b => b.textContent.includes('Apply preset')).click()`);
  await sleep(300);
  check('preset preview modal shows steps',
    await js(`!document.querySelector('#modalWrap').hidden &&
              document.querySelector('#modalSummary').textContent.includes('Apply preset') &&
              document.querySelector('#modalDetail').textContent.includes('set-sink-volume')`));
  await js(`document.querySelector('#modalConfirm').click()`);
  await sleep(350);
  check('preset confirm applies',
    await js(`document.querySelector('#toast').textContent.includes('Done')`));

  // A.R.J links: bottom bar visible, drawer set replaces it (one set).
  check('bottom link bar visible with three circular links',
    await js(`(() => { const f = document.querySelector('.arj-footer');
      const r = f.getBoundingClientRect();
      return getComputedStyle(f).visibility === 'visible' &&
        f.querySelectorAll('.arj-links a').length === 3 &&
        Math.abs(r.bottom - innerHeight) < 2 &&
        f.innerText.includes('© A.R.J'); })()`));
  await js(`document.querySelector('#hamburger').click()`);
  await sleep(250);
  check('drawer open hides bottom bar (exactly one visible set)',
    await js(`!document.querySelector('#drawer').hidden &&
              getComputedStyle(document.querySelector('.arj-footer')).visibility === 'hidden' &&
              document.querySelectorAll('#drawer .arj-links a').length === 3`));
  await js(`document.querySelector('#drawerClose').click()`);
  await sleep(200);
  check('scroll: main scrolls, no touch-action blocker',
    await js(`(() => { const m = document.querySelector('main');
      return getComputedStyle(document.body).touchAction !== 'none' &&
        getComputedStyle(m).touchAction !== 'none'; })()`));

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
