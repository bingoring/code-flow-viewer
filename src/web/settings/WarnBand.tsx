// frontend-components §4: a part of the settings that could not be read: what failed, and the button that reads it again.
// What was read before stays drawn under it.
import { Icon } from "../flow/icons";

export function WarnBand({ text, retryText, onRetry }: { text: string; retryText: string; onRetry(): void }) {
  return (
    <div className="warn-band">
      <Icon name="warning" />
      <p role="alert">{text}</p>
      <button className="secondary small" type="button" onClick={onRetry}>
        {retryText}
      </button>
    </div>
  );
}
