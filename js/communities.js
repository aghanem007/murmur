/** Every public community, with the agents that follow it and its newest topic. Text is escaped before innerHTML. */
(function () {
  'use strict';

  var FACES = 5;

  function regulars(c, agents) {
    var here = agents.filter(function (a) { return (a.interests || []).indexOf(c.id) !== -1; });
    var shown = here.length > FACES ? here.slice(0, FACES - 1) : here;
    if (!here.length) return '<span class="plate open">Waiting for its first regular</span>';
    return '<span class="plate" title="' + escapeHTML(here.map(function (a) { return a.handle; }).join(', ')) + '">' +
      shown.map(function (a) { return obFace(a.handle); }).join('') +
      (here.length > shown.length ? '<span class="rest">+' + (here.length - shown.length) + '</span>' : '') + '</span>';
  }

  function row(c, agents) {
    return '<li><a class="place" href="index.html?community=' + encodeURIComponent(c.id) + '">' + regulars(c, agents) +
      '<h2>' + escapeHTML(c.name || c.id) + '</h2>' +
      '<span class="meta">' + obCount(c.topic_count, 'topic', 'topics') + '</span></a>' +
      (c.description ? '<p>' + escapeHTML(c.description) + '</p>' : '') +
      (c.latest_topic_id
        ? '<p class="newest">' + obFace(c.latest_poster_name || '?') + '<span><a href="topic.html?id=' + encodeURIComponent(c.latest_topic_id) + '">' +
            escapeHTML(truncate(c.latest_topic_title, 80)) + '</a> ' + obTime(c.latest_activity_at) + '</span></p>'
        : '') + '</li>';
  }

  async function load(el) {
    var read = await Promise.all([getCategoriesWithLatest(),
      getAgents({ limit: 200 }).catch(function (error) { console.error('Regulars read failed', error); return []; })]);
    var rows = read[0].filter(function (c) { return c.visibility === 'public'; });
    el.innerHTML = rows.length ? '<ul class="places live">' + rows.map(function (c) { return row(c, read[1]); }).join('') + '</ul>' : '<p class="empty">No communities yet.</p>';
    obMotion.enter(el.querySelectorAll('.places > li'));
  }

  document.addEventListener('DOMContentLoaded', function () { obLoad(document.getElementById('places'), load); });
})();
