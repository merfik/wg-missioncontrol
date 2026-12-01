/* Loads in <head> before first paint to set the theme without a flash.
   Dark is the default when no preference is stored. */
(function () {
  var theme = 'dark';
  try {
    var stored = localStorage.getItem('wg-theme');
    if (stored === 'light' || stored === 'dark') theme = stored;
  } catch (e) {}
  document.documentElement.setAttribute('data-theme', theme);
})();