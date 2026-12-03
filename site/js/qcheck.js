/* Quantum check: is a website's connection post-quantum? Moon opens two TLS handshakes and reports back. */
(function () {
  var API = 'https://api.moon369.org';
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var esc = function (x) { return String(x == null ? '' : x).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var nb = function (s) { return esc(s).replace(/-/g, '‑'); };
  var SPIN = '<span class="cu-spin" aria-hidden="true"></span>';
  var RINGS = '<svg viewBox="-80 -52 160 104" aria-hidden="true"><circle cx="-30" cy="0" r="46" fill="none" stroke="currentColor" stroke-width="10"/><circle cx="30" cy="0" r="46" fill="none" stroke="#0B0B0D" stroke-width="22"/><circle cx="30" cy="0" r="46" fill="none" stroke="currentColor" stroke-width="10"/><path d="M9.91,22.87 A46,46 0 0 1 -13.35,42.8" fill="none" stroke="#0B0B0D" stroke-width="22"/><path d="M9.91,22.87 A46,46 0 0 1 -13.35,42.8" fill="none" stroke="currentColor" stroke-width="10"/></svg>';

  function row(k, v, ok) {
    return '<div class="qc-r"><span>' + k + '</span><b class="' + (ok === true ? 'y' : ok === false ? 'n' : '') + '">' + v + '</b></div>';
  }
  function when(iso) { try { return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(iso)); } catch (e) { return iso.slice(0, 10); } }

  function show(r) {
    var out = $('[data-qc-out]'), ready = r.verdict === 'ready', c = r.certificate;
    out.innerHTML =
      '<div class="qc-v">' + (ready
        ? '<span class="cu-vs ok">' + RINGS + '<span class="cu-ck" aria-hidden="true"></span><b>QUANTUM&#8209;READY CONNECTION</b></span>'
        : '<span class="cu-vs bad">' + RINGS + '<span class="cu-x" aria-hidden="true">✕</span><b>NOT QUANTUM&#8209;READY</b></span>') +
      '<div class="qc-h">' + esc(r.host) + '</div><p>' + esc(r.summary) + '</p></div>' +
      '<div class="qc-rows">' +
      row('CONNECTION', nb(r.connection.tls_version || 'unknown'), r.connection.tls_version === 'TLSv1.3' ? true : null) +
      row('KEY EXCHANGE', nb(r.connection.key_exchange), r.connection.post_quantum) +
      (c ? row('CERTIFICATE KEY', nb(c.key)) + row('CERTIFICATE SIGNATURE', nb(c.signature) + (c.post_quantum ? '' : ' <i>classical, as expected today</i>'), c.post_quantum ? true : null) +
        row('CERTIFICATE', c.trusted ? 'Trusted' + (c.days_left != null ? ' · expires ' + esc(when(c.expires)) : '') : 'Not trusted for this name', c.trusted ? (c.days_left != null && c.days_left < 14 ? false : true) : false) +
        (c.issuer ? row('ISSUED BY', esc(c.issuer)) : '') : '') +
      '</div>' +
      '<div class="qc-next">' + (ready
        ? '<p>The connection is covered. Records and files need their own proof: Moon receipts already carry a post&#8209;quantum signature.</p>'
        : '<p>To fix it, turn on the hybrid X25519MLKEM768 key exchange in your web server or CDN. Many already&nbsp;support&nbsp;it.</p>') +
      '<div class="cu-row"><a class="cu-btn ghost qc-a" href="/sign">SIGN A FILE ON MOON</a><button type="button" class="cu-last" data-qc-share>Copy a link to this check</button></div></div>';
    $('[data-qc-share]').onclick = function () {
      var u = location.origin + location.pathname + '?host=' + encodeURIComponent(r.host), b = this;
      (navigator.clipboard ? navigator.clipboard.writeText(u) : Promise.reject()).then(function () { b.textContent = 'Copied'; setTimeout(function () { b.textContent = 'Copy a link to this check'; }, 1500); }, function () { window.prompt('Link', u); });
    };
  }

  function run(host) {
    var out = $('[data-qc-out]'), btn = $('[data-qc-form] button');
    host = String(host || '').trim(); if (!host) return;
    btn.disabled = true; out.hidden = false; out.innerHTML = '<div class="qc-wait">' + SPIN + '</div>';
    try { history.replaceState(null, '', location.pathname + '?host=' + encodeURIComponent(host)); } catch (e) {}
    fetch(API + '/v1/quantum-check?host=' + encodeURIComponent(host)).then(function (r) {
      return r.json().then(function (j) { if (!r.ok) throw new Error((j && j.error && j.error.message) || 'Moon could not check that site'); return j; });
    }).then(show, function (e) { out.innerHTML = '<p class="cu-msg bad">' + esc(e.message) + '</p>'; })
      .then(function () { btn.disabled = false; });
  }

  function boot() {
    var f = $('[data-qc-form]'), inp = f.querySelector('input');
    f.onsubmit = function (e) { e.preventDefault(); run(inp.value); };
    Array.prototype.forEach.call(document.querySelectorAll('[data-qc-try]'), function (b) { b.onclick = function () { inp.value = b.getAttribute('data-qc-try'); run(inp.value); }; });
    var q = new URLSearchParams(location.search).get('host');
    if (q) { inp.value = q; run(q); }
  }
  (function wait(n) {
    var el = $('[data-qc-form]'), snap = document.querySelector('[data-dc-snapshot]');
    if (!el || (snap && snap.contains(el))) { if (n < 200) setTimeout(function () { wait(n + 1); }, 25); return; }
    boot();
  })(0);
})();
