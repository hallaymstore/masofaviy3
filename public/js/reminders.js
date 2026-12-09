(function () {
  'use strict';
  var script = document.querySelector('script[src*="reminders.js"]');
  var endpoint = script ? script.getAttribute('data-endpoint') || '/api/reminders' : '/api/reminders';
  var csrf = script ? script.getAttribute('data-csrf') || '' : '';
  document.querySelectorAll('[data-reminder-complete]').forEach(function (button) {
    button.addEventListener('click', function () {
      var id = button.getAttribute('data-reminder-complete');
      if (!id) return;
      button.disabled = true;
      button.textContent = 'Saqlanmoqda...';
      fetch(endpoint + '/' + encodeURIComponent(id) + '/complete', {
        method: 'POST',
        headers: { 'X-CSRF-Token': csrf },
        credentials: 'same-origin'
      }).then(function (response) {
        return response.json().then(function (data) {
          if (!response.ok || !data.ok) throw new Error(data.message || 'Vazifa yakunlanmadi.');
          return data;
        });
      }).then(function () {
        var card = button.closest('.reminder-card');
        if (card) {
          card.classList.add('is-complete');
          var badge = document.createElement('span');
          badge.className = 'badge badge-ok';
          badge.textContent = 'Bajarilgan';
          button.replaceWith(badge);
        }
      }).catch(function (error) {
        button.disabled = false;
        button.textContent = '✓ Bajarildi';
        window.alert(error && error.message ? error.message : 'Vazifani bajarilgan deb belgilab bo‘lmadi.');
      });
    });
  });
})();