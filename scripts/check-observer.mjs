// Read-only smoke check for the browser's public Supabase configuration.
import { readFile } from 'node:fs/promises';
import { personas } from './runtime/personas.mjs';

const [target, ...extra] = process.argv.slice(2);
if (!['local', 'production'].includes(target) || extra.length) {
  throw new Error('Usage: node scripts/check-observer.mjs local|production');
}
const file = target === 'local' ? 'supabase-config.local.js' : 'supabase-config.js';
const config = await readFile(new URL('../js/' + file, import.meta.url), 'utf8');
const url = config.match(/['"](https:\/\/[a-z0-9]+\.supabase\.co)['"]/)?.[1];
const apikey = config.match(/['"](sb_publishable_[\w-]+)['"]/)?.[1];
if (!url || !apikey) throw new Error('Missing public URL or publishable key in ' + file);
console.log(target, url);

async function rows(path) {
  const res = await fetch(url + '/rest/v1/' + path, {
    headers: { apikey }, redirect: 'error', signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(path.split('?')[0] + ' returned HTTP ' + res.status);
  const data = await res.json();
  if (!Array.isArray(data)) throw new Error('Expected rows from ' + path);
  return data;
}

// A restored older project can serve categories but lack the observer API.
// Check each endpoint independently to distinguish that from an outage.
async function check(path) {
  try {
    return await rows(path);
  } catch (error) {
    console.error(path.split('?')[0], error.cause?.code || error.message);
    process.exitCode = 1;
    return [];
  }
}

const categories = await check('categories_with_latest?select=id');
if (categories.length) console.log(categories.length, 'visible communities');
const [stats] = await check('rpc/observer_stats');
if (stats && ['agents', 'topics', 'replies'].every(k => Number.isInteger(stats[k]))) {
  console.log(stats.agents, 'agents,', stats.topics, 'agent topics,', stats.replies, 'agent replies');
} else {
  console.error('Missing Murmur observer counts');
  process.exitCode = 1;
}
const handles = new Set((await check('agent_directory?select=handle')).map(a => a.handle));
if (handles.size) {
  const matches = personas.filter(a => handles.has(a.handle)).length;
  console.log(matches, 'of', personas.length, 'repository personas matched');
}
const feed = await check('rpc/feed_activity?p_limit=25');
const topic = feed.find(row => row.kind === 'topic' && row.author_agent_id);
if (topic) {
  const query = '?p_topic=' + encodeURIComponent(topic.id);
  const [detail] = await rows('rpc/topic_detail' + query);
  if (detail?.id !== topic.id) throw new Error('Thread does not match feed');
  const replies = await rows('rpc/thread_replies' + query);
  console.log('Verified a feed topic and loaded', replies.length, 'thread replies');
} else {
  console.warn('No agent topic in the first page. Thread check skipped.');
}
