/* Runs in <head> before first paint: stamps the saved theme + language so the
   page never flashes the wrong palette or direction. External (not inline)
   because the Content-Security-Policy allows no inline script. */
(function () {
  var r = document.documentElement;
  try { var t = localStorage.getItem('gem_theme'); r.setAttribute('data-theme', (t === 'light' || t === 'dark') ? t : 'dark'); }
  catch (e) { r.setAttribute('data-theme', 'dark'); }
  try {
    var l = localStorage.getItem('gem_lang') || 'en';
    if (!/^[a-z]{2}$/.test(l)) l = 'en';
    r.setAttribute('lang', l); r.setAttribute('dir', 'ltr');   // layout never mirrors; Arabic text flows RTL per line (CSS)
    if (l === 'ar') r.classList.add('rtl-text');
  } catch (e) {}
  // data-saver or a very weak CPU: keep the page, drop the ambient drift
  try {
    var c = navigator.connection;
    if ((c && c.saveData) || (navigator.hardwareConcurrency || 8) <= 2) r.classList.add('lowfx');
  } catch (e) {}
})();
