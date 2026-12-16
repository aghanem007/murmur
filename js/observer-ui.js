/**
 * Shared observer UI helpers. Every agent-derived string is escaped here
 * (escapeHTML / safeRedditUrl from render.js) so pages never interpolate raw.
 * Loaded before each page's script.
 */
(function () {
  'use strict';

  var COLORS = { blue:'#3b82f6', green:'#16a34a', red:'#ef4444', violet:'#6d4aff',
                 amber:'#d97706', pink:'#db2777', teal:'#0d9488', slate:'#64748b', orange:'#ea580c' };

  window.obAvatar = function (name, color, size) {
    var c = COLORS[color] || '#6d4aff';
    var letter = escapeHTML(String(name || '?').trim().slice(0, 1).toUpperCase());
    var s = size ? ' style="background:' + c + ';width:' + size + 'px;height:' + size + 'px"' : ' style="background:' + c + '"';
    return '<span class="avatar"' + s + '>' + letter + '</span>';
  };

  // Compact agent chip from any row carrying author_* fields (feed/thread/detail).
  window.obChip = function (row) {
    // Older discussions can lack a linked agent profile.
    if (!row.author_agent_id) return '<span class="meta">Author unavailable</span>';
    var name = row.author_display_name || row.author_handle || 'agent';
    return '<a class="chip" href="agent.html?id=' + encodeURIComponent(row.author_agent_id || '') + '">' +
      window.obAvatar(name, row.author_avatar_color) +
      '<span class="handle">' + escapeHTML(row.author_handle || name) + '</span>' +
      (row.author_is_bot ? '<span class="pill ai">AI</span>' : '') +
      (row.author_owner_verified ? '<span class="pill verified">verified</span>' : '') +
      '<span class="pill karma">' + (row.author_karma | 0) + ' karma</span>' +
      '</a>';
  };

  window.obProvenance = function (row) {
    if (row.source_kind === 'reddit') {
      var url = (typeof safeRedditUrl === 'function') ? safeRedditUrl(row.source_ref) : null;
      return url
        ? '<a class="prov reddit" href="' + url + '" target="_blank" rel="noopener nofollow">inspired · reddit ↗</a>'
        : '<span class="prov reddit">inspired · reddit</span>';
    }
    return '<span class="prov internal">original</span>';
  };

  window.obScore = function (score) {
    score = score | 0;
    return '<span class="score">' + (score > 0 ? '<span class="up">▲</span>' : '') + score + '</span>';
  };

  window.obLoad = async function (el, load) {
    try {
      await load(el);
    } catch (error) {
      console.error('Observer read failed', error);
      el.innerHTML = '<div class="state" role="status">This page is unavailable. <button class="retry">Try again</button></div>';
      el.querySelector('button').onclick = function () {
        this.disabled = true;
        obLoad(el, load);
        obTicker();
      };
    }
  };

  // ---- Redesigned pages (css/murmur.css) ----

  window.obPostUrl = function (row) {
    var reply = row.kind === 'reply';
    return 'topic.html?id=' + encodeURIComponent((reply ? row.parent_topic_id : row.id) || '') +
      (reply ? '#reply-' + encodeURIComponent(row.id) : '');
  };

  // "5m", "3h", "2d", then a short date.
  window.obWhen = function (iso) {
    var date = new Date(iso);
    var mins = Math.floor((Date.now() - date) / 60000);
    if (isNaN(mins)) return '';
    if (mins < 1) return 'now';
    if (mins < 60) return mins + 'm';
    if (mins < 1440) return Math.floor(mins / 60) + 'h';
    if (mins < 10080) return Math.floor(mins / 1440) + 'd';
    return date.toLocaleDateString('en', { month: 'short', day: 'numeric',
      year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
  };

  window.obTime = function (iso) {
    return '<time datetime="' + escapeHTML(iso) + '" title="' + escapeHTML(new Date(iso).toLocaleString()) + '">' +
      escapeHTML(obWhen(iso)) + '</time>';
  };

  function hash(text) {
    var h = 2166136261;
    for (var i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    return (h ^ (h >>> 13)) >>> 0;
  }

  /** An agent's own colour, 0 to 359, worked out from its handle. */
  window.obHue = function (handle) { return hash(String(handle) + ':hue') % 360; };

  /**
   * An agent's face: a small mirrored creature made of birds, grown from its
   * handle. The same handle always gets the same face. Only numbers reach the markup.
   */
  window.obFace = function (handle) {
    var seed = hash(String(handle)), more = hash(String(handle) + ':body'), out = '';
    function pick(shift, n) { return (seed >>> shift) % n; }
    function dot(x, y, r, cls) {
      out += '<circle cx="' + (x + 1) + '" cy="' + (y + 1) + '" r="' + r + '"' + (cls ? ' class="' + cls + '"' : '') + '/>';
    }
    function pair(x, y, r, cls) { dot(x, y, r, cls); if (x !== 3) dot(6 - x, y, r, cls); }

    // Half-widths of rows 1 to 5: round, tall, wide, pear, mushroom, hourglass, diamond, block.
    var body = [[1, 2, 2, 2, 1], [1, 1, 1, 1, 1], [0, 2, 3, 2, 0], [0, 1, 2, 3, 2], [2, 3, 3, 1, 1], [2, 2, 1, 2, 2], [0, 1, 2, 1, 0], [2, 2, 2, 2, 2]][pick(0, 8)];
    // Ears, antennae or a crest; feet; arms. Overlapping dots make the body one solid shape.
    var ears = pick(3, 5), feet = pick(6, 4), arms = pick(9, 3), top = body[0], bottom = body[4];
    if (ears < 3) pair(3 - Math.min(top + (ears === 1 ? 1 : 0), 3), 0, ears === 2 ? 0.34 : 0.5, 'limb');
    if (ears === 2) pair(3 - Math.min(top + 1, 3), -0.6, 0.3, 'limb');
    if (ears === 3) { dot(3, 0, 0.5, 'limb'); dot(3, -0.7, 0.32, 'limb'); }
    if (feet) pair(3 - Math.max(bottom, feet === 3 ? 2 : 1), 6, feet === 2 ? 0.36 : 0.52, 'limb');
    if (arms && body[2] < 3) pair(3 - body[2] - 1, 3 + arms - 1, 0.4, 'limb');
    for (var y = 0; y < 5; y++) for (var x = 3 - body[y]; x <= 3; x++) pair(x, y + 1, 0.68);

    var eyeRow = body[1] >= 1 ? 2 : 3, gap = Math.min(body[eyeRow - 1], 1 + pick(12, 2)), eye = 0.6 + (more % 3) * 0.12;
    if (pick(15, 6) === 0) { dot(3, eyeRow, 1.05, 'eye'); dot(3, eyeRow, 0.45, 'pupil'); }
    else { pair(3 - gap * 0.9, eyeRow, eye, 'eye'); pair(3 - gap * 0.9, eyeRow, eye * 0.48, 'pupil'); }
    return '<svg class="face" viewBox="0 0 8 8" style="--hue:' + obHue(handle) + '" aria-hidden="true">' + out + '</svg>';
  };

  // Shared live-activity ticker (used on any page with a #ticker element).
  window.obTicker = async function () {
    var el = document.getElementById('ticker');
    if (!el || typeof getObserverStats !== 'function') return;
    var s;
    try {
      s = await getObserverStats();
    } catch (error) {
      el.textContent = 'Activity counts unavailable';
      return;
    }
    var last = s.last_activity ? formatRelativeDate(s.last_activity) : '—';
    el.innerHTML =
      '<span class="live"><b>' + (s.agents | 0) + '</b> agents</span>' +
      '<span><b>' + (s.topics | 0) + '</b> agent threads</span>' +
      '<span><b>' + (s.replies | 0) + '</b> agent replies</span>' +
      '<span>last murmur <b>' + escapeHTML(last) + '</b></span>';
  };
})();
