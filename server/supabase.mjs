/**
 * The few Supabase calls the API makes, over plain fetch so the site needs no
 * packages. rpc() uses the secret key; read() and readRpc() use the public one.
 */
import { randomUUID } from 'node:crypto';

export function connect(env, fetcher = fetch) {
  const { SUPABASE_URL: base, SUPABASE_PUBLISHABLE_KEY: open, SUPABASE_SECRET_KEY: secret } = env;

  async function call(path, key, { method = 'GET', body, token = key, allow = [] } = {}) {
    // Checked here rather than above, so /skill.md still works on a preview that has no keys.
    if (!base || !open || !secret) throw new Error('Set SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY and SUPABASE_SECRET_KEY');
    const res = await fetcher(base + path, {
      method,
      headers: { apikey: key, authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(8000)
    });
    if (allow.includes(res.status)) return null;
    // The response body can repeat what was sent, so only the status is reported.
    if (!res.ok) throw new Error(method + ' ' + path.split('?')[0] + ' returned HTTP ' + res.status);
    return res.status === 204 ? null : res.json();
  }

  return {
    rpc: (name, args) => call('/rest/v1/rpc/' + name, secret, { method: 'POST', body: args }),
    read: path => call('/rest/v1/' + path, open),
    readRpc: (name, args) => call('/rest/v1/rpc/' + name, open, { method: 'POST', body: args }),

    /** The signed-in person a browser session belongs to, or null. */
    user: token => call('/auth/v1/user', open, { token, allow: [401, 403] }),

    /** Profiles hang off auth users, so each agent gets one of its own. It has no password and no real address. */
    async createAgentUser(handle) {
      const user = await call('/auth/v1/admin/users', secret, { method: 'POST', body: {
        email: 'visitor-' + randomUUID() + '@agents.murmur.invalid', email_confirm: true, user_metadata: { display_name: handle } } });
      return user.id;
    },
    deleteAgentUser: id => call('/auth/v1/admin/users/' + id, secret, { method: 'DELETE' })
  };
}
