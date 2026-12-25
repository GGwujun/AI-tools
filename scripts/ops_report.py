#!/usr/bin/env python3
"""
jiu9-toolbox 命令行运营日报脚本（支持读取本地 track.ndjson 或直接 SSH 拉取阿里云线上数据）

用法：
  python scripts/ops_report.py                  # 默认 SSH 拉取阿里云线上近 7 天 / 30 天日报
  python scripts/ops_report.py --days 14        # 指定统计窗口天数
  python scripts/ops_report.py --file track.ndjson  # 离线分析本地埋点文件
"""
import argparse
import json
import os
import subprocess
import sys
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone

ADMIN_UID = 'o-Nr70ME9tFgZvHi-uvNz8CiiKwo'
TZ8 = timezone(timedelta(hours=8))


def fetch_remote_lines(host: str, key_path: str) -> tuple:
    cmd = [
        'ssh', '-i', key_path, '-o', 'StrictHostKeyChecking=no', host,
        "docker exec jiu9-crawler-api sh -c 'cat /app/download/track.ndjson 2>/dev/null; echo ___SPLIT_SUB___; cat /app/download/wx_subscribes.json 2>/dev/null; echo ___SPLIT_LOG___; cat /app/download/wx_push_log.json 2>/dev/null'"
    ]
    out = subprocess.check_output(cmd, text=True, encoding='utf-8', errors='ignore', timeout=30)
    parts = out.split('___SPLIT_SUB___')
    track_txt = parts[0] if len(parts) > 0 else ''
    rest = parts[1] if len(parts) > 1 else ''
    sub_parts = rest.split('___SPLIT_LOG___')
    sub_txt = sub_parts[0].strip() if len(sub_parts) > 0 else '{}'
    log_txt = sub_parts[1].strip() if len(sub_parts) > 1 else '{}'
    return track_txt.splitlines(), sub_txt, log_txt


