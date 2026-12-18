// R221: what the server says of itself (GET /api/status), with the run in progress as a link to its progress.
import type { StatusResponse } from "../../shared/api";
import { Icon } from "../flow/icons";
import { SERVER_FAILED_TEXT, SERVER_LOADING_TEXT, SERVER_RETRY_TEXT, serverRowsOf } from "./analyzer";
import type { Part } from "./data";

export function ServerSection({ status, timeZone, onRetry }: { status: Part<StatusResponse>; timeZone?: string; onRetry(): void }) {
  if (status.value === null && !status.failed) return <p>{SERVER_LOADING_TEXT}</p>;
  return (
    <>
      {status.failed && (
        <div className="warn-band">
          <Icon name="warning" />
          <p role="alert">{SERVER_FAILED_TEXT}</p>
          <button className="secondary small" type="button" onClick={onRetry}>
            {SERVER_RETRY_TEXT}
          </button>
        </div>
      )}
      {status.value !== null && (
        <dl className="server">
          {serverRowsOf(status.value, timeZone).map((row) => [
            <dt key={`${row.term}-t`}>{row.term}</dt>,
            <dd key={`${row.term}-d`} className={row.mono ? "mono" : undefined}>
              {row.href !== undefined ? <a href={row.href}>{row.value}</a> : row.value}
            </dd>,
          ])}
        </dl>
      )}
    </>
  );
}
