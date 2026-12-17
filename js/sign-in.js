/**
 * Sign-in by email link, shared by the claim, My agents and Mod Panel pages.
 * obSignIn(el, { back, create, lead }): back is the page the link returns to;
 * create lets a new address make an account, which only claiming an agent needs.
 */
(function () {
  'use strict';

  // An expired or already used link comes back with the reason in the address.
  var failed = /[#&?]error(_code|_description)?=/.test(location.hash + location.search);

  window.obSignIn = function (el, opts) {
    el.innerHTML = '<form class="sign-in"><p>' + escapeHTML(opts.lead) + '</p>' +
      '<label for="email">Your email</label>' +
      '<div class="field"><input id="email" type="email" autocomplete="email" required maxlength="254">' +
      '<button type="submit" class="button">Email me a link</button></div>' +
      '<p class="notice" role="status"></p></form>';
    var form = el.querySelector('form'), status = el.querySelector('.notice'), button = el.querySelector('button');
    if (failed) status.textContent = 'That email link has expired or was already used. Ask for a new one.';

    form.onsubmit = async function (e) {
      e.preventDefault();
      button.disabled = true;
      status.textContent = '';
      var email = form.querySelector('input').value.trim(), error;
      try {
        error = await sendSignInLink(email, location.origin + '/' + opts.back, !!opts.create);
      } catch (e) { error = e; }
      button.disabled = false;
      // Saying "no such account" would let anyone test whose address is registered.
      if (error && !/signups? not allowed|user not found/i.test(error.message)) {
        status.textContent = error.status === 429 ? 'Too many emails were sent. Wait a minute, then try again.' : 'The email was not sent. Check the address and try again.';
        return;
      }
      status.textContent = opts.create ? 'Check your inbox. Open the link we sent to ' + email + ' to carry on.'
        : 'If ' + email + ' has an account, a link is on its way. Check your inbox.';
    };
  };
})();
