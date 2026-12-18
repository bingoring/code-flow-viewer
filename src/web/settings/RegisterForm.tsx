// R214: registering a workspace. The path is checked when sent (never by turning the button off), an error is said under
// the input that names it and the input takes the focus; a registration done is said by the screen, after the form.
import { useRef, useState, type Ref } from "react";
import type { RegisterWorkspaceResponse, WorkspaceListItem } from "../../shared/api";
import { requestJson } from "../api";
import { Icon } from "../flow/icons";
import { isComposingKey } from "../keys";
import { REGISTER_BUTTON, registeredText, registerErrorText, ROOT_HINT, ROOT_LABEL, rootInputError, SCANNING_TEXT, scanMemo } from "./model";
import { useMounted } from "./useMounted";

export interface Registered {
  id: number;
  text: string;
  memo: string[];
}

export interface RegisterFormProps {
  /** The workspaces shown, to name the one a path overlaps. */
  workspaces: readonly WorkspaceListItem[];
  formRef?: Ref<HTMLFormElement>;
  /** `started`: a registration was sent for, so what the section said before is over. */
  on: { started(): void; registered(r: Registered): void; noSession(): void };
}

export function RegisterForm({ workspaces, formRef, on }: RegisterFormProps) {
  const [value, setValue] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const busy = useRef(false);
  const mounted = useMounted();
  const known = useRef(workspaces);
  known.current = workspaces;

  const fail = (text: string) => {
    setError(text);
    input.current?.focus();
  };

  const onSubmit = () => {
    if (busy.current) return;
    on.started();
    const invalid = rootInputError(value);
    if (invalid !== null) return fail(invalid);
    busy.current = true;
    setSending(true);
    setError(null);
    void requestJson<RegisterWorkspaceResponse>("/api/workspaces", { method: "POST", body: { path: value.trim() } }).then((res) => {
      busy.current = false;
      if (!res.ok && res.status === 401) return on.noSession();
      if (res.ok) {
        const { workspace, scan } = res.value;
        on.registered({ id: workspace.id, text: registeredText(workspace.name, scan.repos.length), memo: scanMemo(scan, workspace) });
      }
      if (!mounted.current) return;
      setSending(false);
      if (res.ok) setValue("");
      else fail(registerErrorText(res, known.current));
    });
  };

  return <RegisterFormView value={value} sending={sending} error={error} formRef={formRef} inputRef={input} onChange={setValue} onSubmit={onSubmit} />;
}

export interface RegisterFormViewProps {
  value: string;
  sending: boolean;
  error: string | null;
  formRef?: Ref<HTMLFormElement>;
  inputRef?: Ref<HTMLInputElement>;
  onChange(value: string): void;
  onSubmit(): void;
}

export function RegisterFormView({ value, sending, error, formRef, inputRef, onChange, onSubmit }: RegisterFormViewProps) {
  return (
    <form
      ref={formRef}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      {/* Not id="root": index.html mounts the app on <div id="root">. */}
      <label htmlFor="ws-root">{ROOT_LABEL}</label>
      <p className="hint" id="ws-root-hint">
        {ROOT_HINT}
      </p>
      <div className="register-row">
        <div className="register-field">
          <input
            id="ws-root"
            ref={inputRef}
            type="text"
            name="root"
            value={value}
            aria-invalid={error !== null ? "true" : undefined}
            aria-describedby={error !== null ? "ws-root-hint ws-root-err" : "ws-root-hint"}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={(e) => {
              // R228: the Enter that ends a composition (a Korean folder name) does not send.
              if (e.key === "Enter" && isComposingKey({ isComposing: e.nativeEvent.isComposing, keyCode: e.nativeEvent.keyCode })) e.preventDefault();
            }}
          />
          {error !== null && (
            <p className="field-error" id="ws-root-err">
              <Icon name="error" />
              {error}
            </p>
          )}
        </div>
        {/* R214, R228: while its scan runs, the button keeps its place and the focus; a press does nothing. Its words say
            it is busy, so it keeps its colors (data-busy). */}
        <button type="submit" aria-disabled={sending ? "true" : undefined} data-busy={sending ? "true" : undefined}>
          {sending ? SCANNING_TEXT : REGISTER_BUTTON}
        </button>
      </div>
    </form>
  );
}
