import { app, BrowserWindow, clipboard, globalShortcut, ipcMain, nativeImage, Notification, Tray, Menu } from 'electron';
import { reviewPulse, type FoundryContext } from '@foundry/core';
import { z } from 'zod';
import { IPC, type AppPrefs, type CaptureMessage, type NavigateTarget } from '../shared/api.js';
import { readUserSettings, writeUserSettings } from './settings.js';

/**
 * Habit loop plumbing — the parts of "save it, then don't forget it" that live
 * outside the window:
 *  - a global shortcut that saves whatever is on the clipboard (capture without context-switching),
 *  - a Dock badge with the number of cards due,
 *  - one gentle daily notification when cards are waiting,
 *  - a macOS menu-bar item with the same two actions.
 */

const isMac = process.platform === 'darwin';

const PrefsSchema = z.object({
  reminderEnabled: z.boolean().default(true),
  reminderHour: z.number().int().min(0).max(23).default(9),
  captureShortcut: z.string().min(1).max(60).default('CommandOrControl+Shift+S')
});
const PrefsPatchSchema = PrefsSchema.partial();

let activeShortcut: string | null = null;
let tray: Tray | null = null;
let timer: NodeJS.Timeout | null = null;

function loadPrefs(): z.infer<typeof PrefsSchema> {
  const parsed = PrefsSchema.safeParse(readUserSettings().prefs ?? {});
  return parsed.success ? parsed.data : PrefsSchema.parse({});
}

function localDay(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export interface HabitDeps {
  ctx: FoundryContext;
  getWindow: () => BrowserWindow | null;
  icon: string;
}

export function registerHabits({ ctx, getWindow, icon }: HabitDeps): { refresh: () => void; dispose: () => void } {
  const reveal = (): BrowserWindow | null => {
    const win = getWindow();
    if (!win) return null;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    return win;
  };
  const navigate = (target: NavigateTarget): void => {
    reveal()?.webContents.send(IPC.evNavigate, target);
  };
  const capture = async (): Promise<void> => {
    const text = (await Promise.resolve(clipboard.readText())).trim();
    reveal()?.webContents.send(IPC.evCapture, { text: text.slice(0, 500_000) } satisfies CaptureMessage);
  };

  const bindShortcut = (accelerator: string): boolean => {
    if (activeShortcut) globalShortcut.unregister(activeShortcut);
    activeShortcut = null;
    try {
      if (globalShortcut.register(accelerator, () => void capture())) {
        activeShortcut = accelerator;
        return true;
      }
    } catch (err) {
      console.error('[foundry] shortcut:', (err as Error).message);
    }
    return false;
  };

  const currentPrefs = (): AppPrefs => ({ ...loadPrefs(), captureShortcutActive: activeShortcut !== null });

  const updateTray = (due: number): void => {
    if (!tray) return;
    tray.setTitle(due > 0 ? ` ${due}` : '');
    tray.setToolTip(due > 0 ? `Foundry KB — ${due} card${due === 1 ? '' : 's'} to review` : 'Foundry KB');
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: due > 0 ? `Review ${due} card${due === 1 ? '' : 's'} (~${Math.max(1, Math.round(due * 0.75))} min)` : 'Nothing to review', enabled: due > 0, click: () => navigate('recall') },
        { label: 'Save Clipboard to Foundry', accelerator: activeShortcut ?? undefined, click: () => void capture() },
        { type: 'separator' },
        { label: 'Open Foundry', click: () => navigate('today') }
      ])
    );
  };

  /** Badge + tray + (at most once a day, after the chosen hour) a notification. */
  const refresh = (): void => {
    let due = 0;
    try {
      due = reviewPulse(ctx.db).dueNow;
    } catch {
      return;
    }
    const prefs = loadPrefs();
    if (isMac || process.platform === 'linux') app.setBadgeCount(prefs.reminderEnabled ? due : 0);
    updateTray(due);
    const now = new Date();
    const today = localDay(now);
    if (!prefs.reminderEnabled || due === 0 || now.getHours() < prefs.reminderHour) return;
    if (readUserSettings().lastReminderDay === today) return;
    if (getWindow()?.isFocused()) return; // they're already here; the Today screen does the nudging
    if (!Notification.isSupported()) return;
    writeUserSettings({ lastReminderDay: today });
    const n = new Notification({
      title: `${due} card${due === 1 ? '' : 's'} ready to review`,
      body: `About ${Math.max(1, Math.round(due * 0.75))} min. A quick session now keeps what you read from fading.`,
      silent: true
    });
    n.on('click', () => navigate('recall'));
    n.show();
  };

  ipcMain.handle(IPC.prefsGet, () => currentPrefs());
  ipcMain.handle(IPC.prefsSet, (_e, raw: unknown) => {
    const patch = PrefsPatchSchema.parse(raw);
    const next = { ...loadPrefs(), ...patch };
    // Merge: other modules (the updater) keep their own keys in prefs too.
    writeUserSettings({ prefs: { ...(readUserSettings().prefs ?? {}), ...next } });
    if (patch.captureShortcut) bindShortcut(next.captureShortcut);
    refresh();
    return currentPrefs();
  });

  bindShortcut(loadPrefs().captureShortcut);

  if (isMac) {
    try {
      const img = nativeImage.createFromPath(icon).resize({ width: 16, height: 16 });
      tray = new Tray(img);
    } catch (err) {
      console.error('[foundry] tray:', (err as Error).message);
    }
  }

  refresh();
  timer = setInterval(refresh, 5 * 60_000);

  return {
    refresh,
    dispose: () => {
      if (timer) clearInterval(timer);
      globalShortcut.unregisterAll();
      tray?.destroy();
      tray = null;
    }
  };
}
