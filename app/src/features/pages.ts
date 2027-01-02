import type { AccountQuotaDto, MemoryMetricsSnapshotDto, WorkspaceSnapshot } from '../../contracts/workspace';
import { HIGH_MEMORY_IDLE_MIB, type AccountHealthAuditReport } from './account-audit';
import type { ReleaseCheckResult } from './update';
import { normalizeLanguage, t } from '../i18n/index';
import { escapeHtml as esc, icon } from '../ui/markup';
import { renderDisclosure } from '../ui/system/primitives';
import {
  accountAvatarDataUrl,
  accountLabel,
  displayAccountIdentifier,
  formatQuotaDisplay,
  isBoundedPngDataUrl,
  isReadyMuseTab,
  lifecycleLabels,
  quotaRefreshTargets,
  quotaRingSpec,
  sessionLabels,
  videoCooldownActive,
  videoCooldownLabel,
  workspaceCounts,
} from './workspace-state';

const QUOTA_RING_CIRCUMFERENCE = 2 * Math.PI * 17;

export function renderUpdateDetails(
  updateInfo: ReleaseCheckResult | null,
  verifiedUpdate: { downloadId: string; tag: string; assetName: string; sha256: string } | null = null,
): string {
  if (!updateInfo) return '';
  const meta = updateInfo.status !== 'unavailable'
    ? `<div class="update-meta-row">${updateInfo.latestTag ? `<span class="audit-pill info">${esc(updateInfo.latestTag)}</span>` : ''}${updateInfo.publishedAt ? `<span class="update-meta-date">${esc(updateInfo.publishedAt.slice(0, 10))}</span>` : ''}${updateInfo.hasChecksums ? '<span class="audit-pill warn">含 SHA256SUMS.txt</span>' : ''}</div>`
    : '';
  const list = updateInfo.highlights.length
    ? `<ul class="update-highlights">${updateInfo.highlights.map(line => `<li>${esc(line)}</li>`).join('')}</ul>`
    : '';
  const canDownload = updateInfo.status === 'update-available' && updateInfo.hasChecksums && Boolean(updateInfo.latestTag);
  const actionRow = verifiedUpdate
    ? `<div class="update-verify-row"><span class="audit-pill ok">SHA-256 已校验 · ${esc(verifiedUpdate.sha256.slice(0, 16))}…</span><button type="button" class="primary" data-action="install-verified-update" data-download-id="${esc(verifiedUpdate.downloadId)}">关闭工作台并启动安装器</button></div>`
    : canDownload
      ? `<div class="update-verify-row"><button type="button" class="secondary" data-action="download-verified-update" data-release-tag="${esc(updateInfo.latestTag ?? '')}">下载并校验安装包（NSIS）</button></div>`
      : '';
  return `${meta}${list}${actionRow}`;
}

export function accountAvatar(alias: string, avatar: string | null | undefined): string {
  const image = isBoundedPngDataUrl(avatar)
    ? `<img src="${esc(avatar)}" alt="" width="32" height="32" data-account-avatar>`
    : '';
  return `<span class="avatar" aria-hidden="true">${esc(Array.from(alias)[0] ?? 'M')}${image}</span>`;
}

export function accountAvatarWithRing(alias: string, avatar: string | null | undefined, quota?: AccountQuotaDto | null): string {
  const ring = quotaRingSpec(quota);
  const offset = ring.percent == null
    ? QUOTA_RING_CIRCUMFERENCE
    : QUOTA_RING_CIRCUMFERENCE * (1 - ring.percent / 100);
  const fill = ring.percent == null
    ? ''
    : `<circle class="ring-fill" cx="19" cy="19" r="17" stroke-dasharray="${QUOTA_RING_CIRCUMFERENCE.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}"></circle>`;
  return `<span class="avatar-ring-wrap"><svg class="avatar-quota-ring tone-${ring.tone}" viewBox="0 0 38 38" aria-hidden="true"><circle class="ring-track" cx="19" cy="19" r="17"></circle>${fill}</svg>${accountAvatar(alias, avatar)}</span>`;
}

