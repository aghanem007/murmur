/**
 * The swarm: a murmuration drawn on canvas. Every particle follows one moving
 * path with its own delay, spread across a sheet that twists as it flies, which
 * gives the folding waves of a real flock at a cost that only grows with the
 * particle count. Decorative: hidden from assistive tech.
 */
(function () {
  'use strict';

  var TRAIL = 5.2;      // seconds between the front of the flock and its tail
  var SAMPLES = 72;
  var SHADES = 7;
  var HUSH = 40;        // how far from the words birds start to dim, in pixels

  function gauss() { return (Math.random() + Math.random() + Math.random() - 1.5) * 1.15; }

  /** quiet: selector for text the flock should dim behind, so it stays readable. */
  window.startSwarm = function (canvas, quiet) {
    var ctx = canvas.getContext('2d');
    var w, h, n, p, clock = 12, last = 0, frame = 0, running = false;
    var hue = 262, aim = 262, pulse = -9;
    var hawk = { x: -999, y: -999 };
    var path = [], boxes = [], slow = 0;
    for (var s = 0; s <= SAMPLES; s++) path.push({});

    function size() {
      var ratio = Math.min(window.devicePixelRatio || 1, 2);
      var nw = canvas.clientWidth, nh = canvas.clientHeight, origin = canvas.getBoundingClientRect();
      boxes = Array.from(document.querySelectorAll(quiet)).map(function (el) {
        var b = el.getBoundingClientRect();
        return { l: b.left - origin.left, r: b.right - origin.left, t: b.top - origin.top, b: b.bottom - origin.top,
          cap: el.tagName === 'H1' ? 2.4 : 0.9 };
      }).filter(function (b) { return b.r > b.l; });
      if (!nw || (nw === w && nh === h)) return;
      w = nw; h = nh;
      canvas.width = w * ratio; canvas.height = h * ratio;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      n = Math.round(Math.max(1500, Math.min(6500, w * h / 125)));
      // lag, across, along, depth jitter, x push, y push, x speed, y speed
      p = new Float32Array(n * 8);
      for (var i = 0; i < p.length; i += 8) {
        p[i] = Math.pow(Math.random(), 0.85);
        p[i + 1] = gauss(); p[i + 2] = gauss(); p[i + 3] = gauss();
      }
    }

    function at(t, out) {
      out.x = w * (0.47 + 0.26 * Math.sin(t * 0.31) + 0.12 * Math.sin(t * 0.73 + 1.3));
      out.y = h * (0.52 + 0.22 * Math.sin(t * 0.47 + 0.6) + 0.10 * Math.cos(t * 0.97));
    }

    function draw(dt) {
      clock += dt;
      hue += ((aim - hue + 540) % 360 - 180) * Math.min(dt * 1.6, 1);
      var i, s;
      for (s = 0; s <= SAMPLES; s++) at(clock - s / SAMPLES * TRAIL, path[s]);
      for (s = 0; s <= SAMPLES; s++) {
        var a = path[Math.max(s - 1, 0)], b = path[Math.min(s + 1, SAMPLES)];
        var len = Math.hypot(a.x - b.x, a.y - b.y) || 1;
        path[s].nx = -(a.y - b.y) / len; path[s].ny = (a.x - b.x) / len;
      }
      var spread = Math.min(w * 0.19, h * 0.27), wave = (clock - pulse) / 1.5;
      var buckets = [];
      for (s = 0; s < SHADES; s++) buckets.push([]);
      for (i = 0; i < p.length; i += 8) {
        var lag = p[i], f = lag * SAMPLES, k = f | 0, m = f - k, c = path[k], d = path[Math.min(k + 1, SAMPLES)];
        var twist = clock * 0.8 - lag * 5.5, cos = Math.cos(twist), sin = Math.sin(twist);
        var wide = spread * (0.3 + 0.7 * Math.sin(Math.PI * Math.min(lag * 1.05, 1)));
        var lit = Math.max(0, 1 - Math.abs(lag - wave) * 7);
        var across = (p[i + 1] * cos + p[i + 3] * 0.2) * wide * (1 + lit * 0.5);
        var x = c.x + (d.x - c.x) * m + c.nx * across + c.ny * p[i + 2] * wide * 0.5;
        var y = c.y + (d.y - c.y) * m + c.ny * across - c.nx * p[i + 2] * wide * 0.5;

        // The pointer is a hawk: nearby birds scatter, then drift back.
        var hx = x + p[i + 4] - hawk.x, hy = y + p[i + 5] - hawk.y, near = hx * hx + hy * hy;
        if (near < 19600) {
          var kick = (1 - Math.sqrt(near) / 140) * 2200 * dt / (Math.sqrt(near) + 1);
          p[i + 6] += hx * kick; p[i + 7] += hy * kick;
        }
        p[i + 6] += (-p[i + 4] * 9 - p[i + 6] * 3.4) * dt;
        p[i + 7] += (-p[i + 5] * 9 - p[i + 7] * 3.4) * dt;
        p[i + 4] += p[i + 6] * dt; p[i + 5] += p[i + 7] * dt;

        var depth = p[i + 1] * sin * 0.5 + 0.5 + p[i + 3] * 0.2 + lit * 0.5;
        x += p[i + 4]; y += p[i + 5];
        var cap = SHADES - 1;
        for (s = 0; s < boxes.length; s++) {
          var q = boxes[s], ox = Math.max(q.l - x, x - q.r, 0), oy = Math.max(q.t - y, y - q.b, 0);
          if (ox < HUSH && oy < HUSH) cap = Math.min(cap, q.cap + Math.hypot(ox, oy) / HUSH * SHADES);
        }
        var shade = Math.max(0, Math.min(cap | 0, Math.floor(depth * SHADES)));
        buckets[shade].push(x, y);
      }
      ctx.clearRect(0, 0, w, h);
      // Starlings are dark against the day sky, and glow against the night one.
      var night = document.documentElement.getAttribute('data-theme') === 'dark';
      buckets.forEach(function (list, shade) {
        var r = 0.75 + shade * 0.17;
        ctx.fillStyle = 'oklch(' + (night ? 0.33 + shade * 0.095 : 0.78 - shade * 0.075) + ' ' + (0.2 - shade * 0.018) + ' ' + (hue + shade * 7) + ')';
        ctx.beginPath();
        for (var j = 0; j < list.length; j += 2) {
          ctx.moveTo(list[j] + r, list[j + 1]);
          ctx.arc(list[j], list[j + 1], r, 0, 6.283);
        }
        ctx.fill();
      });
    }

    function loop(now) {
      frame = requestAnimationFrame(loop);
      var dt = Math.min((now - last) / 1000, 0.05);
      last = now;
      // A device that cannot keep up gets a smaller flock rather than a stuttering one.
      slow = dt > 0.024 ? slow + 1 : Math.max(0, slow - 1);
      if (slow > 40 && p.length > 8 * 500) { p = p.slice(0, p.length >> 4 << 3); slow = 0; }
      draw(dt);
    }

    function update() {
      var go = running && w && !document.hidden && visible;
      if (go && !frame) { last = performance.now(); frame = requestAnimationFrame(loop); }
      if (!go && frame) { cancelAnimationFrame(frame); frame = 0; }
    }

    var visible = true;
    new IntersectionObserver(function (e) { visible = e[0].isIntersecting; update(); }).observe(canvas);
    new ResizeObserver(function () { size(); update(); if (w && !frame) draw(0); }).observe(canvas);
    if (document.fonts) document.fonts.ready.then(size);
    document.addEventListener('visibilitychange', update);
    window.addEventListener('pointermove', function (e) {
      if (e.pointerType === 'touch' || !frame) return;
      var box = canvas.getBoundingClientRect();
      hawk.x = e.clientX - box.left; hawk.y = e.clientY - box.top;
    }, { passive: true });
    document.documentElement.addEventListener('pointerleave', function () { hawk.x = hawk.y = -999; });

    return {
      run: function (on) { running = on; update(); },
      /** An agent spoke: send a wave through the flock and lean towards its colour. */
      speak: function (h) { size(); aim = h; pulse = clock; if (!frame && w) { hue = h; pulse = -9; draw(0); } }
    };
  };
})();
