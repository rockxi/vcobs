"use client";

import { useRef, useState } from "react";
import styles from "@/app/admin/chat/chat.module.css";

type GitResult = { text?: string; entries?: string[]; more?: boolean; error?: string };

export function ProjectGitTools({ projectId }: { projectId: string }) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [history, setHistory] = useState<string[] | null>(null);
  const [more, setMore] = useState(false);

  const dialog = useRef<HTMLDialogElement>(null);
  const [revision, setRevision] = useState<"workingDiff" | "diff">("workingDiff");
  const [preview, setPreview] = useState("");
  const [reading, setReading] = useState(false);
  const previewVersion = useRef(0);

  async function showDiff(mode: typeof revision) {
    const version = ++previewVersion.current;
    setRevision(mode); setReading(true); setPreview("");
    if (!dialog.current?.open) dialog.current?.showModal();
    try {
      const result = await request(mode);
      if (version === previewVersion.current) setPreview(result.text || "Нет изменений.");
    } catch (error) {
      if (version === previewVersion.current) setPreview(error instanceof Error ? error.message : "Ошибка Git");
    } finally {
      if (version === previewVersion.current) setReading(false);
    }
  }

  async function request(action: string, fields: Record<string, unknown> = {}) {
    const response = await fetch("/api/admin/project-terminal", {
      method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId, action, ...fields }),
    });
    const data: GitResult = await response.json();
    if (!response.ok) throw new Error(data.error || "Команда Git не выполнена.");
    return data;
  }

  async function loadHistory(offset: number) {
    const data = await request("history", { offset });
    setHistory(current => [...(offset ? current ?? [] : []), ...(data.entries ?? [])]);
    setMore(Boolean(data.more));
  }

  async function perform(action: "diff" | "apply" | "commit" | "history" | "more") {
    if (busy) return;
    setBusy(true); setNotice("");
    try {
      if (action === "diff") {
        const getDiff = async () => {
          const { text } = await request("diff");
          if (!text) throw new Error("Нет изменений относительно HEAD~1.");
          return text;
        };
        // Safari requires clipboard.write during the original click.
        if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
          const blob = getDiff().then(text => new Blob([text], { type: "text/plain" }));
          await Promise.all([navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]), blob]);
        } else {
          await navigator.clipboard.writeText(await getDiff());
        }
        setNotice("Diff скопирован");
      } else if (action === "apply") {
        const patch = await navigator.clipboard.readText();
        if (!patch.trim()) throw new Error("В буфере обмена нет патча.");
        await request("apply", { patch });
        setNotice("Патч применён");
      } else if (action === "commit") {
        const { text } = await request("commit", { message });
        setMessage(""); setNotice(`Коммит ${text}`);
        if (history !== null) await loadHistory(0);
      } else if (action === "history" && history !== null) {
        setHistory(null);
      } else {
        await loadHistory(action === "more" ? history?.length ?? 0 : 0);
      }
    } catch (cause) {
      setNotice(cause instanceof DOMException && cause.name === "NotAllowedError"
        ? "Разрешите сайту доступ к буферу обмена."
        : cause instanceof Error ? cause.message : "Ошибка Git");
    } finally { setBusy(false); }
  }

  return <div className={styles.gitTools}>
    <div className={styles.gitControls}>
      <button disabled={busy} title="Записать буфер в diff.diff и применить патч" aria-label="Применить патч из буфера" onClick={() => void perform("apply")}>{"<<<"}</button>
      <button disabled={busy} title="Скопировать git diff HEAD~1" aria-label="Скопировать git diff HEAD~1" onClick={() => void perform("diff")}>{">>>"}</button>
      <button disabled={busy} aria-haspopup="dialog" onClick={() => void showDiff(revision)}>Diff</button>
      <form onSubmit={event => { event.preventDefault(); void perform("commit"); }}>
        <input aria-label="Commit message" placeholder="Commit message" maxLength={500} disabled={busy} value={message} onChange={event => setMessage(event.target.value)} />
        <button disabled={busy || !message.trim()} title="Добавить изменения проекта и создать коммит">commit</button>
      </form>
      <button disabled={busy} aria-expanded={history !== null} onClick={() => void perform("history")}>История</button>
    </div>
    <dialog ref={dialog} className={styles.diffDialog} aria-label="Просмотр Git diff">
      <header>
        <select aria-label="Сравнение Git" value={revision} onChange={event => void showDiff(event.target.value === "diff" ? "diff" : "workingDiff")}>
          <option value="workingDiff">git diff</option>
          <option value="diff">git diff HEAD~1</option>
        </select>
        <button onClick={() => void showDiff(revision)} disabled={reading}>Обновить</button>
        <button onClick={() => dialog.current?.close()}>Закрыть</button>
      </header>
      <pre tabIndex={0} aria-busy={reading}>{reading ? "Загрузка…" : preview}</pre>
    </dialog>
    {notice && <small role="status" className={styles.gitNotice}>{notice}</small>}
    {history !== null && <section className={styles.gitHistory} aria-label="История коммитов">
      {history.length ? <ol>{history.map((line, i) => <li key={i}>{line}</li>)}</ol> : <p>Пока нет коммитов</p>}
      {more && <button disabled={busy} onClick={() => void perform("more")}>Ещё 20</button>}
    </section>}
  </div>;
}
