/**
 * withDbTimeout attaches an abort signal to a Supabase query builder and awaits it.
 * This ensures no Supabase call outlives the wave lease.
 *
 * @param {Object} builder - A Supabase query builder (thenable with .abortSignal method)
 * @param {number} ms - Timeout in milliseconds
 * @returns {Promise<{data, error}>} The resolved result from the builder
 */
export async function withDbTimeout(builder, ms) {
  return await builder.abortSignal(AbortSignal.timeout(ms));
}
