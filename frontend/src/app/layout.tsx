import type { Metadata, Viewport } from 'next';
import './globals.css';
import { Providers } from './providers';
import { browserFreshnessScript } from '../lib/browserFreshness';

export const metadata: Metadata = {
  title: 'Chandragiri Estate | Farm Management App',
  description: 'A clean and modern web application to manage farm workers and agricultural locations smoothly and efficiently.',
  manifest: '/manifest.json',
  icons: {
    icon: '/icon-honey.png',
    apple: '/icon-honey.png',
  },
};

export const viewport: Viewport = {
  themeColor: '#286140',
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" data-theme="olive-cream" suppressHydrationWarning>
      <head>
        <link rel="apple-touch-icon" href="/icon-honey.png" />
        <script
          dangerouslySetInnerHTML={{
            __html: `
              (function() {
                // Early theme application to prevent flash
                try {
                  var savedTheme = localStorage.getItem('chandragiri_theme') || sessionStorage.getItem('appTheme') || 'olive-cream';
                  document.documentElement.setAttribute('data-theme', ['olive-cream','light','dark'].includes(savedTheme) ? savedTheme : 'olive-cream');
                } catch(e) {}

                // 1. Prevent extensions from adding bis_ and __processed_ attributes to DOM elements
                try {
                  if (typeof Element !== 'undefined' && Element.prototype && Element.prototype.setAttribute) {
                    var origSetAttribute = Element.prototype.setAttribute;
                    Element.prototype.setAttribute = function(name, value) {
                      if (typeof name === 'string' && (name.indexOf('bis_') === 0 || name.indexOf('__processed_') === 0)) {
                        return;
                      }
                      return origSetAttribute.apply(this, arguments);
                    };
                  }
                } catch(e) {}

                // 2. Suppress extension-caused hydration mismatch logs from triggering Next.js dev overlay
                try {
                  if (typeof console !== 'undefined' && console.error) {
                    var origConsoleError = console.error;
                    console.error = function() {
                      for (var i = 0; i < arguments.length; i++) {
                        var arg = arguments[i];
                        var text = typeof arg === 'string' ? arg : (arg && (arg.message || arg.stack)) ? String(arg.message || arg.stack) : '';
                        if (
                          text.indexOf('bis_skin_checked') !== -1 ||
                          text.indexOf('bis_register') !== -1 ||
                          text.indexOf('__processed_') !== -1 ||
                          (text.indexOf('hydrat') !== -1 && (text.indexOf('bis_') !== -1 || text.indexOf('extension') !== -1))
                        ) {
                          return;
                        }
                      }
                      return origConsoleError.apply(console, arguments);
                    };
                  }
                } catch(e) {}

                // 3. Prevent browser extension unhandled rejections from triggering Next.js dev overlay
                window.addEventListener('unhandledrejection', function(event) {
                  var reason = event.reason;
                  var stack = (reason && reason.stack) ? String(reason.stack) : '';
                  var message = (reason && reason.message) ? String(reason.message) : '';
                  if (
                    stack.indexOf('chrome-extension://') !== -1 ||
                    stack.indexOf('moz-extension://') !== -1 ||
                    message.indexOf('M_ID') !== -1 ||
                    message.indexOf('bis_skin_checked') !== -1
                  ) {
                    event.stopImmediatePropagation();
                    event.preventDefault();
                  }
                }, true);

                // 4. Prevent browser extension uncaught errors from triggering Next.js dev overlay
                window.addEventListener('error', function(event) {
                  var filename = event.filename || '';
                  var message = (event.message || '') + '';
                  if (
                    filename.indexOf('chrome-extension://') !== -1 ||
                    filename.indexOf('moz-extension://') !== -1 ||
                    message.indexOf('M_ID') !== -1 ||
                    message.indexOf('bis_skin_checked') !== -1
                  ) {
                    event.stopImmediatePropagation();
                    event.preventDefault();
                  }
                }, true);
              })();
            `,
          }}
        />
      </head>
      <body className="min-h-screen antialiased flex flex-col w-full max-w-full" suppressHydrationWarning>
        <Providers>
          {children}
        </Providers>
        <script
          dangerouslySetInnerHTML={{
            __html: browserFreshnessScript,
          }}
        />
      </body>
    </html>
  );
}
