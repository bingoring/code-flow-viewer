// R219: the model the analyses use. A preset (or the account's default) is saved as soon as it is chosen; 「직접 입력」
// opens an input whose name is checked when saved. A save shows what it sent until the setting is read again (R185).
import { useEffect, useLayoutEffect, useRef, useState, type Ref } from "react";
import type { SettingsResponse, UpdateSettingsRequest } from "../../shared/api";
import { requestJson } from "../api";
import { Icon } from "../flow/icons";
import { useKeepFocus } from "../focusKeeper";
import { focusFell } from "../focusLoss";
import type { SettingsScope } from "../reload";
import {
  CUSTOM_MODEL_LABEL,
  MODEL_CHOICES,
  MODEL_FAILED_TEXT,
  MODEL_HINT,
  MODEL_LABEL,
  MODEL_LOADING_TEXT,
  MODEL_RETRY_TEXT,
  modelInputError,
  modelLocalAfterCustom,
  modelLocalAfterRead,
  modelLocalAfterRefusal,
  modelLocalAfterSave,
  modelLocalAfterTyping,
  modelSaveErrorText,
  modelViewOf,
  presetOf,
  refusalMovesFocus,
  SAVE_MODEL_BUTTON,
  type ModelError,
  type ModelLocal,
} from "./analyzer";
import { scopeOf, type Part } from "./data";
import { useMounted } from "./useMounted";
import { WarnBand } from "./WarnBand";

/** What the section holds of its own: ModelLocal, whether its save is on its way, the last refusal and the last save done. */
export interface ModelSettingLocal extends ModelLocal {
  sending: boolean;
  error: ModelError | null;
  saved: string | null;
}

export const NO_MODEL_LOCAL: ModelSettingLocal = { draft: null, pending: null, sending: false, error: null, saved: null };

const MODEL_ONLY = scopeOf({ model: true });

export interface ModelSettingProps {
  model: Part<SettingsResponse>;
  on: { request(scope: SettingsScope): void; retry(): void; noSession(): void };
}

export function ModelSetting({ model, on }: ModelSettingProps) {
  const [local, setLocal] = useState<ModelSettingLocal>(NO_MODEL_LOCAL);
  const mounted = useMounted();
  const seq = useRef(0);
  const customInput = useRef<HTMLInputElement>(null);
  // The input takes the focus once it is drawn with the error (a name that cannot be sent, refusalMovesFocus).
  const focusInput = useRef(false);

  // R185, R219: the saved model read again is the one to show (not after a read that failed, nor at a retry).
  const seen = useRef(model);
  useEffect(() => {
    const before = seen.current;
    seen.current = model;
    setLocal((l) => modelLocalAfterRead(l, before, model));
  }, [model]);

  useLayoutEffect(() => {
    if (!focusInput.current || local.error === null) return;
    focusInput.current = false;
    customInput.current?.focus();
  }, [local]);
  // R228: a select's input that goes (a preset chosen, a typed preset read back) gives the focus to the heading.
  useKeepFocus();

  /** `typed`: the name comes from 「직접 입력」, whose input stays while it is saved. */
  const save = (next: string | null, typed: boolean) => {
    const mine = ++seq.current;
    setLocal((l) => ({ ...l, pending: { model: next, typed }, sending: true, error: null, saved: null }));
    const body: UpdateSettingsRequest = { model: next };
    void requestJson<SettingsResponse>("/api/settings", { method: "POST", body }).then((res) => {
      if (!res.ok && res.status === 401) return on.noSession();
      on.request(MODEL_ONLY);
      if (!mounted.current || mine !== seq.current) return;
      if (res.ok) setLocal((l) => modelLocalAfterSave(l, next, typed));
      else {
        // R219, R393: the input of a typed name takes the focus from its button, not from where the user went meanwhile.
        const input = customInput.current;
        const active = document.activeElement;
        const moves = refusalMovesFocus(typed, input !== null && active === input ? "input" : focusFell() ? "fell" : input?.closest(".model-custom")?.contains(active) ? "controls" : "elsewhere");
        focusInput.current = moves;
        setLocal((l) => modelLocalAfterRefusal(l, next, typed, modelSaveErrorText(res), !moves));
      }
    });
  };

  const onSelect = (value: string) => {
    const preset = presetOf(value);
    if (preset === null) {
      setLocal((l) => modelLocalAfterCustom(l, model.value?.model ?? null));
      return;
    }
    setLocal((l) => ({ ...l, draft: null }));
    save(preset.model, false);
  };

  const onSave = () => {
    if (local.sending) return;
    const text = modelViewOf(model.value?.model ?? null, local).custom ?? "";
    const invalid = modelInputError(text);
    if (invalid !== null) {
      focusInput.current = true;
      setLocal((l) => ({ ...l, draft: text, error: { at: "input", text: invalid }, saved: null }));
      return;
    }
    save(text.trim(), true);
  };

  return (
    <ModelSettingView
      model={model}
      local={local}
      customRef={customInput}
      onSelect={onSelect}
      onDraft={(text) => setLocal((l) => modelLocalAfterTyping(l, text))}
      onSave={onSave}
      onRetry={on.retry}
    />
  );
}