export function homePage(snapshot: WorkspaceSnapshot | null, ready: boolean): string {
  const counts = workspaceCounts(snapshot);
  const accounts = [...(snapshot?.accounts ?? [])].sort((a, b) => b.lastUsedAt - a.lastUsedAt).slice(0, 6);
  const boundaryBody = `<p>Muse 电话/邮箱 → 验证码 → 可选两步验证，在该账号原标签完成；页面就绪不等于已登录。连接第三方应用的外部授权使用来源账号内的新标签；授权后标签可能自动关闭，结果以 Muse 原页为准，标签关闭不代表连接成功。普通外链也在来源账号内打开标签，不自动转到系统浏览器。新窗口能力不是普通登录的前置条件，真实登录、第三方授权、账号隔离与重启恢复仍需实测。</p><p>首次登录和安全验证由你完成。密码、验证码与会话凭据不进入工作台日志。</p>`;
  return `<div class="ds-page home-page">
    <section class="home-bento-top" aria-label="工作空间概览">
      <div class="home-bento-welcome">
        <div>
          <h1>工作空间</h1>
          <p>独立浏览资料，按需打开账号工作区，启动时不自动加载网页。</p>
        </div>
        <div class="home-command-actions">
          <button type="button" class="primary" data-action="add-account" ${ready ? '' : 'disabled'}>${icon('plus')}添加 Muse 账号</button>
          <button type="button" class="secondary" data-action="create-group-room" ${ready ? '' : 'disabled'}>${icon('groups')}新建群聊</button>
          <button type="button" class="secondary" data-action="open-creative-hub">${icon('sparkle')}打开创意工坊</button>
        </div>
      </div>
      <aside class="home-bento-pulse" aria-label="运行脉搏">
        <div class="pulse-head"><strong>实时脉搏</strong><button type="button" class="text-button" data-action="dashboard">仪表盘 ${icon('forward')}</button></div>
        <div class="pulse-grid">
          <div class="pulse-stat blue"><strong>${counts?.accounts ?? 0}</strong><span>账号档案</span></div>
          <div class="pulse-stat green"><strong>${counts?.resident ?? 0}</strong><span>驻留中</span></div>
          <div class="pulse-stat amber"><strong>${counts?.tabs ?? 0}</strong><span>打开标签</span></div>
        </div>
        <div class="pulse-foot"><span>${snapshot ? `快照修订 #${esc(snapshot.revision)}` : '未连接原生运行时'}</span><span>独立隔离</span></div>
      </aside>
    </section>

    <div class="section-heading"><h2>最近使用</h2><span>独立资料 · 不自动登录</span></div>
    ${accounts.length ? `<div class="card-grid">${accounts.map(account => {
      const runtime = snapshot?.runtimes.find(item => item.accountId === account.id);
      const quota = runtime?.quota;
      const ring = quotaRingSpec(quota);
      const identifier = displayAccountIdentifier(account);
      const label = accountLabel(account);
      const lifecycleText = account.hibernated ? '休眠组' : runtime ? lifecycleLabels[runtime.lifecycle] : '未打开';
      const isActive = !account.hibernated && runtime?.lifecycle === 'active';
      const groupChip = account.groupName?.trim() ? `<span class="card-group-chip">${esc(account.groupName.trim())}</span>` : '';
      const quotaRow = ring.percent != null
        ? `<div class="card-quota-row"><span class="quota-bar" aria-hidden="true"><i class="quota-bar-fill tone-${ring.tone}" style="width:${ring.percent}%"></i></span><span>${esc(formatQuotaDisplay(quota))}</span></div>`
        : '';
      return `<button type="button" class="recent-card" data-action="select-account" data-id="${esc(account.id)}" aria-label="打开账号 ${esc(label)}" ${ready ? '' : 'disabled'}>
        <span class="card-top">${accountAvatarWithRing(account.name, accountAvatarDataUrl(account, runtime?.museProfile?.avatarDataUrl), quota)}<span class="card-top-badges">${groupChip}<small class="card-lifecycle-chip${isActive ? ' active' : ''}">${lifecycleText}</small></span></span>
        <div class="recent-card-title"><strong>${esc(account.name)}</strong>${identifier ? `<small class="recent-identifier">账号：${esc(identifier)}</small>` : ''}</div>
        ${quotaRow}
        <span class="card-footer">打开工作空间 ${icon('forward')}</span>
      </button>`;
    }).join('')}</div>` : `<div class="ds-empty">${icon('plus')}<strong>${snapshot ? '还没有账号档案' : '等待原生工作区连接'}</strong><p>${snapshot ? '点击左上「添加 Muse 账号」，为第一个账号填写名称。此处没有预置演示账号。' : '普通浏览器只展示应用壳；请通过 Tauri 桌面应用管理账号。'}</p></div>`}

    <div class="section-heading"><h2>快捷工作区</h2><span>从左侧 Dock 或此处一键直达</span></div>
    <div class="hub-launcher-grid">
      <button type="button" class="hub-launcher-card" data-action="open-creative-hub">
        <span class="hub-launcher-icon indigo" aria-hidden="true">${icon('sparkle')}</span>
        <span class="hub-launcher-copy"><strong>创意工坊</strong><small>图片 / 视频 / 无限画布 / 素材库</small></span>
      </button>
      <button type="button" class="hub-launcher-card" data-action="proxy-pools">
        <span class="hub-launcher-icon cyan" aria-hidden="true">${icon('proxy')}</span>
        <span class="hub-launcher-copy"><strong>代理网络</strong><small>账号线路绑定与隧道延迟检测</small></span>
      </button>
      <button type="button" class="hub-launcher-card" data-action="open-tools-hub">
        <span class="hub-launcher-icon green" aria-hidden="true">${icon('wrench')}</span>
        <span class="hub-launcher-copy"><strong>本机工具箱</strong><small>整理 / 历史 / 队列 / 协作组 / 迁移</small></span>
      </button>
    </div>

    ${renderDisclosure('原页登录与外部授权分开验证 · 查看边界说明', boundaryBody)}
  </div>`;
}

export function dashboardPage(
  snapshot: WorkspaceSnapshot | null,
  ready = true,
  quotaRefresh: { mode?: 'probe' | 'quota'; completed: number; total: number; failed: number; done: boolean } | null = null,
  auditReport: AccountHealthAuditReport | null = null,
  auditRunning = false,
  memoryMetrics: MemoryMetricsSnapshotDto | null = null,
  memoryLoading = false,
): string {
  const refreshTargets = quotaRefreshTargets(snapshot);
  const probeMode = quotaRefresh?.mode === 'probe';
  const refreshStatus = quotaRefresh && (quotaRefresh.done
    ? `${probeMode ? '批量巡检完成' : '额度刷新完成'}：${quotaRefresh.total - quotaRefresh.failed}/${quotaRefresh.total} 个账号${quotaRefresh.failed ? `，${quotaRefresh.failed} 个结果失败` : '全部成功'}。`
    : `${probeMode ? '正在批量巡检已打开账号' : '正在刷新额度并等待页面回执'}：${quotaRefresh.completed}/${quotaRefresh.total} 个账号已处理。`);
  const counts = workspaceCounts(snapshot);
  const metrics: Array<[string, number | undefined, string, 'blue' | 'green' | 'amber' | 'indigo', 'text' | 'user-check' | 'moon' | 'window']> = [
    ['账号档案', counts?.accounts, '原生快照中的本地账号', 'blue', 'text'],
    ['驻留账号', counts?.resident, '活跃 + 后台 · 非登录态', 'green', 'user-check'],
    ['休眠账号', counts?.sleeping, '仅依据原生生命周期', 'amber', 'moon'],
    ['网页标签', counts?.tabs, '账号内标签总数', 'indigo', 'window'],
  ];
  const categoryLabels: Record<string, string> = {
    session: '会话提醒',
    profile: '资料提示',
    cooldown: '冷却提醒',
    page: '页面异常',
    memory: '内存提醒',
    'proxy-conflict': '同代理提醒',
    'proxy-route': '代理线路',
    'proxy-env': '环境提示',
  };
  const highMemoryIdle = (memoryMetrics?.available ? memoryMetrics.accounts : []).filter(item => {
    if (item.isActive) return false;
    const acc = snapshot?.accounts.find(a => a.id === item.accountId);
    return Boolean(acc && !acc.hibernated && Math.max(item.privateMiB, item.workingSetMiB) >= HIGH_MEMORY_IDLE_MIB);
  });
  const maxMemMiB = Math.max(HIGH_MEMORY_IDLE_MIB, ...(memoryMetrics?.accounts ?? []).map(item => Math.max(item.privateMiB, item.workingSetMiB)), 1);
  const memorySection = `<section class="audit-card-shell memory-card-shell" aria-label="WebView2 内存占用">
      <header class="audit-card-head">
        <h2>WebView2 内存占用</h2>
        <div class="memory-head-actions">
          ${memoryMetrics?.available ? `<span class="audit-pill info">专用 ${memoryMetrics.totalPrivateMiB} MiB</span><span class="audit-pill info">工作集 ${memoryMetrics.totalWorkingSetMiB} MiB</span><span class="audit-pill info">${memoryMetrics.totalProcessCount} 进程</span>` : `<span class="audit-pill info">${memoryLoading ? '采样中…' : memoryMetrics ? '不可用' : '按需采样'}</span>`}
          ${highMemoryIdle.length ? `<button type="button" class="secondary audit-action-btn" data-action="sleep-high-memory-accounts" ${ready ? '' : 'disabled'}>一键休眠高占用空闲（${highMemoryIdle.length}）</button>` : ''}
          <button type="button" class="secondary audit-action-btn" data-action="refresh-memory-metrics" ${ready && !memoryLoading ? '' : 'disabled'}>${memoryLoading ? '采样中…' : '刷新内存'}</button>
        </div>
      </header>
      ${memoryMetrics
        ? (memoryMetrics.available
          ? (memoryMetrics.accounts.length
            ? `<div class="memory-bars">${memoryMetrics.accounts.map(item => {
              const acc = snapshot?.accounts.find(a => a.id === item.accountId);
              const label = acc ? accountLabel(acc) : '已移除账号';
              const isHigh = !item.isActive && Math.max(item.privateMiB, item.workingSetMiB) >= HIGH_MEMORY_IDLE_MIB;
              const pct = Math.min(100, Math.round((Math.max(item.privateMiB, item.workingSetMiB) / maxMemMiB) * 100));
              return `<div class="memory-bar-row${isHigh ? ' is-high' : ''}">
                <div class="memory-bar-meta"><strong>${esc(label)}</strong><span>${item.isActive ? '当前激活' : isHigh ? '高占用空闲' : '后台'} · ${item.processCount} 进程</span></div>
                <div class="memory-bar-track" aria-hidden="true"><i style="width:${pct}%"></i></div>
                <div class="memory-bar-value">${item.privateMiB} / ${item.workingSetMiB} MiB</div>
              </div>`;
            }).join('')}</div>`
            : '<p class="dashboard-quota-hint">当前没有归属到账号档案的运行中 WebView2 进程。</p>')
          : `<p class="dashboard-quota-hint">${esc(memoryMetrics.safeMessage ?? '内存采样暂不可用，不影响工作台正常使用。')}</p>`)
        : '<p class="dashboard-quota-hint">仅在你点击「刷新内存」或「一键体检」时按需采样当前应用进程树，不在后台轮询。</p>'}
    </section>`;
  const gateBody = `<p>${snapshot ? `来自原生完整快照 · revision ${esc(snapshot.revision)} · ` : '未连接原生快照，计数未知。 · '}${snapshot ? esc(snapshot.gateStatus) : '尚未收到原生状态。'} · 不代表真实 Muse 认证与免重复登录已验证。</p><p>Muse 电话/邮箱、验证码与可选两步验证仍在原标签完成，不以弹窗能力为前置条件；第三方应用外部授权仅在实际发生时使用来源账号内的新标签，授权后标签可能自动关闭，但不代表连接成功，结果以 Muse 原页为准。普通外链也在来源账号内打开标签，不自动转到系统浏览器。</p>`;
  return `<div class="ds-page dashboard-page">
    <header class="dashboard-hero-bar">
      <div class="dashboard-hero-title">
        <h1>仪表盘</h1>
        <span class="quiet-pill">${icon('shield')}真实状态 · 不推断登录</span>
      </div>
      <div class="dashboard-quota-actions">
        <button type="button" class="primary dashboard-action-btn" data-action="run-account-audit" ${ready && !auditRunning ? '' : 'disabled'}>${auditRunning ? '体检中…' : '一键体检'}</button>
        <button type="button" class="secondary dashboard-action-btn" data-action="batch-probe-accounts" title="并行对已打开且就绪的 Muse 主站账号执行完整探测（会话、VM、资料、额度）" ${ready && refreshTargets.length && (!quotaRefresh || quotaRefresh.done) ? '' : 'disabled'}>${quotaRefresh && !quotaRefresh.done && probeMode ? `巡检中 ${quotaRefresh.completed}/${quotaRefresh.total}` : '批量巡检已打开账号'}</button>
        <button type="button" class="secondary dashboard-action-btn" data-action="refresh-all-quotas" aria-label="刷新全部额度" title="并行对已打开且就绪的 Muse 主站账号执行额度探测" ${ready && refreshTargets.length && (!quotaRefresh || quotaRefresh.done) ? '' : 'disabled'}>${quotaRefresh && !quotaRefresh.done && !probeMode ? `刷新中 ${quotaRefresh.completed}/${quotaRefresh.total}` : '刷新全部额度'}</button>
        <button type="button" class="secondary dashboard-action-btn" data-action="switch-highest-quota" ${ready ? '' : 'disabled'}>按已知余量切换</button>
      </div>
    </header>
    <p class="dashboard-quota-status" data-dashboard-quota-status role="status" aria-live="polite">${esc(refreshStatus ?? '')}</p>

    <div class="metric-grid">${metrics.map(([label, value, detail, tone, glyph]) => `<article class="metric-card"><div class="metric-card-body"><span>${label}</span><strong>${value ?? '—'}</strong><small>${detail}</small></div><span class="metric-icon ${tone}" aria-hidden="true">${icon(glyph)}</span></article>`).join('')}</div>

    ${memorySection}

    <section class="audit-card-shell" aria-label="一键账号体检">
      <header class="audit-card-head">
        <h2>一键账号体检</h2>
        <div class="audit-summary">${auditReport ? `<span class="audit-pill err">严重 ${auditReport.summary.errors}</span><span class="audit-pill warn">提醒 ${auditReport.summary.warnings}</span><span class="audit-pill info">提示 ${auditReport.summary.infos}</span>` : '<span class="audit-pill info">未体检</span>'}</div>
      </header>
      ${auditReport ? `<div class="audit-panel">${auditReport.items.length ? `<ul class="audit-list">${auditReport.items.map(item => {
        const actionBtn = item.action
          ? item.action.kind === 'open-account' && item.accountId
            ? `<button type="button" class="secondary audit-action-btn" data-action="audit-open-account" data-id="${esc(item.accountId)}">${esc(item.action.label)}</button>`
            : item.action.kind === 'probe-account' && item.accountId && item.tabId
              ? `<button type="button" class="secondary audit-action-btn" data-action="audit-probe-account" data-id="${esc(item.accountId)}" data-tab-id="${esc(item.tabId)}">${esc(item.action.label)}</button>`
              : item.action.kind === 'clear-cooldown' && item.accountId
                ? `<button type="button" class="secondary audit-action-btn" data-action="clear-video-cooldown" data-id="${esc(item.accountId)}">${esc(item.action.label)}</button>`
                : item.action.kind === 'sleep-account' && item.accountId
                  ? `<button type="button" class="secondary audit-action-btn" data-action="audit-sleep-account" data-id="${esc(item.accountId)}">${esc(item.action.label)}</button>`
                  : `<button type="button" class="secondary audit-action-btn" data-action="${item.action.kind}">${esc(item.action.label)}</button>`
          : '';
        return `<li class="audit-item severity-${item.severity}"><span class="audit-cat-tag severity-${item.severity}">${esc(categoryLabels[item.category] ?? '体检')}</span><div class="audit-item-copy"><strong>${esc(item.title)}</strong><p>${esc(item.detail)}</p></div>${actionBtn}</li>`;
      }).join('')}</ul>` : '<p class="audit-clean">当前已检查项未发现异常。</p>'}<small class="audit-footnote">检查于 ${esc(new Date(auditReport.checkedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }))}（只读汇总，不证明最终出口或 Muse 登录）</small></div>` : '<p class="dashboard-quota-hint">点击右上角「一键体检」聚合会话、资料、冷却、同代理冲突、代理隧道延迟与系统环境变量诊断；未打开或休眠账号不会自动打开或唤醒。</p>'}
    </section>

    <div class="overview-table"><table><thead><tr><th>账号档案</th><th>分组</th><th>状态</th><th>会话状态</th><th>已知余量</th><th>标签</th><th>操作</th></tr></thead><tbody>${snapshot?.accounts.length ? snapshot.accounts.map(account => {
      const runtime = snapshot.runtimes.find(item => item.accountId === account.id);
      const quota = runtime?.quota;
      const ring = quotaRingSpec(quota);
      const activeTab = snapshot.tabs.find(tab => tab.accountId === account.id && tab.id === runtime?.activeTabId);
      const quotaText = formatQuotaDisplay(quota);
      const quotaDetail = quota?.safeMessage ?? '';
      const quotaBar = ring.percent != null ? `<span class="quota-bar" aria-hidden="true"><i class="quota-bar-fill tone-${ring.tone}" style="width:${ring.percent}%"></i></span>` : '';
      const cooldown = videoCooldownActive(runtime) ? videoCooldownLabel(runtime) : '';
      const health = runtime?.pageHealth === 'blocked' ? '页面被拦截' : runtime?.pageHealth === 'error' ? '页面异常' : '';
      const canRefresh = isReadyMuseTab(activeTab);
      const profile = runtime?.museProfile;
      const identifier = displayAccountIdentifier(account);
      const label = esc(accountLabel(account));
      const lifecycleText = account.hibernated ? '休眠组' : runtime ? lifecycleLabels[runtime.lifecycle] : '未打开';
      const lifecycleClass = !account.hibernated && runtime?.lifecycle === 'active' ? 'lifecycle-pill active' : 'lifecycle-pill';
      const groupBadge = account.groupName?.trim() ? `<span class="card-group-chip">${esc(account.groupName.trim())}</span>` : '<span class="dashboard-quota-hint">—</span>';
      return `<tr><td><div class="overview-account">${accountAvatarWithRing(account.name, accountAvatarDataUrl(account, profile?.avatarDataUrl), quota)}<div><strong>${esc(account.name)}</strong>${identifier ? `<small>账号：${esc(identifier)}</small>` : ''}${profile?.displayName && profile.displayName !== account.name ? `<small>页面昵称：${esc(profile.displayName)}</small>` : ''}${health ? `<small class="health-badge">${esc(health)}</small>` : ''}</div></div></td><td>${groupBadge}</td><td><span class="${lifecycleClass}"><i class="lifecycle-dot" aria-hidden="true"></i>${lifecycleText}</span></td><td>${runtime ? (sessionLabels[runtime.sessionStatus] ?? '登录状态未验证') : '登录状态未验证'}${cooldown ? `<small class="cooldown-badge">${esc(cooldown)}</small>` : ''}</td><td><div class="quota-cell"><div class="quota-inline">${quotaBar}<span>${esc(quotaText)}</span></div>${quotaDetail ? `<small>${esc(quotaDetail)}</small>` : ''}</div></td><td>${snapshot.tabs.filter(tab => tab.accountId === account.id).length}</td><td><div class="dashboard-row-actions"><button type="button" class="text-button" data-action="refresh-quota" data-id="${esc(account.id)}" aria-label="刷新 ${label} 的额度" ${ready && canRefresh && quota?.state !== 'checking' ? '' : 'disabled'} title="${label}：${canRefresh ? '刷新此账号的额度' : '请打开 Muse 主站并等待页面就绪'}">刷新额度</button>${cooldown ? `<button type="button" class="text-button" data-action="clear-video-cooldown" data-id="${esc(account.id)}">解除冷却</button>` : ''}</div></td></tr>`;
    }).join('') : '<tr><td colspan="7" class="table-empty">暂无可显示的账号状态</td></tr>'}</tbody></table></div>

    ${renderDisclosure('原生状态与认证边界 · 仅刷新已打开且就绪的 Muse 主站标签', gateBody)}
  </div>`;
}

export function settingsPage(
  snapshot: WorkspaceSnapshot | null,
  updateStatus = '正在检查更新…',
  themeOverride: 'light' | 'dark' | null = null,
  updateInfo: ReleaseCheckResult | null = null,
): string {
  const settings = snapshot?.settings ?? {
    closeBehavior: 'exit', theme: 'system', uiZoomPercent: 100, webZoomPercent: 100, autoSleepMinutes: 15,
    downloadDirectory: 'downloads' as const, proxy: { enabled: false, scheme: 'http', host: '', port: 0 },
    quotaPollMinutes: 0 as const, isolateSameProxyKeepAlive: true, sessionKeepAliveHours: 0 as const,
    oneTapRenewalEnabled: false, autoApproveLevel: 0 as const, videoQuotaAutoFailover: true, groupNotificationsEnabled: true,
  };
  const selectedTheme = themeOverride ?? settings.theme;
  const quotaPollMinutes = settings.quotaPollMinutes ?? 0;
  const sessionKeepAliveHours = settings.sessionKeepAliveHours ?? 0;
  const autoApproveLevel = settings.autoApproveLevel ?? 0;
  const isolateSameProxyKeepAlive = settings.isolateSameProxyKeepAlive !== false;
  const oneTapRenewalEnabled = Boolean(settings.oneTapRenewalEnabled);
  const videoQuotaAutoFailover = settings.videoQuotaAutoFailover !== false;
  const groupNotificationsEnabled = settings.groupNotificationsEnabled !== false;
  const disableHardwareAcceleration = Boolean(settings.disableHardwareAcceleration);
  const backgroundPowerSave = Boolean(settings.backgroundPowerSave);
  const cloudBrowserH264Compat = Boolean(settings.cloudBrowserH264Compat);
  const language = normalizeLanguage(settings.language);
  const downloadDirectory = snapshot?.settings.downloadDirectory ?? 'downloads';
  const customFolder = snapshot?.settings.customDownloadFolder;
  const cleanupPending = snapshot?.diagnostics.some(item => item.code === 'profile_cleanup_pending' && !snapshot.diagnostics.some(done => done.code === 'profile_cleanup_completed' && done.id > item.id)) ?? false;
  const boundaryBody = `<p>账号创建、本机账号标识、名称与备注的编辑和搜索、原生网页标签、固定项目外链、本机设置保存、安全诊断和单账号资料删除已接入。历史按钮提交页面前进/后退请求，不显示可靠的引擎历史可用性。页面就绪不代表认证成功，真实账号隔离、第三方授权与会话恢复须单独验收。</p>`;

  return `<div class="ds-page settings-page">
    <header class="ds-header">
      <div class="ds-header-copy"><h1>${t('settings.title', language)}</h1><p>所有偏好保存在本机账号工作区中，即时预览或按说明保存生效。</p></div>
      <span class="quiet-pill">${icon('shield')}保存于本机账号工作区</span>
    </header>

    <div class="settings-layout">
      <nav class="settings-toc" aria-label="设置分类">
        <a href="#settings-appearance">${icon('sun')}外观与窗口</a>
        <a href="#settings-network">${icon('proxy')}网络与代理</a>
        <a href="#settings-automation">${icon('clock')}巡检与策略</a>
        <a href="#settings-updates">${icon('sparkle')}更新与维护</a>
      </nav>

      <form class="settings-form">
        <section id="settings-appearance" class="settings-card">
          <h2 class="settings-group-title">外观与窗口</h2>
          <div class="theme-cards-grid" role="group" aria-label="界面主题预览选择">
            <button type="button" class="theme-preview-card${selectedTheme === 'system' ? ' active' : ''}" data-action="select-theme-card" data-theme-choice="system">
              <span class="theme-mini-window system" aria-hidden="true"><i></i><i></i><i></i></span>
              <strong>跟随系统</strong><small>自动匹配操作系统明暗</small>
            </button>
            <button type="button" class="theme-preview-card${selectedTheme === 'light' ? ' active' : ''}" data-action="select-theme-card" data-theme-choice="light">
              <span class="theme-mini-window light" aria-hidden="true"><i></i><i></i><i></i></span>
              <strong>浅色 D</strong><small>Arc 柔雾悬浮工作台</small>
            </button>
            <button type="button" class="theme-preview-card${selectedTheme === 'dark' ? ' active' : ''}" data-action="select-theme-card" data-theme-choice="dark">
              <span class="theme-mini-window dark" aria-hidden="true"><i></i><i></i><i></i></span>
              <strong>深曜 B</strong><small>赛博深曜 · 霓虹额度环</small>
            </button>
          </div>
          <div class="setting-row"><div><strong>主题模式</strong><p>点击上方预览卡或在此下拉切换后保存。</p></div><select name="theme" aria-label="主题"><option value="system" ${selectedTheme === 'system' ? 'selected' : ''}>跟随系统</option><option value="light" ${selectedTheme === 'light' ? 'selected' : ''}>浅色（方案 D · Arc 悬浮）</option><option value="dark" ${selectedTheme === 'dark' ? 'selected' : ''}>深色（方案 B · 赛博深曜）</option></select></div>
          <div class="setting-row"><div><strong>${t('settings.language', language)}</strong><p>切换核心导航、首页、仪表盘、设置、群聊与创意台文案。</p></div><select name="language" aria-label="${t('settings.language', language)}"><option value="zh-CN" ${language === 'zh-CN' ? 'selected' : ''}>简体中文</option><option value="en-US" ${language === 'en-US' ? 'selected' : ''}>English</option></select></div>
          <div class="setting-row"><div><strong>关闭窗口</strong><p>选择直接退出或隐藏到系统托盘。</p></div><select name="closeBehavior" aria-label="关闭窗口行为"><option value="exit" ${settings.closeBehavior === 'exit' ? 'selected' : ''}>退出</option><option value="tray" ${settings.closeBehavior === 'tray' ? 'selected' : ''}>最小化到托盘</option></select></div>
          <div class="setting-row"><div><strong>界面缩放</strong><p>工作台壳层显示比例。</p></div><select name="uiZoomPercent" aria-label="界面缩放">${[75, 80, 90, 100, 110, 125, 150, 175, 200].map(value => `<option value="${value}" ${settings.uiZoomPercent === value ? 'selected' : ''}>${value}%</option>`).join('')}</select></div>
          <div class="setting-row"><div><strong>网页缩放</strong><p>账号网页视图显示比例。</p></div><select name="webZoomPercent" aria-label="网页缩放">${[50, 75, 80, 90, 100, 110, 125, 150, 175, 200].map(value => `<option value="${value}" ${settings.webZoomPercent === value ? 'selected' : ''}>${value}%</option>`).join('')}</select></div>
          <div class="setting-row"><div style="min-width:0"><strong>下载位置</strong>${customFolder ? `<p style="overflow-wrap:anywhere">自定义文件夹：${esc(customFolder)}</p>` : '<p>生成媒体与网页下载的默认保存目录。</p>'}</div><select name="downloadDirectory" aria-label="下载位置"><option value="downloads" ${downloadDirectory === 'downloads' ? 'selected' : ''}>系统下载文件夹</option><option value="documents" ${downloadDirectory === 'documents' ? 'selected' : ''}>系统文档文件夹</option>${customFolder ? `<option value="custom" ${downloadDirectory === 'custom' ? 'selected' : ''}>已选自定义文件夹</option>` : ''}<option value="choose">保存时选择其他文件夹…</option></select></div>
        </section>

        <section id="settings-network" class="settings-card">
          <h2 class="settings-group-title">网络与代理</h2>
          <div class="setting-row"><div><strong>账号网页代理</strong><p>仅用于账号网页，不修改系统代理；保存后完全退出并重启工作台生效。</p></div><label class="ui-switch"><input type="checkbox" name="proxyEnabled" ${settings.proxy.enabled ? 'checked' : ''}><span>启用</span></label></div>
          <div class="setting-row proxy-fields"><div><strong>代理地址</strong><p>填写主机和端口，或粘贴完整的 http://、https:// 或 socks5:// 地址。</p></div><div class="proxy-controls"><select name="proxyScheme" aria-label="代理协议"><option value="http" ${settings.proxy.scheme === 'http' ? 'selected' : ''}>HTTP CONNECT</option><option value="https" ${settings.proxy.scheme === 'https' ? 'selected' : ''}>HTTPS（TLS代理）</option><option value="socks5" ${settings.proxy.scheme === 'socks5' ? 'selected' : ''}>SOCKS5</option></select><input name="proxyHost" aria-label="代理主机或完整地址" placeholder="https://proxy.example.com:443" autocomplete="off" spellcheck="false" value="${esc(settings.proxy.host)}"><input name="proxyPort" aria-label="代理端口" type="number" min="1" max="65535" placeholder="端口" value="${settings.proxy.port || ''}"></div></div>
          <div class="setting-row proxy-auth-row"><div><strong>本地认证代理中继（内存）</strong><p>仅当上游 HTTP / SOCKS5 代理需要用户名和密码时填写；密码不落盘、不回显。</p></div><div class="proxy-controls"><input name="proxyAuthUser" aria-label="代理用户名" placeholder="用户名" autocomplete="off"><input name="proxyAuthPass" aria-label="代理密码" type="password" placeholder="密码" autocomplete="off"><button type="button" class="secondary" data-action="configure-proxy-auth" ${snapshot ? '' : 'disabled'}>应用/停止中继</button></div></div>
        </section>

        <section id="settings-automation" class="settings-card">
          <h2 class="settings-group-title">巡检与自动化策略</h2>
          <div class="setting-row"><div><strong>后台自动休眠</strong><p>仅无打开标签的后台账号可自动休眠；有网页时保守保留。</p></div><select name="autoSleepMinutes" aria-label="后台自动休眠"><option value="0" ${settings.autoSleepMinutes === 0 ? 'selected' : ''}>关闭</option><option value="5" ${settings.autoSleepMinutes === 5 ? 'selected' : ''}>5 分钟</option><option value="15" ${settings.autoSleepMinutes === 15 ? 'selected' : ''}>15 分钟</option><option value="30" ${settings.autoSleepMinutes === 30 ? 'selected' : ''}>30 分钟</option></select></div>
          <div class="setting-row"><div><strong>定时额度巡检</strong><p>仅巡检已打开且就绪的非休眠账号，同代理错峰 1.2 秒。</p></div><select name="quotaPollMinutes" aria-label="定时额度巡检"><option value="0" ${quotaPollMinutes === 0 ? 'selected' : ''}>关闭</option><option value="15" ${quotaPollMinutes === 15 ? 'selected' : ''}>每 15 分钟</option><option value="30" ${quotaPollMinutes === 30 ? 'selected' : ''}>每 30 分钟</option><option value="60" ${quotaPollMinutes === 60 ? 'selected' : ''}>每 60 分钟</option></select></div>
          <div class="setting-row"><div><strong>低频会话保活</strong><p>可选每 6 小时检查一次已打开的非休眠账号会话状态。</p></div><select name="sessionKeepAliveHours" aria-label="低频会话保活"><option value="0" ${sessionKeepAliveHours === 0 ? 'selected' : ''}>关闭</option><option value="6" ${sessionKeepAliveHours === 6 ? 'selected' : ''}>每 6 小时</option></select></div>
          <div class="setting-row"><div><strong>同代理防限流串行</strong><p>共享同一代理线路的账号按顺序巡检，避免触发频控。</p></div><label class="ui-switch"><input type="checkbox" name="isolateSameProxyKeepAlive" ${isolateSameProxyKeepAlive ? 'checked' : ''}><span>启用串行</span></label></div>
          <div class="setting-row"><div><strong>工具自动审批级别</strong><p>默认 L0 关闭；启用后仍硬拦截删除、支付、改密、登出及审批历史卡片。</p></div><select name="autoApproveLevel" aria-label="工具自动审批级别"><option value="0" ${autoApproveLevel === 0 ? 'selected' : ''}>L0 关闭</option><option value="1" ${autoApproveLevel === 1 ? 'selected' : ''}>L1 仅前台可见卡片</option><option value="2" ${autoApproveLevel === 2 ? 'selected' : ''}>L2 常规安全工具</option><option value="3" ${autoApproveLevel === 3 ? 'selected' : ''}>L3 积极（仍硬拦截高危）</option></select></div>
          <div class="setting-row"><div><strong>One-Tap 静默续期</strong><p>默认关闭；仅显式启用后在账号菜单提供手动续期入口。</p></div><label class="ui-switch"><input type="checkbox" name="oneTapRenewalEnabled" ${oneTapRenewalEnabled ? 'checked' : ''}><span>启用续期</span></label></div>
          <div class="setting-row"><div><strong>视频通道超限自动换号</strong><p>视频任务遇到 7 天/24h/地区限额时记录冷却并尝试换号（最多 3 次）。</p></div><label class="ui-switch"><input type="checkbox" name="videoQuotaAutoFailover" ${videoQuotaAutoFailover ? 'checked' : ''}><span>启用自动换号</span></label></div>
          <div class="setting-row"><div><strong>群聊桌面通知</strong><p>后台群有新回复或待处理卡片时弹出脱敏桌面提醒。</p></div><label class="ui-switch"><input type="checkbox" name="groupNotificationsEnabled" ${groupNotificationsEnabled ? 'checked' : ''}><span>启用通知</span></label></div>
          <div class="setting-row"><div><strong>双显卡 / 防黑屏兼容模式</strong><p>禁用 WebView2 硬件加速（重启应用后对所有视图生效）。</p></div><label class="ui-switch"><input type="checkbox" name="disableHardwareAcceleration" ${disableHardwareAcceleration ? 'checked' : ''}><span>禁用加速</span></label></div>
          <div class="setting-row"><div><strong>${t('settings.backgroundPowerSave', language)}</strong><p>默认关闭以保持后台账号与群聊不断流；低配设备可开启恢复默认节流。</p></div><label class="ui-switch"><input type="checkbox" name="backgroundPowerSave" ${backgroundPowerSave ? 'checked' : ''}><span>省电节流</span></label></div>
          <div class="setting-row"><div><strong>${t('settings.cloudBrowserH264', language)}</strong><p>仅在接管云浏览器画面卡死时启用并重启（仅对 muse.ai 生效）。</p></div><label class="ui-switch"><input type="checkbox" name="cloudBrowserH264Compat" ${cloudBrowserH264Compat ? 'checked' : ''}><span>兼容模式</span></label></div>
        </section>

        <section id="settings-updates" class="settings-card">
          <h2 class="settings-group-title">更新与维护</h2>
          <div class="setting-row"><div><strong>自动检查更新</strong><p>每次启动时检查 GitHub 正式版；不会自动下载或安装。</p><small id="update-status" class="update-status" role="status">${esc(updateStatus)}</small><div id="update-details">${renderUpdateDetails(updateInfo)}</div></div><div class="update-actions"><button type="button" class="secondary" data-action="check-updates" ${snapshot ? '' : 'disabled'}>立即检查</button><button type="button" class="secondary" data-action="export-redacted-diagnostics" ${snapshot ? '' : 'disabled'}>${t('settings.exportDiagnostics', language)}</button><button type="button" class="text-button" data-action="open-releases" ${snapshot ? '' : 'disabled'}>查看发布页</button></div></div>
        </section>

        <footer class="settings-save-bar">
          <span class="settings-save-status" role="status"></span>
          <button class="primary" type="submit">保存设置</button>
        </footer>
      </form>
    </div>

    ${cleanupPending ? '<section class="settings-card"><div class="setting-row"><div><strong>待完成的资料清理</strong><p>有账号浏览资料清理未完成；可重试清理已移出账号列表的暂存资料。</p></div><button type="button" class="secondary" data-action="retry-profile-cleanup">重试资料清理</button></div></section>' : ''}
    ${renderDisclosure('当前功能边界与验证说明', boundaryBody)}
  </div>`;
}
