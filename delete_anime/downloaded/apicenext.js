

function getUrlParams(url) {
    let params = {};
    let parser = new URL(url);
    for (let [key, value] of parser.searchParams) {
        params[key] = value;
    }
    return params;
}

// 示例：获取当前页面的 URL 参数
let urlParams = getUrlParams(window.location.href);




function generateUUID() {
  let d= new Date().getTime();
  const uuid = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c) { 
    const r = (d + Math.random() * 16) % 16 | 0;
    d = Math.floor(d / 16);
    return (c == 'x' ? r : (r & 0x3 | 0x8)).toString(16);
  });
  return uuid;
}
let uuid = generateUUID();
let nextnum = 0;
let nextnummax = 0;

function callApinext(nextprev, finish, nonstrMap) {
  if(urlParams.weiban != "weiban") return;
  // 获取当前时间戳（毫秒）
  const currentTimestamp = Date.now();


  // if(nextprev == "next") {
  //   nextnum = nextnum + 1;
  // } else if(nextprev == "prev") {
  //   nextnum = nextnum - 1;
  // }
   if(nextprev == "next") {
    nextnum = nextnum + 1;
    if(nextnummax >= nextnum) {
      return false;
    } else {
      nextnummax = nextnum;
    }
  } else if(nextprev == "prev") {
    nextnum = nextnum - 1;
    return false;
  }
  let nonstr = "";
  if(nonstrMap && nonstrMap.has(nextnum)) {
    nonstr = nonstrMap.get(nextnum);
  }

  const data = {
    userCourseId: urlParams.userCourseId,
    uniqueNo: uuid,
    userId: urlParams.userId,
    courseId: urlParams.courseId,
    userProjectId: urlParams.userProjectId,
    finished: finish,
    step: nextnum,
    nonstr: nonstr,
    tenantCode: urlParams.tenantCode,
    // stepTime: currentTimestamp,
  };

  // 1. 将 JSON 转为字符串
  const jsonString = JSON.stringify(data);

  // 2. 定义密钥和固定 IV（示例用途，实际不推荐固定 IV！）
  const key = "KkGv9d8E5jYb2xHwL3ZqRpXoNt6MmSge"; // AES-128 密钥（16字节）
  const iv = CryptoJS.enc.Utf8.parse(key.slice(0, 16));
  const encrypted = CryptoJS.AES.encrypt(
    JSON.stringify(data),
    CryptoJS.enc.Utf8.parse(key),
    {
      iv: iv,
      mode: CryptoJS.mode.CBC,
      padding: CryptoJS.pad.Pkcs7,
    }
  );
  const encryptedBase64 = CryptoJS.enc.Base64.stringify(
    CryptoJS.enc.Utf8.parse(encrypted.toString())
  );

  $.ajax({
    url: "https://weiban.mycourse.cn/jupiterapi/api/statusercourse/v1/next", // 修改为服务端接口地址
    method: "POST", // 修改请求方法
    contentType: "application/json", // 设置请求头
    dataType: "json",
    data: JSON.stringify({ data: encryptedBase64 }), // 发送加密后的 JSON 数据
    success: function (data) {
      pagedata = data;
      // 使用返回数据示例（根据您的页面结构）：
    //   console.log("请求成功响应数据:", pagedata);
      // 使用返回数据示例（根据您的页面结构）：
    },
    error: function (xhr, status, error) {
    //   console.log("请求失败:", status, error);
    },
  });
}