export interface ModelSettingViewProps {
  model: Part<SettingsResponse>;
  local: ModelSettingLocal;
  customRef?: Ref<HTMLInputElement>;
  onSelect(value: string): void;
  onDraft(text: string): void;
  onSave(): void;
  onRetry(): void;
}

export function ModelSettingView({ model, local, customRef, onSelect, onDraft, onSave, onRetry }: ModelSettingViewProps) {
  if (model.value === null && model.failedAt !== null) return <WarnBand text={MODEL_FAILED_TEXT} at={model.failedAt} retryText={MODEL_RETRY_TEXT} onRetry={onRetry} />;
  const view = model.value !== null ? modelViewOf(model.value.model, local) : null;
  const custom = view?.custom ?? null;
  const selectError = local.error?.at === "select" ? local.error.text : null;
  const inputError = local.error?.at === "input" ? local.error : null;
  return (
    <div className="model">
      {model.failedAt !== null && <WarnBand text={MODEL_FAILED_TEXT} at={model.failedAt} retryText={MODEL_RETRY_TEXT} onRetry={onRetry} />}
      <label htmlFor="model">{MODEL_LABEL}</label>
      {view === null ? (
        <select id="model" aria-describedby="model-hint" aria-busy="true" value="" onChange={() => {}}>
          <option value="">{MODEL_LOADING_TEXT}</option>
        </select>
      ) : (
        <select
          id="model"
          aria-describedby={selectError !== null ? "model-hint model-err" : "model-hint"}
          aria-invalid={selectError !== null ? "true" : undefined}
          value={view.select}
          onChange={(e) => onSelect(e.target.value)}
        >
          {MODEL_CHOICES.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
      )}
      <p className="hint" id="model-hint">
        {MODEL_HINT}
      </p>
      {selectError !== null && (
        // The focus may be elsewhere by now: said on its own.
        <p className="field-error" id="model-err" role="alert">
          <Icon name="error" />
          {selectError}
        </p>
      )}
      {custom !== null && (
        <div className="model-custom">
          <label htmlFor="model-custom">{CUSTOM_MODEL_LABEL}</label>
          <div className="register-row">
            <div className="register-field">
              <input
                id="model-custom"
                ref={customRef}
                type="text"
                value={custom}
                aria-invalid={inputError !== null ? "true" : undefined}
                aria-describedby={inputError !== null ? "model-custom-err" : undefined}
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => onDraft(e.target.value)}
              />
              {inputError !== null && (
                <p className="field-error" id="model-custom-err" role={inputError.alert ? "alert" : undefined}>
                  <Icon name="error" />
                  {inputError.text}
                </p>
              )}
            </div>
            <button className="secondary" type="button" aria-disabled={local.sending ? "true" : undefined} onClick={onSave}>
              {SAVE_MODEL_BUTTON}
            </button>
          </div>
        </div>
      )}
      <div role="status">{local.saved !== null && <p className="ws-note is-done">{local.saved}</p>}</div>
    </div>
  );
}
