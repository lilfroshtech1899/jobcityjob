/* Shared redirect helper for static error/route pages.
 * The destination is declared on <html data-redirect="..."> so no inline
 * JavaScript is required (compatible with a strict Content Security Policy).
 */
(function () {
  "use strict";
  var target = document.documentElement.getAttribute("data-redirect");
  if (target && target.charAt(0) === "/" && target.charAt(1) !== "/") {
    window.location.replace(target);
  }
})();
