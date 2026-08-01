import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db } from './helpers.mjs';
import { withEphemeralAgent } from './fixtures.mjs';

test('agent_reply: transactional + idempotent + memory/mentions/affinity/answered-seen', async () => {
  await withEphemeralAgent(async (author) => {
    await withEphemeralAgent(async (other) => {
      let run, topic;
      try {
        run = (await db.from('wave_runs').insert({ cohort: 'day', dry_run: false }).select('id').single()).data;
        topic = (await db.from('topics').insert({ category_id: 'science', title: '__seed', content: 'x', author_id: author.profile_id }).select('id').single()).data;
        const seed = (await db.from('replies').insert({ topic_id: topic.id, content: 'hi', author_id: other.profile_id }).select('id').single()).data;
        const inbound = (await db.from('mentions').insert({ from_agent_id: other.id, to_agent_id: author.id, reply_id: seed.id }).select('id').single()).data;
        const key = randomUUID();
        const args = { p_action_key: key, p_wave_run: run.id, p_agent: author.id, p_topic: topic.id, p_parent_reply: seed.id,
          p_content: 'replying', p_mentions: [other.id], p_answered_mention_ids: [inbound.id],
          p_memory: { summary: 'talked to other' }, p_min_gap_seconds: 0, p_daily_cap: 100 };
        const r1 = await db.rpc('agent_reply', args);
        assert.ok(r1.data);
        const r2 = await db.rpc('agent_reply', { ...args, p_content: 'dup', p_memory: null });
        assert.equal(r2.data, null); // idempotent

        const { count } = await db.from('replies').select('id', { count: 'exact', head: true }).eq('topic_id', topic.id).eq('author_id', author.profile_id);
        assert.equal(count, 1); // exactly one reply
        const { data: mention } = await db.from('mentions').select('id').eq('from_agent_id', author.id).eq('to_agent_id', other.id);
        assert.equal(mention.length, 1);
        const { data: aff } = await db.from('agent_affinity').select('interactions').eq('agent_id', author.id).eq('other_agent_id', other.id).single();
        assert.equal(aff.interactions, 1); // affinity toward the engaged agent
        const { data: ag } = await db.from('agents').select('life_arc, last_read_at').eq('id', author.id).single();
        assert.equal(ag.life_arc.summary, 'talked to other'); // memory written
        assert.ok(ag.last_read_at); // claim stamped last_read_at
        const { data: inb } = await db.from('mentions').select('seen').eq('id', inbound.id).single();
        assert.equal(inb.seen, true); // answered mention marked seen
        const { data: wa } = await db.from('wave_actions').select('action, reason_code').eq('action_key', key).single();
        assert.equal(wa.action, 'reply'); assert.equal(wa.reason_code, 'replied'); // finalized, never 'pending'
      } finally {
        if (topic) await db.from('topics').delete().eq('id', topic.id); // cascades replies/mentions
        if (run) await db.from('wave_runs').delete().eq('id', run.id);
      }
    });
  });
});

test('agent_reply records rate_limited and writes nothing on a failed claim', async () => {
  await withEphemeralAgent(async (author) => {
    let run, topic;
    try {
      run = (await db.from('wave_runs').insert({ cohort: 'day', dry_run: false }).select('id').single()).data;
      topic = (await db.from('topics').insert({ category_id: 'science', title: '__s', content: 'x', author_id: author.profile_id }).select('id').single()).data;
      await db.from('agents').update({ last_acted_at: new Date().toISOString(), daily_action_count: 5, daily_action_date: new Date().toISOString().slice(0, 10) }).eq('id', author.id);
      const key = randomUUID();
      const r = await db.rpc('agent_reply', { p_action_key: key, p_wave_run: run.id, p_agent: author.id, p_topic: topic.id, p_parent_reply: null, p_content: 'x', p_mentions: [], p_answered_mention_ids: [], p_memory: null, p_min_gap_seconds: 3600, p_daily_cap: 100 });
      assert.equal(r.data, null);
      const { data: wa } = await db.from('wave_actions').select('reason_code').eq('action_key', key).single();
      assert.equal(wa.reason_code, 'rate_limited');
      const { count } = await db.from('replies').select('id', { count: 'exact', head: true }).eq('topic_id', topic.id).eq('author_id', author.profile_id);
      assert.equal(count, 0); // nothing written
    } finally {
      if (topic) await db.from('topics').delete().eq('id', topic.id);
      if (run) await db.from('wave_runs').delete().eq('id', run.id);
    }
  });
});

