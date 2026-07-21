(function () {
  'use strict';

  // Wire theme toggle button (replaces inline onclick)
  var themeBtn = document.getElementById('signupThemeBtn');
  if (themeBtn) {
    themeBtn.addEventListener('click', function () {
      toggleTheme();
    });
  }

  var form = document.getElementById('signupForm');
  var password = document.getElementById('password');
  var confirmPassword = document.getElementById('confirmPassword');
  var errorEl = document.getElementById('signupError');
  var message = document.getElementById('signupMessage');

  function showError(text) {
    errorEl.textContent = text;
    errorEl.hidden = false;
  }

  function validate() {
    var name = document.getElementById('displayName').value.trim();
    var email = document.getElementById('email').value.trim();

    if (name.length < 3) return 'Display name needs at least 3 characters.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return 'That email doesn’t look right.';
    if (password.value.length < 8) return 'Password needs at least 8 characters.';
    if (password.value !== confirmPassword.value) return 'Passwords don’t match.';
    if (!document.getElementById('agreeTerms').checked) return 'You’ll need to accept the terms.';
    return null;
  }

  confirmPassword.addEventListener('input', function () {
    if (confirmPassword.value && password.value !== confirmPassword.value) {
      showError('Passwords don’t match.');
    } else {
      errorEl.hidden = true;
    }
  });

  form.addEventListener('submit', async function (e) {
    e.preventDefault();

    var problem = validate();
    if (problem) { showError(problem); return; }
    errorEl.hidden = true;

    var submitBtn = form.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Creating account...';

    try {
      var { error } = await window._supabase.auth.signUp({
        email: document.getElementById('email').value.trim(),
        password: password.value,
        options: {
          data: { display_name: document.getElementById('displayName').value.trim() }
        }
      });

      if (error) {
        showError(error.message);
        submitBtn.disabled = false;
        submitBtn.textContent = 'Create my account';
        return;
      }

      form.style.display = 'none';
      message.style.display = 'block';
      message.className = 'auth-message success';
      message.innerHTML =
        '<p><strong>You’re in.</strong></p>' +
        '<p>Check your inbox for a verification link, then sign in from the board.</p>' +
        '<a href="index.html" class="btn">Back to the board</a>';
    } catch (err) {
      showError('Something went wrong. Check your connection and try again.');
      submitBtn.disabled = false;
      submitBtn.textContent = 'Create my account';
    }
  });
})();
