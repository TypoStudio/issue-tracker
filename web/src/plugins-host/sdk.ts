// it-plugin.js — the SDK injected into every plugin page (IST-60 §3).
//
// The page runs in a sandboxed srcdoc iframe without allow-same-origin, so it has no token, no
// cookies and no network (CSP connect-src 'none'). Everything goes through `window.it`, which
// posts `{ it: "plugin/1", id, method, params }` to the host and resolves with the reply.
//
// Issue ids: every method that takes an issue `id` takes the issue's id (uuid) as returned by
// `it.issues.search/get/create`. The host remembers which project each returned issue belongs to,
// so fetch an issue through the SDK before acting on it — or pass `{ projectId, id }` instead of
// the bare id. Unknown ids are rejected with code `UNKNOWN_ISSUE`.
//
// Kept as a string (not a module) because it is inlined into srcdoc; it must never contain the
// sequence "</" + "script".

export const PLUGIN_MESSAGE_TAG = 'plugin/1'

export const PLUGIN_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'"

export const PLUGIN_SDK_SOURCE = `(function () {
  'use strict';
  var TAG = 'plugin/1';
  var seq = 0;
  var pending = {};
  window.addEventListener('message', function (e) {
    if (e.source !== window.parent) return;
    var d = e.data;
    if (!d || d.it !== TAG || typeof d.id !== 'string' || !pending[d.id]) return;
    var p = pending[d.id];
    delete pending[d.id];
    if (d.error) {
      var err = new Error(d.error.message || d.error.code || 'Error');
      err.code = d.error.code;
      p.reject(err);
    } else {
      p.resolve(d.result);
    }
  });
  function call(method, params) {
    return new Promise(function (resolve, reject) {
      var id = 'm' + (++seq);
      pending[id] = { resolve: resolve, reject: reject };
      var payload;
      try { payload = JSON.parse(JSON.stringify(params === undefined ? null : params)); }
      catch (e) { delete pending[id]; reject(e); return; }
      window.parent.postMessage({ it: TAG, id: id, method: method, params: payload }, '*');
    });
  }
  var it = {
    me: function () { return call('me'); },
    context: function () { return call('context'); },
    users: { list: function () { return call('users.list'); } },
    teams: { list: function () { return call('teams.list'); } },
    projects: { list: function () { return call('projects.list'); } },
    issues: {
      search: function (q) { return call('issues.search', q || {}); },
      get: function (code) { return call('issues.get', { code: code }); },
      create: function (input) { return call('issues.create', input || {}); },
      update: function (id, patch) { return call('issues.update', { id: id, patch: patch || {} }); },
      assign: function (id, input) { return call('issues.assign', { id: id, input: input || {} }); }
    },
    comments: { add: function (id, body) { return call('comments.add', { id: id, body: body }); } },
    pluginData: {
      get: function (issueId) { return call('pluginData.get', { id: issueId }); },
      set: function (issueId, data) { return call('pluginData.set', { id: issueId, data: data }); }
    },
    ui: {
      openPage: function (pageKey, params) { return call('ui.openPage', { pageKey: pageKey, params: params || {} }); },
      toast: function (message) { return call('ui.toast', { message: String(message) }); },
      openIssue: function (code) { return call('ui.openIssue', { code: String(code) }); },
      openCalendar: function (opts) { return call('ui.openCalendar', opts || {}); }
    }
  };
  Object.defineProperty(window, 'it', { value: Object.freeze(it), writable: false, configurable: false });
})();`

const escapeAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;')

/**
 * Puts the CSP meta and the SDK at byte 0 of the document, before anything the page wrote.
 * Searching for the page's own <head> is unsafe: a commented-out `<!-- <head> -->` would swallow the
 * injection, and a script placed before <head> would run before the policy exists. A <meta> in the
 * "before html" state makes the parser open the implied <html>/<head> right there, so the policy is
 * the first thing parsed and the page's own <html>/<head> tags merge into the already-open ones.
 */
export function buildPluginSrcdoc(html: string): string {
  const inject =
    `<!doctype html>` +
    `<meta http-equiv="Content-Security-Policy" content="${escapeAttr(PLUGIN_CSP)}">` +
    `<script>${PLUGIN_SDK_SOURCE}</` + `script>`
  // The page's own doctype would come after our markup and be ignored anyway; dropping it keeps the
  // output tidy. Nothing else is touched.
  return inject + html.replace(/^\s*<!doctype[^>]*>/i, '')
}
