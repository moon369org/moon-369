/* moon369.org/integrity: checks Moon's keys and its whole proofchain, live, in the visitor's browser,
   using only public data. Nothing here trusts Moon's word: every hash and Ed25519 signature is recomputed. */
(function () {
  'use strict';
  var API = 'https://api.moon369.org';
  // Moon's first keys, pinned here as in Moon's packages. Newer keys are trusted only through their endorsement.
  var FIRST_ED = { key_id: '8efd3211b23533ed', public_key: '5jDbxW9WcpFMgLIjmu0QKtaDpzHzh1MqcNFCR3levJ0' };
  var T = function (s, v) { if (window.MoonT) return window.MoonT(s, v); return v ? s.replace(/\{(\w+)\}/g, function (m, k) { return v[k] != null ? v[k] : m; }) : s; };
  var $ = function (s) { return document.querySelector(s); };
  var SPIN = '<span class="ig-spin" aria-hidden="true"></span>';
  var enc = new TextEncoder();
  var esc = function (s) { return String(s).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); };
  var b64u = function (s) { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; var b = atob(s), u = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; };
  var hex = function (buf) { return Array.from(new Uint8Array(buf), function (x) { return x.toString(16).padStart(2, '0'); }).join(''); };
  var sha = function (bytes) { return crypto.subtle.digest('SHA-256', bytes).then(hex); };
  var keyCache = {};
  function edVerify(pub, bytes, sig) {
    var k = keyCache[pub] || (keyCache[pub] = crypto.subtle.importKey('raw', b64u(pub), { name: 'Ed25519' }, false, ['verify']));
    return k.then(function (key) { return crypto.subtle.verify({ name: 'Ed25519' }, key, b64u(sig), bytes); }).catch(function () { return false; });
  }
  function getJ(p) { return fetch(API + p, { headers: { Accept: 'application/json' } }).then(function (r) { if (!r.ok) throw new Error(p + ' ' + r.status); return r.json(); }); }
  var tideBytes = function (t) { return enc.encode(['tideline/1', 'lune:' + t.lune, 'index:' + t.lune_index, 'size:' + t.size, 'root:' + t.root, 'prev:' + (t.prev == null ? 'none' : t.prev), 'ends:' + t.ends_unix_ns, 'sealed:' + t.sealed_unix_ns].join('\n')); };
  var endorseBytes = function (e) { return enc.encode(['moon-key-endorsement/1', 'unix_ns:' + e.unix_ns].concat(e.keys.map(function (k) { return 'key:' + k.alg + ':' + k.key_id + ':' + k.public_key; }), ['by:' + e.by.key_id, e.by.pq.alg.toLowerCase() + ':' + e.by.pq.key_id]).join('\n')); };
  var short = function (h) { return h ? h.slice(0, 10) + '…' + h.slice(-6) : '–'; };

  var R = {};   // results by card: { state: 'wait'|'ok'|'bad'|'off', rows: [[label, value, ok?]] , note }
  function card(name) {
    var el = $('[data-ig="' + name + '"]'); if (!el) return;
    var r = R[name] || { state: 'wait', rows: [] };
    var head = r.state === 'wait' ? SPIN : r.state === 'ok' ? '<span class="ig-ok" aria-hidden="true">✓</span>' : r.state === 'bad' ? '<span class="ig-bad" aria-hidden="true">✕</span>' : '<span class="ig-off" aria-hidden="true">·</span>';
    var html = '<div class="ig-st">' + head + '</div>' + r.rows.map(function (x) {
      return '<div class="ig-r"><span>' + esc(T(x[0])) + '</span><b class="' + (x[2] === true ? 'y' : x[2] === false ? 'n' : '') + '"' + (x[3] ? ' translate="no"' : '') + '>' + esc(x[1]) + '</b></div>';
    }).join('') + (r.note ? '<p class="ig-note">' + esc(T(r.note)) + '</p>' : '');
    var box = el.querySelector('[data-ig-body]'); if (box && box._h !== html) { box._h = html; box.innerHTML = html; }
  }
  function verdict() {
    var el = $('[data-ig-verdict]'); if (!el) return;
    var names = ['keys', 'chain', 'witnesses', 'activity'], st = names.map(function (n) { return (R[n] || {}).state || 'wait'; });
    var any = function (s) { return st.indexOf(s) >= 0; };
    var cls = any('bad') ? 'bad' : any('wait') ? 'wait' : 'ok';
    var text = cls === 'bad' ? T('PROBLEM FOUND') : cls === 'wait' ? T('CHECKING') : T('ALL CHECKS PASS');
    var html = '<span class="ig-v ' + cls + '">' + (cls === 'wait' ? SPIN : cls === 'ok' ? '<span class="ig-ok" aria-hidden="true">✓</span>' : '<span class="ig-bad" aria-hidden="true">✕</span>') + '<b>' + esc(text) + '</b></span>' +
      (R.when ? '<span class="ig-when">' + esc(T('Checked {t}', { t: R.when })) + '</span>' : '');
    if (el._h !== html) { el._h = html; el.innerHTML = html; }
  }
  function paint() { ['keys', 'chain', 'witnesses', 'activity'].forEach(card); verdict(); }

  function run() {
    R = {}; paint();
    if (!(window.crypto && crypto.subtle)) { ['keys', 'chain'].forEach(function (n) { R[n] = { state: 'bad', rows: [], note: 'This browser cannot check signatures. Try a current Chrome, Edge, Firefox or Safari.' }; }); paint(); return; }
    var keysP = getJ('/v1/keys');

    // 1. Keys: the active keys must be endorsed by Moon's first key, checked here.
    keysP.then(function (k) {
      var act = k.keys.filter(function (x) { return x.status === 'active'; });
      var ed = act.find(function (x) { return x.alg === 'Ed25519'; }), pq = act.find(function (x) { return /^ML-DSA/.test(x.alg); });
      var ids = Promise.all(k.keys.map(function (x) { return sha(b64u(x.public_key)).then(function (h) { return h.slice(0, 16) === x.key_id; }); })).then(function (a) { return a.every(Boolean); });
      var endorsed = (k.endorsements || []).filter(function (e) { return e.by && e.by.key_id === FIRST_ED.key_id; });
      var endOk = endorsed.length ? Promise.all(endorsed.map(function (e) { return edVerify(FIRST_ED.public_key, endorseBytes(e), e.by.signature).then(function (ok) { return ok ? e.keys.map(function (x) { return x.key_id; }) : []; }); })).then(function (lists) { return [].concat.apply([], lists); }) : Promise.resolve([]);
      return Promise.all([ids, endOk]).then(function (a) {
        var idsOk = a[0], vouched = a[1];
        var activeVouched = act.every(function (x) { return x.key_id === FIRST_ED.key_id || vouched.indexOf(x.key_id) >= 0; });
        R.keys = { state: idsOk && activeVouched && ed && pq ? 'ok' : 'bad', rows: [
          ['Ed25519 key', ed ? ed.key_id : '–', !!ed, true],
          ['Post-quantum key', pq ? pq.alg + ' · ' + pq.key_id : '–', !!pq, true],
          ['Key IDs match their keys', idsOk ? T('Yes') : T('No'), idsOk],
          ['Vouched for by the first key', activeVouched ? T('Yes, signature checked here') : T('No'), activeVouched],
          ['Retired keys still published', String(k.keys.filter(function (x) { return x.status === 'retired'; }).length), true]
        ], note: 'The active keys live in AWS KMS hardware and cannot be exported.' };
        paint();
        return k;
      });
    }).catch(function () { R.keys = { state: 'bad', rows: [['Moon\'s keys', T('Could not be fetched'), false]] }; paint(); });

    // 2. The proofchain: every tide since the first, hash recomputed, link checked, Moon's signature checked.
    var statsP = getJ('/v1/stats');
    Promise.all([keysP, statsP]).then(function (a) {
      var keys = {}; a[0].keys.forEach(function (x) { keys[x.key_id] = x; });
      var st = a[1], first = st.history && st.history.length ? st.history[0].index : null;
      if (first === null || !st.tides_sealed) { R.chain = { state: 'off', rows: [['Tides sealed', '0']], note: 'No tide has sealed yet.' }; paint(); return null; }
      var all = [];
      function page(after) {
        return getJ('/v1/tideline?after=' + after + '&limit=100').then(function (b) {
          all = all.concat(b.tides || []);
          R.chain = { state: 'wait', rows: [['Tides fetched', String(all.length)]] }; paint();
          return b.tides && b.tides.length === 100 ? page(b.tides[b.tides.length - 1].lune_index) : all;
        });
      }
      return page(first - 1).then(function (tides) {
        var bad = [], F = { hash: 0, link: 0, sig: 0 }, prevHash = null, prevIdx = null;
        return tides.reduce(function (p, t) {
          return p.then(function () {
            return sha(tideBytes(t)).then(function (h) {
              var k = keys[t.key_id];
              if (h !== t.hash) { F.hash++; bad.push(t.lune + ': ' + T('hash does not match')); }
              if (prevIdx !== null && (t.lune_index !== prevIdx + 1 || (t.prev || null) !== prevHash)) { F.link++; bad.push(t.lune + ': ' + T('does not link to the tide before')); }
              prevHash = t.hash; prevIdx = t.lune_index;
              if (!k || k.alg !== 'Ed25519') { F.sig++; bad.push(t.lune + ': ' + T('signed by an unknown key')); return; }
              return edVerify(k.public_key, tideBytes(t), t.signature).then(function (ok) { if (!ok) { F.sig++; bad.push(t.lune + ': ' + T('signature does not check out')); } });
            });
          });
        }, Promise.resolve()).then(function () {
          var last = tides[tides.length - 1];
          var complete = tides.length === st.tides_sealed;
          R.chain = { state: bad.length || !complete ? 'bad' : 'ok', rows: [
            ['Tides checked', tides.length + ' · ' + T('since') + ' ' + (tides[0] ? tides[0].lune : '–'), complete],
            ['Every hash recomputed', F.hash ? T('No') : T('Yes'), !F.hash],
            ['Every tide links to the one before', F.link ? T('No') : T('Yes'), !F.link],
            ['Every Moon signature checked', F.sig ? T('No') : T('Yes'), !F.sig],
            ['Newest tide', last ? last.lune + ' · ' + short(last.hash) : '–', true, true]
          ], note: bad.length ? bad.slice(0, 3).join(' · ') : 'Recomputing every Merkle root and the post-quantum signatures takes the full audit: npx moon369 audit' };
          paint();
          return tides;
        });
      });
    }).then(function (tides) {
      // 3. Witnesses.
      return getJ('/v1/witnesses').then(function (w) {
        var finals = (tides || []).filter(function (t) { return t.witnesses && t.witnesses.final; }).length;
        var last = tides && tides.length ? tides[tides.length - 1] : null;
        var n = (w.witnesses || []).length;
        R.witnesses = { state: n >= w.quorum ? 'ok' : 'off', rows: [
          ['Registered witnesses', String(n), n >= w.quorum ? true : undefined],
          ['Needed for a final tide', String(w.quorum)],
          ['Final tides', String(finals)],
          ['Newest tide', last && last.witnesses ? (last.witnesses.final ? T('Final') : last.witnesses.count + ' / ' + last.witnesses.quorum) : '–']
        ], note: n ? '' : 'No witnesses yet. Until there are, keep your own copy: npx moon369 audit --mirror' };
        paint();
      });
    }).catch(function () { if (!R.chain || R.chain.state === 'wait') R.chain = { state: 'bad', rows: [['Proofchain', T('Could not be fetched'), false]] }; if (!R.witnesses) R.witnesses = { state: 'off', rows: [] }; paint(); });

    // 4. Activity.
    statsP.then(function (s) {
      R.activity = { state: 'ok', rows: [
        ['Receipts in the Tideline', Number(s.total_receipts || 0).toLocaleString()],
        ['This lune so far', Number(s.this_lune || 0).toLocaleString()],
        ['Last lune', Number(s.last_lune || 0).toLocaleString()],
        ['Last sealed', s.last_sealed ? new Date(s.last_sealed.sealed_utc).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '–']
      ], note: 'Counts only. Nothing about anyone\'s files is public.' };
      paint();
    }).catch(function () { R.activity = { state: 'bad', rows: [['Activity', T('Could not be fetched'), false]] }; paint(); });

    R.when = new Date().toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  }

  document.addEventListener('click', function (e) { var b = e.target.closest && e.target.closest('[data-ig-again]'); if (b) { e.preventDefault(); run(); } });
  // Re-paint when the page re-renders (language switch, live render).
  new MutationObserver(function () { paint(); }).observe(document.body, { childList: true, subtree: true });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run); else run();
})();
