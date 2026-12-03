import type { CapacitorConfig } from '@capacitor/cli';

/**
 * Native shells (iOS / Android) for the Aline web app. The web build in `dist/` is
 * bundled into the apps; nothing is loaded from a server and all data stays in the
 * WebView's IndexedDB on the device.
 *
 * `appId` is the bundle identifier / application id. It can be changed (e.g. to a
 * reverse domain you own) before the first store upload; afterwards it is fixed.
 * When changing it, also update `android/app/build.gradle` (namespace + applicationId)
 * and the iOS target's PRODUCT_BUNDLE_IDENTIFIER, or re-create the platforms.
 */
const config: CapacitorConfig = {
  appId: 'app.aline.local',
  appName: 'Aline',
  webDir: 'dist',
  backgroundColor: '#F7F8FA',
  ios: {
    // Safe areas are handled in CSS (viewport-fit=cover + env(safe-area-inset-*)).
    contentInset: 'never',
    backgroundColor: '#F7F8FA',
  },
  plugins: {
    LocalNotifications: {
      smallIcon: 'ic_stat_aline',
      iconColor: '#1E1C22',
      presentationOptions: ['badge', 'sound', 'banner', 'list'],
    },
    Keyboard: {
      // Let the WebView resize so focused inputs stay visible above the keyboard.
      resizeOnFullScreen: true,
    },
    SystemBars: {
      // Edge-to-edge WebView on Android; env(safe-area-inset-*) works on new WebViews and
      // --safe-area-inset-* CSS variables are injected for older ones (see src/platform/native.css).
      insetsHandling: 'css',
      initialViewportFitValueHint: 'cover',
    },
  },
};

export default config;
