import { useState } from "react";
import type { HangarShip } from "../matrix/hangar";
import {
  appendHangarImport,
  HangarImportError,
  planHangarImport,
  readHangarImport,
  type HangarPreview,
} from "../matrix/hangarImport";

type Props = {
  ships: HangarShip[];
  save: (next: HangarShip[]) => void;
  cancel: () => void;
};

export function HangarImport(props: Props) {
  const [preview, setPreview] = useState<HangarPreview>();
  const [reading, setReading] = useState(false);
  const [error, warn] = useState("");

  async function open(file: File) {
    setReading(true);
    warn("");
    try {
      setPreview(await readHangarImport(file));
    } catch (e) {
      warn(
        e instanceof HangarImportError ? e.message : "Cannot read this file.",
      );
    } finally {
      setReading(false);
    }
  }

  if (preview)
    return (
      <HangarImportReview
        {...props}
        preview={preview}
        reset={() => setPreview(undefined)}
      />
    );
  return (
    <>
      <div className="hg-content">
        <h3>Get your pledge list</h3>
        <ol className="hg-steps">
          <li>
            In your browser, enable the HangarXPLOR extension and open RSI’s My
            Hangar at{" "}
            <strong>robertsspaceindustries.com/account/pledges</strong>. Sign in
            only on RSI. Wait for all pages to load.
          </li>
          <li>
            Click the pledge rows you want, or leave everything unselected for
            your whole hangar. In the HangarXPLOR summary panel, choose{" "}
            <strong>Download JSON</strong> (shiplist.json). Prefer JSON for
            named ships. <strong>Download CSV</strong> (shiplist.csv) can list a
            nickname instead of the model.
          </li>
          <li>
            Choose the downloaded file below. Check the models and quantities,
            then import only the ships you want. You can edit their call signs
            and crew afterward.
          </li>
        </ol>
        <label className="hg-group">
          HangarXPLOR export · JSON or CSV · up to 2 MiB and 5,000 ships
          <input
            autoFocus
            type="file"
            accept=".json,.csv"
            disabled={reading}
            onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = "";
              if (file) void open(file);
            }}
          />
        </label>
        {reading && <p role="status">Reading on this device…</p>}
        {error && (
          <p className="hg-error" role="alert">
            {error}
          </p>
        )}
        <p>
          No upload or account sync. Only matched catalogue models become local
          ships. We don’t save the file, pledge IDs, prices or nicknames. The
          original download can contain sensitive details. Keep it private.
        </p>
      </div>
      <div className="hg-actions">
        <button onClick={props.cancel}>Cancel</button>
      </div>
    </>
  );
}

export function HangarImportReview({
  ships,
  save,
  cancel,
  preview,
  reset,
}: Props & { preview: HangarPreview; reset: () => void }) {
  const rows = planHangarImport(ships, preview);
  const all = () =>
    new Map(rows.filter((r) => r.missing).map((r) => [r.model, r.missing]));
  const [selected, select] = useState(all);
  const total = Array.from(selected.values()).reduce((sum, n) => sum + n, 0);
  const space = 200 - ships.length;
  const { recognized, unknown } = preview;
  function amount(model: string, count: number) {
    const next = new Map(selected);
    if (count) next.set(model, count);
    else next.delete(model);
    select(next);
  }
  return (
    <>
      <div className="hg-content">
        <div className="hg-line">
          <h3 role="status">
            {recognized.length} recognized · {unknown.length} unknown ·{" "}
            {preview.format}
          </h3>
          <button autoFocus onClick={reset}>
            Choose another file
          </button>
        </div>
        {preview.format === "CSV" && (
          <p>
            CSV can contain nicknames. Check each match or use Download JSON
            instead.
          </p>
        )}
        {!!unknown.length && (
          <details open={unknown.length <= 20}>
            <summary>Skipped rows · Use Add ship for missing models</summary>
            <p className="hg-results">
              Ship numbers in the file, starting at 1: {unknown.join(", ")}
            </p>
          </details>
        )}
        {!!rows.length && (
          <>
            <p>
              We count saved ships by model, not call sign or pledge ID. Only
              extra copies are added. Existing ships stay unchanged. New ships
              get unique call signs and editable crew suggestions. Nothing is
              shared.
            </p>
            {rows.some((r) => r.missing) ? (
              <div className="hg-line">
                <button onClick={() => select(all())}>Select all new</button>
                <button onClick={() => select(new Map())}>
                  Clear selection
                </button>
              </div>
            ) : (
              <p>All recognized ships are already saved.</p>
            )}
            {rows.map(({ model, found, saved, missing }) => {
              const count = selected.get(model) ?? 0;
              return (
                <div className="hg-line hg-import-row" key={model}>
                  <label className="hg-toggle">
                    <input
                      type="checkbox"
                      checked={!!count}
                      disabled={!missing}
                      onChange={(e) =>
                        amount(model, e.target.checked ? missing : 0)
                      }
                    />
                    {model}
                  </label>
                  <p>
                    {found} in file · {saved} saved
                  </p>
                  {!missing ? (
                    <span>Already saved</span>
                  ) : missing > 1 ? (
                    <select
                      aria-label={`Copies to import for ${model}`}
                      value={count}
                      onChange={(e) => amount(model, Number(e.target.value))}
                    >
                      {Array.from(
                        { length: Math.min(200, missing) + 1 },
                        (_, n) => (
                          <option key={n} value={n}>
                            Add {n}
                          </option>
                        ),
                      )}
                      {missing > 200 && (
                        <option value={missing}>Add {missing}</option>
                      )}
                    </select>
                  ) : (
                    <span>Add {count}</span>
                  )}
                </div>
              );
            })}
          </>
        )}
      </div>
      <div className="hg-actions">
        <p role="status">
          {space} free of 200 slots
          {total > space && " · Select fewer ships to continue."}
        </p>
        <button onClick={cancel}>Cancel</button>
        <button
          className="hg-primary"
          disabled={!total || total > space}
          onClick={() => save(appendHangarImport(ships, preview, selected))}
        >
          Import {total} {total === 1 ? "ship" : "ships"}
        </button>
      </div>
    </>
  );
}
