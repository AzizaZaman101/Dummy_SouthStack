/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * SouthStack — App.tsx  (Auth‑Gated IDE Layout)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Layout (authenticated):
 *   ┌─────────────────────────────────────────────────────────────┐
 *   │  Header — Logo · Model dropdown · Run · Logout             │
 *   ├──────┬──────────────────────┬───────────────────────────────┤
 *   │ File │                      │  AI Chat                      │
 *   │ Exp. │   Monaco Editor      │  (messages + input)           │
 *   │      │                      ├───────────────────────────────┤
 *   │      │                      │  Terminal (xterm)             │
 *   ├──────┴──────────────────────┴───────────────────────────────┤
 *   │  Status Bar                                                 │
 *   └─────────────────────────────────────────────────────────────┘
 *
 * Unauthenticated → shows <AuthScreen />
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { useState, useEffect, useRef, useCallback } from "react";
import Editor from "@monaco-editor/react";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";

import { useAI } from "./hooks/useAI";
import { useAetherSystem } from "./hooks/useAetherSystem";
import { WebContainerManager } from "./webcontainer/manager";
import { useFileExplorerStore } from "./store/fileExplorerStore";
import { getLanguageFromFilename } from "./utils/fileIcons";

import AuthScreen from "./components/AuthScreen";
import FileExplorer from "./components/FileExplorer";

// ── Default code shown in the editor ─────────────────────────────────────
const DEFAULT_CODE = `// ⚡ Welcome to SouthStack!
// This file runs inside a WebContainer — a full Node.js
// runtime in your browser. Edit and press ▶ Run.

console.log("Hello from SouthStack! 🚀");
console.log("Node version:", process.version);

import { cpus } from "node:os";
console.log("Logical CPUs:", cpus().length);
`;

/** Root component — gates on authentication, showing AuthScreen or IDEWorkspace. */
export default function App() {
  // ── System (auth + FS + resources) ──────────────────────────────────
  const system = useAetherSystem();
  const { isAuthenticated, userId, logout } = system;

  // ── Gate: if not authenticated show auth screen ─────────────────────
  if (!isAuthenticated) {
    return <AuthScreen system={system} />;
  }

  return <IDEWorkspace userId={userId} onLogout={logout} />;
}

// ═══════════════════════════════════════════════════════════════════════════════
// IDE WORKSPACE — only rendered when authenticated
// ═══════════════════════════════════════════════════════════════════════════════

interface IDEWorkspaceProps {
  userId: string | null;
  onLogout: () => Promise<void>;
}

