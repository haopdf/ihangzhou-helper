// 钱塘江潮汐与农历推算（服务端版）
// 说明：浏览器端 js/app.js 内有一份等价实现（getLunar / calcTideTimes），
// 这里单独抽出一份供 Serverless Function 使用，保持两处口径一致。

var LUNAR_INFO = [0x04bd8,0x04ae0,0x0a570,0x054d5,0x0d260,0x0d950,0x16554,0x056a0,0x09ad0,0x055d2,
  0x04ae0,0x0a5b6,0x0a4d0,0x0d250,0x1d255,0x0b540,0x0d6a0,0x0ada2,0x095b0,0x14977,
  0x04970,0x0a4b0,0x0b4b5,0x06a50,0x06d40,0x1ab54,0x02b60,0x09570,0x052f2,0x04970,
  0x06566,0x0d4a0,0x0ea50,0x06e95,0x05ad0,0x02b60,0x186e3,0x092e0,0x1c8d7,0x0c950,
  0x0d4a0,0x1d8a6,0x0b550,0x056a0,0x1a5b4,0x025d0,0x092d0,0x0d2b2,0x0a950,0x0b557,
  0x06ca0,0x0b550,0x15355,0x04da0,0x0a5b0,0x14573,0x052b0,0x0a9a8,0x0e950,0x06aa0,
  0x0aea6,0x0ab50,0x04b60,0x0aae4,0x0a570,0x05260,0x0f263,0x0d950,0x05b57,0x056a0,
  0x096d0,0x04dd5,0x04ad0,0x0a4d0,0x0d4d4,0x0d250,0x0d558,0x0b540,0x0b6a0,0x195a6,
  0x095b0,0x049b0,0x0a974,0x0a4b0,0x0b27a,0x06a50,0x06d40,0x0af46,0x0ab60,0x09570,
  0x04af5,0x04970,0x064b0,0x074a3,0x0ea50,0x06b58,0x055c0,0x0ab60,0x096d5,0x092e0,
  0x0c960,0x0d954,0x0d4a0,0x0da50,0x07552,0x056a0,0x0abb7,0x025d0,0x092d0,0x0cab5,
  0x0a950,0x0b4a0,0x0baa4,0x0ad50,0x055d9,0x04ba0,0x0a5b0,0x15176,0x052b0,0x0a930,
  0x07954,0x06aa0,0x0ad50,0x05b52,0x04b60,0x0a6e6,0x0a4e0,0x0d260,0x0ea65,0x0d530,
  0x05aa0,0x076a3,0x096d0,0x04afb,0x04ad0,0x0a4d0,0x1d0b6,0x0d250,0x0d520,0x0dd45,
  0x0b5a0,0x056d0,0x055b2,0x049b0,0x0a577,0x0a4b0,0x0aa50,0x1b255,0x06d20,0x0ada0,
  0x14b63,0x09370,0x049f8,0x04970,0x064b0,0x168a6,0x0ea50,0x06b20,0x1a6c4,0x0aae0,
  0x0a2e0,0x0d2e3,0x0c960,0x0d557,0x0d4a0,0x0da50,0x05d55,0x056a0,0x0a6d0,0x055d4,
  0x052d0,0x0a9b8,0x0a950,0x0b4a0,0x0b6a6,0x0ad50,0x055a0,0x0aba4,0x0a5b0,0x052b0,
  0x0b273,0x06930,0x07337,0x06aa0,0x0ad50,0x14b55,0x04b60,0x0a570,0x054e4,0x0d160,
  0x0e968,0x0d520,0x0daa0,0x16aa6,0x056d0,0x04ae0,0x0a9d4,0x0a2d0,0x0d150,0x0f252,
  0x0d520];
function lunarYearDays(y) {
  var sum = 348;
  for (var i = 0x8000; i > 0x8; i >>= 1) sum += (LUNAR_INFO[y - 1900] & i) ? 1 : 0;
  return sum + leapDays(y);
}
function leapMonth(y) { return LUNAR_INFO[y - 1900] & 0xf; }
function leapDays(y) {
  if (leapMonth(y)) return (LUNAR_INFO[y - 1900] & 0x10000) ? 30 : 29;
  return 0;
}
function monthDays(y, m) { return (LUNAR_INFO[y - 1900] & (0x10000 >> m)) ? 30 : 29; }
function getLunar(date) {
  var offset = Math.floor((date - new Date(1900, 0, 31)) / 86400000);
  var y, temp = 0;
  for (y = 1900; y < 2101 && offset > 0; y++) { temp = lunarYearDays(y); offset -= temp; }
  if (offset < 0) { offset += temp; y--; }
  var leap = leapMonth(y), isLeap = false;
  var m;
  for (m = 1; m < 13 && offset > 0; m++) {
    if (leap > 0 && m === leap + 1 && !isLeap) { --m; isLeap = true; temp = leapDays(y); }
    else { temp = monthDays(y, m); }
    if (isLeap && m === leap + 1) isLeap = false;
    offset -= temp;
  }
  if (offset === 0 && leap > 0 && m === leap + 1) {
    if (isLeap) isLeap = false; else { isLeap = true; --m; }
  }
  if (offset < 0) { offset += temp; --m; }
  return { year: y, month: m, day: offset + 1, isLeap: isLeap };
}

// ===== 钱塘江观潮点（下游→上游，offset为相对盐官的分钟延迟）=====
var TIDE_POINTS = [
  { name: '海宁盐官', desc: '一线潮·最佳观赏点', offset: 0 },
  { name: '老盐仓', desc: '回头潮', offset: 6 },
  { name: '萧山美女坝', desc: '美女二回头', offset: 20 },
  { name: '下沙七格', desc: '冲天潮', offset: 30 },
  { name: '三堡船闸', desc: '', offset: 38 },
  { name: '钱江新城城市阳台', desc: '', offset: 42 },
  { name: '九溪', desc: '', offset: 52 },
  { name: '珊瑚沙', desc: '', offset: 56 },
  { name: '闻堰', desc: '', offset: 62 },
  { name: '袁浦', desc: '', offset: 70 }
];

// 根据农历日计算盐官站两次高潮时间（分钟），并返回大潮等级
function calcTideTimes(lunarDay) {
  // 民间算法：农历初一盐官约12:00高潮，每天推迟约48分钟
  var t1 = (720 + (lunarDay - 1) * 48) % 1440;
  var t2 = (t1 + 744) % 1440; // 间隔12h24m
  // 区分日潮(6:00-18:00)和夜潮
  var dayTide, nightTide;
  if (t1 >= 360 && t1 < 1080) { dayTide = t1; nightTide = t2; }
  else { dayTide = t2; nightTide = t1; }
  // 大潮等级：距朔(初一)望(十五)越近潮越大
  var distToShuo = Math.min(lunarDay - 1, 30 - lunarDay + 1);
  var distToWang = Math.abs(lunarDay - 15);
  var dist = Math.min(distToShuo, distToWang);
  var level;
  if (dist <= 3) level = { label: '大潮', color: '#ef4444' };
  else if (dist <= 6) level = { label: '中潮', color: '#f59e0b' };
  else level = { label: '小潮', color: '#10b981' };
  return { day: dayTide, night: nightTide, level: level };
}

function fmtTime(min) {
  var h = Math.floor(min / 60), m = min % 60;
  return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
}

export function lunarDate(date) { return getLunar(date); }
export function tideInfo(lunarDay) { return calcTideTimes(lunarDay); }
export const TIDE_SPOTS = TIDE_POINTS;
export function tideStr(min) { return fmtTime(min); }
