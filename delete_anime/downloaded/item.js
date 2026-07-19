/*
 * @Author: YueLia
 * @Date: 2025-07-18 08:47:05
 * @LastEditors: YueLia
 * @LastEditTime: 2025-07-30 09:45:42
 * @Description: 
 */
// loading加载与首页
window.setTimeout(function () {
  let loader = document.querySelector(".loader");
  loader.style.display = "none";
  let container = document.querySelector(".page-container");
  container.style.display = "block";
  document.querySelector(".page-start").classList.add("page-active");
}, 1800);

var clickbase = document.getElementById("click-base");//next按钮音效
var clickstart = document.getElementById("click-start");//start按钮音效
var clickpbg = document.getElementById("click-pbg");//背景音效
var clicksuccess = document.getElementById("click-success");//success
var clickerror = document.getElementById("click-error");//error
var clickbtnlabel = document.getElementById("click-btnlabel");//btnlabel
clickpbg.volume = 0.7;

// 音频

var onceswitch = true;
var oncestart = 0
function once() {
	if(oncestart || !onceswitch){
		return;
	  }
	oncestart = 1
	clickpbg.play()
	audioPlay.style.display = "inline-block";
	audioPause.style.display = "none";
}
function Noonce() {
	if(!onceswitch) {
		return;
	}
	oncestart = 0;
	clickpbg.pause();
	clickpbg.currentTime = 0;
	audioPlay.style.display = "none";
	audioPause.style.display = "inline-block";
  }

// 音乐播放与暂停
var audioPlay = document.querySelector(".icon-audio-play"); // 获取播放按钮元素
var audioPause = document.querySelector(".icon-audio-close"); // 获取暂停按钮元素

// 定义一个函数，用于播放背景音频并设置播放/暂停按钮的显示状态
function playAudioAndSetButtons() {
  clickpbg.play(); // 播放背景音频
  audioPlay.style.display = "inline-block"; // 显示播放按钮
  audioPause.style.display = "none"; // 隐藏暂停按钮
}

// 监听 WeixinJSBridgeReady 事件，当微信浏览器准备就绪时调用 playAudioAndSetButtons 函数
document.addEventListener("WeixinJSBridgeReady", playAudioAndSetButtons, false);

// 监听 YixinJSBridgeReady 事件，当易信浏览器准备就绪时调用 playAudioAndSetButtons 函数
document.addEventListener('YixinJSBridgeReady', playAudioAndSetButtons, false);

// 关闭音频
audioPlay.addEventListener("click", function() {
	audioPlay.style.display = "none"; // 隐藏播放按钮
	audioPause.style.display = "inline-block"; // 显示暂停按钮
	clickpbg.pause(); // 暂停音频（注释掉了，可能需要取消注释）
	oncestart = 0; // 设置播放状态为未开始
	onceswitch = false;
  //   Array.from(document.querySelectorAll('audio, video')).forEach(el => el.muted = true); // 将所有音频和视频静音
	Array.from(document.querySelectorAll('audio')).forEach(el => el.muted = true); // 将所有音频静音
  
  });
  
  // 打开音频
  audioPause.addEventListener("click", function() {
	audioPlay.style.display = "inline-block"; // 显示播放按钮
	audioPause.style.display = "none"; // 隐藏暂停按钮
	clickpbg.play(); // 播放音频
	oncestart = 1; // 设置播放状态为已开始
	onceswitch = true;
  
  //   Array.from(document.querySelectorAll('audio, video')).forEach(el => el.muted = false); // 取消所有音频和视频的静音
	Array.from(document.querySelectorAll('audio')).forEach(el => el.muted = false); // 取消所有音频的静音
  
  });
const nonstrMap = new Map([
  [1, 'vfzLKA1U'],
  [3, 'DZrcOZM'],
  [5, 'HBmefE'],
  [8, 'SckEfiF'],
  [9, 'NJBaDN'],
]);//11

function BtnFn(Btn, PageStart, PageEnd) {
  document.querySelector(Btn).addEventListener("click", function(){
    document.querySelector(PageStart).classList.remove("page-active");
    document.querySelector(PageEnd).classList.add("page-active");
     if(Btn == '.btn-start') {
			clickstart.play();
				once()
		}else {
			clickbase.play();
		}
    if(Btn == '.btn-prev-start') {
			callApinext("prev", 2, nonstrMap);
		} else {
			callApinext("next", 2, nonstrMap);
		}
  });
}

//设置图片宽度
function setWidth(page) {
	$(page).find('.element').each(function () {
		let nw = $(this)[0].naturalWidth
		if (nw) {
			$(this).css('width', pxToRem(nw))
			if($(this).hasClass('center')){
				$(this).css('left', pxToRem((750-nw)/2))
			}
		} else {
			let nImg = new Image();
			nImg.src = $(this)[0].src;
			w = nImg.width;
			if(!w) return console.log("在设置class为"+$(this).attr('class')+"的元素中，获取到宽度值:["+w+"]，不支持自动宽度")
			$(this).css('width', pxToRem(w))
			if($(this).hasClass('center')){
				$(this).css('left', pxToRem((750-w)/2))
			}
			console.log("不支持naturalWidth，但支持new Image()")
		}
	});
}
function pxToRem(px) {
	a = px / 100;
	b = a + 'rem'
	return b;
}

