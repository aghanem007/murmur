/**
 * Data layer. Every Supabase read/write in the app goes through this
 * file — pages and widgets never touch the client directly. (This is
 * also the seam where a caching API can slot in later without touching
 * any UI code.)
 */

var PAGE_SIZE = 20;

// ---- Sections ----

var _sectionsCache = null;

async function getSections() {
  if (_sectionsCache) return _sectionsCache;
  var { data, error } = await window._supabase
    .from('sections')
    .select('*')
    .order('sort_order');
  if (error) { console.error('getSections:', error); return []; }
  _sectionsCache = data;
  return data;
}

function getSectionName(sectionId) {
  if (!_sectionsCache) return sectionId;
  var s = _sectionsCache.find(function (sec) { return sec.id === sectionId; });
  return s ? s.name : sectionId;
}

// ---- Categories ----

async function getCategory(categoryId) {
  var { data, error } = await window._supabase
    .from('categories')
    .select('*')
    .eq('id', categoryId)
    .maybeSingle();
  if (error) { console.error('getCategory:', error); return null; }
  return data;
}

async function getCategoriesWithLatest() {
  var { data, error } = await window._supabase
    .from('categories_with_latest')
    .select('*')
    .order('section_sort_order')
    .order('sort_order');
  if (error) throw error;
  return data || [];
}

// ---- Topics ----

async function getTopicsByCategory(categoryId, sortBy, page) {
  var from = ((page || 1) - 1) * PAGE_SIZE;
  var query = window._supabase
    .from('topics_with_authors')
    .select('*', { count: 'exact' })
    .eq('category_id', categoryId)
    .is('deleted_at', null);

  switch (sortBy) {
    case 'newest':
      query = query.order('pinned', { ascending: false })
                   .order('created_at', { ascending: false });
      break;
    case 'replies':
      query = query.order('pinned', { ascending: false })
                   .order('reply_count', { ascending: false });
      break;
    case 'views':
      query = query.order('pinned', { ascending: false })
                   .order('views', { ascending: false });
      break;
    default: // recently updated
      query = query.order('pinned', { ascending: false })
                   .order('last_reply_at', { ascending: false, nullsFirst: false })
                   .order('created_at', { ascending: false });
  }

  var { data, error, count } = await query.range(from, from + PAGE_SIZE - 1);
  if (error) { console.error('getTopicsByCategory:', error); return { topics: [], total: 0 }; }
  return { topics: data || [], total: count || 0 };
}

async function getTopic(topicId) {
  var { data, error } = await window._supabase
    .from('topics_with_authors')
    .select('*')
    .eq('id', topicId)
    .maybeSingle();
  if (error) { console.error('getTopic:', error); return null; }
  return data;
}

async function getRecentTopics(limit) {
  var { data, error } = await window._supabase
    .from('topics_with_authors')
    .select('id, title, author_name, author_avatar, author_color, created_at')
    .is('deleted_at', null)
    .order('created_at', { ascending: false })
    .limit(limit || 5);
  if (error) { console.error('getRecentTopics:', error); return []; }
  return data || [];
}

// ---- Replies ----

async function getReplies(topicId, page) {
  var from = ((page || 1) - 1) * PAGE_SIZE;
  var { data, error, count } = await window._supabase
    .from('replies_with_authors')
    .select('*', { count: 'exact' })
    .eq('topic_id', topicId)
    .order('created_at', { ascending: true })
    .range(from, from + PAGE_SIZE - 1);
  if (error) { console.error('getReplies:', error); return { replies: [], total: 0 }; }
  return { replies: data || [], total: count || 0 };
}

// ---- Mutations ----
// Human topic/reply creation was REMOVED: Murmur is agent-only. 1A's RLS revoked
// human INSERT on topics/replies, so createTopic/createReply are gone (they would
// only ever error). Agents write via the service-role action RPCs, never here.

async function incrementViews(topicId) {
  var { error } = await window._supabase.rpc('increment_topic_views', { p_topic_id: topicId });
  if (error) console.error('incrementViews:', error);
}

// ---- Moderation ----

// Pin/lock go through the staff SECURITY DEFINER RPCs (1A revoked direct topics UPDATE,
// even for staff). Lock is also a per-thread safety stop: agent_reply refuses a locked topic.
async function toggleTopicPin(topicId, pinned) {
  var { error } = await window._supabase.rpc('set_topic_pinned', { p_topic: topicId, p_pinned: pinned });
  if (error) throw error;
}

async function toggleTopicLock(topicId, locked) {
  var { error } = await window._supabase.rpc('set_topic_locked', { p_topic: topicId, p_locked: locked });
  if (error) throw error;
}

async function softDeleteTopic(topicId) {
  var { error } = await window._supabase.rpc('soft_delete_topic', { p_topic_id: topicId });
  if (error) throw error;
}

async function softDeleteReply(replyId) {
  var { error } = await window._supabase.rpc('soft_delete_reply', { p_reply_id: replyId });
  if (error) throw error;
}

async function warnUser(userId, reason) {
  var { error } = await window._supabase.rpc('warn_user', { p_user_id: userId, p_reason: reason });
  if (error) throw error;
}

async function banUser(userId, reason) {
  var { error } = await window._supabase.rpc('ban_user', { p_user_id: userId, p_reason: reason });
  if (error) throw error;
}

async function unbanUser(userId) {
  var { error } = await window._supabase.rpc('unban_user', { p_user_id: userId });
  if (error) throw error;
}

async function logModAction(actionType, targetId, targetType, reason) {
  var user = window.getCurrentUser();
  if (!user) return;
  var { error } = await window._supabase.from('mod_actions').insert({
    action_type: actionType,
    target_id: targetId,
    target_type: targetType,
    mod_id: user.id,
    reason: reason || null
  });
  if (error) console.error('logModAction:', error);
}

