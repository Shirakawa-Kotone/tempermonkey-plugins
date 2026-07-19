// API 接口文件，用于获取评论数据
// 导入配置（保持不变）
const config = {
  appKey: '00000001',
  secretKey: '52c203760cf28798a44f6ac4',
  secretKey1: "75uet0kwvnc90xo",
  secretKey2: "bS7gH2jNpE4zRcF1mqwGt9s",
  format: 'json',
  version: '1.0',
  hexcase: 0,
  clientId: 'pharos',
  showVConsole: ['dev'],
  sign: '52c203760cf28798a44f6ac4',
  baseURL:'https://safety.mycourse.cn/opration-provider',
  ignores: ['t', 'token', 'paperAnswerResult', 'params', 'nickname']
};

// 解析URL参数（保持不变）
function _myfromEntries(arrArg) {
  arrArg = new Map(arrArg);
  if (Object.prototype.toString.call(arrArg) === '[object Map]') {
    const resMap = {};
    for (const key of arrArg.keys()) {
      resMap[key] = arrArg.get(key);
    }
    return resMap;
  }
  if (Array.isArray(arrArg)) {
    const resArr = {};
    arrArg.map(([key, value]) => {
      resArr[key] = value;
    });
    return resArr;
  }
  throw 'Uncaught TypeError: argument is not iterable';
}

function queryString(name) {
  const reg = new RegExp('(^|&)' + name + '=([^&]*)(&|$)', 'i');
  const r = window.location.search.substring(1).match(reg);
  if (r !== null) {
    return decodeURI(r[2]);
  }
  return null;
}

// 获取URL参数（保持不变）
// let location = window.location.search;
// let { userId, userName, tenantCode: tenantCode, link, userCourseId, courseId } = _myfromEntries(new URLSearchParams(location));



// 兼容版：用queryString函数逐个解析参数
let userId = queryString('userId');
let userName = queryString('userName');
let tenantCode = queryString('tenantCode');
let link = queryString('link');
let userCourseId = queryString('userCourseId');
let courseId = queryString('courseId');
let userProjectId = queryString('userProjectId'); // 新增参数

const WEIBAN = 'weiban';
const LYRA = 'lyra';
const MOON = 'moon';
const weiban = queryString(WEIBAN);
const lyra = queryString(LYRA);
const source = queryString('source');

let sourceStr = "";
if (weiban !== WEIBAN) {
  if (lyra === LYRA) { 
    sourceStr = 'LYRA';
  } else { 
    sourceStr = 'PROTEUS';
  }
} else if (source === MOON) {
  sourceStr = 'MOON';
} else {
  sourceStr = 'WEIBAN';
}

// 全局参数：挂载到window，替代export
window.parmjson = {
  courseId : courseId,
  targetId : courseId,
  mainId : courseId,
  tenantCode: tenantCode,
  userCourseId : userCourseId,
  userId : userId,
  userName : userName,
  link : link,
  userProjectId: userProjectId,
};
// window.parmjson = {
//   courseId : courseId || "524fc195-fb6b-435d-a990-d73ca2807d70",
//   targetId : courseId || "524fc195-fb6b-435d-a990-d73ca2807d70",
//   mainId : courseId || "524fc195-fb6b-435d-a990-d73ca2807d70",
//   tenantCode: tenantCode || "cs25062401",
//   userCourseId : userCourseId || '1b41b7da-c427-4b22-9981-9be009c3bc5b',
//   userId : userId || 'e1df1d75-cc99-4bdb-83b2-e5b3416f4c07',
//   userName : userName || '06bd5e5bcc30452180e5e9d3f9835ca2',
//   link : link || '1200000',
//   userProjectId : userProjectId || '6adb0110-65a6-469c-acbe-9b3dadf85362',
// };
// 生成签名（保持不变）
function createSign(params, keyType = 1) {
  const keys = Object.keys(params);
  const hashMap = [];
  keys.forEach(key => {
    if (params[key] || params[key] === 0) {
      hashMap.push({
        key,
        value: params[key] !== 0 && !params[key] ? '' : params[key],
      });
    }
  });
  hashMap.sort(orderBy('key'));
  return ropsign(hashMap, keyType === 1 ? config.secretKey : keyType === 2 ? config.secretKey1 : config.secretKey2);
}

