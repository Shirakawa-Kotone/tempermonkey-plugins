(function () {
  function checkType(file, type) {
    return RegExp('[^\\/]+\\.' + type).test(file);
  }

  function getBasePath(filePath) {
    const searchIndex = filePath.indexOf('?');
    const slash = '/';

    if (searchIndex !== -1) {
      filePath = filePath.substring(0, searchIndex);
    }
    const pair = filePath.split(slash + slash);
    const arr = pair[1].split(slash);

    arr.splice(arr.length - 1, 1, '');

    return pair[0] + slash + slash + arr.join('/');
  }

  const currentScript = document.currentScript || (function () {
    const scripts = document.getElementsByTagName('script');

    return scripts[scripts.length - 1];
  }());
  const basePath = getBasePath(currentScript.src);

  function getFullPath(filePath) {
    if (filePath.indexOf('://') !== -1) {
      return filePath;
    }
    const origin = basePath + filePath;
    const slash = '/';
    const pair = origin.split(slash + slash);
    const arr = pair[1].split(slash);
    const output = [];
    let i = 0;

    while (arr[i]) {
      const item = arr[i];

      if (item === '..') {
        output.pop();
      } else if (item !== '.') {
        output.push(item);
      }
      i += 1;
    }

    return pair[0] + slash + slash + output.join('/');
  }
  const doc = document;
  const __caches__ = new Map();
  const __queue__ = [];

  function handleQueue() {
    Array.from(__queue__).forEach(function (item, index) {
      let allDone = true;

      item.requires.forEach(function (subItem) {
        if (!__caches__.get(subItem).loaded) {
          allDone = false;
        }
      });

      if (allDone) {
        const active = __queue__.splice(index, 1);

        active[0].callback();
      }
    });
  }

  function insertStyle(filePath) {
    const link = doc.createElement('link');

    link.rel = 'stylesheet';
    link.href = filePath;
    currentScript.parentNode.insertBefore(link, currentScript);
  }

  function insertScript(filePath) {
    const script = doc.createElement('script');

    script.src = filePath;

    script.onload = function () {
      __caches__.set(filePath, { loaded: true });
      handleQueue();

      script.onload = null;
    };
    currentScript.parentNode.insertBefore(script, currentScript);
  }

  function insertAsset(assetPaths, cb) {
    assetPaths.forEach(function (assetPath) {
      const fullPath = getFullPath(assetPath);

      if (checkType(assetPath, 'css')) {
        if (!__caches__.has(fullPath)) {
          insertStyle(fullPath);
          __caches__.set(fullPath, { loaded: true });
        }
      } else if (checkType(assetPath, 'js')) {
        if (!__caches__.has(fullPath)) {
          insertScript(fullPath);
          __caches__.set(fullPath, { loaded: false });
        }
      }
    });

    if (cb) {
      let allDone = true;

      __caches__.forEach(function (item) {
        if (!item.loaded) {
          allDone = false;
        }
      });

      if (allDone) {
        cb();
      } else {
        __queue__.push({ requires: Array.from(__caches__.keys()), callback: cb });
      }
    }
  }

  insertAsset(['https://turing.captcha.qcloud.com/TJCaptcha.js', 'https://res.wx.qq.com/open/js/jweixin-1.3.2.js'], function () {
    insertAsset(['./sdk.js?timestamp=' + (new Date()).getTime()]);
  });
})();