/** Authenticated IDE layout: sidebar, Monaco editor, AI chat panel, and xterm terminal. */
function IDEWorkspace({ userId, onLogout }: IDEWorkspaceProps) {
  // ── AI hook ──────────────────────────────────────────────────────────
  const {
    currentModel,
    availableModels,
    status,
    statusText,
    downloadProgress,
    messages,
    streamingContent,
    switchModel,
    sendMessage,
    clearChat,
  } = useAI();

  // ── File explorer store ──────────────────────────────────────────────
  const activeFilePath = useFileExplorerStore((s) => s.activeFilePath);
  const activeFileContent = useFileExplorerStore((s) => s.activeFileContent);
  const setActiveFile = useFileExplorerStore((s) => s.setActiveFile);
  const setActiveFileContent = useFileExplorerStore((s) => s.setActiveFileContent);

  // ── Local state ──────────────────────────────────────────────────────
  const [code, setCode] = useState(DEFAULT_CODE);
  const [editorLang, setEditorLang] = useState("javascript");
  const [chatInput, setChatInput] = useState("");
  const [wcReady, setWcReady] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);

  // ── Refs ─────────────────────────────────────────────────────────────
  const termRef = useRef<HTMLDivElement>(null);
  const xtermRef = useRef<XTerm | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);

  // Sync editor content when active file changes from explorer
  useEffect(() => {
    if (activeFilePath && activeFileContent !== undefined) {
      setCode(activeFileContent);
      setEditorLang(getLanguageFromFilename(activeFilePath.split("/").pop() ?? ""));
    }
  }, [activeFilePath, activeFileContent]);

  // ── Boot xterm + WebContainer ────────────────────────────────────────
  useEffect(() => {
    if (!termRef.current || xtermRef.current) return;

    const term = new XTerm({
      theme: {
        background: "#0f172a",
        foreground: "#e2e8f0",
        cursor: "#38bdf8",
      },
      fontSize: 13,
      fontFamily: "'Fira Code', 'Cascadia Code', monospace",
      cursorBlink: true,
    });

    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(termRef.current);
    fitAddon.fit();

    xtermRef.current = term;
    fitAddonRef.current = fitAddon;

    term.writeln("\x1b[36m[SouthStack]\x1b[0m Booting WebContainer...");

    const mgr = WebContainerManager.getInstance();

    mgr.onTerminalData((data: string) => {
      term.write(data);
    });

    term.onData((data: string) => {
      mgr.writeToProcess(data);
    });

    mgr
      .boot()
      .then(async () => {
        await mgr.seedProject();
        setWcReady(true);
        term.writeln(
          "\x1b[32m[SouthStack]\x1b[0m WebContainer ready. Press ▶ Run to execute code."
        );
      })
      .catch((err) => {
        term.writeln(
          `\x1b[31m[Error]\x1b[0m WebContainer boot failed: ${err.message}`
        );
      });

    const handleResize = () => fitAddon.fit();
    window.addEventListener("resize", handleResize);

    return () => {
      window.removeEventListener("resize", handleResize);
      term.dispose();
      xtermRef.current = null;
    };
  }, []);

  // ── Auto-scroll chat ────────────────────────────────────────────────
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, streamingContent]);

  // ── File open from explorer ───────────────────────────────────────────
  /** Set a file as active in the store and load its content into the Monaco editor. */
  const handleFileOpen = useCallback(
    (path: string, content: string, language: string) => {
      setActiveFile(path, content);
      setCode(content);
      setEditorLang(language);
    },
    [setActiveFile]
  );

  // ── Save active file on editor change ─────────────────────────────────
  /** Sync Monaco editor changes to local state and persist to WebContainer FS (fire-and-forget). */
  const handleEditorChange = useCallback(
    (value: string | undefined) => {
      const v = value ?? "";
      setCode(v);
      if (activeFilePath) {
        setActiveFileContent(v);
        // Persist to WebContainer (fire‑and‑forget)
        WebContainerManager.getInstance()
          .writeFile(activeFilePath.replace(/^\//, ""), v)
          .catch(() => {});
      }
    },
    [activeFilePath, setActiveFileContent]
  );

  // ── Run code in WebContainer ────────────────────────────────────────
  /** Write the current editor content to FS then execute it via `node <filename>`. */
  const runCode = useCallback(async () => {
    if (!wcReady) return;
    const mgr = WebContainerManager.getInstance();
    const filename = activeFilePath
      ? activeFilePath.replace(/^\//, "")
      : "index.js";
    await mgr.writeFile(filename, code);
    await mgr.runCommand("node", [filename]);
  }, [code, wcReady, activeFilePath]);

  // ── Chat handlers ───────────────────────────────────────────────────
  /** Send the current chat input to the AI and clear the textarea. */
  const handleSend = useCallback(() => {
    const trimmed = chatInput.trim();
    if (!trimmed) return;
    sendMessage(trimmed);
    setChatInput("");
  }, [chatInput, sendMessage]);

  /** Send on Enter (plain), allow newline on Shift+Enter. */
  const handleChatKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        handleSend();
      }
    },
    [handleSend]
  );

  // ── Status bar ──────────────────────────────────────────────────────
  const statusColor =
    status === "ready"
      ? "#22c55e"
      : status === "error"
        ? "#ef4444"
        : status === "loading" || status === "generating"
          ? "#f59e0b"
          : "#94a3b8";

  const isOfflineReady = status === "ready";
  const displayFileName = activeFilePath
    ? activeFilePath.split("/").pop()
    : "index.js";

  // ── Render ──────────────────────────────────────────────────────────
  return (
    <div className="app-container">
      {/* ═══ HEADER ═══════════════════════════════════════════════════ */}
      <header className="header">
        <div className="header-left">
          <button
            className="btn btn-icon sidebar-toggle"
            title="Toggle Explorer"
            onClick={() => setSidebarOpen((v) => !v)}
          >
            ☰
          </button>
          <span className="logo">⚡ SouthStack</span>

          <select
            className="model-select"
            value={currentModel.id}
            onChange={(e) => switchModel(e.target.value)}
            disabled={status === "generating"}
          >
            {availableModels.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label} ({m.size})
              </option>
            ))}
          </select>
        </div>

        <div className="header-right">
          <button
            className="btn btn-run"
            onClick={runCode}
            disabled={!wcReady}
          >
            ▶ Run
          </button>
          <button
            className="btn btn-clear"
            onClick={clearChat}
            disabled={messages.length === 0}
          >
            Clear Chat
          </button>
          <span className="header-user" title={`Signed in as ${userId}`}>
            {userId?.charAt(0).toUpperCase()}
          </span>
          <button className="btn btn-logout" onClick={onLogout}>
            Sign Out
          </button>
        </div>
      </header>

      {/* ═══ PROGRESS BAR ═════════════════════════════════════════════ */}
      {status === "loading" && (
        <div className="progress-bar-track">
          <div
            className="progress-bar-fill"
            style={{ width: `${downloadProgress}%` }}
          />
          <span className="progress-bar-label">
            {downloadProgress}% — {statusText}
          </span>
        </div>
      )}

      {/* ═══ MAIN PANELS ═════════════════════════════════════════════ */}
      <main className="main-panels">
        {/* ── Sidebar: File Explorer ─────────────────────────────── */}
        {sidebarOpen && (
          <aside className="sidebar">
            <FileExplorer onFileOpen={handleFileOpen} />
          </aside>
        )}

        {/* ── Center: Monaco Editor ──────────────────────────────── */}
        <section className="panel editor-panel">
          <div className="panel-header">
            <span>{displayFileName}</span>
            {activeFilePath && (
              <span className="panel-header-path">{activeFilePath}</span>
            )}
          </div>
          <div className="editor-wrapper">
            <Editor
              height="100%"
              language={editorLang}
              theme="vs-dark"
              value={code}
              onChange={handleEditorChange}
              options={{
                minimap: { enabled: false },
                fontSize: 14,
                fontFamily: "'Fira Code', monospace",
                lineNumbers: "on",
                scrollBeyondLastLine: false,
                wordWrap: "on",
                padding: { top: 12 },
              }}
            />
          </div>
        </section>

        {/* ── Right: Chat + Terminal ──────────────────────────────── */}
        <section className="panel right-panel">
          <div className="chat-area">
            <div className="panel-header">
              <span>💬 AI Chat — {currentModel.label}</span>
              {status === "generating" && (
                <span className="typing-indicator">thinking…</span>
              )}
            </div>

            <div className="chat-messages">
              {messages.length === 0 && !streamingContent && (
                <div className="chat-empty">
                  <p>Ask the AI anything about your code.</p>
                  <p className="muted">
                    Model: <strong>{currentModel.label}</strong> —{" "}
                    {currentModel.description}
                  </p>
                </div>
              )}

              {messages.map((msg, i) => (
                <div key={i} className={`chat-msg chat-msg-${msg.role}`}>
                  <div className="chat-msg-role">
                    {msg.role === "user" ? "You" : "AI"}
                  </div>
                  <div className="chat-msg-content">{msg.content}</div>
                </div>
              ))}

              {streamingContent && (
                <div className="chat-msg chat-msg-assistant">
                  <div className="chat-msg-role">AI</div>
                  <div className="chat-msg-content streaming">
                    {streamingContent}
                    <span className="cursor-blink">▌</span>
                  </div>
                </div>
              )}

              <div ref={chatEndRef} />
            </div>

            <div className="chat-input-area">
              <textarea
                className="chat-input"
                placeholder={
                  status === "ready"
                    ? "Ask the AI…  (Enter to send, Shift+Enter for newline)"
                    : status === "loading"
                      ? "Waiting for model to load…"
                      : "…"
                }
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                onKeyDown={handleChatKeyDown}
                disabled={status !== "ready"}
                rows={2}
              />
              <button
                className="btn btn-send"
                onClick={handleSend}
                disabled={status !== "ready" || !chatInput.trim()}
              >
                Send
              </button>
            </div>
          </div>

          <div className="terminal-area">
            <div className="panel-header">
              <span>🖥️ Terminal</span>
              {!wcReady && (
                <span className="typing-indicator">booting…</span>
              )}
            </div>
            <div className="terminal-wrapper" ref={termRef} />
          </div>
        </section>
      </main>

      {/* ═══ STATUS BAR ══════════════════════════════════════════════ */}
      <footer className="status-bar">
        <div className="status-left">
          <span
            className="status-dot"
            style={{ backgroundColor: statusColor }}
          />
          <span>
            {isOfflineReady ? "Offline Ready ✓" : statusText}
          </span>
        </div>
        <div className="status-right">
          <span>WebContainer: {wcReady ? "Ready" : "Booting…"}</span>
          <span className="separator">|</span>
          <span>Model: {currentModel.label}</span>
          <span className="separator">|</span>
          <span>{userId}</span>
        </div>
      </footer>
    </div>
  );
}
