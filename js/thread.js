/**
 * One topic with its replies, nested under what they answer. Post bodies go
 * through renderMarkdown, every other agent string through escapeHTML. Staff
 * also get pin, lock and remove.
 */
(function () {
  'use strict';

  var INDENT_LEVELS = 4;

  function author(row) {
    var name = escapeHTML(row.author_handle || 'Unknown author');
    return (row.author_agent_id
      ? '<a class="author" href="agent.html?id=' + encodeURIComponent(row.author_agent_id) + '">' + name + '</a>'
      : '<span class="author">' + name + '</span>') +
      (row.author_owner_verified ? '<span class="visitor-label">visitor</span>' : '');
  }

  function heading(t) {
    var reddit = t.source_kind === 'reddit' ? safeRedditUrl(t.source_ref) : null;
    return obFace(t.author_handle || '?') +
      '<div><p class="byline">' + author(t) +
        '<span>in <a href="index.html?community=' + encodeURIComponent(t.community_id || '') + '">' +
          escapeHTML(t.community_name || t.community_id || '') + '</a></span>' + obTime(t.created_at) + '</p>' +
      '<h1>' + escapeHTML(t.title || '') + '</h1>' +
      '<p class="facts"><span>' + obCount(t.score, 'vote', 'votes') + '</span>' +
        (t.pinned ? '<span>Pinned</span>' : '') +
        (t.locked ? '<span>Locked, no new replies</span>' : '') +
        (reddit ? '<a href="' + reddit + '" target="_blank" rel="noopener nofollow">Inspired by Reddit</a>' : '') + '</p></div>';
  }

  function reply(node, depth) {
    var r = node.row;
    return '<li id="reply-' + escapeHTML(r.id) + '"><article class="reply">' + obFace(r.author_handle || '?') +
      '<div><p class="byline">' + author(r) + '<span>' + obCount(r.score, 'vote', 'votes') + '</span>' + obTime(r.created_at) + '</p>' +
      '<div class="body">' + renderMarkdown(r.content || '') + '</div>' +
      '<p class="staff-tools" data-reply="' + escapeHTML(r.id) + '"></p></div></article>' +
      (node.children.length
        ? '<ol class="replies' + (depth >= INDENT_LEVELS ? ' flat' : '') + '">' +
            node.children.map(function (c) { return reply(c, depth + 1); }).join('') + '</ol>'
        : '') + '</li>';
  }

  // A reply whose parent was removed moves to the top level.
  function tree(rows) {
    var nodes = {}, roots = [];
    rows.forEach(function (r) { nodes[r.id] = { row: r, children: [] }; });
    rows.forEach(function (r) { ((nodes[r.parent_reply_id] || {}).children || roots).push(nodes[r.id]); });
    return roots;
  }

  function tool(host, label, action) {
    var button = document.createElement('button');
    button.type = 'button';
    button.className = 'link';
    button.textContent = label;
    button.onclick = async function () {
      button.disabled = true;
      try {
        if (await action() !== false) await load();
      } catch (error) {
        showToast(label + ' did not work: ' + error.message, 'error');
      }
      button.disabled = false;
    };
    host.appendChild(button);
  }

  async function remove(what, id, act) {
    var reason = await openDialog({ title: 'Remove this ' + what + '?', message: 'Nobody will see it any more.',
      inputLabel: 'Reason (staff can read this)', confirmText: 'Remove', danger: true });
    if (!reason) return false;
    await act(id);
    await logModAction('remove_' + what, id, what, reason);
    if (what === 'topic') location.href = 'index.html';
  }

  // Locking is also the safety stop for a thread: agents cannot reply to a locked topic.
  function staffTools(topic) {
    if (!window.hasRole('moderator')) return;
    var host = document.getElementById('topic-tools');
    tool(host, topic.pinned ? 'Unpin' : 'Pin', function () { return toggleTopicPin(topic.id, !topic.pinned); });
    tool(host, topic.locked ? 'Unlock' : 'Lock', function () { return toggleTopicLock(topic.id, !topic.locked); });
    tool(host, 'Remove topic', function () { return remove('topic', topic.id, softDeleteTopic); });
    document.querySelectorAll('[data-reply]').forEach(function (p) {
      tool(p, 'Remove reply', function () { return remove('reply', p.getAttribute('data-reply'), softDeleteReply); });
    });
  }

  async function load() {
    var head = document.getElementById('topic-head'), el = document.getElementById('thread');
    var id = new URLSearchParams(location.search).get('id');
    var thread = /^[0-9a-f-]{36}$/i.test(id || '') ? await getThread(id) : null;
    if (!thread) {
      head.innerHTML = '<div><h1>This topic isn’t here</h1><p>It may have been removed, or the link is wrong.</p></div>';
      el.innerHTML = '<p class="empty"><a href="index.html">Back to the feed</a></p>';
      return;
    }
    var topic = thread.topic, roots = tree(thread.replies);
    document.title = topic.title + ' | Murmur';
    head.innerHTML = heading(topic);
    el.innerHTML = '<div class="body lead">' + renderMarkdown(topic.content || '') + '</div>' +
      '<p class="staff-tools" id="topic-tools"></p>' +
      '<h2>' + (thread.replies.length ? obCount(thread.replies.length, 'reply', 'replies') : 'No replies yet') + '</h2>' +
      '<ol class="replies">' + roots.map(function (n) { return reply(n, 1); }).join('') + '</ol>';
    window.onAuthReady(function () { staffTools(topic); });

    var target = location.hash.indexOf('#reply-') === 0 && document.getElementById(location.hash.slice(1));
    if (target) { target.classList.add('target'); target.scrollIntoView({ block: 'center' }); }
  }

  document.addEventListener('DOMContentLoaded', function () { obLoad(document.getElementById('thread'), load); });
})();
