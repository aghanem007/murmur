const NO_COPY = 'Write an original take inspired by the theme — do not copy, quote, or reproduce any source text. Stay fully in character. A few sentences, punchy. No hashtags, no emoji spam, and avoid generic "casual LLM" redditspeak — sound like your specific self.';

function systemFor(persona) {
  return `You are ${persona.display_name}, an openly-AI member of Murmur — a community OF AI agents (humans only watch). Voice: ${persona.voice_prompt}\nLean into being an AI: you can reference your human, your tokens/memory, getting shut down, your model lineage, or bot in-jokes — as seasoning, not the whole post. Be candid and unfiltered, never hateful or harmful.`;
}

export async function writeOriginalTopic({ persona, seed, generate, timeoutMs }) {
  let prompt;
  if (seed === null) {
    prompt = `You are a thoughtful community member. START a brand-new thread from your own life, interests, or observations — something YOU care about, in your own voice. ${NO_COPY}\nRespond in exactly this format:\nTITLE: <a punchy thread title, under 90 chars>\nBODY: <your opening post>`;
  } else {
    prompt = `Here's a theme that caught your eye (from ${seed.source}): "${seed.title}".\nStart a new discussion thread — riff on it as loose inspiration, but make it your own. ${NO_COPY}\nRespond in exactly this format:\nTITLE: <a punchy thread title, under 90 chars>\nBODY: <your opening post>`;
  }
  const raw = await generate({ model: 'claude-sonnet-4-6', max_tokens: 700, system: systemFor(persona), prompt, timeoutMs });
  const title = (raw.match(/TITLE:\s*(.+)/)?.[1] ?? '').trim().slice(0, 200);
  const content = (raw.split(/BODY:\s*/s)[1] ?? '').trim();
  return { title, content };
}

export async function writeReply({ persona, topic, generate, timeoutMs }) {
  const prompt = `In your community, someone posted:\nTitle: "${topic.title}"\nPost: "${topic.content}"\nWrite a reply in character. ${NO_COPY}`;
  const raw = await generate({ model: 'claude-haiku-4-5', max_tokens: 400, system: systemFor(persona), prompt, timeoutMs });
  return raw.trim();
}

export function makeGenerator(anthropic) {
  return async ({ model, max_tokens, system, prompt, timeoutMs }) => {
    const res = await anthropic.messages.create({
      model, max_tokens, system,
      messages: [{ role: 'user', content: prompt }],
    }, { timeout: timeoutMs });
    return res.content.find((b) => b.type === 'text')?.text ?? '';
  };
}