// 开始学习
BtnFn(".btn-start", ".page-start", ".page-0");
BtnFn(".btn-prev-start", ".page-0", ".page-start");

// 到尾页 - 绑定.btn-next-end点击事件（需在课后习题加载后调用）
function bindBtnNextEnd() {
	var btnNextEnd = document.querySelector(".btn-next-end");
	if (!btnNextEnd) return;
	// 先解绑之前.btn-next绑定的jQuery click事件，避免class改为btn-next-end后旧事件仍触发
	$(btnNextEnd).off("click");
	btnNextEnd.addEventListener("click", function(){
		clickbase.play();
		document.querySelector(".page-reciprocal").classList.remove("page-active");
		document.querySelector(".page-end").classList.add("page-active");
		setTimeout(() => {
			finishWxCourse();
		}, 2000);
		Pbgfn();
		callApinext("next", 1, nonstrMap);
	});
}
function Pbgfn () {
	let volume = clickpbg.volume;
		let interval = setInterval(() => {
			volume -= 0.1; // 每 400 毫秒降低 0.1 的音量
			if (volume <= 0) {
				volume = 0;
				clearInterval(interval);
				clickpbg.pause(); // 停止播放
				audioPause.style.display = "none";
				audioPlay.style.display = "none";
			}
			clickpbg.volume = volume;
		}, 400); // 每 400 毫秒执行一次
}
// 返回列表
document.querySelector(".back-list").addEventListener("click", function(){
  backToList();
});

$(document).ready(function(){
  let sum = 0;
  $(".btn-next").each(function(index) {
    $(this).click(function(){
      clickbase.play();
      sum = index+1;
      $(this).parents(".page-item").next().addClass("page-active").siblings().removeClass("page-active");
      callApinext("next", 2, nonstrMap);
    })
  });
  $(".btn-prev").each(function(index) {
    $(this).click(function(){
      clickbase.play();
      $(this).parents(".page-item").prev().addClass("page-active").siblings().removeClass("page-active");
      callApinext("prev", 2, nonstrMap);
    })
  });

  //监听器
	var targetNode = document.querySelector('.page-container')
	var mutationObserver = new MutationObserver(callback);
	var options = {
		'attributes': true,
		'subtree':true
	};
	function callback() {
		$('.page-item').each(function () {
			if ($(this).hasClass('page-active')) {
				setWidth($(this))
				setWidth($(this).next())
				setWidth($(this).prev())
			}
		})
	}
	mutationObserver.observe(targetNode, options);



// 加载试题题目
listQuestions();



	// 使用事件委托，确保动态生成的元素也能触发音效
	$(document).on('click', '.aq-item-label', function() {
		  clickbtnlabel.currentTime = 0;
      clickbtnlabel.play(); 
	});
	// 答题
	let atsum = 0;
// 为课后习题按钮添加点击事件监听器（使用事件委托）
$(document).on('click', '.btn-aq', function() {

  const $button = $(this);
  const buttonClass = $button.attr('class');
  const indexMatch = buttonClass.match(/btn-aq-0(\d+)/);
  
  if (indexMatch) {
    const questionIndex = parseInt(indexMatch[1]);
    
    // 获取选中的答案
    let selectedAnswers = [];
    $(`input[name="ai${questionIndex}"]:checked`).each(function() {
      selectedAnswers.push($(this).val());
    });
    
    // 检查是否有选中的选项
    if (selectedAnswers.length === 0) {
      // showError('请选择一个答案');
      return;
    }
    
    // 将答案数组转换为JSON字符串
    const answersJson = JSON.stringify(selectedAnswers);
    
    // 找到当前题目的ID
    // 从ExamQuestionsID数组中获取题目ID
    const questionId = ExamQuestionsID[questionIndex];
    
    if (!questionId) {
      // showError('题目ID不存在');
      return;
    }
    
    
    // 调用保存答案接口
    saveExamQuestion(answersJson, questionId)
      .then(function(res) {
        // 打印获取到的数据
        if(res.isRight == 1){
            $(`.page-aq0${questionIndex} .btn-aq-0${questionIndex}`).css("display", "none");
          $(`.page-aq0${questionIndex} .dtbg2`).css("display", "block");
          $(`.page-aq0${questionIndex} .atbg`).css("display", "block");
          // $(`.page-aq0${questionIndex} .btn-at`).css("display", "block");
          setTimeout(() => {
            // $(`.page-aq0${questionIndex + 1}`).addClass("page-active").siblings().removeClass("page-active");
            
                atsum = questionIndex + 1;
                if (atsum >= Examnum) {
                  document.querySelector(".page-reciprocal").classList.remove("page-active");
                  document.querySelector(".page-end").classList.add("page-active");
                  setTimeout(()=> finishWxCourse(), 2000);
                  Pbgfn();
                  callApinext("next", 1, nonstrMap);
                } else {
                  $(".page-aq0" + atsum).addClass("page-active pageaqactive").siblings().removeClass(
                    "page-active");
                  $ ("input").prop ("checked", false);
                  setTimeout(() => {
                    $(".page-aq0" + atsum).removeClass("pageaqactive");
                  }, 600);
                }
          }, 3000);


          clicksuccess.play();
        }else{
          clickerror.play();
          $(`.page-af0${questionIndex}`).addClass("page-active").siblings().removeClass("page-active");
          $(`.page-af0${questionIndex} .aq-analysis`).html(res.analysis);
        }
        // 禁用当前题目的所有选项
        
      })
      .catch(function(error) {
        console.error('Error saving question:', error);
        // showError('保存答案失败，请重试');
      });
  }
});


	// 使用事件委托为btn-at按钮添加点击事件监听器
	$(document).on('click', '.btn-at', function () {
		// 获取按钮的索引
		const index = $('.btn-at').index(this);
		atsum = index + 1;
		clickbase.play(); 
		if (atsum >= Examnum) {
			$ ("input").prop ("checked", false);
			document.querySelector(".page-reciprocal").classList.remove("page-active");
			document.querySelector(".page-end").classList.add("page-active");
			setTimeout(()=> finishWxCourse(), 2000);
			Pbgfn();
			callApinext("next", 1, nonstrMap);
		} else {
			$(".page-aq0" + atsum).addClass("page-active").siblings().removeClass(
				"page-active");
			$ ("input").prop ("checked", false);

		}
	});

	// 使用事件委托为btn-af按钮添加点击事件监听器
	$(document).on('click', '.btn-af', function () {
		// 获取按钮的索引
		const index = $('.btn-af').index(this);
		clickbase.play();
		$ ("input").prop ("checked", false);
		$(".page-aq0" + index).addClass("page-active").siblings().removeClass(
			"page-active");
	});

});



