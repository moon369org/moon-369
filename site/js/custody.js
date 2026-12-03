/* Chain of custody: start a chain, open a chain file, check it, and add the next step.
   The chain lives in the .custody.json file people keep. Moon signs each step and keeps only its fingerprint. */
(function () {
  var API = 'https://api.moon369.org', FILE_FORMAT = 'moon-custody-chain/1';
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var esc = function (x) { return String(x == null ? '' : x).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var RINGS = '<svg viewBox="-80 -52 160 104" aria-hidden="true"><circle cx="-30" cy="0" r="46" fill="none" stroke="currentColor" stroke-width="10"/><circle cx="30" cy="0" r="46" fill="none" stroke="#0B0B0D" stroke-width="22"/><circle cx="30" cy="0" r="46" fill="none" stroke="currentColor" stroke-width="10"/><path d="M9.91,22.87 A46,46 0 0 1 -13.35,42.8" fill="none" stroke="#0B0B0D" stroke-width="22"/><path d="M9.91,22.87 A46,46 0 0 1 -13.35,42.8" fill="none" stroke="currentColor" stroke-width="10"/></svg>';
  var SPIN = '<span class="cu-spin" aria-hidden="true"></span>';
  var KIND = { start: 'Collected', transfer: 'Handed over', receive: 'Received', check: 'Checked', end: 'Chain ended' };
  var chain = null;   // { format, item, steps: [{ statement, receipt, signed_url }] }

  function post(path, body) {
    return fetch(API + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error((j && j.error && j.error.message) || 'Moon could not do that'); return j; }); });
  }
  function sha256(buf) {
    return crypto.subtle.digest('SHA-256', buf).then(function (h) { return Array.prototype.map.call(new Uint8Array(h), function (b) { return ('0' + b.toString(16)).slice(-2); }).join(''); });
  }
  function fingerprints(input) {
    var fs = Array.prototype.slice.call((input && input.files) || [], 0, 8);
    return Promise.all(fs.map(function (f) { return f.arrayBuffer().then(sha256); }));
  }
  function val(root, name) { var el = root.querySelector('[name="' + name + '"]'); return el ? el.value.trim() : ''; }
  function msg(el, text, bad) { el.className = 'cu-msg' + (bad ? ' bad' : ''); el.innerHTML = text; }
  function fileName() {
    var it = chain.item || {}, base = (it.label || it.seal || 'chain').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'chain';
    return base + '.custody.json';
  }
  function download() {
    var url = URL.createObjectURL(new Blob([JSON.stringify(chain, null, 2) + '\n'], { type: 'application/json' }));
    var a = document.createElement('a'); a.href = url; a.download = fileName(); document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }
  function when(utc) { try { return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(utc)); } catch (e) { return utc; } }

  // ---- The chain view: the verdict, every step, and the form for the next one ----
  function show() {
    var view = $('[data-cu-view]'); view.hidden = false;
    view.innerHTML = '<div class="cu-verdict" data-cu-verdict role="status">' + SPIN + '</div><ol class="cu-steps" data-cu-steps></ol><div data-cu-next></div>' +
      '<div class="cu-keep"><button type="button" class="cu-btn ghost" data-cu-dl>DOWNLOAD THE CHAIN FILE</button><p>Keep this file. It is the chain: Moon keeps only each step&#39;s fingerprint, so anyone you give it to can&nbsp;check&nbsp;it.</p></div>';
    $('[data-cu-dl]', view).onclick = download;
    view.scrollIntoView({ behavior: 'smooth', block: 'start' });
    post('/v1/custody/verify', { steps: chain.steps.map(function (s) { return { statement: s.statement, receipt: s.receipt }; }) }).then(render, function (e) {
      $('[data-cu-verdict]', view).innerHTML = '<span class="cu-vs bad">' + RINGS + '<span class="cu-x">✕</span><b>NOT CHECKED</b></span><p>' + esc(e.message) + '</p>';
    });
  }
  function render(v) {
    var view = $('[data-cu-view]'), it = v.item || {};
    var what = [it.label, it.seal ? 'Seal ' + it.seal : '', it.sha256 ? 'File ' + it.sha256.slice(0, 12) + '…' : ''].filter(Boolean).map(esc).join(' · ');
    var state = v.status === 'in_transit' ? 'On its way to ' + esc(v.in_transit_to) + '. They need to receive it.'
      : v.status === 'ended' ? 'Chain ended. Last held by ' + esc(v.holder) + '.' : 'Held by ' + esc(v.holder) + '.';
    $('[data-cu-verdict]', view).innerHTML = v.valid
      ? '<span class="cu-vs ok">' + RINGS + '<span class="cu-ck" aria-hidden="true"></span><b>CHAIN VERIFIED BY MOON</b></span><div class="cu-what">' + what + '</div><p>' + v.count + (v.count === 1 ? ' step' : ' steps') + ', every one signed and linked. ' + state + '</p>'
      : '<span class="cu-vs bad">' + RINGS + '<span class="cu-x" aria-hidden="true">✕</span><b>CHAIN BROKEN</b></span><div class="cu-what">' + what + '</div><ul class="cu-issues">' +
        v.issues.map(function (x) { return '<li>Step ' + x.step + ': ' + esc(x.problem) + '</li>'; }).join('') + '</ul>';
    var bad = {}; v.issues.forEach(function (x) { bad[x.step] = true; });
    $('[data-cu-steps]', view).innerHTML = v.steps.map(function (s, i) {
      var link = chain.steps[i] && chain.steps[i].signed_url;
      var who = s.kind === 'transfer' ? esc(s.by) + ' → ' + esc(s.to) : s.kind === 'receive' ? esc(s.by) + ' <i>from ' + esc(s.from) + '</i>' : esc(s.by);
      return '<li class="' + (bad[s.step] ? 'bad' : '') + '"><span class="cu-dot" aria-hidden="true"></span><div class="cu-st">' +
        '<div class="cu-st-h"><span>' + s.step + ' · ' + esc(KIND[s.kind] || s.kind).toUpperCase() + '</span>' + (s.utc ? '<time>' + esc(when(s.utc)) + '</time>' : '') + '</div>' +
        '<b>' + who + '</b>' + (s.place ? '<em>' + esc(s.place) + '</em>' : '') + (s.note ? '<p>' + esc(s.note) + '</p>' : '') +
        (s.photos ? '<em>' + s.photos + (s.photos === 1 ? ' photo fingerprint' : ' photo fingerprints') + '</em>' : '') +
        (link && s.valid ? '<moon-verified link="' + esc(link) + '" size="compact"></moon-verified>' : '') + '</div></li>';
    }).join('');
    next(v);
  }

  // ---- The next step: only the moves the chain allows ----
  function next(v) {
    var box = $('[data-cu-next]');
    if (!v.valid || v.status === 'ended') { box.innerHTML = ''; return; }
    var transit = v.status === 'in_transit';
    var kinds = transit ? [['receive', 'I received it']] : [['transfer', 'Hand it over'], ['check', 'Add a check'], ['end', 'End the chain']];
    box.innerHTML = '<form class="cu-form" data-cu-step><h3>ADD THE NEXT STEP</h3>' +
      '<div class="cu-kinds" role="radiogroup" aria-label="What happened">' + kinds.map(function (k, i) {
        return '<label><input type="radio" name="kind" value="' + k[0] + '"' + (i ? '' : ' checked') + '><span>' + k[1] + '</span></label>'; }).join('') + '</div>' +
      '<label class="cu-f"><span>YOUR NAME</span><input name="by" required maxlength="80" value="' + esc(transit ? v.in_transit_to : v.holder) + '"></label>' +
      '<label class="cu-f" data-cu-to' + (transit ? ' hidden' : '') + '><span>HANDED TO</span><input name="to" maxlength="80" placeholder="Name of the person receiving it"></label>' +
      '<label class="cu-f"><span>PLACE</span><input name="place" maxlength="120" placeholder="Optional"></label>' +
      '<label class="cu-f"><span>NOTE</span><textarea name="note" maxlength="1000" rows="2" placeholder="Optional, e.g. seal intact"></textarea></label>' +
      '<label class="cu-f"><span>PHOTOS</span><input type="file" name="photos" accept="image/*" multiple><i>Only their fingerprints are sent. The photos stay with you.</i></label>' +
      '<div class="cu-row"><button type="submit" class="cu-btn">SIGN THIS STEP</button><span class="cu-msg" data-cu-msg role="status"></span></div></form>';
    var f = $('[data-cu-step]');
    Array.prototype.forEach.call(f.querySelectorAll('[name=kind]'), function (r) {
      r.onchange = function () { $('[data-cu-to]', f).hidden = r.value !== 'transfer' || !r.checked; };
    });
    f.onsubmit = function (e) {
      e.preventDefault();
      var m = $('[data-cu-msg]', f), btn = f.querySelector('button[type=submit]'), kind = f.querySelector('[name=kind]:checked').value;
      btn.disabled = true; msg(m, SPIN);
      fingerprints(f.querySelector('[name=photos]')).then(function (ph) {
        return post('/v1/custody/sign', { kind: kind, by: val(f, 'by'), to: kind === 'transfer' ? val(f, 'to') : undefined, place: val(f, 'place') || undefined, note: val(f, 'note') || undefined, photos: ph, after: chain.steps[chain.steps.length - 1].statement });
      }).then(function (j) {
        chain.steps.push({ statement: j.statement, receipt: j.receipt, signed_url: j.signed_url });
        save(); show();
      }).catch(function (err) { btn.disabled = false; msg(m, esc(err.message), true); });
    };
  }

  // A light convenience: the last chain opened here comes back after a reload. The file is still the record.
  function save() { try { localStorage.setItem('moon-custody-last', JSON.stringify(chain)); } catch (e) {} }

  function openText(text) {
    var j; try { j = JSON.parse(text); } catch (e) { return false; }
    if (!j || !Array.isArray(j.steps) || !j.steps.length || !j.steps[0].statement) return false;
    chain = { format: FILE_FORMAT, item: j.steps[0].statement.item || j.item || null, steps: j.steps };
    save(); show(); return true;
  }

  function boot() {
    var start = $('[data-cu-start]'), drop = $('[data-cu-open]');
    start.onsubmit = function (e) {
      e.preventDefault();
      var m = $('[data-cu-msg]', start), btn = start.querySelector('button[type=submit]');
      btn.disabled = true; msg(m, SPIN);
      var file = start.querySelector('[name=file]').files[0];
      Promise.all([file ? file.arrayBuffer().then(sha256) : null, fingerprints(start.querySelector('[name=photos]'))]).then(function (a) {
        return post('/v1/custody/sign', { kind: 'start', by: val(start, 'by'), item: { label: val(start, 'label') || undefined, seal: val(start, 'seal') || undefined, sha256: a[0] || undefined }, place: val(start, 'place') || undefined, note: val(start, 'note') || undefined, photos: a[1] });
      }).then(function (j) {
        chain = { format: FILE_FORMAT, item: j.statement.item, steps: [{ statement: j.statement, receipt: j.receipt, signed_url: j.signed_url }] };
        btn.disabled = false; msg(m, ''); start.reset(); save(); show(); download();
      }).catch(function (err) { btn.disabled = false; msg(m, esc(err.message), true); });
    };
    var inp = drop.querySelector('input[type=file]'), dm = $('[data-cu-open-msg]');
    var take = function (f) { if (!f) return; f.text().then(function (t) { if (!openText(t)) msg(dm, 'That is not a chain file. Open the .custody.json Moon gave you.', true); else msg(dm, ''); }); };
    inp.onchange = function () { take(inp.files[0]); inp.value = ''; };
    drop.addEventListener('dragover', function (e) { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', function () { drop.classList.remove('over'); });
    drop.addEventListener('drop', function (e) { e.preventDefault(); drop.classList.remove('over'); take(e.dataTransfer.files[0]); });
    var last = $('[data-cu-last]');
    try { var saved = localStorage.getItem('moon-custody-last'); if (saved && last) { last.hidden = false; last.onclick = function () { openText(saved); }; } } catch (e) {}
  }

  // The page is drawn after load; wait for the live forms, not the snapshot.
  (function wait(n) {
    var el = $('[data-cu-start]'), snap = document.querySelector('[data-dc-snapshot]');
    if (!el || (snap && snap.contains(el))) { if (n < 200) setTimeout(function () { wait(n + 1); }, 25); return; }
    boot();
  })(0);
})();
