(function () {
  'use strict';
  var params = new URLSearchParams(window.location.search);
  var id = params.get('id');
  if (id) {
    location.replace('index.html?community=' + encodeURIComponent(id));
  } else {
    location.replace('index.html');
  }
})();
