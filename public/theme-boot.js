// Applies the stored theme before first paint to avoid a flash. A separate file (not an
// inline script) so the Content-Security-Policy can forbid inline scripts.
try {
  var p = localStorage.getItem('aline.themeHint');
  var dark = p === 'dark' || (p !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  // An explicit theme overrides the media-based theme-color pair in index.html.
  if (p === 'dark' || p === 'light') {
    var metas = document.querySelectorAll('meta[name="theme-color"]');
    for (var i = 0; i < metas.length; i++) metas[i].setAttribute('content', dark ? '#121218' : '#F7F8FA');
  }
} catch (e) {}
