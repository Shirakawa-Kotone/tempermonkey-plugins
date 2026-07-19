/*
 * 微伴 · 一键自动完成脚本
 * 用法：在课程页面 F12 → Console → 粘贴全部 → 回车
 * 配合 weiban-kill-wait.user.js（动画禁用脚本）一起使用效果最佳
 *
 * 原理：模拟点击按钮翻页，自动答课后题（不管对错），到达结尾后自动完成
 */

(function () {
  'use strict';

  console.log('%c🚀 微伴自动完成开始...', 'color:green;font-size:16px');

  /* ===== 工具函数 ===== */
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const clickAll = (sel) => document.querySelectorAll(sel).forEach(el => el.click());
  const click = (sel) => document.querySelector(sel)?.click();

  /* ===== 主流程 ===== */
  async function autoComplete() {

    // 1. 等待 loader 消失 + 页面就绪
    console.log('⏳ 等待页面就绪...');
    await sleep(500);

    // 2. 点击「开始学习」
    if (document.querySelector('.btn-start')) {
      console.log('▶️ 点击开始学习');
      click('.btn-start');
      await sleep(300);
    }

    // 3. 翻页：快速遍历所有 .btn-next
    let maxNextClicks = 50; // 防止死循环
    let nextCount = 0;
    while (nextCount < maxNextClicks) {
      const btn = document.querySelector('.btn-next');
      if (!btn || btn.style.display === 'none') break;
      console.log(`📄 翻页 ${nextCount + 1}`);
      btn.click();
      nextCount++;
      await sleep(100); // 给 JS 反应时间
    }

    // 4. 到达最后一页，检查是否有课后题
    const hasQuestions = (typeof Examnum !== 'undefined' && Examnum > 0);
    console.log(hasQuestions ? `📝 检测到 ${Examnum} 道课后题` : '✅ 无课后题');

    if (hasQuestions) {
      // 点击进入第一题
      const btnCe = document.querySelector('.btn-ce');
      if (btnCe) {
        console.log('📝 点击进入课后题');
        btnCe.click();
        await sleep(200);
      }

      // 逐题作答
      for (let i = 0; i < Examnum; i++) {
        console.log(`📝 作答第 ${i + 1}/${Examnum} 题`);
        await answerOneQuestion(i);
      }

      // 如果全部答完，finishWxCourse 会在代码里自动触发
      console.log('🎉 所有题目完成，等待完成回调...');
      await sleep(2000);

    } else {
      // 无课后题，点 ce 按钮（它会变成 btn-next-end）
      const btnCe = document.querySelector('.btn-ce');
      if (btnCe) {
        console.log('📄 点击页面完成');
        btnCe.click();
        await sleep(300);
      }

      // 等待 btn-next-end 出现
      for (let tries = 0; tries < 20; tries++) {
        const endBtn = document.querySelector('.btn-next-end');
        if (endBtn) {
          console.log('🏁 点击完成课程');
          endBtn.click();
          break;
        }
        await sleep(200);
      }
    }

    // 5. 监控完成状态
    console.log('⏳ 等待课程完成处理...');
    await sleep(3000);

    // 检测是否已经跳转或提示完成
    if (document.querySelector('.page-end')) {
      console.log('%c✅✅✅ 课程已完成！','color:green;font-size:20px;font-weight:bold');
    } else {
      console.log('⚠️ 可能还在处理中，请检查页面是否显示完成');
    }
  }

  /* ===== 回答一道题 ===== */
  async function answerOneQuestion(index) {
    // a) 勾选第一个选项
    const option = document.querySelector(`input[name="ai${index}"]`);
    if (option) {
      option.checked = true;
      // 触发 change/click 事件以确保 jQuery 监听到
      option.dispatchEvent(new Event('click', { bubbles: true }));
      option.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(50);
    }

    // b) 点击提交按钮
    const submitBtn = document.querySelector(`.btn-aq-0${index}`);
    if (submitBtn) {
      submitBtn.click();
      console.log(`  ✅ 第 ${index + 1} 题已提交`);
      await sleep(200);
    } else {
      // 可能按钮选择器格式不同，试试通用
      const allBtns = document.querySelectorAll('.btn-aq');
      if (allBtns[index]) {
        allBtns[index].click();
        console.log(`  ✅ 第 ${index + 1} 题已提交（通用匹配）`);
        await sleep(200);
      }
    }

    // c) 等待结果（答对 → 自动下一题；答错 → 出现分析页）
    await sleep(500);

    // d) 如果答错了，点 btn-af 继续
    const afBtn = document.querySelector('.btn-af');
    if (afBtn) {
      console.log(`  ⚠️ 第 ${index + 1} 题答错，点击继续`);
      afBtn.click();
      await sleep(200);
      // 再点一次 btn-af 可能会连续出现
      const afBtn2 = document.querySelector('.btn-af');
      if (afBtn2) afBtn2.click();
    }
  }

  /* ===== 启动 ===== */
  // 先确保动画禁用脚本生效（如果有）
  if (typeof killAnimationInjected === 'undefined') {
    // 注入动画禁用样式
    const s = document.createElement('style');
    s.textContent = `*,*::before,*::after{animation-duration:0.001s!important;animation-delay:0s!important;transition-duration:0.001s!important;transition-delay:0s!important}`;
    document.head.appendChild(s);
    console.log('🎨 动画已禁用');
  }

  autoComplete().catch(e => console.error('自动完成失败:', e));
})();
