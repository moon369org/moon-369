/* Moon pixels: read an image's pixels without reading them back out of a canvas.
   Firefox's fingerprinting protection (and Tor, Brave and others) scrambles or blanks canvas
   read-back, which would garble the moon's surface and the terrain. Where read-back is honest we
   use it (fast, no extra download); where it isn't, we decode the PNG ourselves.
   window.MoonPixels.readOK            true when canvas read-back returns what was drawn
   window.MoonPixels.png(url, opts)    Promise<{ w, h, ch, px }>: 8-bit pixels, ch channels each (1 gray, 3 RGB, 4 RGBA)
   window.MoonPixels.blurOK            true when canvas blur filters really draw */
(function () {
  if (typeof window === 'undefined' || window.MoonPixels) return;

  // Draw a known pattern and read it back. Any change means read-back can't be trusted.
  var readOK = (function () {
    try {
      var cv = document.createElement('canvas'); cv.width = cv.height = 8;
      var c = cv.getContext('2d', { willReadFrequently: true });
      for (var i = 0; i < 64; i++) { c.fillStyle = 'rgb(' + (i * 4) + ',' + (255 - i * 3) + ',' + ((i * 37) % 256) + ')'; c.fillRect(i % 8, i >> 3, 1, 1); }
      var d = c.getImageData(0, 0, 8, 8).data;
      for (var j = 0; j < 64; j++) if (d[j * 4] !== j * 4 || d[j * 4 + 1] !== 255 - j * 3 || d[j * 4 + 2] !== (j * 37) % 256 || d[j * 4 + 3] !== 255) return false;
      return true;
    } catch (e) { return false; }
  })();

  // Safari (and every iPhone browser) accepts ctx.filter in some versions but doesn't draw it.
  var webkitOnly = /AppleWebKit/.test(navigator.userAgent) && !/Chrome|Chromium|Edg\//.test(navigator.userAgent);
  var blurOK = (function () {
    if (!readOK) return !webkitOnly;
    try {
      var cv = document.createElement('canvas'); cv.width = cv.height = 20;
      var c = cv.getContext('2d', { willReadFrequently: true });
      c.filter = 'blur(3px)'; c.fillStyle = '#fff'; c.fillRect(8, 8, 4, 4);
      return c.getImageData(3, 10, 1, 1).data[3] > 0;   // a blurred square leaks light 5px away
    } catch (e) { return false; }
  })();

  function inflate(bytes) {
    var ds = new DecompressionStream('deflate');
    var out = new Blob([bytes]).stream().pipeThrough(ds);
    return new Response(out).arrayBuffer().then(function (b) { return new Uint8Array(b); });
  }
  // A small PNG decoder: 8-bit gray, RGB, gray+alpha or RGBA, not interlaced (what Moon uses).
  function decodePNG(buf) {
    var b = new Uint8Array(buf), dv = new DataView(buf), p = 8, w = 0, h = 0, type = 0, parts = [], n = 0;
    if (b[0] !== 0x89 || b[1] !== 0x50) return Promise.reject(new Error('not a PNG'));
    while (p < b.length) {
      var len = dv.getUint32(p), t = String.fromCharCode(b[p + 4], b[p + 5], b[p + 6], b[p + 7]);
      if (t === 'IHDR') {
        w = dv.getUint32(p + 8); h = dv.getUint32(p + 12); type = b[p + 17];
        if (b[p + 16] !== 8 || b[p + 20] !== 0) return Promise.reject(new Error('unsupported PNG'));
      } else if (t === 'IDAT') { parts.push(b.subarray(p + 8, p + 8 + len)); n += len; }
      else if (t === 'IEND') break;
      p += 12 + len;
    }
    var ch = { 0: 1, 2: 3, 4: 2, 6: 4 }[type];
    if (!ch) return Promise.reject(new Error('unsupported PNG'));
    var z = new Uint8Array(n), o = 0;
    parts.forEach(function (x) { z.set(x, o); o += x.length; });
    return inflate(z).then(function (raw) {
      var stride = w * ch, px = new Uint8Array(stride * h), prev = new Uint8Array(stride);
      for (var y = 0, r = 0; y < h; y++) {
        var f = raw[r++], row = px.subarray(y * stride, (y + 1) * stride);
        for (var x = 0; x < stride; x++) {
          var v = raw[r++], a = x >= ch ? row[x - ch] : 0, up = prev[x], c = x >= ch ? prev[x - ch] : 0;
          if (f === 1) v += a; else if (f === 2) v += up; else if (f === 3) v += (a + up) >> 1;
          else if (f === 4) { var pa = Math.abs(up - c), pb = Math.abs(a - c), pc = Math.abs(a + up - 2 * c); v += pa <= pb && pa <= pc ? a : pb <= pc ? up : c; }
          row[x] = v & 255;
        }
        prev = row;
      }
      return { w: w, h: h, ch: ch, px: px };
    });
  }
  function png(url, opts) {
    return fetch(url, opts || {}).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.arrayBuffer(); }).then(decodePNG);
  }

  window.MoonPixels = { readOK: readOK, blurOK: blurOK, png: png, decodePNG: decodePNG };
})();