function orderBy(name) {
  return function (o, p) {
    var a, b;
    if (typeof o === 'object' && typeof p === 'object' && o && p) {
      a = o[name];
      b = p[name];
      if (a === b) {
        return 0;
      }
      if (typeof a === typeof b) {
        return a < b ? -1 : 1;
      }
      return typeof a < typeof b ? -1 : 1;
    } else {
      throw 'error';
    }
  };
}

function ropsign(arrtest, secretKey) {
  var sss = '';
  sss = sss + secretKey;
  for (var key = 0; key < arrtest.length; key++) {
    sss = sss + arrtest[key].key + arrtest[key].value;
  }
  sss = sss + secretKey;
  return hex_sha1(utf16to8(sss));
}

function utf16to8(str) {
  var out, i, len, c;
  out = '';
  len = str.length;
  for (i = 0; i < len; i++) {
    c = str.charCodeAt(i);
    if (c >= 0x0001 && c <= 0x007f) {
      out += str.charAt(i);
    } else if (c > 0x07ff) {
      out += String.fromCharCode(0xe0 | ((c >> 12) & 0x0f));
      out += String.fromCharCode(0x80 | ((c >> 6) & 0x3f));
      out += String.fromCharCode(0x80 | ((c >> 0) & 0x3f));
    } else {
      out += String.fromCharCode(0xc0 | ((c >> 6) & 0x1f));
      out += String.fromCharCode(0x80 | ((c >> 0) & 0x3f));
    }
  }
  return out;
}

function hex_sha1(s) {
  return binb2hex(core_sha1(alignSHA1(s)));
}

function alignSHA1(str) {
  var nblk = ((str.length + 8) >> 6) + 1,
    blks = new Array(nblk * 16);
  for (var i = 0; i < nblk * 16; i++) blks[i] = 0;
  for (i = 0; i < str.length; i++) blks[i >> 2] |= str.charCodeAt(i) << (24 - (i & 3) * 8);
  blks[i >> 2] |= 0x80 << (24 - (i & 3) * 8);
  blks[nblk * 16 - 1] = str.length * 8;
  return blks;
}

function core_sha1(blockArray) {
  var x = blockArray;
  var w = Array(80);
  var a = 1732584193;
  var b = -271733879;
  var c = -1732584194;
  var d = 271733878;
  var e = -1009589776;
  for (var i = 0; i < x.length; i += 16) {
    var olda = a;
    var oldb = b;
    var oldc = c;
    var oldd = d;
    var olde = e;
    for (var j = 0; j < 80; j++) {
      if (j < 16) w[j] = x[i + j];
      else w[j] = rol(w[j - 3] ^ w[j - 8] ^ w[j - 14] ^ w[j - 16], 1);
      var t = safe_add(safe_add(rol(a, 5), sha1_ft(j, b, c, d)), safe_add(safe_add(e, w[j]), sha1_kt(j)));
      e = d;
      d = c;
      c = rol(b, 30);
      b = a;
      a = t;
    }
    a = safe_add(a, olda);
    b = safe_add(b, oldb);
    c = safe_add(c, oldc);
    d = safe_add(d, oldd);
    e = safe_add(e, olde);
  }
  return [a, b, c, d, e];
}

function rol(num, cnt) {
  return (num << cnt) | (num >>> (32 - cnt));
}

function sha1_kt(t) {
  return t < 20 ? 1518500249 : t < 40 ? 1859775393 : t < 60 ? -1894007588 : -899497514;
}

