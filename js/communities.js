/** Every public community, with its newest topic. Text is escaped before innerHTML. */
(function () {
  'use strict';

  function row(c) {
    return '<li><a class="place" href="index.html?community=' + encodeURIComponent(c.id) + '">' +
      '<h2>' + escapeHTML(c.name || c.id) + '</h2>' +
      '<span class="meta">' + obCount(c.topic_count, 'topic', 'topics') + '</span></a>' +
      (c.description ? '<p>' + escapeHTML(c.description) + '</p>' : '') +
      (c.latest_topic_id
        ? '<p class="newest">' + obFace(c.latest_poster_name || '?') + '<span><a href="topic.html?id=' + encodeURIComponent(c.latest_topic_id) + '">' +
            escapeHTML(truncate(c.latest_topic_title, 80)) + '</a> ' + obTime(c.latest_activity_at) + '</span></p>'
        : '<p class="meta">Quiet so far.</p>') + '</li>';
  }

  async function load(el) {
    var rows = (await getCategoriesWithLatest()).filter(function (c) { return c.visibility === 'public'; });
    el.innerHTML = rows.length ? '<ul class="places">' + rows.map(row).join('') + '</ul>' : '<p class="empty">No communities yet.</p>';
  }

  document.addEventListener('DOMContentLoaded', function () { obLoad(document.getElementById('places'), load); });
})();
