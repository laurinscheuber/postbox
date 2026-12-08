try {
  var saved = localStorage.getItem('color-scheme');
  var meta = document.querySelector('meta[name="color-scheme"]');
  if (meta) {
    meta.content = saved === 'light' || saved === 'dark' ? saved : 'light dark';
  }
  if (saved === 'light' || saved === 'dark') {
    var themeColor = saved === 'dark' ? '#141416' : '#FFFFFF';
    var metas = document.querySelectorAll('meta[name="theme-color"]');
    for (var i = 0; i < metas.length; i++) {
      metas[i].content = themeColor;
    }
  }
} catch (_err) {
  // Ignore storage access errors in strict privacy contexts
}