function sha1_ft(t, b, c, d) {
  if (t < 20) return (b & c) | (~b & d);
  if (t < 40) return b ^ c ^ d;
  if (t < 60) return (b & c) | (b & d) | (c & d);
  return b ^ c ^ d;
}

function safe_add(x, y) {
  var lsw = (x & 0xffff) + (y & 0xffff);
  var msw = (x >> 16) + (y >> 16) + (lsw >> 16);
  return (msw << 16) | (lsw & 0xffff);
}

function binb2hex(binarray) {
  var hex_tab = config.hexcase ? '0123456789ABCDEF' : '0123456789abcdef';
  var str = '';
  for (var i = 0; i < binarray.length * 4; i++) {
    str += hex_tab.charAt((binarray[i >> 2] >> ((3 - (i % 4)) * 8 + 4)) & 0xf) + hex_tab.charAt((binarray[i >> 2] >> ((3 - (i % 4)) * 8)) & 0xf);
  }
  return str.toUpperCase();
}

// 标准参数处理（保持不变）
function standardiseParams(params, num = 1) {
  const signParams = {
    appKey: config.appKey,
    format: config.format,
    v: config.version,
    timestamp: Date.now() / 1000,
    clientId: config.clientId,
    ...params
  };
  signParams.sign = createSign(signParams, num);
  return signParams;
}

// 标准参数处理2（保持不变）
function standardiseParams2(params) {
  const signParams = {
    appKey: config.appKey,
    format: config.format,
    v: config.version,
    timestamp: Date.now() / 1000,
    clientId: config.clientId,
    ...params
  };
  signParams.sign = createSign(signParams, 2);
  return signParams;
}

// ========== 核心修改：将所有导出函数挂载到window ==========
// 获取评论列表
window.getComments = (page = 1, pageSize = 15) => {
  return new Promise((resolve, reject) => {
    const params = {
      targetId: window.parmjson.targetId,
      currentUserId: window.parmjson.userId,
      pageNo: page,
      pageSize: pageSize,
    };
    const signedParams = standardiseParams(params);
    $.ajax({
      url: 'https://weiban.mycourse.cn/operationapi/api/comment/content/v1/list',
      type: 'POST',
      data: signedParams,
      success: function(data) {
        resolve(data);
      },
      error: function(error) {
        console.error('Error fetching comments:', error);
        resolve({ data: { records: [] } });
      }
    });
  });
};

// 点赞接口
window.saveContentSupport = (commentId) => {
  return new Promise((resolve, reject) => {
    const params = {
      id: commentId,
      currentUserId: window.parmjson.userId,
      tenantCode: window.parmjson.tenantCode
    };
    const signedParams = standardiseParams(params);
    $.ajax({
      url: 'https://weiban.mycourse.cn/operationapi/api/comment/content/saveContentSupport',
      type: 'POST',
      data: signedParams,
      success: function(data) {
        resolve(data);
      },
      error: function(error) {
        console.error('Error saving content support:', error);
        resolve({});
      }
    });
  });
};

// 发布评论接口
window.saveComment = (content) => {
  return new Promise((resolve, reject) => {
    const params = {
      tenantCode: window.parmjson.tenantCode,
      targetId: window.parmjson.targetId,
      currentUserId: window.parmjson.userId,
      content: content,
      createUserName: window.parmjson.userName,
      mainId: window.parmjson.mainId,
      source : sourceStr,
    };
    const signedParams = standardiseParams(params);
    $.ajax({
      url: 'https://weiban.mycourse.cn/operationapi/api/comment/content/v1/save',
      type: 'POST',
      data: signedParams,
      success: function(data) {
        resolve(data);
      },
      error: function(error) {
        console.error('Error saving comment:', error);
        resolve({});
      }
    });
  });
};