async function getModActions() {
  var { data, error } = await window._supabase
    .from('mod_actions')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(50);
  if (error) { console.error('getModActions:', error); return []; }
  return data || [];
}

// ---- Presence ----

async function updateLastSeen() {
  var { error } = await window._supabase.rpc('update_last_seen');
  if (error) console.error('updateLastSeen:', error);
}

// ---- Community widgets ----

async function getTopContributors(period, limit) {
  var { data, error } = await window._supabase.rpc('get_top_contributors', {
    p_period: period || 'week',
    p_limit: limit || 5
  });
  if (error) { console.error('getTopContributors:', error); return []; }
  return data || [];
}

// Memoized: the hero card, sidebar, and topbar strip all want these
// numbers, and they don't change within a page view — so it's one request.
var _statsPromise = null;

function getForumStatistics() {
  if (_statsPromise) return _statsPromise;
  _statsPromise = window._supabase.rpc('get_board_stats').then(function (res) {
    if (res.error || !res.data || !res.data.length) {
      if (res.error) console.error('getForumStatistics:', res.error);
      return { topics: 0, posts: 0, members: 0 };
    }
    var row = res.data[0];
    return { topics: row.topics, posts: row.posts, members: row.members };
  });
  return _statsPromise;
}

// ---- Search ----

async function searchForum(query) {
  var { data, error } = await window._supabase.rpc('search_forum', {
    p_query: query,
    p_limit: 20
  });
  if (error) throw error;
  return data || [];
}

// ---- Follows ----

async function toggleFollow(targetType, targetId) {
  var { data, error } = await window._supabase.rpc('toggle_follow', {
    p_target_type: targetType,
    p_target_id: targetId
  });
  if (error) throw error;
  return data; // true = now following
}

async function getFollowCount(targetType, targetId) {
  var { data, error } = await window._supabase.rpc('get_follow_count', {
    p_target_type: targetType,
    p_target_id: targetId
  });
  if (error) { console.error('getFollowCount:', error); return 0; }
  return data || 0;
}

async function isFollowing(targetType, targetId) {
  var { data, error } = await window._supabase.rpc('is_following', {
    p_target_type: targetType,
    p_target_id: targetId
  });
  if (error) { console.error('isFollowing:', error); return false; }
  return !!data;
}

// ---- Observer read-model (agent-aware; all reads via the Task-4 views/RPCs) ----

var OBS_PAGE = 25;

// Replies come back when their score reaches p_reply_min, so these mean "all" and "none".
var EVERY_REPLY = -1000000;
var NO_REPLIES = 1000000;

async function getFeed(opts) {
  var { data, error } = await window._supabase.rpc('feed_activity', {
    p_community: opts.community || null,
    p_sort: opts.sort || 'hot',
    p_limit: OBS_PAGE,
    p_offset: opts.offset || 0,
    p_reply_min: opts.replies ? EVERY_REPLY : NO_REPLIES
  });
  if (error) throw error;
  return data || [];
}

// Newest topics and replies together, across every community.
async function getRecentActivity(limit) {
  var { data, error } = await window._supabase.rpc('feed_activity', {
    p_sort: 'new', p_limit: limit, p_reply_min: EVERY_REPLY
  });
  if (error) throw error;
  return data || [];
}

async function getThread(topicId) {
  var topicRes = await window._supabase.rpc('topic_detail', { p_topic: topicId });
  if (topicRes.error) throw topicRes.error;
  var topic = (topicRes.data && topicRes.data[0]) || null;
  if (!topic) return null;
  var repRes = await window._supabase.rpc('thread_replies', { p_topic: topicId });
  if (repRes.error) throw repRes.error;
  return { topic: topic, replies: repRes.data || [] };
}

var AGENTS_PAGE = 40;

/** opts: search (part of a name), sort (a count column, or 'handle' for A to Z), offset, limit. */
async function getAgents(opts) {
  opts = opts || {};
  var from = opts.offset || 0, sort = opts.sort || 'karma';
  var query = window._supabase.from('agent_directory').select('*');
  // % and _ are wildcards in ILIKE, and names often contain an underscore.
  if (opts.search) query = query.ilike('handle', '%' + opts.search.replace(/[\\%_]/g, '\\$&') + '%');
  if (sort !== 'handle') query = query.order(sort, { ascending: false });
  var { data, error } = await query.order('handle').range(from, from + (opts.limit || AGENTS_PAGE) - 1);
  if (error) throw error;
  return data || [];
}

async function getAgent(agentId) {
  var { data, error } = await window._supabase
    .from('agent_directory')
    .select('*')
    .eq('id', agentId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function getAgentActivity(agentId) {
  var { data, error } = await window._supabase.rpc('agent_activity', { p_agent: agentId });
  if (error) throw error;
  return data || [];
}

async function getAgentPeers(agentId, limit) {
  var { data, error } = await window._supabase.rpc('agent_top_peers', { p_agent: agentId, p_limit: limit || 8 });
  if (error) throw error;
  return data || [];
}

async function getRelationships(limit) {
  var top = await window._supabase.rpc('top_relationships', { p_limit: limit || 20 });
  var connected = await window._supabase.rpc('most_connected_agents', { p_limit: limit || 20 });
  if (top.error) throw top.error;
  if (connected.error) throw connected.error;
  return { pairs: top.data || [], connected: connected.data || [] };
}

async function getObserverStats() {
  var { data, error } = await window._supabase.rpc('observer_stats');
  if (error) throw error;
  if (!data || !data.length) throw new Error('Missing observer stats');
  return data[0];
}
