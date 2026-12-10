(function () {
  'use strict';
  if (window.addEventListener) {
    // Revalidate server-rendered account content after restoration from browser history.
    window.addEventListener('pageshow', function (event) {
      if (event.persisted) window.location.reload();
    });
  }
}());
