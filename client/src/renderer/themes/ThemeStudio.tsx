import { useLayoutEffect, useRef, useState } from "react";
import { colorKeys, contrast, isHex, labels, presets, previewStyle, themeIssue, validTheme, type ThemeSpec } from "./theme";
import { readTheme, themeBlob } from "./files";
import "./studio.css";

type Review =
  | { kind: "close" }
  | { kind: "replace"; theme: ThemeSpec }
  | { kind: "publish"; failed?: boolean };

interface StudioProps {
  initial?: ThemeSpec;
  onApply: (theme: ThemeSpec) => void;
  onClose: () => void;
  onPublish?: (theme: ThemeSpec) => Promise<void>;
}

function Preview({ theme }: { theme: ThemeSpec }) {
  return (
    <section className="ts-preview" aria-label="Live preview" style={previewStyle(theme)}>
      <div className="ts-mast"><strong>Harbor Club</strong><span>Live preview</span></div>
      <div className="ts-chat">
        <div className="ts-rooms"><b># lounge</b><span># events</span><span># photos</span></div>
        <div className="ts-thread">
          <div><strong>Indigo</strong> <small>12:08</small></div>
          <p>Meet at the pier?</p>
          <div className="ts-send"><span>I’ll be there!</span><b>Send</b></div>
        </div>
      </div>
      <div className="ts-signals"><span>● Muted</span><span>● Transmitting</span><span>▲ Warning</span></div>
    </section>
  );
}

function Guide() {
  return (
    <details>
      <summary>How to create a theme</summary>
      <ol>
        <li>Pick Harbor and choose Duplicate. Name your copy “Coast”. Try Accent #ffd486, Display headings and 12 px corners. The sample chat is offline.</li>
        <li>Use dark surfaces and light text. Each text color, accent and fixed status sample needs 4.5:1 contrast on all five surfaces. Check button text against Accent too. Borders are decorative.</li>
        <li>Reset draft restores your starting palette. Apply for me changes only your own view. To go back, choose Dark in Theme settings.</li>
        <li>Export a copy before closing to keep it as a file. Import opens a draft, never a live theme. Only a separate, confirmed publish action can share it with your community.</li>
      </ol>
      <p>Portable .hftheme v1: UTF-8 JSON, up to 4 KiB. Name, ten #RRGGBB colors, built-in font choice and corner radius only. No art, links, scripts, CSS or font files. Status indicators stay fixed.</p>
    </details>
  );
}

function Contrast({ colors }: Pick<ThemeSpec, "colors">) {
  const pairs = [["Chat", colors.text, colors.bg], ["Selection", colors.accent, colors.soft], ["Button", colors.ink, colors.accent]];
  return <div className="ts-ratios">{pairs.map(([title, a, b]) => {
    const ratio = isHex(a) && isHex(b) ? contrast(a, b) : 0;
    return <span key={title}>{title} <b data-low={ratio < 4.5}>{ratio ? `${Math.floor(ratio * 10) / 10}:1` : "—"}</b></span>;
  })}</div>;
}

