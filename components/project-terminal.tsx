"use client";
import { useEffect, useRef, useState } from "react";
import styles from "@/app/admin/chat/chat.module.css";

async function terminalRequest(projectId: string, action: string, command?: string, signal?: AbortSignal) {
  const response = await fetch("/api/admin/project-terminal", {
    method: "POST", cache: "no-store", signal, headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ projectId, action, command }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Ошибка терминала");
  return String(result.screen);
}

export function ProjectTerminal({ projectId }: { projectId: string }) {
  const [screen, setScreen] = useState("");
  const [command, setCommand] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const output = useRef<HTMLPreElement>(null);
  const pinned = useRef(true);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let opened = false;
    async function poll() {
      try {
        const text = await terminalRequest(projectId, opened ? "read" : "open", undefined, controller.signal);
        if (controller.signal.aborted) return;
        opened = true; setReady(true); setScreen(text); setError("");
      } catch (cause) {
        if (controller.signal.aborted) return;
        setError(cause instanceof Error ? cause.message : "Ошибка соединения"); setReady(false);
        // A missing session may have exited normally. Reopen explicitly via the toolbar.
        if (opened) return;
      }
      timer = setTimeout(poll, opened ? 1000 : 3000);
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [projectId]);
  useEffect(() => { if (pinned.current && output.current) output.current.scrollTop = output.current.scrollHeight; }, [screen]);
  async function send(action: "command" | "interrupt") {
    if (busy || !ready) return;
    setBusy(true);
    try {
      await terminalRequest(projectId, action, action === "command" ? command : undefined);
      if (action === "command") setCommand(""); setError("");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Ошибка команды"); }
    finally { setBusy(false); }
  }
  return <section className={styles.terminal} aria-label="Терминал проекта на Asus">
    <pre ref={output} onScroll={e => { const el = e.currentTarget; pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}>{screen || "Открываю терминал…"}</pre>
    {error && <p role="alert">{error}</p>}
    <form onSubmit={e => { e.preventDefault(); void send("command"); }}>
      <input aria-label="Команда на Asus" autoFocus autoComplete="off" spellCheck={false} placeholder="Команда на Asus" value={command} maxLength={8192} onChange={e => setCommand(e.target.value)} />
      <button disabled={!ready || busy || !command.trim()}>Выполнить</button>
      <button type="button" disabled={!ready || busy} onClick={() => void send("interrupt")}>Ctrl+C</button>
    </form>
  </section>;
}
