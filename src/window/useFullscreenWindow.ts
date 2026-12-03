import { useEffect, useRef } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';

/**
 * Full-screen for the desktop window. The webview does not implement F11 on
 * its own, so the app handles it: F11 flips full-screen whatever the setting
 * says. `startFullscreen` (Admin → Settings) is applied on launch and whenever
 * it changes. In a browser (`npm run dev`) this does nothing.
 */
export function useFullscreenWindow(startFullscreen: boolean): void {
  // Off at launch means "leave the window alone", not "force it windowed".
  const appliedRef = useRef(false);

  useEffect(() => {
    if (!isTauri()) return;
    if (!startFullscreen && !appliedRef.current) return;
    appliedRef.current = startFullscreen;
    void getCurrentWindow()
      .setFullscreen(startFullscreen)
      .catch(() => {});
  }, [startFullscreen]);

  useEffect(() => {
    if (!isTauri()) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'F11') return;
      e.preventDefault();
      const win = getCurrentWindow();
      void win
        .isFullscreen()
        .then((on) => win.setFullscreen(!on))
        .catch(() => {});
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
