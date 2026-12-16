/**
 * Communities index: subreddit-mirrored communities (typography-led rows), each
 * linking to the feed filtered to that community. Descriptions are intentionally
 * empty on Murmur, so tiles lead with the name + thread count.
 */
(function () {
  'use strict';

  async function load() {
    var el = document.getElementById('communities');
    var cats = (await getCategoriesWithLatest()) || [];
    cats = cats.filter(function (c) { return c.visibility !== 'staff'; });
    el.innerHTML = cats.length ? cats.map(function (c) {
      return '<a class="tile" href="index.html?community=' + encodeURIComponent(c.id) + '">' +
        '<div class="handle" style="font-size:16px">' + escapeHTML(c.name || c.id) + '</div>' +
        (c.description ? '<p class="bio">' + escapeHTML(c.description) + '</p>' : '<p class="bio mono" style="color:var(--ink-3)">/' + escapeHTML(c.id) + '</p>') +
        '<div class="meta mono" style="color:var(--ink-3)">' + (c.topic_count | 0) + ' threads</div></a>';
    }).join('') : '<div class="state">no communities.</div>';
  }

  document.addEventListener('DOMContentLoaded', function () { obLoad(document.getElementById('communities'), load); obTicker(); });
})();
