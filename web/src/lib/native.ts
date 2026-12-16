// Brücke zur nativen macOS-Hülle (macos/main.swift). Im normalen Browser gibt es sie nicht,
// dann passiert hier nichts und die Oberfläche verhält sich wie bisher.

type NativeMessage = { type: 'theme'; theme: 'light' | 'dark' } | { type: 'copy'; text: string };

declare global {
  interface Window {
    webkit?: { messageHandlers?: { screamingDog?: { postMessage(message: NativeMessage): void } } };
  }
}

/** Schickt eine Nachricht an die Hülle. `false`, wenn die Seite nicht in der Hülle läuft. */
export function postNative(message: NativeMessage): boolean {
  const handler = window.webkit?.messageHandlers?.screamingDog;
  if (!handler) return false;
  handler.postMessage(message);
  return true;
}

/** Text in die Zwischenablage; in der Hülle über NSPasteboard. `undefined` ohne Clipboard-API. */
export function copyText(text: string): Promise<void> | undefined {
  if (postNative({ type: 'copy', text })) return Promise.resolve();
  return navigator.clipboard?.writeText(text);
}