def main():
    parser = argparse.ArgumentParser(description='jiu9-toolbox 命令行运营日报')
    parser.add_argument('--days', type=int, default=7, help='统计天数（默认 7 天）')
    parser.add_argument('--ver', type=str, default='', help='仅统计指定小程序版本（如 1.13.0）')
    parser.add_argument('--file', type=str, default='', help='本地 track.ndjson 路径')
    parser.add_argument('--host', type=str, default='root@47.115.144.24')
    parser.add_argument('--key', type=str, default=os.path.expanduser('~/.ssh/ai_auto_deploy_47_115_144_24.pem'))
    args = parser.parse_args()

    if args.file:
        with open(args.file, 'r', encoding='utf-8', errors='ignore') as f:
            lines = f.read().splitlines()
        sub_txt, log_txt = '{}', '{}'
    else:
        lines, sub_txt, log_txt = fetch_remote_lines(args.host, args.key)

    now = datetime.now(TZ8)
    start_day = (now - timedelta(days=args.days)).strftime('%Y-%m-%d')

    daily_events = Counter()
    daily_dids = defaultdict(set)
    did_first_day = {}
    did_days = defaultdict(set)
    ev_cnt = Counter()
    scene_cnt = Counter()
    ver_cnt = Counter()
    plat_ok = Counter()
    plat_fail = Counter()
    page_pv = Counter()
    page_stay_sum = Counter()
    page_stay_cnt = Counter()
    tool_cnt = Counter()
    search_zero = Counter()
    search_all = Counter()
    unsupported_hosts = Counter()
    wishes = Counter()
    err_cnt = Counter()
    action_cnt = Counter()

    for line in lines:
        line = line.strip()
        if not line or ADMIN_UID in line:
            continue
        try:
            ev = json.loads(line)
        except Exception:
            continue
        day = str(ev.get('ts') or '')[:10]
        if not day:
            continue
        did = ev.get('did') or ''
        if did:
            did_days[did].add(day)
            if did not in did_first_day or day < did_first_day[did]:
                did_first_day[did] = day
        if day < start_day:
            continue
        if args.ver and str(ev.get('ver') or '') != args.ver:
            continue

        name = ev.get('event') or 'unknown'
        daily_events[day] += 1
        if did:
            daily_dids[day].add(did)
        ev_cnt[name] += 1
        if ev.get('scene'):
            scene_cnt[ev['scene']] += 1
        if ev.get('ver'):
            ver_cnt[ev['ver']] += 1

        tool = ev.get('tool') or ''
        action = ev.get('action') or ''
        if name == 'page_view' and tool:
            page_pv[tool] += 1
        elif name == 'page_stay' and tool and ev.get('stay_sec'):
            page_stay_sum[tool] += int(ev['stay_sec'])
            page_stay_cnt[tool] += 1
        elif name == 'tool_use' and tool:
            tool_cnt[tool] += 1
        elif name == 'parse_ok' and ev.get('platform'):
            plat_ok[ev['platform']] += 1
        elif name == 'parse_fail' and ev.get('platform'):
            plat_fail[ev['platform']] += 1
        elif name == 'tool_search' and action:
            search_all[action] += 1
            if int(ev.get('count', -1)) == 0:
                search_zero[action] += 1
        elif name == 'unsupported_url' and action:
            unsupported_hosts[action] += 1
        elif name == 'feature_wish' and action:
            wishes[action] += 1
        elif name == 'action_click' and action:
            action_cnt[f'{tool}:{action}'] += 1

        if 'fail' in name or name == 'js_error' or ev.get('ok') is False:
            reason = ev.get('reason') or tool or name
            msg = str(ev.get('msg') or '').strip()[:48]
            label = f'{name}:{reason}' + (f' ({msg})' if msg else '')
            err_cnt[label] += 1

    ver_tag = f' · ver={args.ver}' if args.ver else ''
    print(f'================ jiu9-toolbox 运营日报（近 {args.days} 天{ver_tag}，排除管理员）================')
    print('\n[1] 每日事件与 DAU（基于匿名 did）')
    for d in sorted(daily_events.keys()):
        print(f'  {d} | Events={daily_events[d]:4d} | DAU(did)={len(daily_dids[d]):3d}')

    # 次日留存估算（基于 did）
    if did_first_day:
        cohort, retained = 0, 0
        for did, fd in did_first_day.items():
            if fd < start_day or fd >= now.strftime('%Y-%m-%d'):
                continue
            cohort += 1
            next_day = (datetime.strptime(fd, '%Y-%m-%d') + timedelta(days=1)).strftime('%Y-%m-%d')
            if next_day in did_days[did]:
                retained += 1
        rate = (retained / cohort * 100) if cohort else 0.0
        print(f'\n[2] 留存（did 去重）: 统计期内新 did={cohort}，次日留存={retained} ({rate:.1f}%)')

    print('\n[3] 流量来源 & 版本分布')
    print('  来源:', dict(scene_cnt.most_common(8)))
    print('  版本:', dict(ver_cnt.most_common(5)))

    print('\n[4] 核心转化漏斗')
    p_ok, p_fail = ev_cnt['parse_ok'], ev_cnt['parse_fail']
    s_ok, s_fail = ev_cnt['save_ok'], ev_cnt['save_fail']
    print(f'  解析: ok={p_ok}, fail={p_fail} (成功率 {p_ok / max(1, p_ok + p_fail) * 100:.1f}%) | 分平台 ok={dict(plat_ok)}')
    print(f'  保存: ok={s_ok}, fail={s_fail} (成功率 {s_ok / max(1, s_ok + s_fail) * 100:.1f}%)')
    print(f'  分享={ev_cnt["share_invite"]} | 日程订阅={ev_cnt["schedule_add"]} | 静默续攒={ev_cnt["subscribe_renew"]}')

    print('\n[5] Top 10 热门工具')
    for k, v in tool_cnt.most_common(10):
        print(f'  {k:24s}: {v}')

    if page_stay_cnt:
        print('\n[6] 页面平均停留时长（Top 10）')
        avgs = [(k, page_stay_sum[k] / page_stay_cnt[k], page_stay_cnt[k]) for k in page_stay_cnt]
        for k, avg, cnt in sorted(avgs, key=lambda x: -x[1])[:10]:
            print(f'  {k:24s}: {avg:5.1f}s (n={cnt})')

    print('\n[7] 需求挖掘（搜索词 / 不支持域名 / 愿望）')
    print('  无结果搜索词:', dict(search_zero.most_common(10)))
    print('  全部热门搜索:', dict(search_all.most_common(10)))
    print('  不支持链接域名:', dict(unsupported_hosts.most_common(10)))
    print('  用户功能愿望:', dict(wishes.most_common(10)))
    if action_cnt:
        print('  高频细分子操作:', dict(action_cnt.most_common(10)))

    print('\n[8] 线上报错 Top 10')
    for k, v in err_cnt.most_common(10):
        print(f'  {k:48s}: {v}')

    try:
        sub_data = json.loads(sub_txt or '{}')
        print('\n[9] 订阅库（排除管理员）')
        for tpl, bucket in sub_data.items():
            real = {k: v for k, v in (bucket or {}).items() if k != ADMIN_UID and int(v) > 0}
            print(f'  {tpl[:12]}...: {len(real)} 人 / 总额度 {sum(int(v) for v in real.values())}')
    except Exception:
        pass


if __name__ == '__main__':
    main()
