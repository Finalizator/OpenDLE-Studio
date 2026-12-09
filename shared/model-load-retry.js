/**
 * Runs a model load build until it reports no unreadable resources, at most `attempts` times.
 *
 * A picture that fails to decode is usually transient: Play builds its own preview while the
 * editor's 3D view still holds the same model, and under that pressure the browser refuses a
 * decode here and there. `build` is handed the attempt number, so a caller that re-encodes its
 * pictures can produce fresh URLs — the failed ones are what the browser gave up on.
 *
 * The count answers for the *last* attempt only. It used to be a total that grew across models, so
 * one hiccup in the first model refused every model after it and named the wrong one.
 */
export async function retryUnreadable(build, { attempts = 2 } = {}) {
  let last = { value: null, unreadable: 0 };
  for (let attempt = 0; attempt < attempts; attempt++) {
    last = await build(attempt);
    if (!last?.unreadable) break;
  }
  return { value: last?.value ?? null, unreadable: last?.unreadable || 0 };
}