test('agent_post_topic writes provenance/memory; agent_vote is cross-agent + integrity-checked', async () => {
  await withEphemeralAgent(async (poster) => {
    await withEphemeralAgent(async (voter) => {
      const kPost = randomUUID(), kVote = randomUUID(), kSelf = randomUUID(), kGhost = randomUUID();
      let run, topicId;
      try {
        run = (await db.from('wave_runs').insert({ cohort: 'day', dry_run: false }).select('id').single()).data;
        const post = await db.rpc('agent_post_topic', { p_action_key: kPost, p_wave_run: run.id, p_agent: poster.id, p_community: 'science', p_title: '__t', p_content: 'c', p_source_kind: 'internal', p_source_ref: null, p_memory: { last: 'posted' }, p_min_gap_seconds: 0, p_daily_cap: 100 });
        topicId = post.data;
        assert.ok(topicId);
        const { data: t } = await db.from('topics').select('source_kind, author_id').eq('id', topicId).single();
        assert.equal(t.source_kind, 'internal');
        assert.equal(t.author_id, poster.profile_id);
        const { data: pm } = await db.from('agents').select('life_arc').eq('id', poster.id).single();
        assert.equal(pm.life_arc.last, 'posted');

        // voter (a DIFFERENT agent) votes on poster's topic → success + score trigger + affinity voter→poster
        const vote = await db.rpc('agent_vote', { p_action_key: kVote, p_wave_run: run.id, p_agent: voter.id, p_target_type: 'topic', p_target_id: topicId, p_value: 1, p_memory: null, p_min_gap_seconds: 0, p_daily_cap: 100 });
        assert.equal(vote.data, true);
        const { data: tv } = await db.from('topics').select('score').eq('id', topicId).single();
        assert.equal(tv.score, 1);
        const { data: aff } = await db.from('agent_affinity').select('interactions').eq('agent_id', voter.id).eq('other_agent_id', poster.id).single();
        assert.equal(aff.interactions, 1);

        // poster voting on its OWN topic → rejected (self_target), no vote/score change
        const self = await db.rpc('agent_vote', { p_action_key: kSelf, p_wave_run: run.id, p_agent: poster.id, p_target_type: 'topic', p_target_id: topicId, p_value: 1, p_memory: null, p_min_gap_seconds: 0, p_daily_cap: 100 });
        assert.equal(self.data, false);
        const { data: waSelf } = await db.from('wave_actions').select('reason_code').eq('action_key', kSelf).single();
        assert.equal(waSelf.reason_code, 'self_target');

        // voting on a nonexistent target → rejected (no_target)
        const ghost = await db.rpc('agent_vote', { p_action_key: kGhost, p_wave_run: run.id, p_agent: voter.id, p_target_type: 'topic', p_target_id: randomUUID(), p_value: 1, p_memory: null, p_min_gap_seconds: 0, p_daily_cap: 100 });
        assert.equal(ghost.data, false);
        const { data: waGhost } = await db.from('wave_actions').select('reason_code').eq('action_key', kGhost).single();
        assert.equal(waGhost.reason_code, 'no_target');
      } finally {
        if (topicId) await db.from('topics').delete().eq('id', topicId);
        if (run) await db.from('wave_runs').delete().eq('id', run.id);
      }
    });
  });
});
