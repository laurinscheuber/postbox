import {
  Command,
  Download,
  Github,
  Lock,
  Monitor,
  Moon,
  Plus,
  Share,
  Sun,
  X,
} from 'lucide-react';
import { useState } from 'react';
import type { LoadedArchiveInfo } from '../types/mail';
import { formatBytes } from '../utils/formatters';
import type { PwaPlatformHint } from '../utils/pwa';
import type { ColorSchemePreference } from '../utils/theme';
import { ModalDialog } from './ModalDialog';
import { PostboxLogo } from './PostboxLogo';

interface TopBarProps {
  archives: LoadedArchiveInfo[];
  colorScheme: ColorSchemePreference;
  effectiveTheme: 'light' | 'dark';
  isStandalone: boolean;
  canPromptInstall: boolean;
  pwaPlatform: PwaPlatformHint;
  onColorSchemeChange: (pref: ColorSchemePreference) => void;
  onAddFiles: (files: File[]) => void;
  onClearSession: () => void;
  onTriggerInstall: () => void;
  onOpenCommandPalette?: () => void;
}

const CSP_DISPLAY =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'none'; font-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none';";

export function TopBar({
  archives,
  colorScheme,
  effectiveTheme,
  isStandalone,
  canPromptInstall,
  pwaPlatform,
  onColorSchemeChange,
  onAddFiles,
  onClearSession,
  onTriggerInstall,
  onOpenCommandPalette,
}: TopBarProps) {
  const [showSecurityDialog, setShowSecurityDialog] = useState(false);
  const [showInstallDialog, setShowInstallDialog] = useState(false);

  const totalSize = archives.reduce((acc, item) => acc + item.size, 0);
  const isLargeStreamingArchive =
    totalSize >= 1_000_000_000 || archives.some((a) => a.size >= 1_000_000_000);

  const handleInstallClick = () => {
    if (canPromptInstall) {
      onTriggerInstall();
    } else {
      setShowInstallDialog(true);
    }
  };

  return (
    <>
      <header
        className="no-print pb-safe-top flex min-h-12 shrink-0 items-center justify-between gap-2 border-b py-1.5"
        style={{
          backgroundColor: 'var(--pb-bg-surface)',
          borderColor: 'var(--pb-border)',
        }}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex shrink-0 items-center gap-2">
            <PostboxLogo className="h-5 w-5 shrink-0" />
            <span className="text-sm font-semibold tracking-tight">Postbox</span>
          </div>

          <span
            className="hidden h-4 w-px sm:block"
            style={{ backgroundColor: 'var(--pb-border)' }}
            aria-hidden="true"
          />

          <button
            type="button"
            onClick={() => setShowSecurityDialog(true)}
            className="pb-control pb-hover inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-medium transition-colors"
            style={{
              borderColor: 'var(--pb-border)',
              color: 'var(--pb-text-secondary)',
            }}
            title="Inspect Content-Security-Policy and verify zero network egress"
          >
            <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span className="hidden md:inline">Local · Zero Network</span>
            <span className="md:hidden">Local</span>
          </button>

          {archives.length > 0 && (
            <span
              className="font-mono-code hidden truncate text-[11px] xl:inline"
              style={{ color: 'var(--pb-text-muted)' }}
              title={archives.map((a) => `${a.name} (${formatBytes(a.size)})`).join(', ')}
            >
              {archives.length === 1 ? archives[0].name : `${archives.length} archives`} ·{' '}
              {formatBytes(totalSize)}
              {isLargeStreamingArchive ? ' · disk streaming' : ''}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {archives.length > 0 && onOpenCommandPalette && (
            <button
              type="button"
              onClick={onOpenCommandPalette}
              className="pb-control pb-hover inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium transition-colors"
              style={{
                borderColor: 'var(--pb-border)',
                color: 'var(--pb-text-secondary)',
              }}
              title="Open Command Palette (⌘K / Ctrl+K)"
              aria-label="Open Command Palette"
            >
              <Command className="h-3 w-3" aria-hidden="true" />
              <span className="font-mono-code hidden text-[11px] sm:inline">K</span>
            </button>
          )}

          {archives.length > 0 && (
            <>
              <label
                className="pb-control pb-hover inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors"
                style={{
                  borderColor: 'var(--pb-border)',
                  color: 'var(--pb-text-primary)',
                }}
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Add files</span>
                <input
                  type="file"
                  multiple
                  accept=".pst,.ost,.msg,.eml,.mbox"
                  className="sr-only"
                  onChange={(e) => {
                    const list = e.target.files ? Array.from(e.target.files) : [];
                    if (list.length > 0) onAddFiles(list);
                    e.target.value = '';
                  }}
                />
              </label>

              <button
                type="button"
                onClick={onClearSession}
                className="pb-control inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors hover:bg-rose-500/10"
                style={{
                  borderColor: 'var(--pb-border)',
                  color: 'var(--pb-danger)',
                }}
                title="Purge browser memory, terminate Web Worker, and unload files"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Unload</span>
              </button>
            </>
          )}

          {!isStandalone && (
            <button
              type="button"
              onClick={handleInstallClick}
              className="pb-control pb-hover inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors"
              style={{
                borderColor: 'var(--pb-border)',
                color: 'var(--pb-text-secondary)',
              }}
              title="Install Postbox as an offline app on your phone or computer"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Install app</span>
            </button>
          )}

          {/* Compact single-button theme cycle on narrow mobile screens (< 640px) */}
          <button
            type="button"
            onClick={() => {
              const next: ColorSchemePreference =
                colorScheme === 'system' ? 'light' : colorScheme === 'light' ? 'dark' : 'system';
              onColorSchemeChange(next);
            }}
            aria-label={`Color theme: ${colorScheme} (click to switch)`}
            title={`Theme: ${colorScheme}`}
            className="pb-control pb-hover inline-flex items-center justify-center rounded-md border px-1.5 transition-colors sm:hidden"
            style={{
              borderColor: 'var(--pb-border)',
              color: 'var(--pb-text-secondary)',
            }}
          >
            {colorScheme === 'system' ? (
              <Monitor className="h-3.5 w-3.5" aria-hidden="true" />
            ) : colorScheme === 'light' ? (
              <Sun className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Moon className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>

          <div
            className="hidden items-center rounded-md border p-0.5 sm:flex"
            style={{
              borderColor: 'var(--pb-border)',
              backgroundColor: 'var(--pb-bg-muted)',
            }}
            role="group"
            aria-label="Color theme"
          >
            {(
              [
                { id: 'system', label: `System theme (${effectiveTheme})`, Icon: Monitor },
                { id: 'light', label: 'Light theme', Icon: Sun },
                { id: 'dark', label: 'Dark theme', Icon: Moon },
              ] as const
            ).map(({ id, label, Icon }) => {
              const active = colorScheme === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => onColorSchemeChange(id)}
                  aria-label={label}
                  aria-pressed={active}
                  title={label}
                  className="inline-flex h-6 w-6 items-center justify-center rounded transition-colors"
                  style={{
                    backgroundColor: active ? 'var(--pb-bg-surface)' : 'transparent',
                    color: active ? 'var(--pb-text-primary)' : 'var(--pb-text-muted)',
                  }}
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              );
            })}
          </div>

          <a
            href="https://github.com/laurinscheuber/postbox"
            target="_blank"
            rel="noopener noreferrer"
            className="pb-control pb-hover inline-flex items-center justify-center rounded-md border px-1.5 transition-colors"
            style={{
              borderColor: 'var(--pb-border)',
              color: 'var(--pb-text-secondary)',
            }}
            title="Inspect Postbox source code on GitHub"
            aria-label="Postbox source code on GitHub"
          >
            <Github className="h-3.5 w-3.5" aria-hidden="true" />
          </a>
        </div>
      </header>

      <ModalDialog
        open={showSecurityDialog}
        onClose={() => setShowSecurityDialog(false)}
        titleId="csp-audit-title"
        title="Local-Only Execution"
        subtitle="Browser-enforced Content Security Policy prevents outbound data transfer."
        footer={
          <>
            <a
              href="https://github.com/laurinscheuber/postbox"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 font-medium hover:underline"
              style={{ color: 'var(--pb-accent-ink)' }}
            >
              <Github className="h-3.5 w-3.5" aria-hidden="true" />
              Inspect source on GitHub
            </a>
            <form method="dialog">
              <button
                type="submit"
                autoFocus
                className="pb-control pb-hover rounded-md border px-3 py-1 font-medium"
                style={{ borderColor: 'var(--pb-border-strong)' }}
              >
                Close
              </button>
            </form>
          </>
        }
      >
        <div className="space-y-3 text-xs leading-relaxed">
          <div>
            <div className="mb-1 font-medium" style={{ color: 'var(--pb-text-secondary)' }}>
              Active Document CSP (Meta &amp; HTTP Header)
            </div>
            <pre className="code-surface-dark font-mono-code overflow-x-auto rounded-md p-3 text-[11px] leading-relaxed">
              {CSP_DISPLAY}
            </pre>
          </div>

          <ul className="space-y-1.5" style={{ color: 'var(--pb-text-secondary)' }}>
            <li>
              <strong style={{ color: 'var(--pb-text-primary)' }}>connect-src &apos;none&apos;:</strong>{' '}
              The browser blocks all <code>fetch</code>, <code>XHR</code>, <code>WebSocket</code>, and{' '}
              <code>sendBeacon</code> requests from the application.
            </li>
            <li>
              <strong style={{ color: 'var(--pb-text-primary)' }}>Paged Local Disk I/O:</strong>{' '}
              Large <code>.pst</code>, <code>.ost</code>, and <code>.mbox</code> files stream via 64 KB{' '}
              <code>File.slice()</code> chunks inside a Web Worker.
            </li>
            <li>
              <strong style={{ color: 'var(--pb-text-primary)' }}>Offline App Shell (PWA):</strong>{' '}
              The optional service worker caches only same-origin static files so Postbox launches in
              airplane mode without ever contacting external origins.
            </li>
          </ul>
        </div>
      </ModalDialog>

      <ModalDialog
        open={showInstallDialog}
        onClose={() => setShowInstallDialog(false)}
        titleId="pwa-install-title"
        title="Install Postbox as an App"
        subtitle="Run Postbox offline on your phone or laptop in its own window."
        footer={
          <>
            <span style={{ color: 'var(--pb-text-muted)' }}>
              Works 100% offline once installed.
            </span>
            <form method="dialog">
              <button
                type="submit"
                autoFocus
                className="pb-control pb-hover rounded-md border px-3 py-1 font-medium"
                style={{ borderColor: 'var(--pb-border-strong)' }}
              >
                Done
              </button>
            </form>
          </>
        }
      >
        <div className="space-y-3 text-xs leading-relaxed" style={{ color: 'var(--pb-text-secondary)' }}>
          {pwaPlatform === 'ios-safari' ? (
            <ol className="list-decimal space-y-2 pl-4">
              <li>
                Tap the <strong style={{ color: 'var(--pb-text-primary)' }}>Share</strong> button{' '}
                <Share className="inline h-3.5 w-3.5 align-text-bottom" aria-hidden="true" /> in
                Safari&apos;s toolbar.
              </li>
              <li>
                Scroll down and tap{' '}
                <strong style={{ color: 'var(--pb-text-primary)' }}>Add to Home Screen</strong>.
              </li>
              <li>
                Tap <strong style={{ color: 'var(--pb-text-primary)' }}>Add</strong> to launch Postbox
                with its own icon and full-screen view.
              </li>
            </ol>
          ) : pwaPlatform === 'macos-safari' ? (
            <ol className="list-decimal space-y-2 pl-4">
              <li>
                In Safari&apos;s menu bar, choose{' '}
                <strong style={{ color: 'var(--pb-text-primary)' }}>File → Add to Dock…</strong>
              </li>
              <li>
                Confirm <strong style={{ color: 'var(--pb-text-primary)' }}>Add</strong> to pin Postbox
                directly to your macOS Dock.
              </li>
            </ol>
          ) : (
            <ol className="list-decimal space-y-2 pl-4">
              <li>
                Click the <strong style={{ color: 'var(--pb-text-primary)' }}>Install</strong> icon in
                your browser&apos;s address bar (or open the browser menu and select{' '}
                <strong style={{ color: 'var(--pb-text-primary)' }}>Install Postbox / Add to Home Screen</strong>).
              </li>
              <li>
                Confirm installation to open Postbox as a standalone desktop or mobile app with offline
                caching.
              </li>
            </ol>
          )}
        </div>
      </ModalDialog>
    </>
  );
}
