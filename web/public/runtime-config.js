// Settings of this deployment that the page reads when it loads, before the app starts.
//
// Empty here: the values compiled into the bundle (VITE_SITE_NAME, VITE_GOOGLE_CLIENT_ID,
// VITE_SLACK_CLIENT_ID, VITE_DEPLOY_LOG_URL) apply. A deployment that runs a prebuilt bundle,
// such as the Docker image, replaces this file with its own values (docker/web-entrypoint.sh);
// see src/utils/runtimeConfig.ts for the keys.
window.__ISSUE_TRACKER_CONFIG__ = window.__ISSUE_TRACKER_CONFIG__ || {};
