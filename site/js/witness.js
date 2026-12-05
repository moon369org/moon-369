/* moon369.org/witness: set up a Tideline witness that runs on GitHub, free.
   The witness key is made here, in this browser, with WebCrypto. It is never sent anywhere. */
(function () {
  'use strict';
  var COMMIT = '316e491b885b396603d89b9a3faf9f3de08722c3';
  var SHA256 = '5e0cacf79d5f00ed6ac64d56adc56812c7cefde9ce1cabaa823db8a32e89e122';
  var T = function (s) { return window.MoonT ? window.MoonT(s) : s; };
  var $ = function (s) { return document.querySelector(s); };
  var S = { name: '', priv: '', pub: '', keyId: '', repo: '' };
  var b64 = function (buf) { var s = '', b = new Uint8Array(buf); for (var i = 0; i < b.length; i++) s += String.fromCharCode(b[i]); return btoa(s); };
  var b64u = function (buf) { return b64(buf).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
  var hex = function (buf) { return Array.from(new Uint8Array(buf), function (x) { return x.toString(16).padStart(2, '0'); }).join(''); };

  function workflow(name) {
    return [
      '# A Moon Tideline witness that runs on GitHub, free. Set up at https://moon369.org/witness',
      '# Every 10 minutes it checks Moon\'s newest tide, co-signs it if it chains onto the last one it signed,',
      '# and commits its record to this repository. If Moon ever breaks the chain, this workflow fails and',
      '# GitHub emails you. Needs one secret: MOON_WITNESS_KEY.',
      'name: Moon witness',
      'on:',
      "  schedule: [{ cron: '*/10 * * * *' }]",
      '  workflow_dispatch: {}',
      'permissions: { contents: write }',
      'concurrency: { group: moon-witness, cancel-in-progress: false }',
      'jobs:',
      '  witness:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - uses: actions/checkout@v4',
      '      - uses: actions/setup-node@v4',
      '        with: { node-version: 22 }',
      '      - name: Get the witness program (pinned, checked by its fingerprint)',
      '        run: |',
      '          curl -fsSL https://raw.githubusercontent.com/moon369org/moon-369/' + COMMIT + '/witness/moon-witness.mjs -o /tmp/moon-witness.mjs',
      '          echo "' + SHA256 + '  /tmp/moon-witness.mjs" | sha256sum -c -',
      '      - name: Check and co-sign',
      '        run: node /tmp/moon-witness.mjs once --dir moon-witness-data',
      '        env:',
      '          MOON_WITNESS_NAME: ' + name,
      '          MOON_WITNESS_KEY: ${{ secrets.MOON_WITNESS_KEY }}',
      "      - name: Save this witness's record",
      '        if: always()',
      '        run: |',
      '          git add moon-witness-data',
      '          git -c user.name="moon-witness" -c user.email="moon-witness@users.noreply.github.com" commit -q -m "Moon witness record" || exit 0',
      '          git push -q',
      ''
    ].join('\n');
  }

  function show(sel, on) { var e = $(sel); if (e) e.hidden = !on; }
  function setText(sel, t) { var e = $(sel); if (e && e.textContent !== t) e.textContent = t; }
  function err(t) { setText('[data-wt-err]', t); show('[data-wt-err]', !!t); }

  function refresh() {
    var repoOk = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(S.repo);
    show('[data-wt-keyout]', !!S.priv);
    setText('[data-wt-priv]', S.priv); setText('[data-wt-pub]', S.pub); setText('[data-wt-kid]', S.keyId);
    var wf = $('[data-wt-workflow]'), sec = $('[data-wt-secret]'), mail = $('[data-wt-mail]');
    var ready = !!S.priv && repoOk;
    [wf, sec].forEach(function (a) { if (a) { a.classList.toggle('off', !ready); a.setAttribute('aria-disabled', ready ? 'false' : 'true'); } });
    if (wf) wf.href = ready ? 'https://github.com/' + S.repo + '/new/main?filename=.github/workflows/moon-witness.yml&value=' + encodeURIComponent(workflow(S.name)) : '#';
    if (sec) sec.href = ready ? 'https://github.com/' + S.repo + '/settings/secrets/actions/new' : '#';
    if (mail) {
      var body = JSON.stringify({ name: S.name, key_id: S.keyId, public_key: S.pub, operator: 'Your name or organization', url: repoOk ? 'https://github.com/' + S.repo : '' }, null, 2);
      mail.href = 'mailto:moon369org@proton.me?subject=' + encodeURIComponent('New Moon witness: ' + S.name) + '&body=' + encodeURIComponent(body);
      mail.classList.toggle('off', !S.priv); mail.setAttribute('aria-disabled', S.priv ? 'false' : 'true');
    }
  }

  async function makeKey() {
    err('');
    var name = (($('[data-wt-name]') || {}).value || '').trim().toLowerCase();
    if (!/^[a-z0-9-]{2,40}$/.test(name)) { err(T('Pick a short name: lowercase letters, numbers and dashes, like "kim-witness".')); return; }
    if (!window.crypto || !crypto.subtle) { err(T('This browser cannot make keys. Try a current Chrome, Edge, Firefox or Safari.')); return; }
    try {
      var kp = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
      var pk8 = await crypto.subtle.exportKey('pkcs8', kp.privateKey);
      var raw = await crypto.subtle.exportKey('raw', kp.publicKey);
      S.name = name; S.priv = b64(pk8); S.pub = b64u(raw);
      S.keyId = hex(await crypto.subtle.digest('SHA-256', raw)).slice(0, 16);
      refresh();
    } catch (e) { err(T('This browser cannot make Ed25519 keys. Try a current Chrome, Edge, Firefox or Safari.')); }
  }

  document.addEventListener('click', function (e) {
    var t = e.target.closest && e.target.closest('[data-wt-make],[data-wt-copy],a.off');
    if (!t) return;
    if (t.matches('a.off')) { e.preventDefault(); return; }
    if (t.hasAttribute('data-wt-make')) { e.preventDefault(); makeKey(); return; }
    if (t.hasAttribute('data-wt-copy')) {
      e.preventDefault();
      var v = t.getAttribute('data-wt-copy') === 'priv' ? S.priv : S.pub;
      navigator.clipboard.writeText(v).then(function () { var o = t.textContent; t.textContent = T('COPIED'); setTimeout(function () { t.textContent = o; }, 1400); });
    }
  });
  document.addEventListener('input', function (e) {
    if (e.target.matches && e.target.matches('[data-wt-repo]')) {
      S.repo = e.target.value.trim().replace(/^https?:\/\/github\.com\//, '').replace(/\/+$/, '');
      refresh();
    }
  });
  // The page can re-render (language switch, live render): keep what was made.
  new MutationObserver(function () { if (S.priv) refresh(); }).observe(document.body, { childList: true, subtree: true });
})();
