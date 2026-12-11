(function () {
  var GFE_LOGIN_FIX_SHIM = 'v1';

  if (typeof globalThis === 'undefined') {
    window.globalThis = window;
  }

  if (!window.queueMicrotask) {
    window.queueMicrotask = function (cb) {
      Promise.resolve().then(function () {
        cb();
      }).catch(function (e) {
        setTimeout(function () { throw e; }, 0);
      });
    };
  }

  if (!Array.prototype.flat) {
    var flatten = function (src, depth, out) {
      for (var i = 0; i < src.length; i++) {
        if (depth > 0 && Array.isArray(src[i])) {
          flatten(src[i], depth - 1, out);
        } else {
          out.push(src[i]);
        }
      }
      return out;
    };
    Object.defineProperty(Array.prototype, 'flat', {
      configurable: true,
      writable: true,
      value: function (depth) {
        var d = depth === undefined ? 1 : Number(depth) || 0;
        return flatten(Object(this), d, []);
      }
    });
  }

  if (!Array.prototype.flatMap) {
    Object.defineProperty(Array.prototype, 'flatMap', {
      configurable: true,
      writable: true,
      value: function (cb) {
        var out = [];
        for (var i = 0; i < this.length; i++) {
          var v = cb.call(this, this[i], i, this);
          if (Array.isArray(v)) {
            for (var j = 0; j < v.length; j++) out.push(v[j]);
          } else {
            out.push(v);
          }
        }
        return out;
      }
    });
  }

  if (!Object.fromEntries) {
    Object.fromEntries = function (entries) {
      var out = {};
      var list = Array.from(entries);
      for (var i = 0; i < list.length; i++) {
        var e = list[i];
        if (Array.isArray(e) && e.length > 0) {
          out[e[0]] = e[1];
        } else if (typeof e === 'string' && e.length === 2) {
          out[e[0]] = e[1];
        }
      }
      return out;
    };
  }

  if (!String.prototype.matchAll) {
    String.prototype.matchAll = function (re) {
      var str = String(this);
      var flags = 'g';
      if (re.ignoreCase) flags += 'i';
      if (re.multiline) flags += 'm';
      if (re.dotAll) flags += 's';
      if (re.unicode) flags += 'u';
      if (re.sticky) flags += 'y';
      var rx = new RegExp(re.source, flags);
      var matches = [];
      var m;
      while ((m = rx.exec(str)) !== null) {
        matches.push(m);
        if (m.index === rx.lastIndex) rx.lastIndex++;
      }
      var idx = 0;
      var iterator = {};
      iterator[Symbol.iterator] = function () {
        return {
          next: function () {
            if (idx < matches.length) {
              return { value: matches[idx++], done: false };
            }
            return { done: true };
          }
        };
      };
      return iterator;
    };
  }

  if (!Promise.allSettled) {
    Promise.allSettled = function (list) {
      var arr = Array.from(list);
      return Promise.all(arr.map(function (p) {
        return Promise.resolve(p).then(
          function (v) { return { status: 'fulfilled', value: v }; },
          function (e) { return { status: 'rejected', reason: e }; }
        );
      }));
    };
  }

  if (!String.prototype.trimStart) {
    String.prototype.trimStart = function () {
      return this.replace(/^[\s\uFEFF\xA0]+/, '');
    };
  }

  if (!String.prototype.trimEnd) {
    String.prototype.trimEnd = function () {
      return this.replace(/[\s\uFEFF\xA0]+$/, '');
    };
  }
})();
