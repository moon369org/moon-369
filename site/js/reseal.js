/* Re-seal: give old receipts a fresh signature with the strongest algorithms Moon signs with today,
   and check a re-seal against its original. Receipts are read in the browser; only they are sent to Moon. */
(function () {
  var API = 'https://api.moon369.org';
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var esc = function (x) { return String(x == null ? '' : x).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var RINGS = '<svg viewBox="-80 -52 160 104" aria-hidden="true"><circle cx="-30" cy="0" r="46" fill="none" stroke="currentColor" stroke-width="10"/><circle cx="30" cy="0" r="46" fill="none" stroke="#0B0B0D" stroke-width="22"/><circle cx="30" cy="0" r="46" fill="none" stroke="currentColor" stroke-width="10"/><path d="M9.91,22.87 A46,46 0 0 1 -13.35,42.8" fill="none" stroke="#0B0B0D" stroke-width="22"/><path d="M9.91,22.87 A46,46 0 0 1 -13.35,42.8" fill="none" stroke="currentColor" stroke-width="10"/></svg>';
  var SPIN = '<span class="cu-spin" aria-hidden="true"></span>';
  var ALG = { 'moonmark-receipt/1': 'Ed25519', 'moonmark-receipt/2': 'Ed25519 + beacon', 'moonmark-receipt/3': 'Ed25519 + ML-DSA-65', 'moonmark-receipt/4': 'Ed25519 + ML-DSA-87' };
  var RANK = { 'moonmark-receipt/1': 1, 'moonmark-receipt/2': 2, 'moonmark-receipt/3': 3, 'moonmark-receipt/4': 4 };
  var today = null;   // the receipt version Moon signs today
  var items = [];     // { name, receipt, state, out }

  function post(path, body) {
    return fetch(API + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) { var e = new Error((j && j.error && j.error.message) || 'Moon could not do that'); e.status = r.status; throw e; } return j; }); });
  }
  function nice(s) { return String(s).replace(/-/g, '‑'); }   // keep ML-DSA-65 on one line
  function save(name, obj) {
    var url = URL.createObjectURL(new Blob([JSON.stringify(obj, null, 2) + '\n'], { type: 'application/json' }));
    var a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }

  // Every way Moon hands out receipts: a bare receipt, { receipt }, a sign/batch result, a GitHub Action file, a custody chain.
  function receiptsIn(j) {
    var out = [];
    var add = function (r, label) { if (r && typeof r === 'object' && typeof r.receipt === 'string' && /^moonmark-receipt\//.test(r.receipt) && r.sha256) out.push({ r: r, label: label }); };
    (function walk(x, label) {
      if (!x || typeof x !== 'object') return;
      if (typeof x.receipt === 'string') return add(x, label);
      if (x.receipt && typeof x.receipt === 'object' && !x.reseal) return add(x.receipt, x.path || x.file || label);
      if (Array.isArray(x)) return x.forEach(function (y, i) { walk(y, label + ' #' + (i + 1)); });
      ['results', 'files', 'steps', 'items'].forEach(function (k) { if (Array.isArray(x[k])) x[k].forEach(function (y, i) { walk(y, (y && (y.path || y.file)) || label + ' #' + (i + 1)); }); });
    })(j, '');
    return out;
  }

  function draw() {
    var box = $('[data-rs-list]'), act = $('[data-rs-act]');
    if (!items.length) { box.innerHTML = ''; act.hidden = true; return; }
    var todo = items.filter(function (x) { return x.state === 'old'; }).length, done = items.filter(function (x) { return x.state === 'done'; }).length;
    box.innerHTML = items.map(function (x, i) {
      var r = x.receipt, st = x.state;
      var tag = st === 'done' ? '<span class="rs-ok">✓ RE-SEALED · ' + esc(nice(ALG[x.out.receipt.receipt] || '')) + '</span>'
        : st === 'busy' ? SPIN
        : st === 'current' ? '<span class="rs-dim">Already at today&#39;s strength</span>'
        : st === 'bad' ? '<span class="rs-bad">' + esc(x.why) + '</span>'
        : '<span class="rs-dim">Ready to re-seal</span>';
      return '<li><div class="rs-n"><b>' + esc(x.name) + '</b><span>' + esc(r.moonmark ? r.moonmark.slice(0, 19) : '') + ' · ' + esc(nice(ALG[r.receipt] || r.receipt)) + '</span></div><div class="rs-s">' + tag +
        (st === 'done' ? '<button type="button" class="cu-btn ghost rs-dl" data-i="' + i + '">SAVE</button>' : '') + '</div></li>';
    }).join('');
    act.hidden = false;
    $('[data-rs-go]').hidden = !todo;
    $('[data-rs-go]').textContent = 'RE-SEAL ' + (todo === 1 ? '1 RECEIPT' : todo + ' RECEIPTS');
    $('[data-rs-all]').hidden = done < 2;
    Array.prototype.forEach.call(box.querySelectorAll('.rs-dl'), function (b) { b.onclick = function () { var x = items[+b.getAttribute('data-i')]; save(fileFor(x), x.out); }; });
  }
  function fileFor(x) { return (x.name || 'receipt').replace(/\.moonmark\.json$|\.json$/i, '').replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 60) + '.resealed.json'; }

  function add(files) {
    var m = $('[data-rs-msg]'); m.className = 'cu-msg'; m.innerHTML = '';
    Promise.all(Array.prototype.map.call(files, function (f) {
      return f.text().then(function (t) { var j; try { j = JSON.parse(t); } catch (e) { return { f: f, list: [] }; } return { f: f, list: receiptsIn(j) }; });
    })).then(function (all) {
      var n = 0, skipped = [];
      all.forEach(function (a) {
        if (!a.list.length) { skipped.push(a.f.name); return; }
        a.list.forEach(function (it) {
          if (items.some(function (x) { return x.receipt.signature === it.r.signature; })) return;
          var cur = today && (RANK[it.r.receipt] || 0) >= (RANK[today] || 0);
          items.push({ name: a.list.length > 1 && it.label ? a.f.name + ' · ' + it.label : a.f.name, receipt: it.r, state: cur ? 'current' : 'old' });
          n++;
        });
      });
      if (skipped.length) { m.className = 'cu-msg bad'; m.textContent = 'No Moon receipt found in ' + skipped.join(', ') + '.'; }
      draw();
    });
  }

  function run() {
    var go = $('[data-rs-go]'); go.disabled = true;
    var queue = items.filter(function (x) { return x.state === 'old'; });
    (function next() {
      var x = queue.shift();
      if (!x) { go.disabled = false; draw(); return; }
      x.state = 'busy'; draw();
      post('/v1/reseal', { receipt: x.receipt }).then(function (j) {
        x.out = { reseal: j.reseal, fingerprint: j.fingerprint, of: j.of, receipt: j.receipt, signed_url: j.signed_url };
        x.state = 'done'; next();
      }, function (e) {
        if (e.status === 429) { x.state = 'old'; go.disabled = false; var m = $('[data-rs-msg]'); m.className = 'cu-msg bad'; m.textContent = e.message + ' The rest are still ready; try again shortly.'; draw(); return; }
        x.state = 'bad'; x.why = e.message; next();
      });
    })();
  }

  function check(f) {
    var out = $('[data-rs-check-out]'); out.innerHTML = SPIN;
    f.text().then(function (t) {
      var j; try { j = JSON.parse(t); } catch (e) { j = null; }
      if (!j || j.reseal !== 'moonmark-reseal/1' || !j.receipt || !j.of) { out.innerHTML = '<p class="cu-msg bad">That is not a re-seal. Open the .resealed.json this page gave you.</p>'; return; }
      return post('/v1/reseal/verify', { receipt: j.receipt, of: j.of }).then(function (v) {
        out.innerHTML = v.valid
          ? '<span class="cu-vs ok">' + RINGS + '<span class="cu-ck" aria-hidden="true"></span><b>RE-SEAL VERIFIED BY MOON</b></span><p>The original receipt from ' + esc(v.original.moonmark.slice(0, 19)) + ' existed, exactly as it is, when Moon re-sealed it at ' + esc(String(v.resealed_at).slice(0, 19)) + ' with ' + esc(nice(ALG[j.receipt.receipt] || '')) + '. That holds even if the original&#39;s algorithms are broken later.</p>'
          : '<span class="cu-vs bad">' + RINGS + '<span class="cu-x" aria-hidden="true">✕</span><b>NOT VERIFIED</b></span><p>This re-seal does not cover that receipt.</p>';
      });
    }).catch(function (e) { out.innerHTML = '<p class="cu-msg bad">' + esc(e.message) + '</p>'; });
  }

  function drop(el, take) {
    var inp = el.querySelector('input[type=file]');
    inp.onchange = function () { take(inp.files); inp.value = ''; };
    el.addEventListener('dragover', function (e) { e.preventDefault(); el.classList.add('over'); });
    el.addEventListener('dragleave', function () { el.classList.remove('over'); });
    el.addEventListener('drop', function (e) { e.preventDefault(); el.classList.remove('over'); take(e.dataTransfer.files); });
  }

  function boot() {
    drop($('[data-rs-drop]'), add);
    drop($('[data-rs-check]'), function (fs) { if (fs[0]) check(fs[0]); });
    $('[data-rs-go]').onclick = run;
    $('[data-rs-all]').onclick = function () { save('moon-reseals.json', { reseals: items.filter(function (x) { return x.state === 'done'; }).map(function (x) { return x.out; }) }); };
    $('[data-rs-clear]').onclick = function () { items = []; draw(); };
    fetch(API + '/v1/keys').then(function (r) { return r.json(); }).then(function (k) {
      today = k.receipt;
      var t = $('[data-rs-today]'); if (t && ALG[today]) t.innerHTML = 'TODAY MOON SIGNS WITH <b>' + esc(nice(ALG[today])) + '</b>';
      items.forEach(function (x) { if (x.state === 'old' && (RANK[x.receipt.receipt] || 0) >= (RANK[today] || 0)) x.state = 'current'; });
      draw();
    }).catch(function () { var t = $('[data-rs-today]'); if (t) t.textContent = ''; });
  }

  (function wait(n) {
    var el = $('[data-rs-drop]'), snap = document.querySelector('[data-dc-snapshot]');
    if (!el || (snap && snap.contains(el))) { if (n < 200) setTimeout(function () { wait(n + 1); }, 25); return; }
    boot();
  })(0);
})();
