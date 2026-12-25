const { subscribeSchedule } = require('../../../utils/growth');
const { track } = require('../../../utils/track');

const HOLIDAYS_2027 = [
  { id: 'newyear', name: '2027 元旦', date: '2027-01-01', range: '1月1日 - 1月3日', days: 3, makeup: '无调休（连休 3 天）', hack: '请 12月28日-31日 4 天年假，可连休 9 天跨年长假！' },
  { id: 'spring', name: '2027 春节', date: '2027-02-06', range: '2月6日(除夕) - 2月12日', days: 7, makeup: '预计连休 7~8 天', hack: '节前请 2月1日-5日 5 天年假，或节后请 2月13日-14日，可拼 11~14 天超长返乡假！' },
  { id: 'qingming', name: '2027 清明节', date: '2027-04-03', range: '4月3日 - 4月5日', days: 3, makeup: '无调休（连休 3 天）', hack: '节后请 4月6日-9日 4 天年假，连休 9 天春季错峰游！' },
  { id: 'labor', name: '2027 劳动节', date: '2027-05-01', range: '5月1日 - 5月5日', days: 5, makeup: '预计连休 5 天', hack: '请 5月6日-8日 3 天年假，可拼 9 天五一小长假！' },
  { id: 'dragon', name: '2027 端午节', date: '2027-06-09', range: '6月9日 - 6月11日', days: 3, makeup: '预计连休 3 天', hack: '请 6月7日-8日 2 天年假，连休 6 天！' },
  { id: 'midautumn', name: '2027 中秋节', date: '2027-09-15', range: '9月15日 - 9月17日', days: 3, makeup: '预计连休 3 天', hack: '请 9月13日-14日 2 天年假，连休 6 天赏月出游！' },
  { id: 'national', name: '2027 国庆节', date: '2027-10-01', range: '10月1日 - 10月7日', days: 7, makeup: '预计连休 7 天', hack: '节后请 10月8日-9日 2 天年假，直接连休 10 天黄金周！' }
];

Page({
  data: {
    nextHoliday: null,
    holidays: []
  },

  onLoad() {
    this.buildList();
  },

  buildList() {
    const now = new Date();
    const todayTs = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const list = HOLIDAYS_2027.map((h) => {
      const parts = h.date.split('-').map(Number);
      const targetTs = new Date(parts[0], parts[1] - 1, parts[2]).getTime();
      const diffDays = Math.ceil((targetTs - todayTs) / (24 * 3600 * 1000));
      return {
        ...h,
        diffDays,
        passed: diffDays < 0,
        statusText: diffDays > 0 ? `还有 ${diffDays} 天` : (diffDays === 0 ? '就是今天！' : '已过')
      };
    });
    const nextHoliday = list.find((x) => !x.passed) || list[0];
    this.setData({ holidays: list, nextHoliday });
  },

  remindHoliday(e) {
    const idx = Number(e.currentTarget.dataset.idx);
    const h = this.data.holidays[idx];
    if (!h) return;
    track('tool_use', { tool: 'holiday_remind', action: h.id, ok: true });
    subscribeSchedule({
      kind: 'countdown',
      title: `${h.name}放假提醒`,
      target_date: h.date,
      note: h.hack.slice(0, 20)
    });
  },

  onShareAppMessage() {
    track('share_invite', { tool: 'holiday_2027', ok: true });
    return {
      title: '2027 全年放假与拼假攻略（请 3 休 9），一键设微信放假提醒',
      path: '/pages/daily/holiday/holiday'
    };
  }
});
