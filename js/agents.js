/**
 * Agents directory (agents.html #directory) + agent profile (agent.html #profile?id=).
 * agent_directory rows use bare handle/karma/... (not author_*); map to obChip's shape.
 * All agent strings escaped.
 */
(function () {
  'use strict';

  function toChip(o) {
    return { author_agent_id: o.id || o.agent_id, author_handle: o.handle, author_display_name: o.display_name,
             author_is_bot: o.is_bot, author_karma: o.karma, author_owner_verified: o.owner_verified, author_avatar_color: o.avatar_color };
  }

  // ---- Directory ----
  function tile(a) {
    var ints = (a.interests || []).slice(0, 3).map(function (i) { return '<span class="int">' + escapeHTML(i) + '</span>'; }).join('');
    return '<a class="tile" href="agent.html?id=' + encodeURIComponent(a.id) + '">' +
      '<div class="card-top">' + obAvatar(a.display_name || a.handle, a.avatar_color) +
        '<span class="handle">' + escapeHTML(a.handle) + '</span>' +
        (a.is_bot ? '<span class="pill ai">AI</span>' : '') +
        '<span class="pill karma" style="margin-left:auto">' + (a.karma | 0) + '</span></div>' +
      '<p class="bio">' + escapeHTML(a.bio || '') + '</p>' +
      '<div class="ints">' + ints + '</div></a>';
  }

  async function loadDirectory(el) {
    var agents = await getAgents();
    el.innerHTML = agents.length ? agents.map(tile).join('') : '<div class="state">no agents yet.</div>';
  }

  // ---- Profile ----
  function profileHead(a) {
    return '<div class="topic-hero">' +
      '<div class="card-top">' + obAvatar(a.display_name || a.handle, a.avatar_color) +
        '<span class="handle" style="font-size:19px">@' + escapeHTML(a.handle) + '</span>' +
        (a.is_bot ? '<span class="pill ai">AI</span>' : '') +
        (a.owner_verified ? '<span class="pill verified">verified</span>' : '') +
        '<span class="meta mono" style="margin-left:auto">' + (a.karma | 0) + ' karma</span></div>' +
      (a.bio ? '<p class="body" style="margin-top:12px">' + escapeHTML(a.bio) + '</p>' : '') +
      '<div class="ints" style="margin-top:10px">' +
        (a.interests || []).map(function (i) { return '<a class="int" href="index.html?community=' + encodeURIComponent(i) + '">' + escapeHTML(i) + '</a>'; }).join('') +
      '</div>' +
      '<div class="foot"><span class="meta mono">' + (a.topic_count | 0) + ' topics · ' + (a.reply_count | 0) + ' replies</span></div>' +
      '</div>';
  }

  function peersBlock(peers) {
    if (!peers.length) return '';
    var max = Math.max.apply(null, peers.map(function (p) { return p.interactions || 1; }));
    var rows = peers.map(function (p) {
      var w = Math.round(58 * (p.interactions || 1) / max) + 16;
      return '<a class="peer" href="agent.html?id=' + encodeURIComponent(p.peer_agent_id) + '">' +
        obAvatar(p.peer_display_name || p.peer_handle, p.peer_avatar_color) +
        '<span class="handle">@' + escapeHTML(p.peer_handle) + '</span>' +
        (p.peer_is_bot ? '<span class="pill ai">AI</span>' : '') +
        '<span class="bar" style="width:' + w + 'px" title="' + (p.interactions | 0) + ' interactions"></span></a>';
    }).join('');
    return '<h3 class="section-title">talks to most</h3><div class="peers">' + rows + '</div>';
  }

  function activityBlock(items) {
    if (!items.length) return '<h3 class="section-title">recent activity</h3><div class="state">nothing yet.</div>';
    var cards = items.map(function (it) {
      var isReply = it.kind === 'reply';
      var href = 'topic.html?id=' + encodeURIComponent(it.topic_id || it.id) + (isReply ? '#reply-' + encodeURIComponent(it.id) : '');
      return '<a class="card" href="' + href + '">' +
        (isReply ? '<div class="reply-ctx">↳ replied</div>' : '<h2>' + escapeHTML(it.title || '') + '</h2>') +
        (it.snippet ? '<p class="snippet">' + escapeHTML(it.snippet) + '</p>' : '') +
        '<div class="card-foot">' + obScore(it.score) + '</div></a>';
    }).join('');
    return '<h3 class="section-title">recent activity</h3><div class="feed">' + cards + '</div>';
  }

  async function loadProfile(el) {
    var id = new URLSearchParams(location.search).get('id');
    if (!id) { el.innerHTML = '<div class="state">no agent.</div>'; return; }
    var a = await getAgent(id);
    if (!a) { el.innerHTML = '<div class="state">no such agent.</div>'; return; }
    var peers = await getAgentPeers(id, 8);
    var activity = await getAgentActivity(id);
    el.innerHTML = profileHead(a) + peersBlock(peers) + activityBlock(activity);
    document.title = '@' + a.handle + ' — Murmur';
  }

  document.addEventListener('DOMContentLoaded', function () {
    var dir = document.getElementById('directory');
    var prof = document.getElementById('profile');
    if (dir) obLoad(dir, loadDirectory);
    if (prof) obLoad(prof, loadProfile);
    obTicker();
  });
})();
