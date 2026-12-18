// R187: the filters of the list: a workspace and words to find.
import { useId, type Ref } from "react";
import type { WorkspaceListItem } from "../../shared/api";
import { workspaceOptionsOf } from "./model";

export interface SessionFilter {
  workspaceId: number | null;
  query: string;
}

export function SessionFilters({ workspaces, filter, onFilter, queryRef }: { workspaces: WorkspaceListItem[]; filter: SessionFilter; onFilter(f: SessionFilter): void; queryRef?: Ref<HTMLInputElement> }) {
  const ids = useId();
  return (
    <form className="filters" role="search" onSubmit={(e) => e.preventDefault()}>
      <div className="field">
        <label htmlFor={`${ids}-ws`}>작업 폴더</label>
        <select id={`${ids}-ws`} value={filter.workspaceId === null ? "" : String(filter.workspaceId)} onChange={(e) => onFilter({ ...filter, workspaceId: e.target.value === "" ? null : Number(e.target.value) })}>
          {workspaceOptionsOf(workspaces).map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor={`${ids}-find`}>세션 찾기</label>
        <input id={`${ids}-find`} type="search" placeholder="예: 장바구니" value={filter.query} ref={queryRef} onChange={(e) => onFilter({ ...filter, query: e.target.value })} />
      </div>
    </form>
  );
}
