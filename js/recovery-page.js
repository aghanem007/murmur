(function () {
  'use strict';

  // Wire theme toggle button (replaces inline onclick)
  var themeBtn = document.getElementById('recoveryThemeBtn');
  if (themeBtn) {
    themeBtn.addEventListener('click', function () {
      toggleTheme();
    });
  }

  var form = document.getElementById('recoveryForm');
  var message = document.getElementById('recoveryMessage');

  form.addEventListener('submit', async function (e) {
    e.preventDefault();
    var email = document.getElementById('recoveryEmail').value.trim();
    if (!email) return;

    var submitBtn = form.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Sending...';

    try {
      await window._supabase.auth.resetPasswordForEmail(email);
    } catch (err) {
      // fall through — same message either way, so account existence never leaks
    }

    form.style.display = 'none';
    message.style.display = 'block';
    message.className = 'auth-message success';
    message.innerHTML = '<p>If an account exists for that email, a reset link is on its way.</p>';
  });
})();