// 保存课后题目总数
var Examnum = 0;
let ExamQuestionsID = [];

// 加载试题题目
function listQuestions() {
  getQuestions()
    .then(function(res) {
      const responseData = JSON.parse(res).data || {};
      
    
      
      // 检查examQuestionList是否有内容
      if (responseData.examQuestionList && Array.isArray(responseData.examQuestionList) && responseData.examQuestionList.length > 0) {
        // 这里可以添加处理examQuestionList的代码
        const examquestionList = responseData.examQuestionList;

        	// 将课后习题的ID添加到数组中
          ExamQuestionsID = examquestionList.map(item => item.id);
                // 保存题目总数
          Examnum = ExamQuestionsID.length;
              // 课后习题
	        $('.page-10').after(ExamQuestions(examquestionList));
	        BtnFn(".btn-ce", ".page-10", ".page-aq00"); 
      } else {
        // 处理没有内容的情况
        $(".page-10").addClass("page-reciprocal");
        $(".page-10 .btn-ce").addClass("btn-next-end").removeClass("btn-ce");
        // 课后习题处理完毕后，绑定.btn-next-end点击事件
      	bindBtnNextEnd();
      }
    })
    .catch(function(error) {
      console.error('Error loading questions:', error);
    });
}


// 定义问题ID
// 加载课后习题
function ExamQuestions(data = []) {
  let questions = '';
  const questionArray = data;
  
  // 处理选中的题目
  questionArray.forEach((item, count) => {
    // 找到题目在原数组中的索引
    let options = '';
    item.optionList.forEach((opt, optindex) => {
      options += `<label class="aq-item-label"><input name="ai${count}" type="${item.type ==1 ? 'radio' : 'checkbox'}"  value="${opt.id}" class="aq-item-sl"><p>${opt.content}</p><span></span></label>`;
    });
      questions += `<section class="page-WH page-item page-aq0${count} ${count == Examnum - 1 ? 'page-reciprocal' : ''}">
				<div class="page-slide">
					<img src="images/dtbg.png" class="element dtbg" />
					<img src="images/${item.type == 1 ? 'dtra' : 'dtch'}.png" class="element dtcate" />
          <span class="aq-item-num"><strong>${count + 1}</strong>/${Examnum}</span>
          <p class="aq-title">${item.title || ''}</p>
					<div class="dtx" style="margin-top: 20px;">
						${options}
					</div>
					<a href="javascript:;" class="an-position btn-aq-item btn-aq btn-aq-0${count}"><img src="images/btn-aq.png" /></a>
					<img src="images/dtbg2.png" class="element dtbg2" />
					<img src="images/atbg01.png" class="element atbg center" />
				</div>
			</section>
			<section class="page-WH page-item page-af0${count}">
				<div class="page-slide">
					<img src="images/afbg.png" class="element afbg" />
         			 <div class="aq-analysis"></div>
					<a href="javascript:;" class="an-position btn-aq-item btn-af"><img src="images/btn-af.png" /></a>
				</div>
			</section>`;
  });

  return questions;
}