// 获取课中题目
window.getQuestions = () => {
  return new Promise((resolve, reject) => {
    const params = {
      service: "mercury.microlecture.listQuestion",
      id: window.parmjson.courseId,
    };
    const signedParams = standardiseParams(params, 2);
    $.ajax({
      url: 'https://resource.mycourse.cn/mercuryprovider/router',
      type: "POST",
      data: signedParams, 
      success: function(data) {
        resolve(data);
      },
      error: function(error) {
        console.log("获取课中题目失败",err);
        console.error('Error saving comment:', error);
          resolve({ data: { records: [] } });
      }
    });
  });
};

// 提交课中试题答案
window.saveQuestions = (answers, questionId) => {
  return new Promise((resolve, reject) => {
    const params = {
      service: "mercury.microlecture.saveQuestion",
      courseId: window.parmjson.courseId,
      questionId: questionId,
      answers: answers,
      userId: window.parmjson.userId,
      tenantCode: window.parmjson.tenantCode,
      source : sourceStr,
    };
    const signedParams = standardiseParams(params, 2);
    $.ajax({
      url: 'https://resource.mycourse.cn/mercuryprovider/router',
      type: 'POST',
      data: signedParams,
      success: function(data) {
        resolve(JSON.parse(data).data);
      },
      error: function(error) {
        console.error('Error saving questions:', error);
        resolve({});
      }
    });
  });
};

// 提交课后习题答案
window.saveExamQuestion = (answers, questionId) => {
  return new Promise((resolve, reject) => {
    const params = {
      service: "mercury.microlecture.saveExamQuestion",
      courseId: window.parmjson.courseId,
      questionId: questionId,
      answers: answers,
      userId: window.parmjson.userId,
      tenantCode: window.parmjson.tenantCode,
      source : sourceStr,
    };
    const signedParams = standardiseParams(params, 2);
    $.ajax({
      url: 'https://resource.mycourse.cn/mercuryprovider/router',
      type: 'POST',
      data: signedParams,
      success: function(data) {
        resolve(JSON.parse(data).data);
      },
      error: function(error) {
        console.error('Error saving questions:', error);
        resolve({});
      }
    });
  });
};



// // 提交AI+评论 答案
window.saveAIZGComment = (content, bizScene = 1) => {
  return new Promise((resolve, reject) => {
    const params = {
      userId: window.parmjson.userId,
      userCourseId: window.parmjson.userCourseId,
      userProjectId: window.parmjson.userProjectId,
      courseId: window.parmjson.courseId,
      bizType: 1,
      content: content,
      source : sourceStr,
      bizScene: bizScene,
    };
    const signedParams = standardiseParams(params, 3);

    // 从 signedParams 动态拼接 URL 参数（包含标准字段 + sign）
    const queryStr = Object.keys(signedParams).map(key => key + '=' + encodeURIComponent(signedParams[key])).join('&');
    let url = `https://weiban.mycourse.cn/jupitersse/api/microcourseagents/v1/antiFraudIdentifyAnalysis?${queryStr}`
    var source = new EventSource(url);
    var resultData = '';
    var timeoutTimer = null; // 超时定时器

    // 开启/刷新超时计时：5s 内没收到数据则主动断开
    function resetTimeout() {
      clearTimeout(timeoutTimer);
      timeoutTimer = setTimeout(() => {
        // console.log('⏰ 等待超时（5s），主动断开 SSE');
        source.close();
        source = null;
        resolve({}); // 超时返回空数据，走 .then 的 else 分支
      }, 5000);
    }
    // 接收消息（只保留最后一条）
    source.onmessage = (e) => {
      resultData = e.data;
      resetTimeout(); // 收到数据，刷新超时计时
    };

    // 连接打开
    source.onopen = () => {
      // console.log('✅ SSE 连接成功');
      resetTimeout(); // 连接建立后开始 5s 计时
    };

    // 错误/断开
    source.onerror = (err) => {
      // console.log('❌ 连接断开');
      clearTimeout(timeoutTimer);
      source.close();
      source = null;
      if (resultData) {
        resolve(JSON.parse(resultData));
      } else {
        resolve({});
      }
    };
  });
};