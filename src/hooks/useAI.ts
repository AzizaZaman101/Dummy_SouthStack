/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * DELIVERABLE 3b — useAI Hook  (src/hooks/useAI.ts)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Public API for React components to interact with the local AI:
 *
 *   const {
 *     currentModel,        // ModelInfo of the active model
 *     availableModels,     // ModelInfo[] — all selectable models
 *     status,              // "idle" | "loading" | "ready" | "generating" | "error"
 *     statusText,          // human-readable status label
 *     downloadProgress,    // 0–100
 *     messages,            // ChatMessage[] conversation history
 *     streamingContent,    // partial text while generating
 *     switchModel,         // (modelId: string) => void
 *     sendMessage,         // (text: string) => void
 *     clearChat,           // () => void
 *   } = useAI();
 *
 * Internally it:
 *   1. Spawns the Web Worker on first mount (once).
 *   2. Bridges postMessage ↔ Zustand state updates.
 *   3. Auto-loads the default model on startup.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { useEffect, useCallback, useRef } from "react";
import { useAIStore, type ChatMessage } from "../store/aiStore";
import { AVAILABLE_MODELS, DEFAULT_MODEL_ID } from "../models";

// ── Worker singleton (module-level so React strict-mode double-mount is safe)
let workerInstance: Worker | null = null;

/**
 * React hook providing the public API for local AI inference.
 * Spawns the Web Worker on first mount, bridges postMessage ↔ Zustand,
 * and auto-loads the default model on startup.
 */
export function useAI() {
  const store = useAIStore();
  const initCalled = useRef(false);

  // ── 1. Boot worker on first mount ──────────────────────────────────────
  useEffect(() => {
    if (initCalled.current) return;
    initCalled.current = true;

    if (!workerInstance) {
      workerInstance = new Worker(
        new URL("../workers/ai.worker.ts", import.meta.url),
        { type: "module" }
      );

      // ── Handle messages FROM the worker ──────────────────────────────
      workerInstance.onmessage = (event: MessageEvent) => {
        const msg = event.data;
        const s = useAIStore.getState();

        switch (msg.type) {
          case "LOAD_PROGRESS": {
            const pct = Math.round(msg.progress * 100);
            s.setDownloadProgress(pct);
            s.setStatus("loading", msg.text);
            break;
          }
          case "MODEL_LOADED":
            s.setDownloadProgress(100);
            s.setCurrentModelId(msg.modelId);
            s.setStatus("ready", "Model ready — offline capable");
            break;

          case "MODEL_ERROR":
            s.setStatus("error", `Load failed: ${msg.error}`);
            break;

          case "GENERATE_DELTA":
            s.appendStreamingContent(msg.delta);
            break;

          case "GENERATE_DONE":
            s.addMessage({ role: "assistant", content: msg.fullText });
            s.setStreamingContent("");
            s.setStatus("ready", "Model ready — offline capable");
            break;

          case "GENERATE_ERROR":
            s.setStatus("error", `Generation error: ${msg.error}`);
            s.setStreamingContent("");
            break;
        }
      };

      workerInstance.onerror = (err) => {
        useAIStore
          .getState()
          .setStatus("error", `Worker error: ${err.message}`);
      };

      store.setWorker(workerInstance);
    }

    // Auto-load the default model
    workerInstance.postMessage({ type: "LOAD_MODEL", modelId: DEFAULT_MODEL_ID });
    store.setStatus("loading", "Initializing default model…");
    store.setDownloadProgress(0);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── 2. Switch model ────────────────────────────────────────────────────
  /** Unload current model and load a new one by modelId. Clears chat history. */
  const switchModel = useCallback(
    (modelId: string) => {
      if (!workerInstance) return;
      if (modelId === store.currentModelId && store.status === "ready") return;

      store.setStatus("loading", "Switching model…");
      store.setDownloadProgress(0);
      store.setCurrentModelId(modelId);
      store.clearChat();
      workerInstance.postMessage({ type: "LOAD_MODEL", modelId });
    },
    [store]
  );

  // ── 3. Send a chat message ─────────────────────────────────────────────
  /** Send a user message to the AI. Appends to history, triggers streaming generation. */
  const sendMessage = useCallback(
    (text: string) => {
      if (!workerInstance || store.status !== "ready") return;

      const userMsg: ChatMessage = { role: "user", content: text };
      store.addMessage(userMsg);
      store.setStatus("generating", "Thinking…");
      store.setStreamingContent("");

      const allMessages = [
        ...useAIStore.getState().messages,
      ];

      workerInstance.postMessage({
        type: "GENERATE",
        messages: allMessages,
        requestId: crypto.randomUUID(),
      });
    },
    [store]
  );

  // ── 4. Clear chat ──────────────────────────────────────────────────────
  /** Reset chat: wipe all messages and any in-progress streaming content. */
  const clearChat = useCallback(() => {
    store.clearChat();
  }, [store]);

  // ── Public API ─────────────────────────────────────────────────────────
  const currentModel =
    AVAILABLE_MODELS.find((m) => m.id === store.currentModelId) ??
    AVAILABLE_MODELS[0];

  return {
    currentModel,
    availableModels: store.availableModels,
    status: store.status,
    statusText: store.statusText,
    downloadProgress: store.downloadProgress,
    messages: store.messages,
    streamingContent: store.streamingContent,
    switchModel,
    sendMessage,
    clearChat,
  };
}
