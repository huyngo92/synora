/* Synora theme — nút sáng/tối dùng chung cho mọi tool Synora.
   Nạp trong <head> (không defer) để áp theme trước khi vẽ trang, tránh nháy.
   Nút: <button class="syn-theme-btn" data-syn-theme></button> — icon tự chèn.
   Mặc định theo hệ điều hành; bấm nút để ép light/dark (nhớ trong localStorage). */
(function () {
  var KEY = 'synora-theme';
  var LEGACY = ['mr-theme', 'synora-legacy-theme'];
  var root = document.documentElement;
  var mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : { matches: false };

  function read() {
    try {
      var v = localStorage.getItem(KEY);
      for (var i = 0; !v && i < LEGACY.length; i++) v = localStorage.getItem(LEGACY[i]);
      return v === 'dark' || v === 'light' ? v : null;
    } catch (e) { return null; }
  }
  function isDark() { return root.classList.contains('dark') || (!root.classList.contains('light') && mq.matches); }
  function sync() {
    var d = isDark();
    root.classList.toggle('is-dark', d);
    var label = d ? 'Chuyển sang giao diện sáng' : 'Chuyển sang giao diện tối';
    var btns = document.querySelectorAll('[data-syn-theme]');
    for (var i = 0; i < btns.length; i++) { btns[i].title = label; btns[i].setAttribute('aria-label', label); }
  }
  function set(theme) {
    root.classList.remove('dark', 'light');
    root.classList.add(theme);
    try { localStorage.setItem(KEY, theme); } catch (e) {}
    sync();
  }

  var saved = read();
  if (saved) root.classList.add(saved);

  var ICON = '<svg class="i-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>' +
    '<svg class="i-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>';

  function bind() {
    var btns = document.querySelectorAll('[data-syn-theme]');
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      if (b.dataset.synBound) continue;
      b.dataset.synBound = '1';
      if (!b.innerHTML.trim()) b.innerHTML = ICON;
      b.type = 'button';
      b.addEventListener('click', function () { set(isDark() ? 'light' : 'dark'); });
    }
    sync();
  }
  if (mq.addEventListener) mq.addEventListener('change', sync);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind); else bind();
  sync();

  window.SynoraTheme = { isDark: isDark, set: set, toggle: function () { set(isDark() ? 'light' : 'dark'); } };
})();