export function ThemeStudio({ initial, onApply, onClose, onPublish }: StudioProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const name = useRef<HTMLInputElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const [review, setReview] = useState<Review>();
  const [busy, setBusy] = useState(false);
  const [start, setStart] = useState(() => validTheme(initial) ? initial : presets[0]);
  const [draft, setDraft] = useState(start);
  const [notice, setNotice] = useState("");
  const issue = themeIssue(draft);
  const dirty = draft !== start;

  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  useLayoutEffect(() => {
    if (review) cancel.current?.focus();
  }, [review]);

  function close() {
    if (busy) return;
    if (review) setReview(undefined);
    else if (dirty) setReview({ kind: "close" });
    else onClose();
  }

  function edit(next: ThemeSpec) {
    setDraft(next);
    setNotice("");
  }

  function load(next: ThemeSpec) {
    setStart(next);
    edit(next);
  }

  function choose(theme: ThemeSpec) {
    if (dirty) setReview({ kind: "replace", theme });
    else load(theme);
  }

  async function openFile(file: File) {
    setBusy(true);
    setNotice("Reading theme…");
    try {
      const next = await readTheme(file);
      setNotice("");
      choose(next);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not read this theme.");
    } finally {
      setBusy(false);
    }
  }

  function duplicate() {
    edit({ ...draft, name: `${draft.name.slice(0, 43).trim() || "Theme"} copy` });
    name.current?.focus();
    name.current?.select();
  }

  function saveFile() {
    try {
      const link = document.createElement("a");
      link.href = URL.createObjectURL(themeBlob(draft));
      link.download = `theme-${draft.name}.hftheme`;
      try {
        link.click();
        setNotice("Export requested. Check your downloads.");
      } finally {
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      }
    } catch {
      setNotice("Could not export. Your draft is still here.");
    }
  }

  async function publish() {
    if (!onPublish || review?.kind !== "publish" || busy || issue) return;
    setBusy(true);
    try {
      await onPublish(draft);
      setNotice("Published to the community. Your personal choice is unchanged.");
      setStart(draft);
      setReview(undefined);
    } catch {
      setReview({ kind: "publish", failed: true });
    } finally {
      setBusy(false);
    }
  }

  function apply() {
    if (issue) return;
    onApply(draft);
    setStart(draft);
    setNotice("Applied for you only.");
  }

  return (
    <dialog ref={dialog} aria-label="Theme Studio" className="hf-studio"
      onCancel={e => { e.preventDefault(); close(); }}>
      <header>
        <div><h2>Theme Studio</h2><span>{review?.kind === "publish" ? "Community review" : "Private draft"}</span></div>
        <button type="button" disabled={busy} onClick={close}>{review ? "Back" : "Close"}</button>
      </header>
      {review?.kind === "publish" ? <div className="ts-review">
        <h3>Publish “{draft.name}” to this community?</h3>
        <p>This replaces the shared theme for this server. Members can see the name, palette, typography and corners. It does not apply the theme to your private settings.</p>
        <Preview theme={draft} />
        <p>{draft.font} · {draft.radius} px corners · Accent {draft.colors.accent} · No files or account details in the theme.</p>
        {review.failed && !busy && <p role="alert" data-low="true">Could not confirm publication. Check your connection and permissions before retrying. Your draft is intact.</p>}
        {!onPublish && <p role="alert">Publishing is no longer available.</p>}
        {busy && <p role="status">Publishing…</p>}
        <div className="ts-actions">
          <button ref={cancel} type="button" disabled={busy} onClick={close}>Keep editing</button>
          <button type="button" className="ts-primary" disabled={busy || !onPublish || !!issue} onClick={publish}>Publish to community</button>
        </div>
      </div> : review ? <div className="ts-review">
        <h3>{review.kind === "close" ? "Discard your draft?" : `Replace draft with ${review.theme.name}?`}</h3>
        <p>Changes to this draft will be lost. Keep editing to apply or export them first.</p>
        <div className="ts-actions">
          <button ref={cancel} type="button" onClick={close}>Keep editing</button>
          <button type="button" onClick={() => {
            if (review.kind === "close") onClose();
            else { load(review.theme); setReview(undefined); }
          }}>{review.kind === "close" ? "Discard draft" : "Replace draft"}</button>
        </div>
      </div> : <>
      <div className="ts-body" inert={busy}>
        <div className="ts-left">
          <Preview theme={draft} />
          <Contrast colors={draft.colors} />
          <div className="ts-row"><h3>Starter gallery</h3><button type="button" onClick={duplicate}>Duplicate</button></div>
          <div className="ts-gallery">
            {presets.map(p => (
              <button key={p.name} type="button" aria-pressed={start === p} onClick={() => choose(p)} style={previewStyle(p)}>
                <span>{p.name}</span>
                <span aria-hidden="true"><i /><i /><i /></span>
              </button>
            ))}
          </div>
          <Guide />
        </div>
        <div className="ts-edit">
          <div className="ts-row"><h3>Appearance</h3>
            <button type="button" disabled={!dirty} onClick={() => edit(start)}>Reset draft</button>
          </div>
          <label>Theme name<input ref={name} type="text" value={draft.name} maxLength={48}
            onChange={e => edit({ ...draft, name: e.target.value })} /></label>
          <div className="ts-pair">
            <label>Typography<select value={draft.font} onChange={e => edit({ ...draft, font: e.target.value as ThemeSpec["font"] })}>
              <option value="sans">Sans</option><option value="mono">Mono</option><option value="display">Display</option>
            </select></label>
            <label>Corner radius <b>{draft.radius} px</b>
              <input type="range" min="0" max="16" aria-label="Corner radius" value={draft.radius}
                onChange={e => edit({ ...draft, radius: e.target.valueAsNumber })} />
            </label>
          </div>
          <h3>Palette</h3>
          <div className="ts-pair">
            {colorKeys.map(key => {
              const color = draft.colors[key];
              const change = (value: string) => edit({ ...draft, colors: { ...draft.colors, [key]: value } });
              return <div key={key}>{labels[key]}
                <div className="ts-swatch">
                  <input type="color" aria-label={`${labels[key]} color`} value={isHex(color) ? color : start.colors[key]}
                    onChange={e => change(e.target.value)} />
                  <input type="text" aria-label={`${labels[key]} hex`} maxLength={16} value={color} spellCheck={false}
                    aria-invalid={!isHex(color)} onChange={e => change(e.target.value)} />
                </div>
              </div>;
            })}
          </div>
        </div>
      </div>
      <footer>
        <p role="status" data-low={!!issue}>{notice || issue || "Contrast passes · 4.5:1 minimum"}</p>
        <div className="ts-actions">
          <input ref={picker} type="file" hidden accept=".hftheme" aria-label="Choose a .hftheme file"
            onChange={e => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void openFile(file);
            }} />
          <button type="button" disabled={busy} onClick={() => picker.current?.click()}>Import</button>
          <button type="button" disabled={busy || !!issue} onClick={saveFile}>Export</button>
          {onPublish && <button type="button" disabled={busy || !!issue} onClick={() => setReview({ kind: "publish" })}>Review publish</button>}
          <button type="button" className="ts-primary" disabled={busy || !!issue} onClick={apply}>Apply for me</button>
        </div>
      </footer>
      </>}
    </dialog>
  );
}
