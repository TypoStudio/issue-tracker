function handler(event) {
  var request = event.request;
  var uri = request.uri;

  // /api and /upload are routed by their own behaviors (defensive guard).
  // /.well-known/ holds static metadata (OAuth discovery) that has no extension.
  // Only real static assets (known file extensions) pass through; everything else is an
  // SPA client route. A bare "contains a dot" test misroutes ids like /profile/a@b.com.
  if (uri.indexOf('/api/') !== 0 && uri.indexOf('/upload/') !== 0 && uri.indexOf('/.well-known/') !== 0) {
    if (!/\.(html|js|mjs|css|json|map|ico|svg|png|jpe?g|gif|webp|avif|woff2?|ttf|otf|txt|md|tgz|xml|webmanifest|wasm)$/i.test(uri)) {
      request.uri = '/index.html';
    }
  }
  return request;
}
