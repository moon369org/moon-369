/* The moon's path across one local day, for Your Moon.
   window.MoonSky.day(startMs, endMs, lat, lng) samples the moon and sun every 5 minutes and finds
   moonrise, the highest point and moonset. window.MoonSky.mount(el, cfg) draws the sky view.
   Positions use the principal terms of the lunar theory (Meeus, Astronomical Algorithms, ch. 47)
   and a low-precision sun, with topocentric parallax and refraction: rise and set are good to a
   few minutes, which is all a picture of the sky needs. */
(function () {
  var PI = Math.PI, rad = PI / 180, E = rad * 23.4397;
  // Words go through MoonT when a page has a translator (the app does); otherwise they stay English.
  function T(s, v) { if (window.MoonT) return window.MoonT(s, v); return v ? s.replace(/\{(\w+)\}/g, function (m, k) { return v[k] != null ? v[k] : m; }) : s; }
  // Safari accepts ctx.filter but may ignore it, so test it by drawing (same check as the moons).
  var BLUR_OK = window.MoonPixels ? window.MoonPixels.blurOK : (function () {
    try { var c = document.createElement('canvas'); c.width = c.height = 20; var x = c.getContext('2d', { willReadFrequently: true });
      x.filter = 'blur(3px)'; x.fillStyle = '#fff'; x.fillRect(8, 8, 4, 4); return x.getImageData(3, 10, 1, 1).data[3] > 0; } catch (e) { return false; }
  })();
  var sin = Math.sin, cos = Math.cos, tan = Math.tan, asin = Math.asin, atan2 = Math.atan2;
  function days(ms) { return ms / 86400000 - 0.5 + 2440588 - 2451545; }
  function ra(l, b) { return atan2(sin(l) * cos(E) - tan(b) * sin(E), cos(l)); }
  function dec(l, b) { return asin(sin(b) * cos(E) + cos(b) * sin(E) * sin(l)); }
  function sidereal(d, lw) { return rad * (280.16 + 360.9856235 * d) - lw; }
  function altitude(H, phi, de) { return asin(sin(phi) * sin(de) + cos(phi) * cos(de) * cos(H)); }
  function azimuth(H, phi, de) { return atan2(sin(H), cos(H) * sin(phi) - tan(de) * cos(phi)); }   // from south, westward
  function refraction(h) { if (h < -0.0105) h = -0.0105; return 0.0002967 / tan(h + 0.00312536 / (h + 0.08901179)); }

  function moonCoords(d) {
    var Lp = rad * (218.3165 + 13.17639648 * d), D = rad * (297.8502 + 12.19074912 * d);
    var M = rad * (357.5291 + 0.98560028 * d), Mp = rad * (134.9634 + 13.06499295 * d), F = rad * (93.2721 + 13.22935024 * d);
    var l = Lp + rad * (6.289 * sin(Mp) + 1.274 * sin(2 * D - Mp) + 0.658 * sin(2 * D) + 0.214 * sin(2 * Mp) - 0.186 * sin(M) - 0.114 * sin(2 * F)
      + 0.059 * sin(2 * D - 2 * Mp) + 0.057 * sin(2 * D - M - Mp) + 0.053 * sin(2 * D + Mp) + 0.046 * sin(2 * D - M) - 0.041 * sin(M - Mp));
    var b = rad * (5.128 * sin(F) + 0.281 * sin(Mp + F) + 0.278 * sin(Mp - F) + 0.173 * sin(2 * D - F) + 0.055 * sin(2 * D - Mp + F) + 0.046 * sin(2 * D - Mp - F));
    var dist = 385001 - 20905 * cos(Mp) - 3699 * cos(2 * D - Mp) - 2956 * cos(2 * D);   // km
    return { ra: ra(l, b), dec: dec(l, b), dist: dist };
  }
  function sunCoords(d) {
    var M = rad * (357.5291 + 0.98560028 * d), C = rad * (1.9148 * sin(M) + 0.02 * sin(2 * M) + 0.0003 * sin(3 * M));
    var L = M + C + rad * 102.9372 + PI;
    return { ra: ra(L, 0), dec: dec(L, 0) };
  }
  /** Apparent altitude (degrees) of the moon's centre and its compass bearing (degrees from north). */
  function moonAt(ms, lat, lng) {
    var d = days(ms), c = moonCoords(d), phi = rad * lat, H = sidereal(d, rad * -lng) - c.ra;
    var h = altitude(H, phi, c.dec);
    h -= asin(6378.14 / c.dist) * cos(h);   // seen from the ground, not Earth's centre
    h += refraction(h);
    return { alt: h / rad, az: (azimuth(H, phi, c.dec) / rad + 180 + 360) % 360 };
  }
  function sunAlt(ms, lat, lng) {
    var d = days(ms), c = sunCoords(d), H = sidereal(d, rad * -lng) - c.ra;
    var h = altitude(H, rad * lat, c.dec);
    return (h + refraction(h)) / rad;
  }

  var RISE = -0.27;   // the moon's upper limb on the horizon: centre about one semidiameter below it
  function day(t0, t1, lat, lng) {
    var step = 5 * 60000, pts = [], rise = null, set = null, top = null;
    for (var t = t0; t <= t1 + 1; t += step) {
      var m = moonAt(t, lat, lng);
      pts.push({ t: t, alt: m.alt, az: m.az, sun: sunAlt(t, lat, lng) });
    }
    for (var i = 1; i < pts.length; i++) {
      var a = pts[i - 1], b = pts[i], fa = a.alt - RISE, fb = b.alt - RISE;
      if ((fa < 0) !== (fb < 0)) {
        var k = fa / (fa - fb), ev = { t: a.t + k * (b.t - a.t), az: a.az + k * (((b.az - a.az + 540) % 360) - 180) };
        if (fb > fa && !rise) rise = ev; else if (fb < fa && !set) set = ev;
      }
    }
    pts.forEach(function (p) { if (p.alt > RISE && (!top || p.alt > top.alt)) top = p; });
    return { pts: pts, rise: rise, set: set, top: top, always: !rise && !set ? (pts[0].alt > RISE ? 'up' : 'down') : null };
  }

  /** One whole pass of the moon, rise to set, around a moment: the pass it is in, else the next one.
      With no moment, the pass that overlaps the local day [t0, t1] the most. Crosses midnight when it must. */
  function pass(t0, t1, at, lat, lng) {
    var wide = day(t0 - 16 * 3600000, t1 + 16 * 3600000, lat, lng), p = wide.pts, segs = [], open = null;
    for (var i = 0; i < p.length; i++) {
      var up = p[i].alt > RISE;
      if (up && open === null) open = i;
      if ((!up || i === p.length - 1) && open !== null) { segs.push({ a: open, b: up ? i : i - 1 }); open = null; }
    }
    segs = segs.filter(function (sg) { return sg.a > 0 && sg.b < p.length - 1; });   // rose and set inside the samples
    var pick = null;
    if (at != null) {
      pick = segs.filter(function (sg) { return p[sg.a].t <= at && at <= p[sg.b].t; })[0] ||
        segs.filter(function (sg) { return p[sg.a].t > at; })[0] || segs[segs.length - 1] || null;
    } else {
      var best = 0;
      segs.forEach(function (sg) { var o = Math.min(t1, p[sg.b].t) - Math.max(t0, p[sg.a].t); if (o > best) { best = o; pick = sg; } });
    }
    if (!pick) { var d0 = day(t0, t1, lat, lng); d0.w0 = t0; d0.w1 = t1; return d0; }   // never rises, or never sets (far north and south)
    var r0 = p[pick.a].t, r1 = p[pick.b].t, pad = 45 * 60000;
    var w0 = Math.min(at != null ? at : r0, r0) - pad, w1 = Math.max(at != null ? at : r1, r1) + pad;
    var d = day(w0, w1, lat, lng);
    d.w0 = w0; d.w1 = w1;
    return d;
  }

  var DIRS = ['north', 'north-northeast', 'northeast', 'east-northeast', 'east', 'east-southeast', 'southeast', 'south-southeast',
    'south', 'south-southwest', 'southwest', 'west-southwest', 'west', 'west-northwest', 'northwest', 'north-northwest'];
  var SHORT = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  function compass(az, short) { var i = Math.round(((az % 360) + 360) % 360 / 22.5) % 16; return (short ? SHORT : DIRS)[i]; }

  /* The sky view: you stand facing the moon's side of the sky (south in the northern hemisphere,
     north in the southern), east and west to either side, and watch the moon cross along its real
     path. mount(el, cfg) draws it with a slider and a play button; cfg.onTime(t, m) reports the moment. */
  function mount(el, cfg) {
    var lat = cfg.lat, lng = cfg.lng, clock = cfg.clock, south = lat >= 0;
    var sky = pass(cfg.t0, cfg.t1, cfg.at, lat, lng), t0 = sky.w0, t1 = sky.w1, tag = cfg.dayTag || function () { return ''; };
    var at = cfg.at != null ? cfg.at : (sky.top ? sky.top.t : (t0 + t1) / 2), playing = null;
    // The real horizon: the land around you, once it has loaded. Until then the horizon is flat.
    var hor = null, vis = { rise: null, set: null };
    var landAt = function (az) { return hor && window.MoonHorizon ? window.MoonHorizon.at(hor, az) : 0; };
    // While the land loads, a light sweeps the horizon; when it arrives, the ridge rises into place.
    // The moon's path draws itself in when the view opens. anim() keeps frames coming until all of it settles.
    var born = performance.now(), landing = null, landT0 = 0, raf = 0;
    var ease = function (x) { x = Math.max(0, Math.min(1, x)); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; };
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    function anim() { if (raf || reduce) return; raf = requestAnimationFrame(function () { raf = 0; draw(); var n = performance.now(); if (landing === 'loading' || (landing === 'rising' && n - landT0 < 900) || n - born < 1300) anim(); }); }
    var hidden = function (p) { return p.alt <= RISE || p.alt < landAt(p.az) + RISE; };
    el.innerHTML =
      '<div class="sk-sky"><canvas aria-hidden="true"></canvas></div>' +
      '<div class="sk-hd" data-sk="hd" hidden><span>' + T('HORIZON DETAIL · 6× VERTICAL') + '</span><canvas aria-hidden="true"></canvas></div>' +
      '<div class="sk-scrub"><div class="sk-row"><span class="sk-now" data-sk="now"></span><button type="button" class="sk-play" data-sk="play" aria-pressed="false"></button></div>' +
      '<div class="sk-track"><div class="sk-bar"></div><div data-sk="ups"></div>' +
      '<input type="range" min="0" max="1440" step="1" aria-label="Time of day"></div>' +
      '<div class="sk-ticks" data-sk="ticks"></div></div>' +
      '<div class="sk-stats">' + ['RISE', 'HIGHEST', 'SET'].map(function (k, i) { return '<div><span class="sk-k">' + k + '</span><b data-sk="v' + i + '"></b><span class="sk-s" data-sk="s' + i + '"></span></div>'; }).join('') + '</div>';
    var q = function (k) { return el.querySelector('[data-sk="' + k + '"]'); };
    var cv = el.querySelector('canvas'), range = el.querySelector('input[type=range]');
    var span = t1 - t0, toV = function (t) { return Math.round((t - t0) / span * 1440); }, toT = function (v) { return t0 + v / 1440 * span; };
    // the parts of the day the moon is up, under the slider
    var ups = '', open = null;
    sky.pts.forEach(function (p, i) {
      var up = p.alt > RISE;
      if (up && open === null) open = p.t;
      if ((!up || i === sky.pts.length - 1) && open !== null) { ups += '<div class="sk-up" style="left:' + ((open - t0) / span * 100).toFixed(2) + '%;width:' + ((p.t - open) / span * 100).toFixed(2) + '%"></div>'; open = null; }
    });
    q('ups').innerHTML = ups;
    // whole-hour ticks across the window
    var narrowUI = el.clientWidth < 600, every = (t1 - t0) > 14 * 3600000 ? (narrowUI ? 6 : 3) : (narrowUI ? 3 : 2), ticks = '';
    for (var h = Math.ceil(t0 / 3600000) * 3600000; h <= t1; h += 3600000) {
      var lab = clock(h); if (+lab.slice(0, 2) % every || lab.slice(3) !== '00') continue;
      var pc = (h - t0) / span * 100; if (pc < 3 || pc > 97) continue;
      ticks += '<span style="left:' + pc.toFixed(2) + '%">' + lab + '</span>';
    }
    q('ticks').innerHTML = ticks;
    var PLAY = '<svg width="10" height="12" viewBox="0 0 10 12" aria-hidden="true"><path d="M0 0L10 6L0 12Z" fill="currentColor"/></svg><span class="sk-pl">' + T('PLAY') + '</span>',
      PAUSE = '<svg width="10" height="12" viewBox="0 0 10 12" aria-hidden="true"><path d="M0 0h3.5v12H0zM6.5 0H10v12H6.5z" fill="currentColor"/></svg><span class="sk-pl">' + T('PAUSE') + '</span>';
    q('play').innerHTML = PLAY;
    var setStat = function (i, ev, sub) { q('v' + i).textContent = ev ? clock(ev.t) : '—'; q('s' + i).textContent = ev ? sub : T(i === 1 ? 'not up' : 'not that day'); };
    function stats() {
      // With the land loaded, RISE and SET are when the moon clears the ridge and drops behind it; the sea-level times move to the second line.
      if (hor && (vis.rise || vis.set || sky.rise || sky.set)) {
        q('v0').textContent = vis.rise ? clock(vis.rise.t) : '—'; q('s0').textContent = vis.rise ? T('astronomical {t}', { t: sky.rise ? clock(sky.rise.t) : '—' }) + tag(vis.rise.t) : T('behind the land');
        q('v2').textContent = vis.set ? clock(vis.set.t) : '—'; q('s2').textContent = vis.set ? T('astronomical {t}', { t: sky.set ? clock(sky.set.t) : '—' }) + tag(vis.set.t) : T('behind the land');
      } else {
        setStat(0, sky.rise, sky.rise && T('in the {dir}', { dir: T(compass(sky.rise.az)) }) + tag(sky.rise.t));
        setStat(2, sky.set, sky.set && T('in the {dir}', { dir: T(compass(sky.set.az)) }) + tag(sky.set.t));
      }
      setStat(1, sky.top && sky.top.alt > 0 ? sky.top : null, sky.top && T('{deg}° up, {dir}', { deg: Math.round(sky.top.alt), dir: T(compass(sky.top.az)) }) + tag(sky.top.t));
    }
    stats();
    // When the moon clears the land and when it drops behind it: where its altitude crosses the land's at its bearing.
    function visible() {
      var r = null, st = null, p = sky.pts;
      for (var i = 1; i < p.length; i++) {
        var fa = p[i - 1].alt - RISE - landAt(p[i - 1].az), fb = p[i].alt - RISE - landAt(p[i].az);
        if ((fa < 0) !== (fb < 0)) {
          var k = fa / (fa - fb), ev = { t: p[i - 1].t + k * (p[i].t - p[i - 1].t), az: p[i - 1].az + k * (((p[i].az - p[i - 1].az + 540) % 360) - 180) };
          ev.alt = p[i - 1].alt + k * (p[i].alt - p[i - 1].alt);
          if (fb > fa && !r) r = ev; else if (fb < fa && r && !st) st = ev; else if (fb < fa && !r && !st) st = ev;
        }
      }
      return { rise: r, set: st };
    }
    if (window.MoonHorizon && lat != null && lng != null && !cfg.noTerrain) {
      landing = 'loading';
      window.MoonHorizon.profile(lat, lng, south).then(function (p) {
        if (!el.isConnected) return;
        hor = p; vis = visible(); stats(); landing = 'rising'; landT0 = performance.now(); draw(); anim();
      }).catch(function () { landing = null; draw(); });
    }
    var cx = cv.getContext('2d', (/Firefox\//.test(navigator.userAgent) ? { willReadFrequently: true } : undefined));
    function X(az, W, pad) { var a = south ? az : (az + 180) % 360; a = Math.max(15, Math.min(345, a)); return pad + (a - 15) / 330 * (W - pad * 2); }
    function draw() {
      var dpr = Math.min(2, window.devicePixelRatio || 1), W = Math.round(cv.clientWidth * dpr), H = Math.round(cv.clientHeight * dpr);
      if (!W || !H) return;
      if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
      var narrow = cv.clientWidth < 600, hz = H - 88 * dpr, pad = W * 0.04, top = H * 0.07;   // a fixed strip of ground for labels and the moon below the horizon
      var Y = function (alt) { return hz - (alt / 90) * (hz - top); };
      var m = moonAt(at, lat, lng), sun = sunAlt(at, lat, lng), dk = Math.max(0, Math.min(1, (sun + 12) / 12));
      var g = cx.createLinearGradient(0, 0, 0, hz);
      g.addColorStop(0, 'rgb(' + [11 + 14 * dk, 11 + 16 * dk, 13 + 22 * dk].map(Math.round) + ')');
      g.addColorStop(1, 'rgb(' + [20 + 40 * dk, 20 + 38 * dk, 24 + 40 * dk].map(Math.round) + ')');
      cx.fillStyle = g; cx.fillRect(0, 0, W, hz);
      var s = 7;
      for (var i = 0; i < (narrow ? 90 : 160); i++) {
        s = (s * 16807) % 2147483647; var sx = (s % 10000) / 10000 * W; s = (s * 16807) % 2147483647; var sy = (s % 10000) / 10000 * hz * 0.95; s = (s * 16807) % 2147483647;
        var sa = (0.1 + (s % 100) / 220) * (1 - dk); if (sa < 0.01) continue;
        cx.fillStyle = 'rgba(233,228,216,' + sa.toFixed(3) + ')'; cx.beginPath(); cx.arc(sx, sy, dpr * (0.5 + (s % 7) / 7), 0, 7); cx.fill();
      }
      cx.strokeStyle = 'rgba(233,228,216,.07)'; cx.lineWidth = dpr; cx.setLineDash([2 * dpr, 6 * dpr]);
      cx.font = (10 * dpr) + 'px "JetBrains Mono", monospace'; cx.textAlign = 'left';
      [30, 60].forEach(function (a) { cx.beginPath(); cx.moveTo(0, Y(a)); cx.lineTo(W, Y(a)); cx.stroke(); cx.fillStyle = 'rgba(138,139,143,.6)'; cx.fillText(a + '°', 8 * dpr, Y(a) - 6 * dpr); });
      cx.setLineDash([]);
      // The land, at true scale: a dark silhouette with a thin light rim, above the sky and below the moon.
      var land = null, now0 = performance.now(), rise = landing === 'rising' && !reduce ? ease((now0 - landT0) / 900) : 1;
      if (landing === 'rising' && rise >= 1) landing = 'done';
      if (hor) {
        land = new Path2D(); var n = 0;
        for (var rel = 15; rel <= 345; rel += 0.5) {
          var az = south ? rel : (rel + 180) % 360, x = X(az, W, pad), y = Y(Math.max(0, landAt(az)) * rise);
          if (!n++) land.moveTo(x, y); else land.lineTo(x, y);
        }
        var rim = new Path2D(land);
        land.lineTo(W, hz + 1); land.lineTo(0, hz + 1); land.closePath();
        var lg = cx.createLinearGradient(0, Y(15), 0, hz); lg.addColorStop(0, '#17181C'); lg.addColorStop(1, '#101114');
        cx.fillStyle = lg; cx.fill(land);
        cx.strokeStyle = 'rgba(233,228,216,.42)'; cx.lineWidth = 1 * dpr; cx.lineJoin = 'round'; cx.stroke(rim);
      }
      var intro = reduce ? 1 : ease((now0 - born) / 1300), upto = Math.ceil(sky.pts.length * intro);
      function path() {
        cx.beginPath(); var first = true, last = null;
        sky.pts.forEach(function (p, i) {
          if (i > upto) return;
          if (p.alt < -1) { first = true; return; }
          var x = X(p.az, W, pad), y = Y(Math.max(0, p.alt));
          if (first || (last !== null && Math.abs(x - last) > W * 0.3)) { cx.moveTo(x, y); first = false; } else cx.lineTo(x, y);
          last = x;
        });
      }
      if (land) { cx.strokeStyle = 'rgba(233,228,216,.22)'; cx.lineWidth = 2 * dpr; cx.lineCap = 'round'; cx.setLineDash([0.1, 7 * dpr]); path(); cx.stroke(); cx.setLineDash([]); }
      cx.save();
      if (land) { var above = new Path2D(); above.rect(0, 0, W, H); above.addPath(land); cx.clip(above, 'evenodd'); }
      cx.save();
      if (BLUR_OK) { cx.filter = 'blur(' + 8 * dpr + 'px)'; cx.strokeStyle = 'rgba(233,228,216,.35)'; cx.lineWidth = 10 * dpr; }
      else { cx.shadowColor = 'rgba(233,228,216,.55)'; cx.shadowBlur = 16 * dpr; cx.strokeStyle = 'rgba(233,228,216,.14)'; cx.lineWidth = 3 * dpr; }
      path(); cx.stroke(); cx.restore();
      cx.strokeStyle = 'rgba(233,228,216,.85)'; cx.lineWidth = 2 * dpr; cx.lineCap = 'round'; cx.setLineDash([0.1, 7 * dpr]); path(); cx.stroke(); cx.setLineDash([]);
      cx.restore();
      var gg = cx.createLinearGradient(0, hz, 0, H); gg.addColorStop(0, '#121316'); gg.addColorStop(1, '#0B0B0D');
      cx.fillStyle = gg; cx.fillRect(0, hz, W, H - hz);
      cx.strokeStyle = 'rgba(233,228,216,.5)'; cx.lineWidth = 1.2 * dpr; cx.beginPath(); cx.moveTo(0, hz); cx.lineTo(W, hz); cx.stroke();
      if (landing === 'loading' && !reduce) {
        // Reading the land: a light runs back and forth along the horizon, sending up faint range lines.
        var ph = (now0 - born) / 2400, sx = pad + (W - pad * 2) * (0.5 - 0.5 * Math.cos(ph * Math.PI * 2));
        var sw = cx.createRadialGradient(sx, hz, 0, sx, hz, W * 0.22);
        sw.addColorStop(0, 'rgba(233,228,216,.55)'); sw.addColorStop(0.25, 'rgba(233,228,216,.12)'); sw.addColorStop(1, 'rgba(233,228,216,0)');
        cx.save(); cx.translate(sx, hz); cx.scale(1, 0.35); cx.translate(-sx, -hz); cx.fillStyle = sw; cx.fillRect(0, hz - W * 0.22, W, W * 0.22); cx.restore();
        for (var j = -6; j <= 6; j++) {
          var lx = sx + j * 9 * dpr, h = (18 + 22 * Math.abs(Math.sin(j * 1.7 + ph * 9))) * dpr * (1 - Math.abs(j) / 7), al = 0.3 * (1 - Math.abs(j) / 7);
          var lg2 = cx.createLinearGradient(0, hz, 0, hz - h); lg2.addColorStop(0, 'rgba(233,228,216,' + al.toFixed(3) + ')'); lg2.addColorStop(1, 'rgba(233,228,216,0)');
          cx.fillStyle = lg2; cx.fillRect(lx - 0.6 * dpr, hz - h, 1.2 * dpr, h);
        }
        cx.save(); cx.fillStyle = 'rgba(138,139,143,' + (0.55 + 0.35 * Math.sin(ph * Math.PI * 4)).toFixed(3) + ')'; cx.font = (10 * dpr) + 'px "JetBrains Mono", monospace'; cx.textAlign = 'right';
        if (cx.letterSpacing !== undefined) cx.letterSpacing = (2.4 * dpr) + 'px';
        cx.fillText(T('READING THE LAND AROUND YOU'), W - pad, hz - 10 * dpr); cx.restore();
      }
      cx.fillStyle = '#8A8B8F'; cx.font = (11 * dpr) + 'px "JetBrains Mono", monospace'; cx.textAlign = 'center';
      var pts16 = [[0, 'N'], [45, 'NE'], [90, 'E'], [135, 'SE'], [180, 'S'], [225, 'SW'], [270, 'W'], [315, 'NW']];
      pts16.forEach(function (c) {
        var rel = south ? c[0] : (c[0] + 180) % 360; if (rel < 15 || rel > 345) return;
        if (narrow && c[1].length > 1 && !/^(SE|SW|NE|NW)$/.test(c[1])) return;
        if (narrow && (rel < 60 || rel > 300)) return;
        var x = X(c[0], W, pad); cx.fillRect(x - 0.5 * dpr, hz, dpr, 6 * dpr); cx.fillText(T(c[1]), x, hz + 22 * dpr);
      });
      function mark(ev, label, above) {
        if (!ev) return; var x = X(ev.az, W, pad), y = Y(Math.max(0, ev.alt || 0));
        cx.fillStyle = '#E9E4D8'; cx.beginPath(); cx.arc(x, y, 3.5 * dpr, 0, 7); cx.fill();
        cx.font = (11.5 * dpr) + 'px "JetBrains Mono", monospace'; cx.fillStyle = 'rgba(233,228,216,.9)';
        cx.textAlign = x < W * 0.15 ? 'left' : x > W * 0.85 ? 'right' : 'center';
        cx.fillText(label, x, above ? y - 16 * dpr : hz + 44 * dpr);
      }
      mark(sky.rise, T('RISE {t}', { t: sky.rise ? clock(sky.rise.t) : '' }));
      if (sky.top && sky.top.alt > 0) mark(sky.top, clock(sky.top.t) + ' · ' + Math.round(sky.top.alt) + '°', true);
      mark(sky.set, T('SET {t}', { t: sky.set ? clock(sky.set.t) : '' }));
      // Where the moon clears the land and where it drops behind it: a ring on the arc, labelled on the outside of the arc.
      function ridge(ev, l1, l2, side) {
        if (!ev) return; var x = X(ev.az, W, pad), y = Y(Math.max(0, ev.alt));
        cx.strokeStyle = '#E9E4D8'; cx.lineWidth = 1.5 * dpr; cx.beginPath(); cx.arc(x, y, 5 * dpr, 0, 7); cx.stroke();
        cx.font = (10.5 * dpr) + 'px "JetBrains Mono", monospace'; cx.fillStyle = 'rgba(233,228,216,.92)';
        var w = Math.max(cx.measureText(l1).width, cx.measureText(l2).width), gap = 10 * dpr;
        if (side < 0 && x - gap - w < 4 * dpr) side = 1; if (side > 0 && x + gap + w > W - 4 * dpr) side = -1;
        cx.textAlign = side < 0 ? 'right' : 'left';
        var tx = x + side * gap, ty = Math.max(28 * dpr, y - 12 * dpr);
        cx.fillText(l1, tx, ty - 13 * dpr); cx.fillText(l2, tx, ty);
      }
      if (hor) {
        ridge(vis.rise, T('CLEARS RIDGE'), vis.rise ? clock(vis.rise.t) : '', -1);
        ridge(vis.set, T('BEHIND RIDGE'), vis.set ? clock(vis.set.t) : '', 1);
      }
      var f = window.MoonPhase ? window.MoonPhase.fraction(at) : cfg.f;
      var behind = m.alt > RISE && hor && hidden(m);
      if (m.alt > RISE) {
        cx.save(); cx.globalAlpha = (behind ? 0.35 : 1) * ease((intro - 0.55) / 0.45);
        var mx = X(m.az, W, pad), my = Y(Math.max(0, m.alt)), r = (narrow ? 15 : 22) * dpr;
        var gl = cx.createRadialGradient(mx, my, r * 0.6, mx, my, r * 4);
        gl.addColorStop(0, 'rgba(233,228,216,' + (0.38 * (1 - dk * 0.6)).toFixed(3) + ')'); gl.addColorStop(1, 'rgba(233,228,216,0)');
        cx.fillStyle = gl; cx.beginPath(); cx.arc(mx, my, r * 4, 0, 7); cx.fill();
        cx.fillStyle = '#2A2B30'; cx.beginPath(); cx.arc(mx, my, r, 0, 7); cx.fill();
        // lit side: right while waxing in the northern hemisphere, mirrored in the southern (turned below)
        var k = Math.cos(f * 2 * PI), wax = f < 0.5;
        var lit = new Path2D('M0,' + -r + 'A' + r + ',' + r + ' 0 0 ' + (wax ? 1 : 0) + ' 0,' + r + 'A' + Math.abs(k * r) + ',' + r + ' 0 0 ' + ((k > 0) === wax ? 0 : 1) + ' 0,' + -r + 'Z');
        // Turn it the way it really sits in your sky: the lit side's angle from north, minus the
        // parallactic angle (how far north is tipped from straight up where you stand).
        var rot = 0;
        if (window.MoonPhase && window.MoonPhase.limbAngle) {
          var dd = days(at), mc = moonCoords(dd), H = sidereal(dd, rad * -lng) - mc.ra, phi = rad * lat;
          var qa = atan2(sin(H), tan(phi) * cos(mc.dec) - sin(mc.dec) * cos(H));
          var Z = window.MoonPhase.limbAngle(at) * rad - qa;
          var dir = atan2(-cos(Z), south ? -sin(Z) : sin(Z));   // east is on the left facing south, on the right facing north
          rot = wax ? dir : dir + PI;
        }
        cx.save(); cx.translate(mx, my); if (window.MoonPhase && window.MoonPhase.limbAngle) cx.rotate(rot); else if (!south) cx.scale(-1, 1);
        // The real face, as on the Now tab: the drawing is turned by `rot`, so the map turns back by rot
        // less the way the Moon's north points in your sky (the parallactic angle; flipped in the south).
        var north = window.MoonPhase && window.MoonPhase.limbAngle ? (south ? qa : PI + qa) : 0;
        var face = window.MoonFace ? window.MoonFace(f, (rot - north) / rad, Math.round(r * 2)) : null;
        if (face) cx.drawImage(face, -r, -r, r * 2, r * 2);
        else { if (BLUR_OK) cx.filter = 'blur(' + (0.8 * dpr) + 'px)'; cx.fillStyle = '#E9E4D8'; cx.fill(lit); }
        cx.restore();
        cx.restore();
      } else {
        var gx = X(m.az, W, pad);
        cx.strokeStyle = 'rgba(233,228,216,.35)'; cx.setLineDash([3 * dpr, 4 * dpr]); cx.lineWidth = 1.2 * dpr;
        cx.beginPath(); cx.arc(gx, hz + 70 * dpr, 10 * dpr, 0, 7); cx.stroke(); cx.setLineDash([]);
      }
      detail(dpr, pad);
      range.value = toV(at);
      // break only between the parts, so it wraps cleanly onto two lines on phones
      q('now').innerHTML = [clock(at), tag(at).replace(' · ', '').toUpperCase(), T(behind ? 'BEHIND THE LAND' : m.alt > RISE ? 'MOON UP' : 'BELOW THE HORIZON')]
        .filter(Boolean).map(function (x, i, all) { return '<span>' + x + (i < all.length - 1 ? ' ·' : '') + '</span>'; }).join(' ');
      if (cfg.onTime) cfg.onTime(at, m);
    }
    // Flat country: a thin strip under the chart shows the land 6 times taller, so its shape can be seen.
    function detail(dpr, pad) {
      var box = q('hd'); if (!box) return;
      var mx = 0; if (hor) for (var i = 0; i < hor.alt.length; i++) mx = Math.max(mx, hor.alt[i]);
      if (!hor || mx >= 3) { box.hidden = true; return; }
      box.hidden = false;
      var c2 = box.querySelector('canvas'), W = Math.round(c2.clientWidth * dpr), Hh = Math.round(c2.clientHeight * dpr); if (!W || !Hh) return;
      if (c2.width !== W || c2.height !== Hh) { c2.width = W; c2.height = Hh; }
      var g2 = c2.getContext('2d', (/Firefox\//.test(navigator.userAgent) ? { willReadFrequently: true } : undefined)), base = Hh - 4 * dpr, ppd = (cv.height - 88 * dpr - cv.height * 0.07) / 90 * 6;
      g2.clearRect(0, 0, W, Hh);
      var pth = new Path2D(), n = 0;
      for (var rel = 15; rel <= 345; rel += 0.5) {
        var az = south ? rel : (rel + 180) % 360, x = X(az, W, pad * W / cv.width), y = base - Math.max(0, landAt(az)) * ppd;
        if (!n++) pth.moveTo(x, Math.max(2 * dpr, y)); else pth.lineTo(x, Math.max(2 * dpr, y));
      }
      var rim = new Path2D(pth); pth.lineTo(W, base); pth.lineTo(0, base); pth.closePath();
      g2.fillStyle = '#16171A'; g2.fill(pth); g2.strokeStyle = 'rgba(233,228,216,.5)'; g2.lineWidth = dpr; g2.stroke(rim);
      g2.strokeStyle = 'rgba(233,228,216,.2)'; g2.beginPath(); g2.moveTo(0, base); g2.lineTo(W, base); g2.stroke();
    }
    function stop() { if (playing) { cancelAnimationFrame(playing.raf); playing = null; } q('play').setAttribute('aria-pressed', 'false'); q('play').innerHTML = PLAY; }
    range.addEventListener('input', function () { stop(); at = toT(+range.value); draw(); });
    q('play').addEventListener('click', function () {
      if (playing) { stop(); return; }
      if (window.moonTrack) window.moonTrack('Sky played', {});
      if (at >= t1 - 60000) at = t0;
      q('play').setAttribute('aria-pressed', 'true'); q('play').innerHTML = PAUSE;
      var last = performance.now();
      playing = { raf: 0 };
      (function tick(now) {
        at = Math.min(t1, at + (now - last) / 9000 * span); last = now;   // the whole pass in about nine seconds
        draw();
        if (at >= t1) { stop(); return; }
        if (playing) playing.raf = requestAnimationFrame(tick);
      })(last);
    });
    if (window.ResizeObserver) new ResizeObserver(function () { draw(); }).observe(cv);
    draw(); anim();
    return { stop: stop };
  }

  window.MoonSky = { day: day, pass: pass, moonAt: moonAt, sunAlt: sunAlt, compass: compass, mount: mount, distanceKm: function (ms) { return moonCoords(days(ms)).dist; } };
})();
