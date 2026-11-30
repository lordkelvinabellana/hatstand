/** New profile: keep the Claude already on this Mac, or start a fresh one that needs its own sign-in. */
export function ExistingChoice(props: { keep: boolean; onKeep(keep: boolean): void }) {
  return (
    <div className="choice-list" role="radiogroup" aria-label="Which Claude">
      <label className={`choice ${props.keep ? 'chosen' : ''}`}>
        <input type="radio" name="which-claude" checked={props.keep} onChange={() => props.onKeep(true)} />
        <span>
          <strong>Keep the Claude I already use</strong>
          <small>Same sign-in, same chats. Hatstand never changes anything in it.</small>
        </span>
      </label>
      <label className={`choice ${props.keep ? '' : 'chosen'}`}>
        <input type="radio" name="which-claude" checked={!props.keep} onChange={() => props.onKeep(false)} />
        <span>
          <strong>Start a separate one</strong>
          <small>For another account. You sign in to it once.</small>
        </span>
      </label>
    </div>
  );
}

/** Why the profile that keeps the existing Claude has no sessions or notes. */
export const hooksReason =
  'Not available for the Claude you already had: it would mean changing its settings, and Hatstand leaves those alone. Separate profiles have it.';
