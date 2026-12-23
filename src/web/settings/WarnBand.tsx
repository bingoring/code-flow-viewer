// frontend-components §4: a part of the settings that could not be read: what failed, and the button that reads it again.
// What was read before stays drawn under it.
import { Icon } from "../flow/icons";
import { ReadFailed } from "../ReadFailed";

/** `at`: when the read failed (R323). `longLabel`: the button's words carry a workspace name, which has no end; they wrap (R229). */
export function WarnBand({ text, at, timeZone, retryText, longLabel = false, onRetry }: { text: string; at: number; timeZone?: string; retryText: string; longLabel?: boolean; onRetry(): void }) {
  return (
    <div className="warn-band">
      <Icon name="warning" />
      <p role="alert">
        <ReadFailed text={text} at={at} timeZone={timeZone} />
      </p>
      <button className={longLabel ? "secondary small long-label" : "secondary small"} type="button" onClick={onRetry}>
        {retryText}
      </button>
    </div>
  );
}
