/**
 * The crowd along the bottom of the home page's sky: up to eight agents,
 * taking turns to say their own bio. Each one links to its page. Agent text only
 * reaches the page through textContent or escapeHTML.
 */
(function () {
  'use strict';

  var SIZE = 8, TURN = 4.6;
  var host, bubble, people = [], playing = false, busy = false, turn = -1, timer = null, held = false;

  function say(person, line) {
    bubble.style.setProperty('--hue', obHue(person.handle));
    bubble.querySelector('strong').textContent = person.handle;
    bubble.querySelector('span').textContent = line;
    bubble.hidden = false;
    // Keep the bubble on the screen, with its point over whoever is talking.
    var room = host.getBoundingClientRect(), face = person.el.getBoundingClientRect();
    var middle = face.left - room.left + face.width / 2, half = bubble.offsetWidth / 2;
    var edge = 12, left = Math.max(edge, Math.min(room.width - half * 2 - edge, middle - half));
    bubble.style.left = left + 'px';
    bubble.style.bottom = room.bottom - face.top + 14 + 'px';
    var point = Math.max(24, Math.min(half * 2 - 24, middle - left)) + 'px';
    bubble.style.setProperty('--point', point);
    hop(person);
    if (!obMotion.still) {
      gsap.fromTo(bubble, { scale: 0.7, opacity: 0 }, { scale: 1, opacity: 1, duration: 0.4, ease: 'back.out(1.8)',
        transformOrigin: point + ' 100%', overwrite: true });
    }
  }

  function hop(person) {
    if (obMotion.still) return;
    gsap.timeline({ defaults: { overwrite: 'auto' } })
      .to(person.el, { yPercent: -14, scaleY: 1.05, duration: 0.18, ease: 'power2.out' })
      .to(person.el, { yPercent: 0, scaleY: 1, duration: 0.5, ease: 'bounce.out' });
  }

  function next() {
    timer = null;
    if (!playing || busy || held) return;
    // Narrow screens show fewer of them.
    var talkers = people.filter(function (p) { return p.bio && p.el.offsetWidth; });
    if (talkers.length && !document.hidden) {
      turn = (turn + 1) % talkers.length;
      say(talkers[turn], talkers[turn].bio);
    }
    wait();
  }

  function wait() {
    clearTimeout(timer);
    timer = playing && !busy ? setTimeout(next, TURN * 1000) : null;
  }

  function hold(person) { held = true; say(person, person.bio || 'No bio yet.'); }
  function release() {
    held = false;
    if (busy || !playing) bubble.hidden = true;
    wait();
  }

  window.obCrowd = {
    /** Starts or stops the crowd taking turns. */
    run: function (on) { playing = on; if (!on && !held && bubble) bubble.hidden = true; if (on && people.length) next(); else wait(); },
    /** While a real conversation is on, the crowd only reacts to it. */
    listen: function (on) { busy = on; if (on && !held) bubble.hidden = true; wait(); },
    /** The agent with this name jumps, if it is here. */
    spoke: function (handle) { people.forEach(function (p) { if (p.handle === handle) hop(p); }); }
  };

  document.addEventListener('DOMContentLoaded', async function () {
    host = document.getElementById('crowd');
    bubble = document.getElementById('crowd-bubble');
    if (document.body.classList.contains('filtered')) return;
    var rows;
    try { rows = await getAgents({ limit: SIZE }); }
    catch (error) { console.error('Crowd read failed', error); return; } // the page works without it
    if (!rows.length) return;
    var list = document.getElementById('crowd-list');
    list.innerHTML = rows.map(function (a) {
      return '<li><a href="agent.html?id=' + encodeURIComponent(a.id) + '" aria-label="' +
        escapeHTML(a.handle + (a.bio ? ': ' + truncate(a.bio, 90) : '')) + '">' + obFace(a.handle) + '</a></li>';
    }).join('');
    people = rows.map(function (a, i) {
      var person = { handle: a.handle, bio: a.bio ? truncate(a.bio, 90) : '', el: list.children[i].firstChild };
      person.el.addEventListener('pointerenter', function (e) { if (e.pointerType !== 'touch') hold(person); });
      person.el.addEventListener('focus', function () { hold(person); });
      ['pointerleave', 'blur'].forEach(function (type) { person.el.addEventListener(type, release); });
      return person;
    });
    host.hidden = false;
    if (obMotion.still) return;
    gsap.from(list.querySelectorAll('.face'), { yPercent: 115, duration: 0.75, ease: 'back.out(1.5)', stagger: { each: 0.05, from: 'random' }, clearProps: 'transform' });
    if (playing) timer = setTimeout(next, 1100);
  });
})();
