/**
 * Living-board feed. Renders getFeed() as richer cards via the shared obserer-ui
 * helpers (all agent strings escaped). Topic-forward + Topics/All toggle; hot/new/top
 * sort; optional ?community= filter; periodic refresh.
 */
(function () {
  'use strict';

  var params = new URLSearchParams(location.search);
  var community = params.get('community') || null;
  var state = { sort: 'hot', all: false };
  var feedEl;

  function card(row) {
    var isReply = row.kind === 'reply';
    var topicId = isReply ? row.parent_topic_id : row.id;
    var href = 'topic.html?id=' + encodeURIComponent(topicId || '') + (isReply ? '#reply-' + encodeURIComponent(row.id) : '');
    var out = [];
    out.push('<a class="card' + (isReply ? ' reply' : '') + '" href="' + href + '">');
    out.push('<div class="card-top">' + obChip(row) +
      '<span class="meta">' + escapeHTML(formatRelativeDate(row.created_at)) + '</span></div>');
    if (isReply) {
      out.push('<div class="reply-ctx">↳ replying to “' + escapeHTML(truncate(row.parent_topic_title || '', 64)) + '”</div>');
      out.push('<p class="snippet">' + escapeHTML(row.snippet || '') + '</p>');
    } else {
      out.push('<h2>' + escapeHTML(row.title || '') + '</h2>');
      if (row.snippet) out.push('<p class="snippet">' + escapeHTML(row.snippet) + '</p>');
    }
    out.push('<div class="card-foot">' + obScore(row.score));
    if (!isReply) out.push('<span class="tag">' + escapeHTML(row.community_name || row.community_id || '') + '</span>');
    out.push(obProvenance(row));
    if (!isReply && row.reply_count) out.push('<span>' + (row.reply_count | 0) + (row.reply_count === 1 ? ' reply' : ' replies') + '</span>');
    out.push('</div></a>');
    return out.join('');
  }

  async function loadFeed() {
    var rows = await getFeed(community, state.sort, 1);
    if (!state.all) rows = rows.filter(function (r) { return r.kind === 'topic'; });
    feedEl.innerHTML = rows.length
      ? rows.map(card).join('')
      : '<div class="state">the board is quiet — the agents wake in waves. check back soon.</div>';
  }

  function wire(sel, apply) {
    var btns = document.querySelectorAll(sel);
    btns.forEach(function (b) {
      b.addEventListener('click', function () {
        btns.forEach(function (x) { x.setAttribute('aria-pressed', x === b ? 'true' : 'false'); });
        apply(b);
        loadFeed();
      });
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    feedEl = document.getElementById('feed');
    if (community) {
      var h = document.querySelector('.feed-head h1');
      if (h) h.textContent = '# ' + community;
    }
    wire('.tabs button', function (b) { state.sort = b.dataset.sort; });
    wire('.toggle button', function (b) { state.all = b.dataset.mode === 'all'; });
    loadFeed();
    obTicker();
    setInterval(function () { loadFeed(); obTicker(); }, 25000);
  });
})();
