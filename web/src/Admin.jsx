import React, { useEffect, useMemo, useRef, useState } from 'react';
import { requestJson } from './http';
import { HongguoLoginPanel, useHongguoLogin } from './HongguoLoginPanel';
import './admin.css';

const TABS = [
  { id: 'overview', label: '概览' },
  { id: 'accounts', label: '账号' },
  { id: 'cache', label: '缓存' },
  { id: 'jobs', label: '任务' },
  { id: 'hongguo', label: '红果账号' },
  { id: 'audit', label: '审计日志' },
  { id: 'monitoring', label: '监控' },
  { id: 'settings', label: '系统设置' },
];

const ADMIN_USERNAME_PATTERN = /^[A-Za-z0-9_\u4e00-\u9fff]{3,24}$/;
const AUTO_UPDATE_CHECK_MS = 5 * 60 * 1000;

const JOB_STATUS_LABELS = {
  queued: '排队中',
  processing: '处理中',
  ready: '已就绪',
  error: '失败',
  cancelled: '已取消',
};

const adminApi = (path, options = {}) => requestJson(path, options);

function formatBytes(value) {
  const bytes = Number(value) || 0;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function formatDate(value) {
  const number = Number(value);
  if (!number) return '-';
  return new Date(number).toLocaleString('zh-CN', { hour12: false });
}

function formatUptime(value) {
  const total = Math.max(0, Math.floor(Number(value) || 0));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (days) return `${days} 天 ${hours} 小时`;
  if (hours) return `${hours} 小时 ${minutes} 分`;
  return `${minutes} 分钟`;
}

function shortId(value) {
  const text = String(value || '');
  return text.length > 16 ? `${text.slice(0, 8)}…${text.slice(-4)}` : text;
}

function cacheKey(entry) {
  return `${entry.sid}_${entry.vid}_${entry.mode}_${entry.tag || ''}`;
}

function LoginScreen({
  configured, username, setUsername, password, setPassword, onSubmit, busy, error,
  setupUsername, setSetupUsername, setupPassword, setSetupPassword, setupConfirm, setSetupConfirm,
  onSetup, setupBusy, setupError,
}) {
  return (
    <div className="admin-login">
      <div className="admin-login-card">
        <div className="admin-brand">
          漫潮<span>短剧</span>
          <small>管理后台</small>
        </div>
        <p className="admin-login-intro">管理本地账号、播放缓存、转码任务、红果账号与系统运行状态。</p>
        {!configured ? (
          <>
            <div className="admin-alert">
              首次使用请先设置管理员账号名和密码（密码 8 至 128 位），完成后将自动登录管理后台。
            </div>
            <form className="admin-login-form" onSubmit={onSetup}>
              <label>
                <span>管理员账号名</span>
                <input
                  type="text"
                  value={setupUsername}
                  onChange={(event) => setSetupUsername(event.target.value)}
                  autoComplete="username"
                  autoFocus
                  maxLength={24}
                  placeholder="3 至 24 位中文、字母、数字或下划线"
                />
              </label>
              <label>
                <span>设置管理员密码</span>
                <input
                  type="password"
                  value={setupPassword}
                  onChange={(event) => setSetupPassword(event.target.value)}
                  autoComplete="new-password"
                  maxLength={128}
                  placeholder="输入 8 至 128 位密码"
                />
              </label>
              <label>
                <span>确认管理员密码</span>
                <input
                  type="password"
                  value={setupConfirm}
                  onChange={(event) => setSetupConfirm(event.target.value)}
                  autoComplete="new-password"
                  maxLength={128}
                  placeholder="再次输入管理员密码"
                />
              </label>
              {setupError && <p className="admin-error">{setupError}</p>}
              <button type="submit" className="admin-primary" disabled={setupBusy || !setupUsername || !setupPassword || !setupConfirm}>
                {setupBusy ? '初始化中…' : '完成初始化并进入后台'}
              </button>
            </form>
          </>
        ) : (
          <form className="admin-login-form" onSubmit={onSubmit}>
            <label>
              <span>管理员账号名</span>
              <input
                type="text"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                autoComplete="username"
                autoFocus
                maxLength={24}
                placeholder="输入管理员账号名"
              />
            </label>
            <label>
              <span>管理员密码</span>
              <input
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete="current-password"
                maxLength={256}
                placeholder="输入管理员密码"
              />
            </label>
            {error && <p className="admin-error">{error}</p>}
            <button type="submit" className="admin-primary" disabled={busy || !username || !password}>
              {busy ? '验证中…' : '进入后台'}
            </button>
          </form>
        )}
        <a className="admin-back-link" href="/">返回前台</a>
      </div>
    </div>
  );
}

function StatCard({ label, value, hint }) {
  return (
    <article className="admin-stat">
      <span>{label}</span>
      <strong>{value}</strong>
      {hint && <p>{hint}</p>}
    </article>
  );
}

function Sparkline({ values, color = '#fe2c55' }) {
  const list = Array.isArray(values) && values.length ? values.map(value => Number(value) || 0) : [0];
  const peak = Math.max(1, ...list);
  const width = 520;
  const height = 90;
  const points = list.map((value, index) => {
    const x = list.length === 1 ? 0 : (index / (list.length - 1)) * width;
    const y = height - (value / peak) * (height - 4) - 2;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
  return (
    <svg className="admin-sparkline" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img" aria-label="趋势图">
      <polyline points={points} fill="none" stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function Pager({ page, pages, total, label, onPage }) {
  return (
    <div className="admin-pagination">
      <button type="button" className="admin-secondary small" disabled={page <= 1} onClick={() => onPage(Math.max(1, page - 1))}>
        上一页
      </button>
      <span>{page} / {Math.max(1, pages || 1)}</span>
      <button type="button" className="admin-secondary small" disabled={page >= (pages || 1)} onClick={() => onPage(Math.min(pages || 1, page + 1))}>
        下一页
      </button>
      <span className="admin-muted">共 {total} {label}</span>
    </div>
  );
}

export default function AdminApp() {
  const [session, setSession] = useState({ loading: true, configured: true, authenticated: false });
  const [loginUsername, setLoginUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState('');
  const [setupUsername, setSetupUsername] = useState('admin');
  const [setupPassword, setSetupPassword] = useState('');
  const [setupConfirm, setSetupConfirm] = useState('');
  const [setupBusy, setSetupBusy] = useState(false);
  const [setupError, setSetupError] = useState('');
  const [tab, setTab] = useState('overview');
  const [overview, setOverview] = useState(null);
  const [accounts, setAccounts] = useState({ accounts: [], total: 0, page: 1, pageSize: 20 });
  const [queryDraft, setQueryDraft] = useState('');
  const [accountQuery, setAccountQuery] = useState('');
  const [accountStatus, setAccountStatus] = useState('all');
  const [accountSort, setAccountSort] = useState('createdAt');
  const [accountOrder, setAccountOrder] = useState('desc');
  const [accountPage, setAccountPage] = useState(1);
  const [selectedAccounts, setSelectedAccounts] = useState([]);
  const [accountDetail, setAccountDetail] = useState(null);
  const [banTarget, setBanTarget] = useState(null);
  const [passwordTarget, setPasswordTarget] = useState(null);
  const [upgradeTarget, setUpgradeTarget] = useState(null);
  const [cache, setCache] = useState({ entries: [], total: 0, allTotal: 0, bytes: 0, filteredBytes: 0, maxBytes: 0, page: 1, pageSize: 20 });
  const [cacheQueryDraft, setCacheQueryDraft] = useState('');
  const [cacheQuery, setCacheQuery] = useState('');
  const [cacheMode, setCacheMode] = useState('all');
  const [cacheSort, setCacheSort] = useState('updatedAt');
  const [cacheOrder, setCacheOrder] = useState('desc');
  const [cachePage, setCachePage] = useState(1);
  const [selectedCache, setSelectedCache] = useState([]);
  const [jobs, setJobs] = useState({ jobs: [], running: 0, limit: 0, queued: 0, total: 0, allTotal: 0, page: 1, pageSize: 50, pages: 1 });
  const [jobStatus, setJobStatus] = useState('all');
  const [jobQueryDraft, setJobQueryDraft] = useState('');
  const [jobQuery, setJobQuery] = useState('');
  const [jobPage, setJobPage] = useState(1);
  const [hongguo, setHongguo] = useState(null);
  const [audit, setAudit] = useState({ entries: [], total: 0, page: 1, pageSize: 30, actions: [] });
  const [auditPage, setAuditPage] = useState(1);
  const [auditAction, setAuditAction] = useState('');
  const [auditQueryDraft, setAuditQueryDraft] = useState('');
  const [auditQuery, setAuditQuery] = useState('');
  const [monitoring, setMonitoring] = useState(null);
  const [settingsData, setSettingsData] = useState(null);
  const [settingsForm, setSettingsForm] = useState({
    cacheMaxGB: '20',
    maxJobs: 2,
    presenceTtlSec: 90,
    registrationEnabled: true,
    maintenanceMode: false,
    announcement: '',
    transcodeMaxrateMbps: 3,
    transcodeCrf: 24,
    transcodePreset: 'veryfast',
    avatarRepo: '',
    avatarBranch: 'main',
    avatarPath: 'avatars',
    avatarCdn: '',
    avatarToken: '',
    avatarClearToken: false,
  });
  const [passwordForm, setPasswordForm] = useState({ currentPassword: '', newPassword: '', confirmPassword: '' });
  const [usernameForm, setUsernameForm] = useState({ currentPassword: '', newUsername: '' });
  const [updateData, setUpdateData] = useState(null);
  const lastAutoUpdateCheckRef = useRef(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const [actionBusy, setActionBusy] = useState('');

  const hongguoLogin = useHongguoLogin({
    api: adminApi,
    basePath: '/api/admin/hongguo',
    onSignedIn: () => {
      setError('');
      setRefreshKey((value) => value + 1);
    },
    notify: (message) => {
      if (message) setNotice(message);
    },
  });

  useEffect(() => {
    let cancelled = false;
    adminApi('/api/admin/session')
      .then((data) => {
        if (!cancelled) {
          setSession({ ...data, loading: false });
          if (data.configured === false && data.suggestedUsername) setSetupUsername(data.suggestedUsername);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setSession({ loading: false, configured: true, authenticated: false });
          setLoginError(err.message);
        }
      });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!session.authenticated) return undefined;
    let cancelled = false;
    setLoading(true);
    setError('');
    const load = async () => {
      try {
        if (tab === 'overview') {
          const data = await adminApi('/api/admin/overview');
          if (!cancelled) setOverview(data);
        } else if (tab === 'accounts') {
          const params = new URLSearchParams({
            q: accountQuery,
            status: accountStatus,
            sort: accountSort,
            order: accountOrder,
            page: String(accountPage),
            pageSize: '20',
          });
          const data = await adminApi(`/api/admin/accounts?${params}`);
          if (!cancelled) setAccounts(data);
        } else if (tab === 'cache') {
          const params = new URLSearchParams({
            q: cacheQuery,
            mode: cacheMode,
            sort: cacheSort,
            order: cacheOrder,
            page: String(cachePage),
            pageSize: '20',
          });
          const data = await adminApi(`/api/admin/cache?${params}`);
          if (!cancelled) setCache(data);
        } else if (tab === 'jobs') {
          const params = new URLSearchParams({
            status: jobStatus,
            q: jobQuery,
            page: String(jobPage),
            pageSize: '50',
          });
          const data = await adminApi(`/api/admin/jobs?${params}`);
          if (!cancelled) setJobs(data);
        } else if (tab === 'hongguo') {
          const data = await adminApi('/api/admin/hongguo');
          if (!cancelled) setHongguo(data);
        } else if (tab === 'audit') {
          const params = new URLSearchParams({
            action: auditAction,
            q: auditQuery,
            page: String(auditPage),
            pageSize: '30',
          });
          const data = await adminApi(`/api/admin/audit?${params}`);
          if (!cancelled) setAudit(data);
        } else if (tab === 'monitoring') {
          const data = await adminApi('/api/admin/monitoring?samples=180');
          if (!cancelled) setMonitoring(data);
        } else if (tab === 'settings') {
          const [data, updateInfo] = await Promise.all([
            adminApi('/api/admin/settings'),
            adminApi('/api/admin/update'),
          ]);
          if (!cancelled) {
            setSettingsData(data);
            setUpdateData((previous) => {
              const previousAt = Number(previous?.check?.checkedAt) || 0;
              const nextAt = Number(updateInfo?.check?.checkedAt) || 0;
              if (previousAt > nextAt) return { ...updateInfo, check: previous.check };
              return updateInfo;
            });
            setSettingsForm({
              cacheMaxGB: (Number(data.settings?.cacheMaxBytes || 0) / 1024 / 1024 / 1024).toFixed(2),
              maxJobs: data.settings?.maxJobs ?? 2,
              presenceTtlSec: Math.round(Number(data.settings?.presenceTtlMs || 90000) / 1000),
              registrationEnabled: data.settings?.registrationEnabled !== false,
              maintenanceMode: data.settings?.maintenanceMode === true,
              announcement: data.settings?.announcement || '',
              transcodeMaxrateMbps: Number(data.settings?.transcodeMaxrateMbps ?? 3),
              transcodeCrf: Number(data.settings?.transcodeCrf ?? 24),
              transcodePreset: data.settings?.transcodePreset || 'veryfast',
              avatarRepo: data.avatarStorage?.repo || '',
              avatarBranch: data.avatarStorage?.branch || 'main',
              avatarPath: data.avatarStorage?.path || 'avatars',
              avatarCdn: data.avatarStorage?.cdn || '',
              avatarToken: '',
              avatarClearToken: false,
            });
          }
        }
      } catch (err) {
        if (cancelled) return;
        if (err.status === 401) {
          setSession({ loading: false, configured: true, authenticated: false });
          setLoginError('管理员登录已过期，请重新登录');
        } else {
          setError(err.message);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    load();
    return () => { cancelled = true; };
  }, [
    session.authenticated, tab, accountPage, accountQuery, accountStatus, accountSort, accountOrder,
    cachePage, cacheQuery, cacheMode, cacheSort, cacheOrder, jobPage, jobStatus, jobQuery,
    auditPage, auditAction, auditQuery, refreshKey,
  ]);

  useEffect(() => {
    if (!session.authenticated || !['overview', 'monitoring'].includes(tab)) return undefined;
    let cancelled = false;
    const timer = setInterval(() => {
      const path = tab === 'monitoring' ? '/api/admin/monitoring?samples=180' : '/api/admin/overview';
      adminApi(path)
        .then((data) => {
          if (cancelled) return;
          if (tab === 'monitoring') setMonitoring(data);
          else setOverview(data);
        })
        .catch(() => {});
    }, tab === 'monitoring' ? 5000 : 10000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [session.authenticated, tab]);

  const updateJobStatus = updateData?.job?.status;

  useEffect(() => {
    if (!session.authenticated || tab !== 'settings' || !['running', 'restarting'].includes(updateJobStatus)) return undefined;
    let cancelled = false;
    let timer = null;
    const poll = async () => {
      try {
        const data = await adminApi('/api/admin/update');
        if (cancelled) return;
        setUpdateData(data);
        const nextStatus = data.job?.status;
        if (nextStatus === 'done') {
          setActionBusy('');
          setNotice(data.job.message || '升级完成，请手动重启服务');
          return;
        }
        if (nextStatus === 'error') {
          setActionBusy('');
          setError(data.job.error || '升级失败');
          return;
        }
        if (nextStatus === 'idle') {
          setActionBusy('');
          setNotice('升级完成，服务已重启');
          setRefreshKey((value) => value + 1);
          return;
        }
        if (updateJobStatus === 'restarting') setNotice('服务正在重启，等待重新连接…');
      } catch (err) {
        if (cancelled) return;
        if (err.status === 401) {
          setActionBusy('');
          setSession({ loading: false, configured: true, authenticated: false });
          setLoginError(updateJobStatus === 'restarting' ? '服务已重启，请重新登录' : '管理员登录已过期，请重新登录');
          return;
        }
        if (updateJobStatus === 'restarting') {
          setNotice('服务正在重启，等待重新连接…');
        } else {
          setError(err.message);
        }
      }
      if (!cancelled) timer = setTimeout(poll, 2000);
    };
    timer = setTimeout(poll, 1500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [session.authenticated, tab, updateJobStatus]);

  const submitLogin = async (event) => {
    event.preventDefault();
    if (loginBusy) return;
    setLoginBusy(true);
    setLoginError('');
    try {
      await adminApi('/api/admin/login', {
        method: 'POST',
        body: JSON.stringify({ username: loginUsername, password }),
      });
      setSession({ loading: false, configured: true, authenticated: true });
      setPassword('');
      setRefreshKey((value) => value + 1);
    } catch (err) {
      setLoginError(err.message);
    } finally {
      setLoginBusy(false);
    }
  };

  const submitSetup = async (event) => {
    event.preventDefault();
    if (setupBusy) return;
    const nextUsername = setupUsername.trim().normalize('NFKC');
    if (!ADMIN_USERNAME_PATTERN.test(nextUsername)) {
      setSetupError('管理员账号名需为 3 至 24 位中文、字母、数字或下划线');
      return;
    }
    if (setupPassword.length < 8 || setupPassword.length > 128) {
      setSetupError('管理员密码需为 8 至 128 位字符');
      return;
    }
    if (setupPassword !== setupConfirm) {
      setSetupError('两次输入的管理员密码不一致');
      return;
    }
    setSetupBusy(true);
    setSetupError('');
    try {
      await adminApi('/api/admin/setup', {
        method: 'POST',
        body: JSON.stringify({ username: nextUsername, newPassword: setupPassword }),
      });
      setSession({ loading: false, configured: true, authenticated: true });
      setLoginUsername(nextUsername);
      setSetupUsername('');
      setSetupPassword('');
      setSetupConfirm('');
      setLoginError('');
      setRefreshKey((value) => value + 1);
    } catch (err) {
      if (err.code === 'ADMIN_ALREADY_CONFIGURED') {
        setSession({ loading: false, configured: true, authenticated: false });
        setLoginError('管理员账号已设置，请直接登录');
        setSetupPassword('');
        setSetupConfirm('');
      } else {
        setSetupError(err.message);
      }
    } finally {
      setSetupBusy(false);
    }
  };

  const logout = async () => {
    try {
      await adminApi('/api/admin/logout', { method: 'POST' });
    } catch {
      // 退出失败也清除本地登录界面，避免停留在后台。
    }
    hongguoLogin.reset();
    setSession({ loading: false, configured: true, authenticated: false });
    setOverview(null);
  };

  const runAction = async (key, action, after) => {
    if (actionBusy) return;
    setActionBusy(key);
    setError('');
    setNotice('');
    try {
      const result = await action();
      setRefreshKey((value) => value + 1);
      if (after) after(result);
    } catch (err) {
      if (err.status === 401 && key !== 'admin-password') {
        setSession({ loading: false, configured: true, authenticated: false });
        setLoginError('管理员登录已过期，请重新登录');
      } else {
        setError(err.message);
      }
    } finally {
      setActionBusy('');
    }
  };

  const submitSearch = (event) => {
    event.preventDefault();
    setAccountPage(1);
    setAccountQuery(queryDraft.trim());
  };

  const openAccountDetail = async (account) => {
    setError('');
    try {
      const data = await adminApi(`/api/admin/accounts/${encodeURIComponent(account.id)}`);
      setAccountDetail(data);
    } catch (err) {
      if (err.status === 401) {
        setSession({ loading: false, configured: true, authenticated: false });
        setLoginError('管理员登录已过期，请重新登录');
      } else {
        setError(err.message);
      }
    }
  };

  const refreshDetail = () => {
    if (accountDetail?.account?.id) {
      openAccountDetail(accountDetail.account);
    }
  };

  const revokeAccount = (account) => {
    if (!window.confirm(`确定让账号「${account.username}」的所有会话下线？`)) return;
    runAction(`revoke-${account.id}`, () => adminApi(`/api/admin/accounts/${encodeURIComponent(account.id)}/logout`, { method: 'POST' }), () => {
      if (accountDetail?.account?.id === account.id) refreshDetail();
    });
  };

  const deleteAccount = (account) => {
    if (!window.confirm(`确定删除账号「${account.username}」？观看记录和会话会一并删除，且不可恢复。`)) return;
    runAction(`delete-${account.id}`, () => adminApi(`/api/admin/accounts/${encodeURIComponent(account.id)}`, { method: 'DELETE' }), () => {
      setSelectedAccounts((ids) => ids.filter(id => id !== account.id));
      if (accountDetail?.account?.id === account.id) setAccountDetail(null);
    });
  };

  const openBanDialog = (ids, label) => {
    setBanTarget({ ids, label, reason: '', duration: '0' });
  };

  const submitBan = (event) => {
    event.preventDefault();
    if (!banTarget) return;
    const minutes = Number(banTarget.duration) || 0;
    const expiresAt = minutes > 0 ? Date.now() + minutes * 60000 : 0;
    const payload = { reason: banTarget.reason.trim(), expiresAt };
    const ids = banTarget.ids;
    const action = ids.length === 1
      ? () => adminApi(`/api/admin/accounts/${encodeURIComponent(ids[0])}/ban`, {
        method: 'POST',
        body: JSON.stringify(payload),
      })
      : () => adminApi('/api/admin/accounts/batch', {
        method: 'POST',
        body: JSON.stringify({ action: 'ban', ids, ...payload }),
      });
    runAction('ban', action, () => {
      setBanTarget(null);
      setSelectedAccounts([]);
      if (accountDetail && ids.includes(accountDetail.account.id)) refreshDetail();
    });
  };

  const confirmUnban = (account) => {
    if (!window.confirm(`确定解封账号「${account.username}」？`)) return;
    runAction(`unban-${account.id}`, () => adminApi(`/api/admin/accounts/${encodeURIComponent(account.id)}/unban`, { method: 'POST' }), () => {
      if (accountDetail?.account?.id === account.id) refreshDetail();
    });
  };

  const runBatchAccounts = (action) => {
    const ids = [...selectedAccounts];
    if (!ids.length) return;
    if (action === 'ban') {
      openBanDialog(ids, `${ids.length} 个账号`);
      return;
    }
    const labels = { unban: '解封', logout: '踢下线', delete: '删除' };
    const extra = action === 'delete' ? '账号数据不可恢复。' : '';
    if (!window.confirm(`确定对选中的 ${ids.length} 个账号执行「${labels[action]}」？${extra}`)) return;
    runAction(`batch-${action}`, () => adminApi('/api/admin/accounts/batch', {
      method: 'POST',
      body: JSON.stringify({ action, ids }),
    }), () => {
      setSelectedAccounts([]);
      if (accountDetail && ids.includes(accountDetail.account.id)) refreshDetail();
    });
  };

  const submitPasswordReset = (event) => {
    event.preventDefault();
    if (!passwordTarget) return;
    const nextPassword = passwordTarget.password || '';
    if (nextPassword.length < 6 || nextPassword.length > 64) {
      setError('账号密码需为 6 至 64 位字符');
      return;
    }
    const account = passwordTarget.account;
    runAction(`password-${account.id}`, () => adminApi(`/api/admin/accounts/${encodeURIComponent(account.id)}/password`, {
      method: 'POST',
      body: JSON.stringify({ password: nextPassword }),
    }), () => {
      setPasswordTarget(null);
      if (accountDetail?.account?.id === account.id) refreshDetail();
    });
  };

  const cacheResultNotice = (data, fallback) => {
    const released = Number(data?.released) || 0;
    const skipped = Number(data?.skipped) || 0;
    const freed = data?.freedBytes ? `，释放 ${formatBytes(data.freedBytes)}` : '';
    setNotice(`${fallback}：已清理 ${released} 项${skipped ? `，跳过 ${skipped} 项` : ''}${freed}`);
  };

  const syncCacheSummary = (data) => {
    const bytes = Math.max(0, Number(data?.bytes) || 0);
    const total = Math.max(0, Number(data?.total) || 0);
    setCache((current) => ({
      ...current,
      total: Math.min(Number(current.total) || 0, total),
      allTotal: Math.min(Number(current.allTotal ?? current.total) || 0, total),
      filteredBytes: Math.min(Number(current.filteredBytes) || 0, bytes),
      bytes,
    }));
  };

  const deleteCache = (entry) => {
    if (!entry.sid || !entry.vid) {
      setError('该缓存缺少剧集标识，无法单独删除，请使用清空缓存');
      return;
    }
    if (!window.confirm(`确定删除 ${entry.sid} / ${entry.vid} 的缓存？`)) return;
    const tagQuery = entry.tag ? `?tag=${encodeURIComponent(entry.tag)}` : '';
    runAction(`cache-${cacheKey(entry)}`, () => adminApi(
      `/api/admin/cache/${encodeURIComponent(entry.sid)}/${encodeURIComponent(entry.vid)}/${entry.mode}${tagQuery}`,
      { method: 'DELETE' },
    ), (data) => {
      setSelectedCache((keys) => keys.filter(key => key !== cacheKey(entry)));
      if (data?.released) {
        setCache((current) => {
          const entries = current.entries.filter(item => cacheKey(item) !== cacheKey(entry));
          const total = Math.max(0, (Number(current.total) || 0) - 1);
          const allTotal = Math.max(0, (Number(current.allTotal ?? current.total) || 0) - 1);
          const bytes = Math.max(0, (Number(current.bytes) || 0) - (Number(entry.size) || 0));
          return {
            ...current,
            entries,
            total,
            allTotal,
            bytes,
            filteredBytes: Math.min(Math.max(0, (Number(current.filteredBytes) || 0) - (Number(entry.size) || 0)), bytes),
          };
        });
        setNotice(`删除缓存完成：已清理 1 项，释放 ${formatBytes(entry.size)}`);
      } else if (data?.reason === 'streaming' || data?.reason === 'busy') {
        setError('该缓存正在播放或转码，暂时无法删除');
      } else {
        setError('缓存未能删除，请刷新后重试');
      }
    });
  };

  const batchDeleteCache = () => {
    const keys = new Set(selectedCache);
    const items = cache.entries.filter(entry => keys.has(cacheKey(entry)));
    if (!items.length) return;
    if (!window.confirm(`确定删除选中的 ${items.length} 条缓存？`)) return;
    runAction('cache-batch', () => adminApi('/api/admin/cache/batch-delete', {
      method: 'POST',
      body: JSON.stringify({ items: items.map(({ sid, vid, mode, tag, size }) => ({ sid, vid, mode, tag, size })) }),
    }), (data) => {
      setSelectedCache([]);
      if (data?.released) {
        setCache((current) => ({
          ...current,
          entries: current.entries.filter(item => !keys.has(cacheKey(item))),
        }));
        syncCacheSummary(data);
      }
      if (!data?.matched) setNotice('批量删除缓存完成：没有可删除的缓存');
      else cacheResultNotice(data, '批量删除缓存完成');
    });
  };

  const sweepCache = () => {
    runAction('sweep', () => adminApi('/api/admin/cache/sweep', { method: 'POST' }), (data) => {
      setNotice(`超额缓存清理完成：剩余 ${data.total} 项 / ${formatBytes(data.bytes)}`);
    });
  };

  const clearCache = (scope) => {
    if (scope === 'mode' && cacheMode === 'all') return;
    const payload = scope === 'expired' ? { scope, hours: 168 } : scope === 'mode' ? { scope, mode: cacheMode } : { scope };
    const label = scope === 'all' ? '清空缓存完成' : scope === 'expired' ? '清理 7 天前缓存完成' : '清理当前模式缓存完成';
    const execute = () => runAction(`cache-clear-${scope}`, () => adminApi('/api/admin/cache/clear', {
      method: 'POST',
      body: JSON.stringify(payload),
    }), (data) => {
      setSelectedCache([]);
      if (!data?.matched) {
        setNotice(`${label}：当前没有可清理的缓存`);
        return;
      }
      cacheResultNotice(data, label);
      if (scope === 'all') {
        setCache((current) => ({
          ...current,
          entries: [],
          total: 0,
          filteredBytes: 0,
          bytes: Math.max(0, Number(data.bytes) || 0),
        }));
      } else if (scope === 'mode') {
        setCache((current) => ({
          ...current,
          entries: current.entries.filter(item => item.mode !== payload.mode),
        }));
        syncCacheSummary(data);
      } else {
        syncCacheSummary(data);
      }
    });
    if (scope === 'all' && !window.confirm('确定清空全部播放缓存？正在播放或转码中的条目会被跳过。')) return;
    execute();
  };

  const cancelJob = (job) => {
    if (!window.confirm(`确定取消 ${job.sid} / ${job.vid} 的任务？`)) return;
    runAction(`job-${job.sid}-${job.vid}-${job.mode}`, () => adminApi(
      `/api/admin/jobs/${encodeURIComponent(job.sid)}/${encodeURIComponent(job.vid)}/${job.mode}/cancel`,
      { method: 'POST' },
    ));
  };

  const retryJob = (job) => {
    runAction(`retry-${job.sid}-${job.vid}-${job.mode}`, () => adminApi(
      `/api/admin/jobs/${encodeURIComponent(job.sid)}/${encodeURIComponent(job.vid)}/${job.mode}/retry`,
      { method: 'POST' },
    ));
  };

  const cancelQueuedJobs = () => {
    if (!window.confirm('确定取消所有排队中的任务？')) return;
    runAction('jobs-cancel-queued', () => adminApi('/api/admin/jobs/cancel-queued', { method: 'POST' }));
  };

  const clearFinishedJobs = () => {
    if (!window.confirm('确定清理所有已结束（就绪/失败/已取消）的任务记录？')) return;
    runAction('jobs-clear', () => adminApi('/api/admin/jobs/clear', { method: 'POST' }));
  };

  const submitAuditSearch = (event) => {
    event.preventDefault();
    setAuditPage(1);
    setAuditQuery(auditQueryDraft.trim());
  };

  const logoutHongguo = () => {
    if (!window.confirm('确定退出服务器共享的红果账号？')) return;
    runAction('hongguo-logout', () => adminApi('/api/admin/hongguo/logout', { method: 'POST' }), () => {
      hongguoLogin.reset('已退出红果账号。');
    });
  };

  const saveSettings = (event) => {
    event.preventDefault();
    const cacheMaxGB = Number(settingsForm.cacheMaxGB);
    const maxJobs = Number(settingsForm.maxJobs);
    const presenceTtlSec = Number(settingsForm.presenceTtlSec);
    const minCacheGB = Number(settingsData?.limits?.cacheMaxBytes?.[0] || 64 * 1024 * 1024) / 1024 / 1024 / 1024;
    const maxCacheGB = Number(settingsData?.limits?.cacheMaxBytes?.[1] || 1024 * 1024 * 1024 * 1024) / 1024 / 1024 / 1024;
    if (!Number.isFinite(cacheMaxGB) || cacheMaxGB < minCacheGB || cacheMaxGB > maxCacheGB) {
      setError(`缓存上限需在 ${minCacheGB} 至 ${maxCacheGB} GB 之间`);
      return;
    }
    if (!Number.isFinite(maxJobs) || maxJobs < 1 || maxJobs > 16) {
      setError('最大并发任务需在 1 至 16 之间');
      return;
    }
    if (!Number.isFinite(presenceTtlSec) || presenceTtlSec < 15 || presenceTtlSec > 600) {
      setError('在线状态有效期需在 15 至 600 秒之间');
      return;
    }
    const transcodeMaxrateOptions = settingsData?.limits?.transcodeMaxrateOptions || [2, 3, 4, 6, 8];
    const transcodePresets = settingsData?.limits?.transcodePresets || ['ultrafast', 'veryfast', 'fast'];
    const transcodeCrfRange = settingsData?.limits?.transcodeCrf || [18, 28];
    const transcodeMaxrateMbps = Number(settingsForm.transcodeMaxrateMbps);
    const transcodeCrf = Number(settingsForm.transcodeCrf);
    if (!transcodeMaxrateOptions.includes(transcodeMaxrateMbps)) {
      setError(`转码码率上限需为 ${transcodeMaxrateOptions.join('、')} Mbps 之一`);
      return;
    }
    if (!Number.isFinite(transcodeCrf) || transcodeCrf < transcodeCrfRange[0] || transcodeCrf > transcodeCrfRange[1]) {
      setError(`转码 CRF 需在 ${transcodeCrfRange[0]} 至 ${transcodeCrfRange[1]} 之间`);
      return;
    }
    if (!transcodePresets.includes(settingsForm.transcodePreset)) {
      setError('转码编码预设无效');
      return;
    }
    const payload = {
      cacheMaxBytes: Math.round(cacheMaxGB * 1024 * 1024 * 1024),
      maxJobs: Math.round(maxJobs),
      presenceTtlMs: Math.round(presenceTtlSec * 1000),
      registrationEnabled: settingsForm.registrationEnabled === true,
      maintenanceMode: settingsForm.maintenanceMode === true,
      announcement: settingsForm.announcement,
      transcodeMaxrateMbps,
      transcodeCrf: Math.round(transcodeCrf),
      transcodePreset: settingsForm.transcodePreset,
    };
    runAction('settings', () => adminApi('/api/admin/settings', {
      method: 'POST',
      body: JSON.stringify(payload),
    }), () => {
      setNotice('系统设置已保存');
    });
  };

  const saveAvatarStorage = (event) => {
    event.preventDefault();
    const avatarStorage = {
      repo: settingsForm.avatarRepo.trim(),
      branch: settingsForm.avatarBranch.trim() || 'main',
      path: settingsForm.avatarPath.trim() || 'avatars',
      cdn: settingsForm.avatarCdn.trim(),
    };
    if (settingsForm.avatarClearToken) avatarStorage.clearToken = true;
    else if (settingsForm.avatarToken.trim()) avatarStorage.token = settingsForm.avatarToken.trim();
    runAction('avatar-storage', () => adminApi('/api/admin/settings', {
      method: 'POST',
      body: JSON.stringify({ avatarStorage }),
    }), () => {
      setNotice('头像图床设置已保存');
    });
  };

  const changeAdminPassword = (event) => {
    event.preventDefault();
    if (actionBusy) return;
    if (passwordForm.newPassword.length < 8 || passwordForm.newPassword.length > 128) {
      setError('新管理员密码需为 8 至 128 位字符');
      return;
    }
    if (passwordForm.newPassword !== passwordForm.confirmPassword) {
      setError('两次输入的新密码不一致');
      return;
    }
    setActionBusy('admin-password');
    setError('');
    setNotice('');
    adminApi('/api/admin/password', {
      method: 'POST',
      body: JSON.stringify({
        currentPassword: passwordForm.currentPassword,
        newPassword: passwordForm.newPassword,
      }),
    })
      .then(() => {
        setSession({ loading: false, configured: true, authenticated: false });
        setLoginError('管理员密码已修改，请重新登录');
        setPassword('');
        setPasswordForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
      })
      .catch((err) => setError(err.message))
      .finally(() => setActionBusy(''));
  };

  const changeAdminUsername = (event) => {
    event.preventDefault();
    if (actionBusy) return;
    const nextUsername = usernameForm.newUsername.trim().normalize('NFKC');
    if (!ADMIN_USERNAME_PATTERN.test(nextUsername)) {
      setError('管理员账号名需为 3 至 24 位中文、字母、数字或下划线');
      return;
    }
    setActionBusy('admin-username');
    setError('');
    setNotice('');
    adminApi('/api/admin/username', {
      method: 'POST',
      body: JSON.stringify({
        currentPassword: usernameForm.currentPassword,
        newUsername: nextUsername,
      }),
    })
      .then(() => {
        setSession({ loading: false, configured: true, authenticated: false });
        setLoginError('管理员账号名已修改，请重新登录');
        setLoginUsername(nextUsername);
        setPassword('');
        setUsernameForm({ currentPassword: '', newUsername: '' });
      })
      .catch((err) => setError(err.message))
      .finally(() => setActionBusy(''));
  };

  const checkUpdate = () => {
    if (actionBusy) return;
    setActionBusy('update-check');
    setError('');
    setNotice('');
    adminApi('/api/admin/update/check', { method: 'POST' })
      .then((data) => {
        setUpdateData(data);
        if (data.check?.updateAvailable) setNotice(`发现新版本 v${data.check.latestVersion}（当前 v${data.check.currentVersion}）`);
        else setNotice(`当前已是最新版本 v${data.check?.currentVersion || data.currentVersion || ''}`);
      })
      .catch((err) => {
        if (err.status === 401) {
          setSession({ loading: false, configured: true, authenticated: false });
          setLoginError('管理员登录已过期，请重新登录');
        } else {
          setError(err.message);
        }
      })
      .finally(() => setActionBusy(''));
  };

  useEffect(() => {
    if (!session.authenticated || tab !== 'settings' || !updateData || actionBusy) return;
    const checkedAt = Number(updateData.check?.checkedAt) || 0;
    const now = Date.now();
    if (checkedAt && now - checkedAt < AUTO_UPDATE_CHECK_MS) return;
    if (now - lastAutoUpdateCheckRef.current < 10000) return;
    lastAutoUpdateCheckRef.current = now;
    checkUpdate();
  }, [session.authenticated, tab, updateData, actionBusy]);

  const upgradeWeb = () => {
    if (actionBusy) return;
    const latest = updateData?.check?.latestVersion || updateData?.currentVersion || '';
    setUpgradeTarget({ version: latest });
  };

  const confirmUpgradeWeb = () => {
    if (actionBusy || !upgradeTarget) return;
    const latest = upgradeTarget.version || updateData?.currentVersion || '';
    if (!latest) return;
    setUpgradeTarget(null);
    setActionBusy('update-upgrade');
    setError('');
    setNotice('正在准备升级…');
    adminApi('/api/admin/update/upgrade', {
      method: 'POST',
      body: JSON.stringify({ confirm: true }),
    })
      .then((data) => {
        setUpdateData(data);
        setNotice('已开始升级，请稍候…');
      })
      .catch((err) => {
        setActionBusy('');
        if (err.status === 401) {
          setSession({ loading: false, configured: true, authenticated: false });
          setLoginError('管理员登录已过期，请重新登录');
        } else {
          setError(err.message);
        }
      });
  };

  const logoutAllAdmin = () => {
    if (!window.confirm('确定退出所有管理员后台会话？当前会话也会立即失效。')) return;
    runAction('logout-all', () => adminApi('/api/admin/logout-all', { method: 'POST' }), () => {
      setSession({ loading: false, configured: true, authenticated: false });
      setLoginError('已退出全部后台会话，请重新登录');
    });
  };

  const accountPages = useMemo(
    () => Math.max(1, Math.ceil((accounts.total || 0) / (accounts.pageSize || 20))),
    [accounts.total, accounts.pageSize],
  );

  const cachePages = useMemo(
    () => Math.max(1, Math.ceil((cache.total || 0) / (cache.pageSize || 20))),
    [cache.total, cache.pageSize],
  );

  const auditPages = useMemo(
    () => Math.max(1, Math.ceil((audit.total || 0) / (audit.pageSize || 30))),
    [audit.total, audit.pageSize],
  );

  const exportUrl = useMemo(() => {
    const params = new URLSearchParams({
      format: 'csv',
      q: accountQuery,
      status: accountStatus,
      sort: accountSort,
      order: accountOrder,
    });
    return `/api/admin/accounts/export?${params}`;
  }, [accountQuery, accountStatus, accountSort, accountOrder]);

  const allAccountsSelected = accounts.accounts.length > 0
    && accounts.accounts.every(account => selectedAccounts.includes(account.id));

  const allCacheSelected = cache.entries.length > 0
    && cache.entries.every(entry => selectedCache.includes(cacheKey(entry)));

  const toggleAccountSelection = (id) => {
    setSelectedAccounts(ids => (ids.includes(id) ? ids.filter(item => item !== id) : [...ids, id]));
  };

  const toggleAllAccounts = () => {
    const pageIds = accounts.accounts.map(account => account.id);
    setSelectedAccounts((ids) => {
      if (allAccountsSelected) return ids.filter(id => !pageIds.includes(id));
      return [...new Set([...ids, ...pageIds])];
    });
  };

  const toggleCacheSelection = (key) => {
    setSelectedCache(keys => (keys.includes(key) ? keys.filter(item => item !== key) : [...keys, key]));
  };

  const toggleAllCache = () => {
    const pageKeys = cache.entries.map(cacheKey);
    setSelectedCache((keys) => {
      if (allCacheSelected) return keys.filter(key => !pageKeys.includes(key));
      return [...new Set([...keys, ...pageKeys])];
    });
  };

  if (session.loading) {
    return <div className="admin-loading">正在验证管理员身份…</div>;
  }

  if (!session.authenticated) {
    return (
      <LoginScreen
        configured={session.configured !== false}
        username={loginUsername}
        setUsername={setLoginUsername}
        password={password}
        setPassword={setPassword}
        onSubmit={submitLogin}
        busy={loginBusy}
        error={loginError}
        setupUsername={setupUsername}
        setSetupUsername={setSetupUsername}
        setupPassword={setupPassword}
        setSetupPassword={setSetupPassword}
        setupConfirm={setupConfirm}
        setSetupConfirm={setSetupConfirm}
        onSetup={submitSetup}
        setupBusy={setupBusy}
        setupError={setupError}
      />
    );
  }

  const updating = ['running', 'restarting'].includes(updateData?.job?.status);
  const updateAvailable = updateData?.check?.updateAvailable === true;
  const updateJobText = {
    running: updateData?.job?.step || '正在升级',
    restarting: '升级完成，服务正在重启',
    done: updateData?.job?.message || '升级完成',
    error: updateData?.job?.error || '升级失败',
  }[updateData?.job?.status] || '';
  const monitoringSamples = monitoring?.samples || [];

  return (
    <div className="admin-shell">
      <aside className="admin-side">
        <div className="admin-brand">
          漫潮<span>短剧</span>
          <small>管理后台</small>
        </div>
        <nav className="admin-nav" aria-label="管理后台导航">
          {TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={tab === item.id ? 'active' : ''}
              onClick={() => setTab(item.id)}
            >
              {item.label}
            </button>
          ))}
        </nav>
        <div className="admin-side-footer">
          <a href="/">返回前台</a>
          <button type="button" onClick={logout}>退出后台</button>
        </div>
      </aside>

      <main className="admin-main">
        <header className="admin-topbar">
          <div>
            <p className="admin-eyebrow">漫潮短剧 · 服务器管理</p>
            <h1>{TABS.find((item) => item.id === tab)?.label || '概览'}</h1>
          </div>
          <button type="button" className="admin-secondary" onClick={() => setRefreshKey((value) => value + 1)} disabled={loading}>
            {loading ? '刷新中…' : '刷新'}
          </button>
        </header>

        {error && <div className="admin-alert">{error}</div>}
        {notice && <div className="admin-success">{notice}</div>}

        {tab === 'overview' && (
          <section className="admin-section">
            {!overview ? (
              <p className="admin-muted">正在读取服务器状态…</p>
            ) : (
              <>
                {overview.alerts?.length > 0 && (
                  <div className="admin-alert-list">
                    {overview.alerts.map(alert => (
                      <div key={alert.code} className="admin-alert">{alert.message}</div>
                    ))}
                  </div>
                )}
                <div className="admin-stats">
                  <StatCard label="在线人数" value={overview.online?.total ?? 0} hint={`登录 ${overview.online?.signedIn ?? 0} · 游客 ${overview.online?.guests ?? 0}`} />
                  <StatCard label="本地账号" value={overview.accounts?.total ?? 0} hint={`已封禁 ${overview.accounts?.banned ?? 0} · 今日新增 ${overview.accounts?.newToday ?? 0}`} />
                  <StatCard label="缓存条目" value={overview.cache?.entries ?? 0} hint={`${formatBytes(overview.cache?.bytes)} / ${formatBytes(overview.cache?.maxBytes)}`} />
                  <StatCard label="运行中任务" value={`${overview.jobs?.running ?? 0} / ${overview.jobs?.limit ?? 0}`} hint={`排队 ${overview.jobs?.queued ?? 0}`} />
                  <StatCard label="红果账号" value={overview.hongguo?.signedIn ? '已登录' : '未登录'} hint={overview.hongguo?.account?.nickname || '服务端取源账号'} />
                </div>
                <div className="admin-panels">
                  <article className="admin-panel">
                    <h2>服务器</h2>
                    <dl className="admin-facts">
                      <div><dt>Web 版本</dt><dd>{overview.server?.version || '-'}</dd></div>
                      <div><dt>上游版本</dt><dd>{overview.server?.upstreamVersion || '-'}</dd></div>
                      <div><dt>运行时间</dt><dd>{formatUptime(overview.server?.uptime)}</dd></div>
                      <div><dt>监听</dt><dd>{overview.server?.host}:{overview.server?.port}</dd></div>
                      <div><dt>Node</dt><dd>{overview.server?.node || '-'}</dd></div>
                      <div><dt>内存</dt><dd>{formatBytes(overview.server?.memoryRss)} / {formatBytes(overview.server?.totalMemory)}</dd></div>
                      <div><dt>负载</dt><dd>{(overview.server?.loadAverage || []).map(value => Number(value).toFixed(2)).join(' / ') || '-'}</dd></div>
                      <div><dt>平台</dt><dd>{overview.server?.platform || '-'}</dd></div>
                    </dl>
                  </article>
                  <article className="admin-panel">
                    <h2>任务队列</h2>
                    <dl className="admin-facts">
                      <div><dt>运行中</dt><dd>{overview.jobs?.running ?? 0}</dd></div>
                      <div><dt>排队</dt><dd>{overview.jobs?.queued ?? 0}</dd></div>
                      <div><dt>已就绪</dt><dd>{overview.jobs?.ready ?? 0}</dd></div>
                      <div><dt>失败</dt><dd>{overview.jobs?.error ?? 0}</dd></div>
                    </dl>
                  </article>
                </div>
              </>
            )}
          </section>
        )}

        {tab === 'accounts' && (
          <section className="admin-section">
            <form className="admin-toolbar" onSubmit={submitSearch}>
              <input
                value={queryDraft}
                onChange={(event) => setQueryDraft(event.target.value)}
                placeholder="搜索用户名或账号 ID"
                maxLength={80}
              />
              <select value={accountStatus} onChange={(event) => { setAccountPage(1); setAccountStatus(event.target.value); }}>
                <option value="all">全部状态</option>
                <option value="active">正常</option>
                <option value="banned">已封禁</option>
              </select>
              <select value={accountSort} onChange={(event) => { setAccountPage(1); setAccountSort(event.target.value); }}>
                <option value="createdAt">按创建时间</option>
                <option value="updatedAt">按最近活跃</option>
                <option value="username">按用户名</option>
                <option value="sessions">按会话数</option>
                <option value="historyCount">按观看记录</option>
                <option value="bannedAt">按封禁时间</option>
              </select>
              <select value={accountOrder} onChange={(event) => { setAccountPage(1); setAccountOrder(event.target.value); }}>
                <option value="desc">降序</option>
                <option value="asc">升序</option>
              </select>
              <button type="submit" className="admin-primary">搜索</button>
            </form>
            <div className="admin-bulk">
              <span className="admin-muted">
                已选 {selectedAccounts.length} 个账号 · 全部 {accounts.allTotal ?? accounts.total} · 已封禁 {accounts.bannedTotal ?? 0}
              </span>
              <div className="admin-actions">
                <a className="admin-secondary small" href={exportUrl} target="_blank" rel="noreferrer">导出 CSV</a>
                <button type="button" className="admin-danger small" disabled={!selectedAccounts.length || !!actionBusy} onClick={() => runBatchAccounts('ban')}>批量封禁</button>
                <button type="button" className="admin-secondary small" disabled={!selectedAccounts.length || !!actionBusy} onClick={() => runBatchAccounts('unban')}>批量解封</button>
                <button type="button" className="admin-secondary small" disabled={!selectedAccounts.length || !!actionBusy} onClick={() => runBatchAccounts('logout')}>批量踢下线</button>
                <button type="button" className="admin-danger small" disabled={!selectedAccounts.length || !!actionBusy} onClick={() => runBatchAccounts('delete')}>批量删除</button>
              </div>
            </div>
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th className="admin-check-cell">
                      <input type="checkbox" checked={allAccountsSelected} onChange={toggleAllAccounts} aria-label="全选当前页账号" />
                    </th>
                    <th>账号</th>
                    <th>状态</th>
                    <th>创建时间</th>
                    <th>最近活跃</th>
                    <th>观看 / 进度</th>
                    <th>会话</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {accounts.accounts.map((account) => (
                    <tr key={account.id}>
                      <td className="admin-check-cell">
                        <input
                          type="checkbox"
                          checked={selectedAccounts.includes(account.id)}
                          onChange={() => toggleAccountSelection(account.id)}
                          aria-label={`选择账号 ${account.username}`}
                        />
                      </td>
                      <td>
                        <strong>{account.username}</strong>
                        <small title={account.id}>{shortId(account.id)}</small>
                      </td>
                      <td>
                        <span className={`admin-badge ${account.banned ? 'banned' : 'normal'}`}>
                          {account.banned ? '已封禁' : '正常'}
                        </span>
                        {account.banned && account.banExpiresAt > 0 && <small>至 {formatDate(account.banExpiresAt)}</small>}
                        {account.banned && account.banReason && <small title={account.banReason}>原因：{account.banReason}</small>}
                      </td>
                      <td>{formatDate(account.createdAt)}</td>
                      <td>{formatDate(account.updatedAt)}</td>
                      <td>{account.historyCount} / {account.progressCount ?? 0}</td>
                      <td>{account.sessions}</td>
                      <td>
                        <div className="admin-actions">
                          <button type="button" className="admin-secondary small" onClick={() => openAccountDetail(account)}>详情</button>
                          <button
                            type="button"
                            className={account.banned ? 'admin-secondary small' : 'admin-danger small'}
                            disabled={!!actionBusy}
                            onClick={() => (account.banned ? confirmUnban(account) : openBanDialog([account.id], account.username))}
                          >
                            {account.banned ? '解封' : '封禁'}
                          </button>
                          <button
                            type="button"
                            className="admin-secondary small"
                            disabled={!!actionBusy}
                            onClick={() => setPasswordTarget({ account, password: '' })}
                          >
                            改密
                          </button>
                          <button
                            type="button"
                            className="admin-secondary small"
                            disabled={!!actionBusy}
                            onClick={() => revokeAccount(account)}
                          >
                            踢下线
                          </button>
                          <button
                            type="button"
                            className="admin-danger small"
                            disabled={!!actionBusy}
                            onClick={() => deleteAccount(account)}
                          >
                            删除
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {accounts.accounts.length === 0 && (
                    <tr><td colSpan={8} className="admin-empty">没有匹配的账号</td></tr>
                  )}
                </tbody>
              </table>
            </div>
            <Pager page={accounts.page || accountPage} pages={accountPages} total={accounts.total} label="个账号" onPage={setAccountPage} />
          </section>
        )}

        {tab === 'cache' && (
          <section className="admin-section">
            <form className="admin-toolbar" onSubmit={(event) => { event.preventDefault(); setCachePage(1); setCacheQuery(cacheQueryDraft.trim()); }}>
              <input value={cacheQueryDraft} onChange={(event) => setCacheQueryDraft(event.target.value)} placeholder="搜索剧名、sid 或 vid" maxLength={80} />
              <select value={cacheMode} onChange={(event) => { setCachePage(1); setCacheMode(event.target.value); }}>
                <option value="all">全部模式</option>
                <option value="direct">直链</option>
                <option value="transcode">转码</option>
              </select>
              <select value={cacheSort} onChange={(event) => { setCachePage(1); setCacheSort(event.target.value); }}>
                <option value="updatedAt">按更新时间</option>
                <option value="size">按大小</option>
                <option value="title">按标题</option>
                <option value="sid">按剧集 ID</option>
              </select>
              <select value={cacheOrder} onChange={(event) => { setCachePage(1); setCacheOrder(event.target.value); }}>
                <option value="desc">降序</option>
                <option value="asc">升序</option>
              </select>
              <button type="submit" className="admin-primary">筛选</button>
            </form>
            <div className="admin-bulk">
              <span className="admin-muted">
                筛选 {cache.total} 条 / {formatBytes(cache.filteredBytes)} · 全部 {cache.allTotal ?? cache.total} 条 / {formatBytes(cache.bytes)} · 上限 {formatBytes(cache.maxBytes)}
              </span>
              <div className="admin-actions">
                <button type="button" className="admin-danger small" disabled={!selectedCache.length || !!actionBusy} onClick={batchDeleteCache}>删除选中</button>
                <button type="button" className="admin-secondary small" disabled={!!actionBusy} onClick={sweepCache}>清理超额缓存</button>
                <button type="button" className="admin-secondary small" disabled={!!actionBusy} onClick={() => clearCache('expired')}>清理 7 天前</button>
                <button type="button" className="admin-secondary small" disabled={cacheMode === 'all' || !!actionBusy} onClick={() => clearCache('mode')}>清理当前模式</button>
                <button type="button" className="admin-danger small" disabled={!!actionBusy} onClick={() => clearCache('all')}>清空全部缓存</button>
              </div>
            </div>
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th className="admin-check-cell">
                      <input type="checkbox" checked={allCacheSelected} onChange={toggleAllCache} aria-label="全选当前页缓存" />
                    </th>
                    <th>剧集</th>
                    <th>模式</th>
                    <th>大小</th>
                    <th>命中</th>
                    <th>最近访问</th>
                    <th>更新时间</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {cache.entries.map((entry) => (
                    <tr key={cacheKey(entry)}>
                      <td className="admin-check-cell">
                        <input
                          type="checkbox"
                          checked={selectedCache.includes(cacheKey(entry))}
                          onChange={() => toggleCacheSelection(cacheKey(entry))}
                          aria-label={`选择缓存 ${entry.sid} ${entry.vid}`}
                        />
                      </td>
                      <td>
                        <strong>{entry.title || '未命名缓存'}</strong>
                        <small>{entry.sid} / {entry.vid}</small>
                      </td>
                      <td><span className="admin-badge">{entry.mode === 'direct' ? '直链' : '转码'}</span></td>
                      <td>{formatBytes(entry.size)}</td>
                      <td>{entry.hits ?? 0}</td>
                      <td>{formatDate(entry.lastAccessAt)}</td>
                      <td>{formatDate(entry.updatedAt)}</td>
                      <td>
                        <button
                          type="button"
                          className="admin-danger small"
                          disabled={!!actionBusy}
                          onClick={() => deleteCache(entry)}
                        >
                          删除
                        </button>
                      </td>
                    </tr>
                  ))}
                  {cache.entries.length === 0 && (
                    <tr><td colSpan={8} className="admin-empty">暂无缓存</td></tr>
                  )}
                </tbody>
              </table>
            </div>
            <Pager page={cache.page || cachePage} pages={cachePages} total={cache.total} label="条缓存" onPage={setCachePage} />
          </section>
        )}

        {tab === 'jobs' && (
          <section className="admin-section">
            <form className="admin-toolbar" onSubmit={(event) => { event.preventDefault(); setJobPage(1); setJobQuery(jobQueryDraft.trim()); }}>
              <input value={jobQueryDraft} onChange={(event) => setJobQueryDraft(event.target.value)} placeholder="搜索剧名、sid / vid 或错误信息" maxLength={80} />
              <select value={jobStatus} onChange={(event) => { setJobPage(1); setJobStatus(event.target.value); }}>
                <option value="all">全部状态</option>
                {Object.entries(JOB_STATUS_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
              <button type="submit" className="admin-primary">筛选</button>
            </form>
            <div className="admin-bulk">
              <span className="admin-muted">
                运行中 {jobs.running} / {jobs.limit} · 排队 {jobs.queued} · 筛选 {jobs.total ?? jobs.jobs.length} / 全部 {jobs.allTotal ?? jobs.jobs.length}
              </span>
              <div className="admin-actions">
                <button type="button" className="admin-secondary small" disabled={!!actionBusy} onClick={cancelQueuedJobs}>取消排队任务</button>
                <button type="button" className="admin-secondary small" disabled={!!actionBusy} onClick={clearFinishedJobs}>清理已结束记录</button>
              </div>
            </div>
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>剧集</th>
                    <th>模式</th>
                    <th>状态</th>
                    <th>进度</th>
                    <th>创建 / 更新</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {jobs.jobs.map((job) => (
                    <tr key={`${job.sid}-${job.vid}-${job.mode}`}>
                      <td>
                        <strong>{job.title || `${job.sid} / ${job.vid}`}</strong>
                        {job.title && <small>{job.sid} / {job.vid}</small>}
                        {job.error && <small>{job.code ? `[${job.code}] ` : ''}{job.error}</small>}
                      </td>
                      <td><span className="admin-badge">{job.mode === 'direct' ? '直链' : '转码'}</span></td>
                      <td>
                        <span className={`admin-status ${job.status}`}>{JOB_STATUS_LABELS[job.status] || job.status}</span>
                        <small>{job.phase}</small>
                      </td>
                      <td>
                        <div className="admin-progress"><span style={{ width: `${Math.max(0, Math.min(100, job.progress))}%` }} /></div>
                        <small>{job.progress}%</small>
                      </td>
                      <td>
                        {formatDate(job.createdAt)}
                        <small>{formatDate(job.updatedAt)}</small>
                      </td>
                      <td>
                        <div className="admin-actions">
                          {(job.status === 'queued' || job.status === 'processing') && (
                            <button
                              type="button"
                              className="admin-danger small"
                              disabled={!!actionBusy}
                              onClick={() => cancelJob(job)}
                            >
                              取消
                            </button>
                          )}
                          {['error', 'cancelled'].includes(job.status) && (
                            <button
                              type="button"
                              className="admin-secondary small"
                              disabled={!!actionBusy}
                              onClick={() => retryJob(job)}
                            >
                              重试
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                  {jobs.jobs.length === 0 && (
                    <tr><td colSpan={6} className="admin-empty">暂无任务</td></tr>
                  )}
                </tbody>
              </table>
            </div>
            <Pager page={jobs.page || jobPage} pages={jobs.pages || 1} total={jobs.total ?? jobs.jobs.length} label="个任务" onPage={setJobPage} />
          </section>
        )}

        {tab === 'hongguo' && (
          <section className="admin-section">
            <article className="admin-panel admin-hongguo-panel">
              {!hongguo ? (
                <>
                  <h2>服务器共享红果账号</h2>
                  <p className="admin-muted">正在读取红果账号状态…</p>
                </>
              ) : (
                <HongguoLoginPanel
                  login={hongguoLogin}
                  signedIn={hongguo.signedIn}
                  error={hongguo.error || ''}
                  title="服务器共享红果账号"
                  subtitle="登录后仅用于服务端取源兜底，不会导入观看记录或同步播放进度"
                  onLogout={logoutHongguo}
                  logoutBusy={!!actionBusy}
                >
                  {hongguo.signedIn && (
                    <>
                      <div className="admin-profile">
                        <div className="admin-avatar">{(hongguo.account?.nickname || '红').slice(0, 1)}</div>
                        <div>
                          <strong>{hongguo.account?.nickname || '红果用户'}</strong>
                          <p>{hongguo.account?.id ? `ID ${hongguo.account.id}` : '已连接红果账号'}</p>
                        </div>
                      </div>
                      <dl className="admin-facts">
                        <div><dt>状态检查</dt><dd>{formatDate(hongguo.checkedAt)}</dd></div>
                      </dl>
                    </>
                  )}
                </HongguoLoginPanel>
              )}
            </article>
          </section>
        )}

        {tab === 'audit' && (
          <section className="admin-section">
            <form className="admin-toolbar" onSubmit={submitAuditSearch}>
              <input value={auditQueryDraft} onChange={(event) => setAuditQueryDraft(event.target.value)} placeholder="搜索操作对象、详情或结果" maxLength={80} />
              <select value={auditAction} onChange={(event) => { setAuditPage(1); setAuditAction(event.target.value); }}>
                <option value="">全部操作</option>
                {(audit.actions || []).map(action => (
                  <option key={action} value={action}>{action}</option>
                ))}
              </select>
              <button type="submit" className="admin-primary">搜索</button>
            </form>
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>时间</th>
                    <th>操作</th>
                    <th>对象</th>
                    <th>结果</th>
                    <th>详情</th>
                  </tr>
                </thead>
                <tbody>
                  {audit.entries.map(entry => (
                    <tr key={entry.id}>
                      <td>{formatDate(entry.at)}</td>
                      <td><span className="admin-badge">{entry.action}</span></td>
                      <td>{entry.target || '-'}</td>
                      <td>
                        <span className={`admin-badge ${entry.result === 'failure' ? 'banned' : 'normal'}`}>
                          {entry.result === 'failure' ? '失败' : '成功'}
                        </span>
                      </td>
                      <td>{entry.detail || '-'}</td>
                    </tr>
                  ))}
                  {audit.entries.length === 0 && (
                    <tr><td colSpan={5} className="admin-empty">暂无审计日志</td></tr>
                  )}
                </tbody>
              </table>
            </div>
            <Pager page={audit.page || auditPage} pages={auditPages} total={audit.total} label="条日志" onPage={setAuditPage} />
          </section>
        )}

        {tab === 'monitoring' && (
          <section className="admin-section">
            {!monitoring ? (
              <p className="admin-muted">正在读取监控数据…</p>
            ) : (
              <>
                {monitoring.alerts?.length > 0 && (
                  <div className="admin-alert-list">
                    {monitoring.alerts.map(alert => (
                      <div key={alert.code} className="admin-alert">{alert.message}</div>
                    ))}
                  </div>
                )}
                <div className="admin-stats">
                  <StatCard label="在线人数" value={monitoring.server?.online ?? 0} hint={`登录 ${monitoring.server?.signedIn ?? 0} · 游客 ${monitoring.server?.guests ?? 0}`} />
                  <StatCard label="CPU" value={`${monitoring.server?.cpuPercent ?? 0}%`} hint={`负载 ${(monitoring.server?.loadAverage || []).map(value => Number(value).toFixed(2)).join(' / ') || '-'}`} />
                  <StatCard label="内存占用" value={formatBytes(monitoring.server?.memoryRss)} hint={`系统内存 ${formatBytes(monitoring.server?.totalMemory)}`} />
                  <StatCard label="磁盘可用" value={formatBytes(monitoring.server?.diskFree)} hint={`总计 ${formatBytes(monitoring.server?.diskTotal)}`} />
                  <StatCard label="缓存占用" value={formatBytes(monitoring.cacheBytes)} hint={`上限 ${formatBytes(settingsData?.settings?.cacheMaxBytes || overview?.cache?.maxBytes || 0)}`} />
                  <StatCard label="接口请求" value={monitoring.counters?.apiRequests ?? 0} hint={`错误 ${monitoring.counters?.apiErrors ?? 0} · 今日请求 ${monitoring.today?.apiRequests ?? 0}`} />
                  <StatCard label="任务统计" value={monitoring.counters?.jobsCreated ?? 0} hint={`完成 ${monitoring.counters?.jobsCompleted ?? 0} · 失败 ${monitoring.counters?.jobsFailed ?? 0}`} />
                  <StatCard label="红果账号" value={monitoring.hongguo?.signedIn ? '已登录' : '未登录'} hint={monitoring.hongguo?.error || '服务端取源账号'} />
                </div>
                <div className="admin-panels">
                  <article className="admin-panel">
                    <h2>在线人数趋势</h2>
                    <Sparkline values={monitoringSamples.map(item => item.online)} color="#fe2c55" />
                    <p className="admin-muted">最近 {monitoringSamples.length} 个采样点</p>
                  </article>
                  <article className="admin-panel">
                    <h2>CPU 使用率趋势</h2>
                    <Sparkline values={monitoringSamples.map(item => item.cpuPercent)} color="#ffb547" />
                    <p className="admin-muted">峰值 100%</p>
                  </article>
                  <article className="admin-panel">
                    <h2>内存占用趋势</h2>
                    <Sparkline values={monitoringSamples.map(item => Math.round((item.memoryRss || 0) / 1024 / 1024))} color="#5da8ff" />
                    <p className="admin-muted">单位 MB</p>
                  </article>
                  <article className="admin-panel">
                    <h2>缓存占用趋势</h2>
                    <Sparkline values={monitoringSamples.map(item => Math.round((item.cacheBytes || 0) / 1024 / 1024))} color="#54d18c" />
                    <p className="admin-muted">单位 MB</p>
                  </article>
                </div>
                <article className="admin-panel">
                  <h2>服务器信息</h2>
                  <dl className="admin-facts">
                    <div><dt>Node</dt><dd>{monitoring.server?.node || '-'}</dd></div>
                    <div><dt>平台</dt><dd>{monitoring.server?.platform || '-'}</dd></div>
                    <div><dt>运行时间</dt><dd>{formatUptime(monitoring.server?.uptime)}</dd></div>
                    <div><dt>今日新增账号</dt><dd>{monitoring.today?.accountsCreated ?? '-'}</dd></div>
                    <div><dt>今日错误</dt><dd>{monitoring.today?.apiErrors ?? 0}</dd></div>
                    <div><dt>采样时间</dt><dd>{formatDate(monitoring.now)}</dd></div>
                  </dl>
                </article>
                <article className="admin-panel">
                  <h2>最近接口错误</h2>
                  <div className="admin-table-wrap">
                    <table className="admin-table">
                      <thead>
                        <tr>
                          <th>时间</th>
                          <th>接口</th>
                          <th>状态</th>
                          <th>错误码</th>
                          <th>信息</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(monitoring.recentErrors || []).slice().reverse().map((item, index) => (
                          <tr key={`${item.at}-${index}`}>
                            <td>{formatDate(item.at)}</td>
                            <td>{item.path}</td>
                            <td>{item.status}</td>
                            <td>{item.code || '-'}</td>
                            <td>{item.message}</td>
                          </tr>
                        ))}
                        {(monitoring.recentErrors || []).length === 0 && (
                          <tr><td colSpan={5} className="admin-empty">暂无接口错误</td></tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </article>
                <article className="admin-panel">
                  <h2>计数器</h2>
                  <dl className="admin-facts">
                    {Object.entries(monitoring.counters || {}).map(([key, value]) => (
                      <div key={key}><dt>{key}</dt><dd>{value}</dd></div>
                    ))}
                  </dl>
                </article>
              </>
            )}
          </section>
        )}

        {tab === 'settings' && (
          <section className="admin-section">
            {!settingsData ? (
              <p className="admin-muted">正在读取系统设置…</p>
            ) : (
              <>
                <article className="admin-panel">
                  <h2>运行参数</h2>
                  <form className="admin-form" onSubmit={saveSettings}>
                    <div className="admin-form-grid">
                      <label className="admin-field">
                        <span>缓存上限（GB）</span>
                        <input
                          type="number"
                          min="0.0625"
                          max="1024"
                          step="any"
                          value={settingsForm.cacheMaxGB}
                          onChange={(event) => setSettingsForm(form => ({ ...form, cacheMaxGB: event.target.value }))}
                        />
                        <small>范围 {formatBytes(settingsData.limits?.cacheMaxBytes?.[0])} 至 {formatBytes(settingsData.limits?.cacheMaxBytes?.[1])}</small>
                      </label>
                      <label className="admin-field">
                        <span>最大并发任务</span>
                        <input
                          type="number"
                          min="1"
                          max="16"
                          value={settingsForm.maxJobs}
                          onChange={(event) => setSettingsForm(form => ({ ...form, maxJobs: event.target.value }))}
                        />
                        <small>范围 {settingsData.limits?.maxJobs?.[0]} 至 {settingsData.limits?.maxJobs?.[1]}</small>
                      </label>
                      <label className="admin-field">
                        <span>在线状态有效期（秒）</span>
                        <input
                          type="number"
                          min="15"
                          max="600"
                          value={settingsForm.presenceTtlSec}
                          onChange={(event) => setSettingsForm(form => ({ ...form, presenceTtlSec: event.target.value }))}
                        />
                        <small>范围 15 至 600 秒</small>
                      </label>
                      <label className="admin-field">
                        <span>转码码率上限（Mbps）</span>
                        <select
                          value={settingsForm.transcodeMaxrateMbps}
                          onChange={(event) => setSettingsForm(form => ({ ...form, transcodeMaxrateMbps: Number(event.target.value) }))}
                        >
                          {(settingsData.limits?.transcodeMaxrateOptions || [2, 3, 4, 6, 8]).map((option) => (
                            <option key={option} value={option}>{option} Mbps</option>
                          ))}
                        </select>
                        <small>仅影响非 H.264 片源的转码输出</small>
                      </label>
                      <label className="admin-field">
                        <span>转码 CRF</span>
                        <input
                          type="number"
                          min={settingsData.limits?.transcodeCrf?.[0] ?? 18}
                          max={settingsData.limits?.transcodeCrf?.[1] ?? 28}
                          value={settingsForm.transcodeCrf}
                          onChange={(event) => setSettingsForm(form => ({ ...form, transcodeCrf: event.target.value }))}
                        />
                        <small>范围 {settingsData.limits?.transcodeCrf?.[0] ?? 18} 至 {settingsData.limits?.transcodeCrf?.[1] ?? 28}，数值越低画质越高</small>
                      </label>
                      <label className="admin-field">
                        <span>转码编码预设</span>
                        <select
                          value={settingsForm.transcodePreset}
                          onChange={(event) => setSettingsForm(form => ({ ...form, transcodePreset: event.target.value }))}
                        >
                          {(settingsData.limits?.transcodePresets || ['ultrafast', 'veryfast', 'fast']).map((preset) => (
                            <option key={preset} value={preset}>{preset}</option>
                          ))}
                        </select>
                        <small>预设越快占用 CPU 越高、同画质码率略增</small>
                      </label>
                    </div>
                    <label className="admin-field">
                      <span>前台公告</span>
                      <textarea
                        rows={3}
                        maxLength={settingsData.limits?.maxAnnouncement || 500}
                        value={settingsForm.announcement}
                        onChange={(event) => setSettingsForm(form => ({ ...form, announcement: event.target.value }))}
                        placeholder="留空则不显示公告"
                      />
                      <small>{settingsForm.announcement.length} / {settingsData.limits?.maxAnnouncement || 500}</small>
                    </label>
                    <div className="admin-checks">
                      <label className="admin-check">
                        <input
                          type="checkbox"
                          checked={settingsForm.registrationEnabled}
                          onChange={(event) => setSettingsForm(form => ({ ...form, registrationEnabled: event.target.checked }))}
                        />
                        <span>允许前台注册新账号</span>
                      </label>
                      <label className="admin-check">
                        <input
                          type="checkbox"
                          checked={settingsForm.maintenanceMode}
                          onChange={(event) => setSettingsForm(form => ({ ...form, maintenanceMode: event.target.checked }))}
                        />
                        <span>开启维护模式（前台显示维护页）</span>
                      </label>
                    </div>
                    <button type="submit" className="admin-primary" disabled={actionBusy === 'settings'}>
                      {actionBusy === 'settings' ? '保存中…' : '保存设置'}
                    </button>
                  </form>
                </article>
                <article className="admin-panel">
                  <h2>头像图床（GitHub）</h2>
                  <p className="admin-muted">
                    用于前台用户头像上传，文件通过 GitHub Contents API 写入独立仓库路径；Token 仅保存在服务端且不会回显。
                    {' '}当前状态：{settingsData.avatarStorage?.configured ? '已配置' : '未配置'}
                    {' '}· Token 来源：{settingsData.avatarStorage?.tokenSource === 'settings' ? '后台设置' : settingsData.avatarStorage?.tokenSource === 'env' ? '环境变量' : '未配置'}
                  </p>
                  <form className="admin-form" onSubmit={saveAvatarStorage}>
                    <div className="admin-form-grid">
                      <label className="admin-field">
                        <span>仓库（owner/repo）</span>
                        <input
                          type="text"
                          value={settingsForm.avatarRepo}
                          onChange={(event) => setSettingsForm(form => ({ ...form, avatarRepo: event.target.value }))}
                          placeholder="owner/repo"
                          maxLength={200}
                        />
                      </label>
                      <label className="admin-field">
                        <span>分支</span>
                        <input
                          type="text"
                          value={settingsForm.avatarBranch}
                          onChange={(event) => setSettingsForm(form => ({ ...form, avatarBranch: event.target.value }))}
                          placeholder="main"
                          maxLength={100}
                        />
                      </label>
                      <label className="admin-field">
                        <span>存放路径</span>
                        <input
                          type="text"
                          value={settingsForm.avatarPath}
                          onChange={(event) => setSettingsForm(form => ({ ...form, avatarPath: event.target.value }))}
                          placeholder="avatars"
                          maxLength={255}
                        />
                      </label>
                      <label className="admin-field">
                        <span>CDN 前缀（可选）</span>
                        <input
                          type="text"
                          value={settingsForm.avatarCdn}
                          onChange={(event) => setSettingsForm(form => ({ ...form, avatarCdn: event.target.value }))}
                          placeholder="https://cdn.example.com/images"
                          maxLength={500}
                        />
                      </label>
                    </div>
                    <label className="admin-field">
                      <span>GitHub Token</span>
                      <input
                        type="password"
                        value={settingsForm.avatarToken}
                        onChange={(event) => setSettingsForm(form => ({ ...form, avatarToken: event.target.value, avatarClearToken: false }))}
                        placeholder={settingsData.avatarStorage?.tokenConfigured ? '已配置，留空保持不变' : '具有仓库 contents 写入权限的 Token'}
                        autoComplete="off"
                        maxLength={512}
                      />
                      <small>Token 保存后加密存储；留空不会覆盖已保存的 Token。默认直链要求仓库公开，私有仓库请配置 CDN 前缀。</small>
                    </label>
                    <div className="admin-checks">
                      <label className="admin-check">
                        <input
                          type="checkbox"
                          checked={settingsForm.avatarClearToken}
                          onChange={(event) => setSettingsForm(form => ({
                            ...form,
                            avatarClearToken: event.target.checked,
                            avatarToken: event.target.checked ? '' : form.avatarToken,
                          }))}
                        />
                        <span>清除后台保存的 Token（环境变量配置不受影响）</span>
                      </label>
                    </div>
                    <button type="submit" className="admin-primary" disabled={actionBusy === 'avatar-storage'}>
                      {actionBusy === 'avatar-storage' ? '保存中…' : '保存头像图床'}
                    </button>
                  </form>
                </article>
                <article className="admin-panel">
                  <h2>版本更新</h2>
                  <p className="admin-muted">
                    当前 Web 版本 v{updateData?.currentVersion || settingsData.runtime?.version || '-'}
                    {updateData ? ` · 更新源 ${updateData.repo}（${updateData.branch}）` : ''}
                  </p>
                  <dl className="admin-facts">
                    <div><dt>上游同步版本</dt><dd>v{updateData?.upstreamVersion || settingsData.runtime?.upstreamVersion || '-'}</dd></div>
                    <div><dt>远端最新版本</dt><dd>{updateData?.check ? `v${updateData.check.latestVersion}` : '尚未检查'}</dd></div>
                    <div><dt>最近检查</dt><dd>{updateData?.check?.checkedAt ? formatDate(updateData.check.checkedAt) : '-'}</dd></div>
                    <div><dt>部署方式</dt><dd>{updateData?.gitSupported === false ? '非 Git 仓库，支持在线升级（压缩包方式）' : 'Git 仓库，支持在线升级'}</dd></div>
                    {updateJobText && <div><dt>升级任务</dt><dd>{updateJobText}</dd></div>}
                  </dl>
                  {updateData?.check && (
                    <p className={updateAvailable ? 'admin-update-result available' : 'admin-update-result'}>
                      {updateAvailable
                        ? `发现新版本 v${updateData.check.latestVersion}，可在线升级。`
                        : `当前已是最新版本 v${updateData.check.currentVersion}。`}
                    </p>
                  )}
                  {updateData?.job?.error && <div className="admin-alert">{updateData.job.error}</div>}
                  <div className="admin-actions">
                    <button
                      type="button"
                      className="admin-secondary"
                      disabled={!!actionBusy || updating}
                      onClick={checkUpdate}
                    >
                      {actionBusy === 'update-check' ? '检查中…' : '检查更新'}
                    </button>
                    {updateAvailable && (
                      <button
                        type="button"
                        className="admin-primary"
                        disabled={!!actionBusy || updating}
                        onClick={upgradeWeb}
                      >
                        {actionBusy === 'update-upgrade' ? '升级中…' : `立即升级到 v${updateData.check.latestVersion}`}
                      </button>
                    )}
                  </div>
                </article>
                <div className="admin-panels">
                  <article className="admin-panel">
                    <h2>修改管理员密码</h2>
                    <form className="admin-form" onSubmit={changeAdminPassword}>
                      <label className="admin-field">
                        <span>当前密码</span>
                        <input
                          type="password"
                          value={passwordForm.currentPassword}
                          onChange={(event) => setPasswordForm(form => ({ ...form, currentPassword: event.target.value }))}
                          autoComplete="current-password"
                          maxLength={256}
                        />
                      </label>
                      <label className="admin-field">
                        <span>新密码（8-128 位）</span>
                        <input
                          type="password"
                          value={passwordForm.newPassword}
                          onChange={(event) => setPasswordForm(form => ({ ...form, newPassword: event.target.value }))}
                          autoComplete="new-password"
                          maxLength={128}
                        />
                      </label>
                      <label className="admin-field">
                        <span>确认新密码</span>
                        <input
                          type="password"
                          value={passwordForm.confirmPassword}
                          onChange={(event) => setPasswordForm(form => ({ ...form, confirmPassword: event.target.value }))}
                          autoComplete="new-password"
                          maxLength={128}
                        />
                      </label>
                      <button type="submit" className="admin-primary" disabled={actionBusy === 'admin-password' || !passwordForm.currentPassword || !passwordForm.newPassword}>
                        {actionBusy === 'admin-password' ? '提交中…' : '修改密码并退出全部会话'}
                      </button>
                    </form>
                  </article>
                  <article className="admin-panel">
                    <h2>修改管理员账号名</h2>
                    <form className="admin-form" onSubmit={changeAdminUsername}>
                      <label className="admin-field">
                        <span>当前密码</span>
                        <input
                          type="password"
                          value={usernameForm.currentPassword}
                          onChange={(event) => setUsernameForm(form => ({ ...form, currentPassword: event.target.value }))}
                          autoComplete="current-password"
                          maxLength={256}
                        />
                      </label>
                      <label className="admin-field">
                        <span>新管理员账号名（3-24 位）</span>
                        <input
                          type="text"
                          value={usernameForm.newUsername}
                          onChange={(event) => setUsernameForm(form => ({ ...form, newUsername: event.target.value }))}
                          autoComplete="username"
                          maxLength={24}
                        />
                      </label>
                      <button type="submit" className="admin-primary" disabled={actionBusy === 'admin-username' || !usernameForm.currentPassword || !usernameForm.newUsername}>
                        {actionBusy === 'admin-username' ? '提交中…' : '修改账号名并退出全部会话'}
                      </button>
                    </form>
                    <h2 className="admin-subtitle">后台会话</h2>
                    <p className="admin-muted">退出所有已登录的管理员后台会话，包括当前浏览器。</p>
                    <button type="button" className="admin-danger" disabled={!!actionBusy} onClick={logoutAllAdmin}>退出全部后台会话</button>
                    <h2 className="admin-subtitle">运行环境</h2>
                    <dl className="admin-facts">
                      <div><dt>监听</dt><dd>{settingsData.env?.host}:{settingsData.env?.port}</dd></div>
                      <div><dt>Web 版本</dt><dd>{settingsData.runtime?.version || '-'}</dd></div>
                      <div><dt>上游版本</dt><dd>{settingsData.runtime?.upstreamVersion || '-'}</dd></div>
                      <div><dt>Node</dt><dd>{settingsData.runtime?.node || '-'}</dd></div>
                      <div><dt>平台</dt><dd>{settingsData.runtime?.platform} / {settingsData.runtime?.arch}</dd></div>
                      <div><dt>PID</dt><dd>{settingsData.runtime?.pid}</dd></div>
                      <div><dt>启动时间</dt><dd>{formatDate(settingsData.runtime?.startedAt)}</dd></div>
                      <div><dt>缓存目录</dt><dd>{settingsData.env?.cacheDir}</dd></div>
                      <div><dt>数据目录</dt><dd>{settingsData.env?.dataDir}</dd></div>
                      <div><dt>数据库</dt><dd>{settingsData.env?.dbFile}</dd></div>
                      <div><dt>头像图床</dt><dd>{settingsData.avatarStorage?.configured ? `GitHub · ${settingsData.avatarStorage.repo} (${settingsData.avatarStorage.branch}/${settingsData.avatarStorage.path}) · Token 来源：${settingsData.avatarStorage.tokenSource === 'settings' ? '后台设置' : '环境变量'}` : '未配置'}</dd></div>
                      <div><dt>管理员账号</dt><dd>{settingsData.runtime?.adminUsername || '-'}</dd></div>
                      <div><dt>账号来源</dt><dd>{settingsData.runtime?.adminUsernameSource === 'file' ? '账号文件' : settingsData.runtime?.adminUsernameSource === 'env' ? '环境变量' : '默认 admin'}</dd></div>
                      <div><dt>账号文件</dt><dd>{settingsData.runtime?.adminUsernameFile || '-'}</dd></div>
                      <div><dt>密码来源</dt><dd>{settingsData.runtime?.adminPasswordSource === 'file' ? '密码文件' : settingsData.runtime?.adminPasswordSource === 'env' ? '环境变量' : '未配置'}</dd></div>
                      <div><dt>密码文件</dt><dd>{settingsData.runtime?.adminPasswordFile}</dd></div>
                    </dl>
                  </article>
                </div>
              </>
            )}
          </section>
        )}
      </main>

      {accountDetail && (
        <div className="admin-modal-backdrop" role="dialog" aria-modal="true" aria-label="账号详情">
          <div className="admin-modal">
            <div className="admin-modal-head">
              <h2>账号详情 · {accountDetail.account.username}</h2>
              <button type="button" className="admin-secondary small" onClick={() => setAccountDetail(null)}>关闭</button>
            </div>
            <dl className="admin-facts">
              <div><dt>账号 ID</dt><dd>{accountDetail.account.id}</dd></div>
              <div><dt>状态</dt><dd>{accountDetail.account.banned ? '已封禁' : '正常'}</dd></div>
              <div><dt>创建时间</dt><dd>{formatDate(accountDetail.account.createdAt)}</dd></div>
              <div><dt>最近活跃</dt><dd>{formatDate(accountDetail.account.updatedAt)}</dd></div>
              <div><dt>观看记录</dt><dd>{accountDetail.account.historyCount}</dd></div>
              <div><dt>播放进度</dt><dd>{accountDetail.account.progressCount ?? 0}</dd></div>
              <div><dt>活跃会话</dt><dd>{accountDetail.account.sessions}</dd></div>
              <div><dt>最近会话</dt><dd>{formatDate(accountDetail.account.lastSessionAt)}</dd></div>
              {accountDetail.account.banned && <div><dt>封禁时间</dt><dd>{formatDate(accountDetail.account.bannedAt)}</dd></div>}
              {accountDetail.account.banned && <div><dt>解封时间</dt><dd>{accountDetail.account.banExpiresAt > 0 ? formatDate(accountDetail.account.banExpiresAt) : '永久'}</dd></div>}
              {accountDetail.account.banned && <div><dt>封禁原因</dt><dd>{accountDetail.account.banReason || '-'}</dd></div>}
            </dl>
            <div className="admin-actions admin-modal-actions">
              {accountDetail.account.banned ? (
                <button type="button" className="admin-secondary small" disabled={!!actionBusy} onClick={() => confirmUnban(accountDetail.account)}>解封</button>
              ) : (
                <button type="button" className="admin-danger small" disabled={!!actionBusy} onClick={() => openBanDialog([accountDetail.account.id], accountDetail.account.username)}>封禁</button>
              )}
              <button type="button" className="admin-secondary small" disabled={!!actionBusy} onClick={() => setPasswordTarget({ account: accountDetail.account, password: '' })}>重置密码</button>
              <button type="button" className="admin-secondary small" disabled={!!actionBusy} onClick={() => revokeAccount(accountDetail.account)}>踢下线</button>
              <button type="button" className="admin-danger small" disabled={!!actionBusy} onClick={() => deleteAccount(accountDetail.account)}>删除账号</button>
            </div>
            <h3>活跃会话</h3>
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead><tr><th>会话</th><th>创建时间</th><th>过期时间</th></tr></thead>
                <tbody>
                  {(accountDetail.sessions || []).map(session => (
                    <tr key={session.id}>
                      <td>{session.id}</td>
                      <td>{formatDate(session.createdAt)}</td>
                      <td>{formatDate(session.expiresAt)}</td>
                    </tr>
                  ))}
                  {(accountDetail.sessions || []).length === 0 && (
                    <tr><td colSpan={3} className="admin-empty">暂无活跃会话</td></tr>
                  )}
                </tbody>
              </table>
            </div>
            <h3>观看记录</h3>
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead><tr><th>剧集</th><th>分集</th><th>进度</th><th>更新时间</th></tr></thead>
                <tbody>
                  {(accountDetail.history || []).map(item => (
                    <tr key={`${item.sid}-${item.ep ?? item.episode ?? ''}`}>
                      <td><strong>{item.title || '未命名'}</strong><small>{item.sid}</small></td>
                      <td>{item.ep ?? item.episode ?? '-'}</td>
                      <td>{Math.round(Number(item.time) || 0)}s / {Math.round(Number(item.duration) || 0)}s</td>
                      <td>{formatDate(item.updatedAt)}</td>
                    </tr>
                  ))}
                  {(accountDetail.history || []).length === 0 && (
                    <tr><td colSpan={4} className="admin-empty">暂无观看记录</td></tr>
                  )}
                </tbody>
              </table>
            </div>
            <h3>播放进度</h3>
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead><tr><th>剧集 ID</th><th>时间</th><th>时长</th><th>更新时间</th></tr></thead>
                <tbody>
                  {Object.entries(accountDetail.progress || {}).map(([sid, value]) => (
                    <tr key={sid}>
                      <td>{sid}</td>
                      <td>{Math.round(Number(value?.time) || 0)}s</td>
                      <td>{Math.round(Number(value?.duration) || 0)}s</td>
                      <td>{formatDate(value?.updatedAt)}</td>
                    </tr>
                  ))}
                  {Object.keys(accountDetail.progress || {}).length === 0 && (
                    <tr><td colSpan={4} className="admin-empty">暂无播放进度</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {banTarget && (
        <div className="admin-modal-backdrop" role="dialog" aria-modal="true" aria-label="封禁账号">
          <div className="admin-modal admin-modal-small">
            <div className="admin-modal-head">
              <h2>封禁 {banTarget.label}</h2>
              <button type="button" className="admin-secondary small" onClick={() => setBanTarget(null)}>关闭</button>
            </div>
            <form className="admin-form" onSubmit={submitBan}>
              <label className="admin-field">
                <span>封禁原因（可选，最多 200 字）</span>
                <input
                  value={banTarget.reason}
                  onChange={(event) => setBanTarget(target => ({ ...target, reason: event.target.value }))}
                  maxLength={200}
                  placeholder="例如：异常请求"
                />
              </label>
              <label className="admin-field">
                <span>封禁时长</span>
                <select
                  value={banTarget.duration}
                  onChange={(event) => setBanTarget(target => ({ ...target, duration: event.target.value }))}
                >
                  <option value="0">永久封禁</option>
                  <option value="60">1 小时</option>
                  <option value="1440">1 天</option>
                  <option value="10080">7 天</option>
                  <option value="43200">30 天</option>
                </select>
              </label>
              <p className="admin-muted">封禁后该账号所有会话会立即下线，且无法登录。</p>
              <button type="submit" className="admin-danger" disabled={actionBusy === 'ban'}>
                {actionBusy === 'ban' ? '处理中…' : '确认封禁'}
              </button>
            </form>
          </div>
        </div>
      )}

      {upgradeTarget && (
        <div className="admin-modal-backdrop" role="dialog" aria-modal="true" aria-label="确认在线升级">
          <div className="admin-modal admin-modal-small">
            <div className="admin-modal-head">
              <h2>确认在线升级</h2>
              <button type="button" className="admin-secondary small" disabled={!!actionBusy} onClick={() => setUpgradeTarget(null)}>关闭</button>
            </div>
            <p className="admin-muted">
              确定升级到 v{upgradeTarget.version}？升级会拉取代码、安装依赖、构建前端并重启服务，期间页面可能短暂断开。
            </p>
            <div className="admin-actions admin-modal-actions">
              <button type="button" className="admin-secondary" disabled={!!actionBusy} onClick={() => setUpgradeTarget(null)}>取消</button>
              <button type="button" className="admin-primary" disabled={!!actionBusy} onClick={confirmUpgradeWeb}>
                {actionBusy === 'update-upgrade' ? '升级中…' : '确认升级'}
              </button>
            </div>
          </div>
        </div>
      )}

      {passwordTarget && (
        <div className="admin-modal-backdrop" role="dialog" aria-modal="true" aria-label="重置账号密码">
          <div className="admin-modal admin-modal-small">
            <div className="admin-modal-head">
              <h2>重置密码 · {passwordTarget.account.username}</h2>
              <button type="button" className="admin-secondary small" onClick={() => setPasswordTarget(null)}>关闭</button>
            </div>
            <form className="admin-form" onSubmit={submitPasswordReset}>
              <label className="admin-field">
                <span>新密码（6-64 位）</span>
                <input
                  type="password"
                  value={passwordTarget.password}
                  onChange={(event) => setPasswordTarget(target => ({ ...target, password: event.target.value }))}
                  autoComplete="new-password"
                  maxLength={64}
                />
              </label>
              <p className="admin-muted">重置后该账号所有会话会立即下线。</p>
              <button type="submit" className="admin-primary" disabled={!!actionBusy || !passwordTarget.password}>
                {!!actionBusy ? '处理中…' : '确认重置'}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
