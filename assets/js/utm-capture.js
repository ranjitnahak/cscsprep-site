// CSCS Prep — persist utm_* query params for the session.

(function () {
  var STORAGE_KEY = 'cscs_utm';
  var state = {};

  function readStored() {
    try {
      var raw = sessionStorage.getItem(STORAGE_KEY);
      if (!raw) return {};
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
      return parsed;
    } catch (err) {
      return {};
    }
  }

  function writeStored(map) {
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(map));
    } catch (err) {
      /* storage unavailable */
    }
  }

  function capture() {
    var stored = readStored();
    var params = null;
    try {
      params = new URLSearchParams(window.location.search);
    } catch (err) {
      params = null;
    }
    if (params) {
      params.forEach(function (value, key) {
        if (key.indexOf('utm_') === 0 && value) {
          stored[key] = value;
        }
      });
    }
    writeStored(stored);
    state = stored;
  }

  capture();

  window.CSCS_UTM = {
    get: function () {
      var copy = {};
      Object.keys(state).forEach(function (key) {
        copy[key] = state[key];
      });
      return copy;
    },
  };
})();
