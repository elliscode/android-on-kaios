// KaiOS 3.0.1 / Gecko 84 client. XHR only (no fetch), ES5-style syntax, no build step.
(function () {
  'use strict';

  // Android runs at an integer multiple of the 240x276 usable area (see docker-compose.yml).
  // The frame is shown 240px wide; if it's taller than 276px, a 276px-tall window of it is visible
  // and key 8 pans it in half-screen steps (e.g. 960x2208 -> 240x552 -> top, middle, bottom).
  // Android px = (phone px + pan offset) * scale, where scale = frame width / 240.
  var VIEW_WIDTH = 240;
  var VIEW_HEIGHT = 276;
  var POLL_MS = 1000;

  var screen = document.getElementById('screen');
  var kb = document.getElementById('kb');
  var msg = document.getElementById('msg');
  var ageBar = document.getElementById('age');
  var photo = document.getElementById('photo');
  var msgTimer = null;

  var lastHash = '';
  var frameAt = Date.now(); // phone-clock time the server took the shown screenshot
  var lastUrl = null;
  var androidKeyboard = false; // Android reports an input field has its keyboard up
  var dismissed = false;       // user closed our text box; stays closed until the next tap
  var pan = 0;                 // index into panOffsets(): which window of the frame is visible
  var panDir = 1;              // 1 = next press pans down, -1 = up (bounces at top and bottom)
  var original = null;         // Android field's text when the box opened (null = not loaded yet)
  var openCount = 0;           // identifies the current opening, to ignore stale /field replies
  var HINT = 'Enter=send  Back=close';

  // Session CSRF token, embedded in the page by the server. Sent with every request.
  var csrfMeta = document.querySelector('meta[name="csrf"]');
  var CSRF = csrfMeta ? csrfMeta.getAttribute('content') : '';

  // Opens an XHR with the CSRF header. A 401 means the session is gone: reload to the login page.
  function request(method, path) {
    var xhr = new XMLHttpRequest();
    xhr.open(method, path, true);
    xhr.setRequestHeader('X-CSRF-Token', CSRF);
    xhr.addEventListener('load', function () {
      if (xhr.status === 401) location.reload();
    });
    return xhr;
  }

  function post(path, body) {
    var xhr = request('POST', path);
    xhr.setRequestHeader('Content-Type', 'application/json');
    xhr.send(JSON.stringify(body));
  }

  function poll() {
    var xhr = request('GET', '/frame?h=' + encodeURIComponent(lastHash));
    xhr.responseType = 'blob';
    xhr.timeout = 10000;
    xhr.onload = function () {
      setKeyboard(xhr.getResponseHeader('X-Keyboard') === '1');
      // 200 (new frame) and 204 (unchanged) both say how old the server's latest screenshot is.
      var age = parseInt(xhr.getResponseHeader('X-Frame-Age'), 10);
      if (age >= 0) frameAt = Date.now() - age;
      if (xhr.status === 200) {
        lastHash = xhr.getResponseHeader('X-Hash') || '';
        var url = URL.createObjectURL(xhr.response);
        screen.src = url;
        if (lastUrl) URL.revokeObjectURL(lastUrl);
        lastUrl = url;
      }
      setTimeout(poll, POLL_MS);
    };
    xhr.onerror = xhr.ontimeout = function () {
      setTimeout(poll, POLL_MS);
    };
    xhr.send();
  }

  // Lag indicator: a 1px red bar along the top, empty while the screenshot is under 3s old, filling
  // left to right as it ages from 3s to 33s. Doesn't include the reply's time on the network.
  var AGE_FRESH_MS = 3000; // a healthy link reaches ~2-2.5s just before each poll
  var AGE_FULL_MS = 33000;
  function updateAgeBar() {
    var f = (Date.now() - frameAt - AGE_FRESH_MS) / (AGE_FULL_MS - AGE_FRESH_MS);
    f = Math.min(Math.max(f, 0), 1);
    ageBar.style.width = Math.round(f * VIEW_WIDTH) + 'px';
  }
  setInterval(updateAgeBar, 250);

  function setKeyboard(shown) {
    if (shown && !androidKeyboard) dismissed = false;
    androidKeyboard = shown;
    if (shown && !dismissed) {
      openTextBox();
    } else {
      closeTextBox();
    }
  }

  function textBoxOpen() {
    return kb.style.display === 'block';
  }

  function openTextBox() {
    if (textBoxOpen()) return;
    kb.value = '';
    original = null;
    kb.placeholder = 'Loading...';
    kb.style.display = 'block';
    kb.focus();
    loadFieldText(++openCount);
  }

  // Pre-fill with the Android field's current text, all selected, so typing replaces it and
  // moving the cursor lets you edit it. Skipped if the user already started typing.
  function loadFieldText(id) {
    var xhr = request('GET', '/field');
    xhr.responseType = 'json';
    xhr.timeout = 15000;
    xhr.onloadend = function () {
      if (id !== openCount || !textBoxOpen()) return;
      kb.placeholder = HINT;
      var text = xhr.status === 200 && xhr.response && typeof xhr.response.text === 'string' ? xhr.response.text : '';
      if (kb.value) return; // user typed first; their text will replace the field
      original = text;
      kb.value = text;
      kb.select();
    };
    xhr.send();
  }

  function closeTextBox() {
    if (!textBoxOpen()) return;
    kb.style.display = 'none';
    kb.value = '';
    kb.blur();
  }

  function dismissTextBox() {
    dismissed = true;
    closeTextBox();
  }

  screen.addEventListener('click', function (e) {
    // Clicking the screen while the text box is open just closes it (no tap sent).
    if (textBoxOpen()) {
      dismissTextBox();
      return;
    }
    dismissed = false;
    cursor = { x: e.clientX, y: e.clientY };
    if (!screen.naturalWidth) return; // no frame yet
    post('/tap', framePoint(e.clientX, e.clientY));
  });

  // Device (frame) pixels for a point on the phone's screen, allowing for the pan (key 8).
  function framePoint(clientX, clientY) {
    var scale = screen.naturalWidth / VIEW_WIDTH;
    var x = Math.min(Math.max(clientX, 0), VIEW_WIDTH - 1);
    var y = Math.min(Math.max(clientY, 0), VIEW_HEIGHT - 1) + panOffsets()[pan];
    return { x: Math.round(x * scale), y: Math.round(y * scale) };
  }

  // Where the KaiOS cursor is (its virtual pointer sends mouse events), so swipes start there.
  // Until it moves, the middle of the visible window.
  var cursor = { x: VIEW_WIDTH / 2, y: VIEW_HEIGHT / 2 };
  document.addEventListener('mousemove', function (e) {
    cursor = { x: e.clientX, y: e.clientY };
  });

  kb.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') {
      e.preventDefault();
      // Changed -> replace the Android field's text with ours (empty clears it).
      // Unchanged -> press Enter on Android (e.g. submit a search).
      if (kb.value !== original) {
        post('/text', { text: kb.value, replace: true });
      } else {
        post('/text', { text: '', enter: true });
      }
      dismissTextBox();
    } else if ((e.key === 'Backspace' && !kb.value) ||
               e.key === 'Escape' || e.key === 'GoBack' || e.key === 'BrowserBack') {
      // Close without sending, instead of letting the browser navigate back.
      e.preventDefault();
      dismissTextBox();
    }
  });

  function showMessage(text) {
    msg.textContent = text;
    msg.style.display = 'block';
    clearTimeout(msgTimer);
    msgTimer = setTimeout(function () { msg.style.display = 'none'; }, 4000);
  }

  // Key 7: send the phone's own location to Android (replacing the default).
  function shareLocation() {
    if (!navigator.geolocation) {
      showMessage('No location support in this browser');
      return;
    }
    if (window.isSecureContext === false) {
      showMessage('Location needs the https:// address');
      return;
    }
    showMessage('Getting location...');
    navigator.geolocation.getCurrentPosition(function (pos) {
      var c = pos.coords;
      var xhr = request('POST', '/location');
      xhr.setRequestHeader('Content-Type', 'application/json');
      xhr.onloadend = function () {
        showMessage(xhr.status === 204
          ? 'Location set: ' + c.latitude.toFixed(4) + ', ' + c.longitude.toFixed(4)
          : 'Server failed to set location');
      };
      xhr.send(JSON.stringify({ lat: c.latitude, lng: c.longitude, accuracy: c.accuracy }));
    }, function (err) {
      showMessage('Location failed: ' + (err.message || 'error ' + err.code));
    }, { enableHighAccuracy: true, timeout: 30000, maximumAge: 60000 });
  }

  // Key 9: take a photo with the phone's camera (or pick one) and put it in Android's gallery.
  photo.addEventListener('change', function () {
    var file = photo.files && photo.files[0];
    if (!file) return;
    showMessage('Sending photo...');
    var xhr = request('POST', '/photo');
    xhr.setRequestHeader('Content-Type', file.type || 'image/jpeg');
    xhr.timeout = 120000;
    xhr.upload.onprogress = function (e) {
      if (e.lengthComputable) showMessage('Sending photo... ' + Math.round(e.loaded * 100 / e.total) + '%');
    };
    xhr.onloadend = function () {
      showMessage(xhr.status === 200 ? 'Photo added to Android gallery' : 'Photo failed (' + xhr.status + ')');
    };
    xhr.send(file);
    photo.value = ''; // allow choosing another photo later
  });

  // Top offsets (px) of the visible window, evenly spaced from the top to the bottom, at most half
  // a screen apart. The last one shows the frame's bottom edge exactly, whatever its aspect ratio.
  // 240x552 (Android) -> [0, 138, 276]; 240x520 (iPhone) -> [0, 122, 244] = top, middle, bottom.
  function panOffsets() {
    var max = 0;
    if (screen.naturalWidth) {
      max = Math.max(0, Math.round(screen.naturalHeight * VIEW_WIDTH / screen.naturalWidth) - VIEW_HEIGHT);
    }
    var steps = Math.ceil(max / (VIEW_HEIGHT / 2));
    var offsets = [0];
    for (var i = 1; i <= steps; i++) offsets.push(Math.round(max * i / steps));
    return offsets;
  }

  function showPan(n) {
    pan = n;
    screen.style.marginTop = (-panOffsets()[pan]) + 'px';
  }

  // Top -> middle -> bottom -> middle -> top -> ...
  function panNext() {
    var last = panOffsets().length - 1;
    if (last === 0) return;
    if (pan + panDir < 0 || pan + panDir > last) panDir = -panDir;
    showPan(pan + panDir);
  }

  // Keys (ignored while typing in the text box):
  //   2 / 0 = scroll up / down, * / # = swipe left / right (all starting at the cursor);
  //     the same one twice quickly sends a super swipe (a long flick; 0 twice closes the app under
  //     the cursor in the app switcher),
  //   8 = pan top -> middle -> bottom -> middle -> top,
  //   7 = share the phone's location with Android, 9 = take a photo into Android's gallery,
  //   4 = open/close the notification shade (1 is left alone: it's the KaiOS browser's zoom),
  //   Call = Home, 6 = app switcher.
  // Scroll directions say where the content goes: 'down' swipes up, 'right' swipes to the left.
  var SCROLL_KEYS = { '2': 'up', '0': 'down', '*': 'left', '#': 'right' };
  var NAV_KEYS = { 'Call': 'home', '6': 'switcher' };
  var DOUBLE_PRESS_MS = 400;
  var lastScroll = { key: null, at: 0 };

  document.addEventListener('keydown', function (e) {
    if (textBoxOpen()) return;
    if (e.key === '7') {
      e.preventDefault();
      shareLocation();
      return;
    }
    if (e.key === '4') {
      e.preventDefault();
      post('/notifications', {});
      return;
    }
    if (e.key === '9') {
      e.preventDefault();
      photo.click();
      return;
    }
    if (e.key === '8') {
      e.preventDefault();
      panNext();
      return;
    }
    if (NAV_KEYS[e.key]) {
      e.preventDefault();
      post('/key', { name: NAV_KEYS[e.key] });
      return;
    }
    var dir = SCROLL_KEYS[e.key];
    if (!dir) return;
    e.preventDefault();
    if (!screen.naturalWidth) return; // no frame yet
    var now = Date.now();
    // A held key's repeats stay normal scrolls and don't count as a double press.
    var big = !e.repeat && lastScroll.key === e.key && now - lastScroll.at < DOUBLE_PRESS_MS;
    // After a super swipe start over, so a third press is a normal one again.
    lastScroll = big || e.repeat ? { key: null, at: 0 } : { key: e.key, at: now };
    var start = framePoint(cursor.x, cursor.y);
    post('/scroll', { dir: dir, x: start.x, y: start.y, super: big });
  });

  // Keep the pan valid if the frame size changes (e.g. Android resolution changed).
  screen.addEventListener('load', function () {
    if (pan >= panOffsets().length) {
      panDir = 1;
      showPan(0);
    }
  });

  poll();
})();
