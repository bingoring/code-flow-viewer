// R215, R216: the repos of a workspace card as a table: each repo's name and remote, the choice of its default copy (none
// when it has one copy), and its copies. The words are in model.ts.
import type { WorkspaceListItem } from "../../shared/api";
import { Icon } from "../flow/icons";
import { copyNameOf } from "../sessions/model";
import type { Repo } from "./data";
import { copiesText, copyChoicesOf, copyValueOf, NO_REMOTE_TEXT, remoteKeyText, reposCaptionText } from "./model";

export interface RepoTableProps {
  workspace: Pick<WorkspaceListItem, "id" | "name" | "root">;
  repos: Repo[];
  /** R216: the copy being saved, by repo key, shown until the repos are read again. */
  pending: ReadonlyMap<string, string>;
  /** R216: a refused change, said under its choice. */
  error: { repoKey: string; text: string } | null;
  onChange(repo: Repo, value: string): void;
}

export function RepoTable({ workspace, repos, pending, error, onChange }: RepoTableProps) {
  return (
    <table className="repos">
      <caption className="visually-hidden">{reposCaptionText(workspace.name)}</caption>
      <thead>
        <tr>
          <th scope="col">레포</th>
          <th scope="col">기본 사본</th>
          <th scope="col">사본</th>
        </tr>
      </thead>
      <tbody>
        {repos.map((repo, i) => {
          const id = `dc-${workspace.id}-${i}`;
          const remote = remoteKeyText(repo.key);
          const refused = error?.repoKey === repo.key ? error.text : null;
          return (
            <tr key={repo.key}>
              <td>
                <span className="repo-name">{repo.displayName}</span>
                <span className={remote !== null ? "repo-key mono" : "repo-key"}>{remote ?? NO_REMOTE_TEXT}</span>
              </td>
              <td>
                {repo.copies.length > 1 ? (
                  <>
                    {/* R215: named 「{레포}의 기본 사본」; the column head says 「기본 사본」 on a wide screen, the label on a narrow one. */}
                    <label className="cell-label" htmlFor={id}>
                      <span className="visually-hidden">{repo.displayName}의 </span>
                      <span className="narrow-label">기본 사본</span>
                    </label>
                    <select
                      id={id}
                      value={pending.get(repo.key) ?? copyValueOf(repo)}
                      aria-invalid={refused !== null ? "true" : undefined}
                      aria-describedby={refused !== null ? `${id}-err` : undefined}
                      onChange={(e) => onChange(repo, e.target.value)}
                    >
                      {copyChoicesOf(repo, workspace).map((c) => (
                        <option key={c.value} value={c.value}>
                          {c.label}
                        </option>
                      ))}
                    </select>
                    {refused !== null && (
                      <p className="field-error" id={`${id}-err`} role="alert">
                        <Icon name="error" />
                        {refused}
                      </p>
                    )}
                  </>
                ) : (
                  <>
                    <span className="narrow-only">기본 사본</span>
                    <span>{copyNameOf(repo.defaultCopyPath, workspace)}</span>
                  </>
                )}
              </td>
              <td className="copies">{copiesText(repo.copies)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
