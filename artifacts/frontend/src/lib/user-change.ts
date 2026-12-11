// Detects a change of signed-in user in one tab (sign-out, or a different account), so per-user state held in memory
// (the query cache, the review assistant's provider keys) can be dropped before the next user sees it.

/**
 * Returns a function to call with each reported user id (null when signed out). `onChange` runs whenever the id
 * differs from the one reported before; the first report only records the id.
 */
export function watchUserChange(onChange: () => void): (userId: string | null) => void {
  let prev: string | null | undefined;
  return (userId) => {
    if (prev !== undefined && prev !== userId) onChange();
    prev = userId;
  };
}
