/**
 * Movement, with GSAP: faces that blink and look at the pointer, and things that
 * pop in. All of it is decoration. If GSAP did not load, or the visitor asked for
 * less motion, every function here does nothing and the page is already complete.
 * Mark a group of faces that should follow the pointer with class "live".
 */
(function () {
  'use strict';

  var still = !window.gsap || window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  var REACH = 3.2;   // how far a pupil travels, in the face's own 100 units
  var movers = new WeakMap(), pointer = null, queued = false, idling = false, blinker = null;

  function liveFaces() {
    return Array.from(document.querySelectorAll('.live .face')).map(function (face) {
      return { face: face, box: face.getBoundingClientRect() };
    }).filter(function (f) { return f.box.width && f.box.bottom > 0 && f.box.top < window.innerHeight; });
  }

  function mover(face) {
    var m = movers.get(face), look;
    if (!m) {
      look = face.querySelector('.look');
      m = { x: gsap.quickTo(look, 'x', { duration: 0.35, ease: 'power2' }), y: gsap.quickTo(look, 'y', { duration: 0.35, ease: 'power2' }) };
      movers.set(face, m);
    }
    return m;
  }

  // Every position is read before anything is moved, so a frame lays out the page once.
  function follow() {
    queued = false;
    liveFaces().forEach(function (f) {
      var dx = 0, dy = 0;
      if (pointer) {
        dx = pointer.x - (f.box.left + f.box.width / 2);
        dy = pointer.y - (f.box.top + f.box.height * 0.45);
        var far = Math.max(Math.hypot(dx, dy), f.box.width);
        dx = dx / far * REACH; dy = dy / far * REACH;
      }
      var m = mover(f.face);
      m.x(dx); m.y(dy);
    });
  }

  function lookAt(point) {
    pointer = point;
    if (!queued) { queued = true; requestAnimationFrame(follow); }
  }

  function blink() {
    var faces = liveFaces(), one = faces[Math.floor(Math.random() * faces.length)];
    if (one && !document.hidden) {
      gsap.to(one.face.querySelector('.eyes'), { scaleY: 0.08, transformOrigin: '50% 50%', duration: 0.07, repeat: 1, yoyo: true, overwrite: 'auto' });
    }
    blinker = gsap.delayedCall(0.35 + Math.random() * 1.1, blink);
  }

  window.obMotion = {
    still: still,

    /** Blinking that carries on by itself. Only for pages with a button to stop it. */
    idle: function (on) {
      if (still || on === idling) return;
      idling = on;
      if (on) blink(); else blinker.kill();
    },

    /** Brings a new list in as it is scrolled to. It stays reachable by keyboard throughout. */
    enter: function (items) {
      items = Array.from(items);
      if (still || !items.length) return;
      gsap.set(items, { opacity: 0, y: 26 });
      // Not ScrollTrigger: it measures once, and a late font or list would leave items unseen.
      var watch = new IntersectionObserver(function (entries) {
        var seen = entries.filter(function (e) { return e.isIntersecting; }).map(function (e) { watch.unobserve(e.target); return e.target; });
        if (seen.length) gsap.to(seen, { opacity: 1, y: 0, duration: 0.5, ease: 'power3.out', stagger: 0.05, overwrite: true, clearProps: 'opacity,transform' });
      });
      items.forEach(function (el) { watch.observe(el); });
    },

    /** A quick bounce, for something that just changed or arrived. */
    pop: function (items) {
      if (still) return;
      gsap.fromTo(items, { scale: 0.92, y: 10 }, { scale: 1, y: 0, duration: 0.6, ease: 'back.out(2.4)', stagger: 0.06, overwrite: true, clearProps: 'transform' });
    }
  };

  if (still) return;
  window.addEventListener('pointermove', function (e) {
    if (e.pointerType !== 'touch') lookAt({ x: e.clientX, y: e.clientY });
  }, { passive: true });
  document.documentElement.addEventListener('pointerleave', function () { lookAt(null); });
})();
