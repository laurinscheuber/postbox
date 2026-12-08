import { useCallback, useEffect, useState } from 'react';

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
  prompt(): Promise<void>;
}

export type PwaPlatformHint = 'ios-safari' | 'macos-safari' | 'desktop-chromium' | 'android' | 'other';

declare global {
  interface Window {
    launchQueue?: {
      setConsumer(consumer: (launchParams: { files?: Array<{ getFile(): Promise<File> }> }) => void): void;
    };
  }
}

export function isRunningStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    window.matchMedia('(display-mode: minimal-ui)').matches ||
    nav.standalone === true
  );
}

export function detectPwaPlatform(): PwaPlatformHint {
  if (typeof navigator === 'undefined') return 'other';
  const ua = navigator.userAgent || '';
  const isTouchMac =
    navigator.platform === 'MacIntel' && typeof navigator.maxTouchPoints === 'number' && navigator.maxTouchPoints > 1;
  if (/iPhone|iPad|iPod/i.test(ua) || isTouchMac) {
    return 'ios-safari';
  }
  if (/Android/i.test(ua)) {
    return 'android';
  }
  const isSafari = /Safari/i.test(ua) && !/Chrome|Chromium|Edg|OPR|Firefox/i.test(ua);
  if (isSafari && /Mac/i.test(ua)) {
    return 'macos-safari';
  }
  if (/Chrome|Chromium|Edg/i.test(ua)) {
    return 'desktop-chromium';
  }
  return 'other';
}

export function registerOfflineServiceWorker(): void {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
  if (!import.meta.env.PROD) return;

  window.addEventListener(
    'load',
    () => {
      void navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
        // Non-fatal: app works without SW if browser disables SW (e.g. private browsing)
      });
    },
    { once: true },
  );
}

export function usePwaInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [standalone, setStandalone] = useState<boolean>(() => isRunningStandalone());
  const [platform] = useState<PwaPlatformHint>(() => detectPwaPlatform());

  useEffect(() => {
    const mq = window.matchMedia('(display-mode: standalone)');
    const onDisplayChange = () => setStandalone(isRunningStandalone());
    mq.addEventListener('change', onDisplayChange);

    const onBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };
    const onAppInstalled = () => {
      setDeferredPrompt(null);
      setStandalone(true);
    };

    window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);
    window.addEventListener('appinstalled', onAppInstalled);

    return () => {
      mq.removeEventListener('change', onDisplayChange);
      window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt);
      window.removeEventListener('appinstalled', onAppInstalled);
    };
  }, []);

  const promptNativeInstall = useCallback(async (): Promise<'accepted' | 'dismissed' | 'unavailable'> => {
    if (!deferredPrompt) return 'unavailable';
    await deferredPrompt.prompt();
    const choice = await deferredPrompt.userChoice;
    setDeferredPrompt(null);
    return choice.outcome;
  }, [deferredPrompt]);

  return {
    isStandalone: standalone,
    canPromptNatively: deferredPrompt !== null,
    platform,
    promptNativeInstall,
  };
}
