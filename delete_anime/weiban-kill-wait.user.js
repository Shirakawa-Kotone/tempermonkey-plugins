// ==UserScript==
// @name         微伴 · 一键完成（动画禁用 + 视频跳过 + 自动翻页）
// @namespace    http://tampermonkey.net/
// @version      6.3
// @description  weiban/mcwk 课程页面 — 杀掉所有动画/延迟/视频，自动翻页答题完成
// @author       You
// @match        *://weiban.mycourse.cn/*
// @match        *://mcwk.mycourse.cn/*
// @grant        none
// @run-at       document-start
// ==/UserScript==

(function () {
  'use strict';

  var L = console.log.bind(console, '[微伴]');

  /* ======== 只在 iframe 的课程页面执行 ======== */
  if (!location.hostname.includes('mcwk') && !location.hostname.includes('weiban')) return;

  /* ======== 功能开关（localStorage 持久化） ======== */
  var F = {
    anim: true, timer: true, rAF: true,
    audio: true, video: true, speed: 64,
  };
  try {
    var saved = localStorage.getItem('_wbFeatures');
    if (saved) { var p = JSON.parse(saved); Object.keys(p).forEach(function(k) { if (k in F) F[k] = p[k]; }); }
  } catch(e) {}
  function saveF() { try { localStorage.setItem('_wbFeatures', JSON.stringify(F)); } catch(e) {} }

  /* ======== 保存原始方法 ======== */
  var _origSi = window.setInterval.bind(window);
  var _origRaf = window.requestAnimationFrame.bind(window);
  var _origAudioPlay = HTMLAudioElement.prototype.play;

  /* ======== 根据开关覆写方法 ======== */
  function applyPatches() {
    window.setInterval = function(fn, d) {
      return _origSi(fn, F.timer && d != null && d > 10 ? 10 : d);
    };

    window.requestAnimationFrame = function(cb) {
      if (F.rAF) return _origRaf(function(){ cb(performance.now()); });
      return _origRaf(cb);
    };

    HTMLAudioElement.prototype.play = function() {
      if (!F.audio) return _origAudioPlay.apply(this, arguments);
      this.muted = true; this.volume = 0; this.pause();
      return Promise.resolve();
    };

    // 视频播放速度
    document.querySelectorAll('video').forEach(function(el) {
      if (F.video && F.speed > 1) { el.playbackRate = F.speed; el.muted = true; }
    });
  }

  applyPatches();

  /* ======== CSS 动画样式（保存引用以便开关） ======== */
  var _styleEl = document.createElement('style');
  _styleEl.textContent = [
    '*,*::before,*::after{animation-duration:.001s!important;animation-delay:0s!important;animation-iteration-count:1!important;transition-duration:0s!important;transition-delay:0s!important}',
    '.wktemp-active [class*="page-"]{opacity:1!important;visibility:visible!important}',
  ].join('');
  (document.head || document.documentElement).appendChild(_styleEl);

  function toggleAnimStyle(on) {
    _styleEl.disabled = !on;
    if (on) {
      document.querySelectorAll('[class*="page-"],[class*="btn-"]').forEach(function(el) {
        el.style.setProperty('opacity', '1', 'important');
        el.style.setProperty('transform', 'none', 'important');
      });
    }
  }

  /* ======== @keyframes 篡改 ======== */
  function killKeyframes() {
    try {
      for (var si = 0; si < document.styleSheets.length; si++) {
        var ss = document.styleSheets[si];
        if (!ss.cssRules) continue;
        for (var ri = 0; ri < ss.cssRules.length; ri++) {
          var rule = ss.cssRules[ri];
          if (rule.type === CSSRule.KEYFRAMES_RULE) {
            for (var fi = 0; fi < rule.cssRules.length; fi++) {
              var f = rule.cssRules[fi];
              if (f.type === CSSRule.KEYFRAME_RULE) {
                if (f.style.getPropertyValue('opacity') !== '') f.style.setProperty('opacity', '1', 'important');
                if (f.style.getPropertyValue('visibility') !== '') f.style.setProperty('visibility', 'visible', 'important');
              }
            }
          }
          if (rule.type === CSSRule.STYLE_RULE && rule.style) {
            var anim = rule.style.getPropertyValue('animation');
            if (anim && /\d+\.?\d*s/.test(anim)) {
              var parts = anim.trim().split(/\s+/), tc = 0;
              var np = parts.map(function(p) {
                if (/^\d+\.?\d*s$/.test(p)) { tc++; return tc === 1 ? p : '0s'; }
                return p;
              });
              rule.style.setProperty('animation', np.join(' '), 'important');
            }
          }
        }
      }
    } catch(e) {}
  }

  /* ======== MutationObserver（内部检查 anim 开关） ======== */
  function applyVideoSpeed() {
    document.querySelectorAll('video').forEach(function(el) {
      if (F.video && F.speed > 1) { el.playbackRate = F.speed; el.muted = true; }
    });
  }

  var _observer = new MutationObserver(function() {
    applyVideoSpeed();
    if (F.anim) {
      document.querySelectorAll('.wktemp-active [class*="page-"],[class*="btn-"],[class*="box"]').forEach(function(el) {
        el.style.setProperty('opacity', '1', 'important');
        el.style.setProperty('animation-delay', '0s', 'important');
      });
    }
  });
  _observer.observe(document.documentElement, {
    childList: true, subtree: true, attributes: true,
    attributeFilter: ['class', 'style'],
  });

  /* ======== 初始收割 ======== */
  function doHarvest() {
    killKeyframes();
    document.querySelectorAll('[class*="page-"]').forEach(function(el) {
      el.style.setProperty('opacity', '1', 'important');
      el.style.setProperty('transform', 'none', 'important');
    });
    document.querySelectorAll('[class*="btn-"]').forEach(function(el) {
      el.style.setProperty('opacity', '1', 'important');
      el.style.setProperty('animation-delay', '0s', 'important');
      if (el.style.display === 'none') el.style.display = '';
    });
    document.querySelectorAll('.loader, .loading, [class*="spinner"]').forEach(function(el) {
      el.style.display = 'none';
    });
    document.querySelectorAll('audio').forEach(function(el) { el.muted = true; el.volume = 0; el.pause(); });
    applyVideoSpeed();
    document.querySelectorAll('[class*="page-"],[class*="btn-"]').forEach(function(el) {
      el.dispatchEvent(new Event('animationend'));
      el.dispatchEvent(new Event('transitionend'));
    });
  }

  function onLoad() {
    doHarvest();
    setTimeout(doHarvest, 50);
    setTimeout(doHarvest, 150);
    L('初始化完成');
  }
  if (document.readyState === 'complete') onLoad();
  else window.addEventListener('load', onLoad);

  /* ======== 暂停控制（供自动完成用） ======== */
  var _autoPause = false;
  var _autoBtn = null;

  /* ======== 控制台面板 ======== */
  // 仅在 mcwk 课程页面显示
  if (location.hostname.indexOf('mcwk') > -1 && location.pathname.indexOf('/course/') > -1) {
    window.addEventListener('load', function() {
      // ---- 构建面板 ----
      var panel = document.createElement('div');
      panel.id = '_wbPanel';
      var minimized = false;

      // 标题栏
      var title = document.createElement('div');
      title.textContent = '🛠 微伴控制台';
      title.style.cssText = 'padding:8px 12px;background:linear-gradient(135deg,#667eea,#764ba2);color:#fff;font:bold 13px/1.4 sans-serif;border-radius:10px 10px 0 0;cursor:move;user-select:none;display:flex;justify-content:space-between;align-items:center';

      var minBtn = document.createElement('span');
      minBtn.textContent = '—';
      minBtn.style.cssText = 'cursor:pointer;font-size:16px;padding:0 4px';
      minBtn.onclick = function(e) { e.stopPropagation(); toggleMin(); };
      title.appendChild(minBtn);

      // 主体
      var body = document.createElement('div');
      body.style.cssText = 'padding:8px 10px;background:#fff;border-radius:0 0 10px 10px;font:12px/1.4 sans-serif';

      // ---- 开关定义 ----
      var switches = [
        { key: 'anim',  label: '🎬 禁用动画' },
        { key: 'timer', label: '⏱ 加速定时器' },
        { key: 'rAF',   label: '🔄 加速 rAF' },
        { key: 'audio', label: '🔇 静音音频' },
        { key: 'video', label: '🎬 视频加速' },
      ];

      function onSwitchChange(key, on) {
        if (key === 'anim') toggleAnimStyle(on);
        if (key === 'timer' || key === 'audio' || key === 'rAF' || key === 'video') applyPatches();
      }

      switches.forEach(function(s) {
        var row = document.createElement('div');
        row.style.cssText = 'display:flex;justify-content:space-between;align-items:center;padding:4px 0;border-bottom:1px solid #f0f0f0';

        var label = document.createElement('span');
        label.textContent = s.label;
        label.style.cssText = 'color:#333';

        var tog = document.createElement('div');
        tog.style.cssText = 'width:36px;height:18px;border-radius:9px;cursor:pointer;transition:background .2s;position:relative;background:#4CAF50';
        var dot = document.createElement('div');
        dot.style.cssText = 'width:14px;height:14px;border-radius:50%;background:#fff;position:absolute;top:2px;right:2px;transition:right .2s;box-shadow:0 1px 3px rgba(0,0,0,.2)';

        function setToggleState(on) {
          F[s.key] = on;
          saveF();
          tog.style.background = on ? '#4CAF50' : '#ccc';
          dot.style.right = on ? '2px' : '20px';
          onSwitchChange(s.key, on);
        }

        tog.onclick = function() { setToggleState(!F[s.key]); };
        tog.appendChild(dot);
        row.appendChild(label);
        row.appendChild(tog);
        body.appendChild(row);
        // 初始状态
        setToggleState(F[s.key]);
      });

      // ---- 视频倍率选择器 ----
      var speedRow = document.createElement('div');
      speedRow.style.cssText = 'display:flex;align-items:center;gap:3px;padding:6px 0 4px;font:12px sans-serif;flex-wrap:wrap';
      var speedLabel = document.createElement('span');
      speedLabel.textContent = '⚡ 倍速';
      speedLabel.style.cssText = 'color:#666;white-space:nowrap';
      speedRow.appendChild(speedLabel);

      var speeds = [1, 2, 4, 8, 16, 32, 64];
      var speedBtns = {};
      speeds.forEach(function(s) {
        var b = document.createElement('div');
        b.textContent = s + 'x';
        b.style.cssText = [
          'padding:1px 5px','border-radius:3px','cursor:pointer',
          'font:bold 10px sans-serif','transition:all .2s',
          F.speed === s ? 'background:#667eea;color:#fff' : 'background:#eee;color:#666',
        ].join(';');
        b.onclick = function() {
          F.speed = s; saveF();
          Object.values(speedBtns).forEach(function(btn) {
            btn.style.background = '#eee'; btn.style.color = '#666';
          });
          b.style.background = '#667eea'; b.style.color = '#fff';
          applyVideoSpeed();
        };
        speedRow.appendChild(b);
        speedBtns[s] = b;
      });
      body.appendChild(speedRow);

      // 分隔线
      var sep = document.createElement('div');
      sep.style.cssText = 'height:1px;background:#e0e0e0;margin:6px 0';
      body.appendChild(sep);

      // 一键完成按钮
      var autoRow = document.createElement('div');
      autoRow.style.cssText = 'display:flex;gap:6px';
      var autoBtn2 = document.createElement('button');
      autoBtn2.textContent = '🚀 一键完成';
      autoBtn2.style.cssText = 'flex:1;padding:8px;border:none;border-radius:6px;background:linear-gradient(135deg,#667eea,#764ba2);color:#fff;font:bold 13px sans-serif;cursor:pointer';
      _autoBtn = autoBtn2;

      var pauseBtn = document.createElement('button');
      pauseBtn.textContent = '⏸️';
      pauseBtn.title = '暂停/继续';
      pauseBtn.style.cssText = 'width:36px;padding:8px;border:none;border-radius:6px;background:#f0f0f0;color:#333;font:14px sans-serif;cursor:pointer';

      autoBtn2.onclick = function() {
        autoBtn2.textContent = '⏳ 运行中...';
        autoBtn2.style.pointerEvents = 'none';
        pauseBtn.style.display = '';
        startAutoComplete();
      };
      pauseBtn.onclick = function() {
        _autoPause = !_autoPause;
        pauseBtn.textContent = _autoPause ? '▶️' : '⏸️';
        pauseBtn.style.background = _autoPause ? '#f5576c' : '#f0f0f0';
        pauseBtn.style.color = _autoPause ? '#fff' : '#333';
        L(_autoPause ? '⏸️ 暂停' : '▶️ 继续');
      };
      pauseBtn.style.display = 'none';

      autoRow.appendChild(autoBtn2);
      autoRow.appendChild(pauseBtn);
      body.appendChild(autoRow);

      // ---- 组装 ----
      var container = document.createElement('div');
      container.style.cssText = [
        'position:fixed', 'bottom:20px', 'right:16px', 'z-index:999999',
        'width:220px', 'box-shadow:0 4px 20px rgba(0,0,0,.25)',
        'border-radius:12px', 'transition:transform .2s',
      ].join(';');

      container.appendChild(title);
      container.appendChild(body);
      document.body.appendChild(container);

      function toggleMin() {
        minimized = !minimized;
        body.style.display = minimized ? 'none' : '';
        minBtn.textContent = minimized ? '▢' : '—';
        container.style.width = minimized ? 'auto' : '220px';
        if (minimized) {
          container.style.background = 'linear-gradient(135deg,#667eea,#764ba2)';
          container.style.borderRadius = '20px';
          title.style.borderRadius = '20px';
          title.querySelector('span').textContent = '🛠';
        } else {
          container.style.background = '';
          container.style.borderRadius = '12px';
          title.style.borderRadius = '10px 10px 0 0';
          title.querySelector('span').textContent = '—';
        }
      }

      L('🛠 微伴控制台已加载');
    });
  }

  /* ======== 自动完成逻辑（保持不变） ======== */
  function startAutoComplete() {
    L('开始自动完成流程...');

    function makeUUID() {
      var d = new Date().getTime();
      return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c) {
        var r = (d + Math.random() * 16) % 16 | 0;
        d = Math.floor(d / 16);
        return (c === 'x' ? r : (r & 3 | 8)).toString(16);
      });
    }
    var PERSISTENT_UUID = makeUUID();

    var nonstrMap = new Map([
      [1, 'vfzLKA1U'], [3, 'DZrcOZM'], [5, 'HBmefE'], [8, 'SckEfiF'], [9, 'NJBaDN'],
    ]);

    var u = new URLSearchParams(window.location.search);
    var UCID = u.get('userCourseId'), UID = u.get('userId'), CID = u.get('courseId');
    var UPID = u.get('userProjectId'), TC = u.get('tenantCode');

    // AES 加密统一函数
    async function callApi(finished, step, nonstr) {
      var uuid = PERSISTENT_UUID;
      var data = {
        userCourseId: UCID, uniqueNo: uuid, userId: UID, courseId: CID,
        userProjectId: UPID, finished: finished, step: step, nonstr: nonstr || '', tenantCode: TC,
      };
      var keyStr = "KkGv9d8E5jYb2xHwL3ZqRpXoNt6MmSge";
      var te = new TextEncoder();
      var keyBytes = te.encode(keyStr);
      var ivBytes = keyBytes.slice(0, 16);
      var plainBytes = te.encode(JSON.stringify(data));
      var aesKey = await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-CBC' }, false, ['encrypt']);
      var encrypted = await crypto.subtle.encrypt({ name: 'AES-CBC', iv: ivBytes }, aesKey, plainBytes);
      var raw = new Uint8Array(encrypted);
      var b64cipher = btoa(String.fromCharCode.apply(null, raw));
      var utf8b64 = te.encode(b64cipher);
      var finalB64 = btoa(String.fromCharCode.apply(null, utf8b64));
      return new Promise(function(resolve, reject) {
        $.ajax({
          url: 'https://weiban.mycourse.cn/jupiterapi/api/statusercourse/v1/next',
          method: 'POST', contentType: 'application/json', dataType: 'json',
          data: JSON.stringify({ data: finalB64 }),
          success: resolve, error: reject,
        });
      });
    }

    // 懒发送进度
    var _stepCounter = 0;
    function sendProgress() {
      _stepCounter++;
      var s = _stepCounter, n = nonstrMap.get(s) || '';
      callApi(2, s, n).then(function(r) {
        if (r && r.code === 0) L('📊 进度 step=' + s);
      }).catch(function(){});
    }

    async function callComplete() {
      var maxStep = Math.max.apply(null, Array.from(nonstrMap.keys()));
      return callApi(1, maxStep, nonstrMap.get(maxStep) || '');
    }

    var ans = { qIdx:0, attempt:0, opts:null, isCb:false, comboList:null };

    function genComboList(optCount, isCheckbox) {
      if (!isCheckbox) { var r=[]; for(var i=0;i<optCount;i++) r.push([i]); return r; }
      var c=[];
      for(var i=0;i<optCount;i++) c.push([i]);
      for(var i=0;i<optCount;i++) for(var j=i+1;j<optCount;j++) { c.push([i,j]); if(c.length>=30) return c; }
      for(var i=0;i<optCount;i++) for(var j=i+1;j<optCount;j++) for(var k=j+1;k<optCount;k++) { c.push([i,j,k]); if(c.length>=30) return c; }
      if(optCount>0) { var a=[]; for(var i=0;i<optCount;i++) a.push(i); c.push(a); }
      return c;
    }

    function skipToNext() {
      var nxt=ans.qIdx+1;
      document.querySelectorAll('.page-item.page-active').forEach(function(el){el.classList.remove('page-active')});
      var totalQ=typeof Examnum!=='undefined'?Examnum:99;
      if(nxt>=totalQ){var ep=document.querySelector('.page-end');if(ep)ep.classList.add('page-active');L('🏁 跳过所有题目');}
      else{var np=document.querySelector('.page-aq0'+nxt);if(np){np.classList.add('page-active');L('➡️ 跳到第'+(nxt+1)+'题');}}
    }

    var phase=0, settle=0, tick=0;
    var timer=setInterval(function(){
      if(_autoPause) return;
      tick++;
      switch(phase){
        case 0:
          var bs=document.querySelector('.btn-start');
          if(bs){bs.click();L('▶️ 开始学习');sendProgress();}
          tick=0; phase=1; break;

        case 1:
          if(tick%(3+_stepCounter%3)!==0) break;
          var btn=document.querySelector('.btn-next');
          if(btn&&btn.offsetParent!==null){btn.click();sendProgress();L('📄 翻页');}
          else{tick=0;phase=2;} break;

        case 2:
          L('📋 检查课后题...');
          var hasQ=false; try{hasQ=typeof Examnum!=='undefined'&&Examnum>0;}catch(e){}
          if(hasQ){
            var ce=document.querySelector('.btn-ce');
            if(ce&&ce.offsetParent!==null){ce.click();L('📝 进入课后题');}
            ans.qIdx=0;ans.attempt=0;ans.comboList=null;phase=3;
          }else{phase=5;} break;

        case 3:
          if(tick%2!==0) break;
          var qPage=document.querySelector('.page-aq0'+ans.qIdx);
          if(!qPage||!qPage.classList.contains('page-active')){
            if(document.querySelector('.page-end.page-active')){L('✅ 全部完成');phase=5;break;}
            var afPage=document.querySelector('.page-af0'+ans.qIdx);
            if(afPage&&afPage.classList.contains('page-active')){var afBtn=afPage.querySelector('.btn-af');if(afBtn)afBtn.click();break;}
            var nxtPage=document.querySelector('.page-aq0'+(ans.qIdx+1));
            if(nxtPage&&nxtPage.classList.contains('page-active')){ans.qIdx++;ans.attempt=0;ans.comboList=null;break;}
            break;
          }
          if(ans.comboList===null){
            ans.opts=qPage.querySelectorAll('input[type="radio"],input[type="checkbox"]');
            if(ans.opts.length===0){skipToNext();ans.qIdx++;ans.attempt=0;ans.comboList=null;break;}
            ans.isCb=ans.opts[0].type==='checkbox';
            ans.comboList=genComboList(ans.opts.length,ans.isCb).slice(0,1); // 每题只试1次，防封
            ans.attempt=0;
          }
          if(ans.attempt>=ans.comboList.length){L('⚠️ 所有组合试完，跳过');skipToNext();ans.qIdx++;ans.attempt=0;ans.comboList=null;break;}
          var combo=ans.comboList[ans.attempt];
          ans.opts.forEach(function(o){o.checked=false});
          combo.forEach(function(idx){if(ans.opts[idx]){ans.opts[idx].checked=true;ans.opts[idx].dispatchEvent(new MouseEvent('click',{bubbles:true}));ans.opts[idx].dispatchEvent(new Event('change',{bubbles:true}));}});
          var subBtn=qPage.querySelector('.btn-aq');
          if(!subBtn){skipToNext();ans.qIdx++;ans.attempt=0;ans.comboList=null;break;}
          subBtn.click();
          L('📝 第'+(ans.qIdx+1)+'题：尝试 '+JSON.stringify(combo)+' (#'+(ans.attempt+1)+'/'+ans.comboList.length+')');
          ans.attempt++;ans.wait=0;phase=4; break;

        case 4:
          ans.wait++;
          var afPage=document.querySelector('.page-af0'+ans.qIdx);
          if(afPage&&afPage.classList.contains('page-active')){
            L('❌ 第'+(ans.qIdx+1)+'题答错，跳过');
            var afBtn=afPage.querySelector('.btn-af');if(afBtn)afBtn.click();
            skipToNext();ans.qIdx++;ans.attempt=0;ans.comboList=null;phase=3;break;
          }
          var nxtPage=document.querySelector('.page-aq0'+(ans.qIdx+1));
          if(nxtPage&&nxtPage.classList.contains('page-active')){ans.qIdx++;ans.attempt=0;ans.comboList=null;phase=3;break;}
          if(document.querySelector('.page-end.page-active')){phase=5;break;}
          if(ans.wait>50){skipToNext();ans.qIdx++;ans.attempt=0;ans.comboList=null;phase=3;} break;

        case 5:
          settle++;
          if(settle===1)L('⏳ 等待挂起请求完成...');
          if(settle<30) break;
          phase=6; break;

        case 6:
          L('📡 发送完成请求...');
          callComplete().then(function(r){L('✅ 完成请求成功',r)}).catch(function(e){L('⚠️ 完成请求失败',e)});
          if(typeof finishWxCourse==='function'){try{finishWxCourse()}catch(e){}}
          L('✅✅✅ 流程结束！');
          clearInterval(timer);
          if(_autoBtn){_autoBtn.textContent='✅ 已完成';_autoBtn.style.background='#4CAF50';_autoBtn.style.pointerEvents='none';_autoBtn.onclick=null;}
          var tip=document.createElement('div');
          tip.style.cssText='position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);background:#4CAF50;color:#fff;padding:20px 40px;border-radius:12px;z-index:999999;font:bold 20px sans-serif;box-shadow:0 8px 30px rgba(0,0,0,.4)';
          tip.textContent='✅ 课程已完成！';
          document.body.appendChild(tip);
          setTimeout(function(){tip.remove()},3000);
          break;
      }
    },100);
  }

})();
