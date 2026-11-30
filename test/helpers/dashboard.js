// What the dashboard's own POST carries (api-extras.js fromDashboard): a browser's user agent and this server's origin. An Origin header
// alone is not the dashboard, and a test that stands in for the owner's tap sends both.
export const BROWSER_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
export const dashboardHeaders = (base) => ({ origin: base, 'user-agent': BROWSER_UA });
