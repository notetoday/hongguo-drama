import React, { useEffect, useMemo, useState } from 'react';
import './admin.css';

const TABS = [
  { id: 'overview', label: '概览' },
  { id: 'accounts', label: '账号' },
  { id: 'cache', label: '缓存' },
  { id: 'jobs', label: '任务' },
  { id: 'hongguo', label: '红果账号' },
];

async function adminApi(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    credentials: 'same-origin',
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  });
  let data = null;
  try {
    data = await response.json();
  } catch {
    throw new Error('服务返回了无法解析的数据');
  }
  if (!response.ok) {
    const error = new Error(data?.error || `请求失败（HTTP ${response.status}）`);
    error.status = response.status;
    error.code = data?.code || '';
    throw error;
  }
  return data;
}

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

function LoginScreen({ configured, password, setPassword, onSubmit, busy, error }) {
  return (
    <div className="admin-login">
      <div className="admin-login-card">
        <div className="admin-brand">
          漫潮<span>短剧</span>
          <small>管理后台</small>
        </div>
        <p className="admin-login-intro">管理本地账号、播放缓存、转码任务与红果账号。</p>
        {!configured ? (
          <div className="admin-alert">
            管理员后台未启用。请在启动服务前设置至少 8 位的 <code>ADMIN_PASSWORD</code>，
            或查看 <code>web/.data/admin-password</code>。
          </div>
        ) : (
          <form className="admin-login-form" onSubmit={onSubmit}>
            <label>
              <span>管理员密码</span>
              <input
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete="current-password"
                autoFocus
                maxLength={256}
                placeholder="输入管理员密码"
              />
            </label>
            {error && <p className="admin-error">{error}</p>}
            <button type="submit" className="admin-primary" disabled={busy || !password}>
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

export default function AdminApp() {
  const [session, setSession] = useState({ loading: true, configured: true, authenticated: false });
  const [password, setPassword] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState('');
  const [tab, setTab] = useState('overview');
  const [overview, setOverview] = useState(null);
  const [accounts, setAccounts] = useState({ accounts: [], total: 0, page: 1, pageSize: 20 });
  const [queryDraft, setQueryDraft] = useState('');
  const [accountQuery, setAccountQuery] = useState('');
  const [accountPage, setAccountPage] = useState(1);
  const [cache, setCache] = useState({ entries: [], total: 0, bytes: 0, maxBytes: 0 });
  const [jobs, setJobs] = useState({ jobs: [], running: 0, limit: 0, queued: 0 });
  const [hongguo, setHongguo] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const [actionBusy, setActionBusy] = useState('');
  const [qr, setQr] = useState(null);
  const [qrBusy, setQrBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    adminApi('/api/admin/session')
      .then((data) => {
        if (!cancelled) setSession({ ...data, loading: false });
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
            page: String(accountPage),
            pageSize: '20',
          });
          const data = await adminApi(`/api/admin/accounts?${params}`);
          if (!cancelled) setAccounts(data);
        } else if (tab === 'cache') {
          const data = await adminApi('/api/admin/cache');
          if (!cancelled) setCache(data);
        } else if (tab === 'jobs') {
          const data = await adminApi('/api/admin/jobs');
          if (!cancelled) setJobs(data);
        } else if (tab === 'hongguo') {
          const data = await adminApi('/api/admin/hongguo');
          if (!cancelled) setHongguo(data);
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
  }, [session.authenticated, tab, accountPage, accountQuery, refreshKey]);

  useEffect(() => {
    if (!qr?.loginId) return undefined;
    let stopped = false;
    const timer = setInterval(async () => {
      try {
        const data = await adminApi('/api/admin/hongguo/login/poll', {
          method: 'POST',
          body: JSON.stringify({ loginId: qr.loginId }),
        });
        if (stopped) return;
        if (data.status === 'signed-in') {
          setQr(null);
          setRefreshKey((value) => value + 1);
        } else if (data.status === 'expired' || data.status === 'cancelled') {
          setQr(null);
          setError('二维码已失效，请重新获取');
        }
      } catch (err) {
        if (stopped) return;
        setQr(null);
        setError(err.message);
      }
    }, 2500);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [qr?.loginId]);

  const submitLogin = async (event) => {
    event.preventDefault();
    if (loginBusy) return;
    setLoginBusy(true);
    setLoginError('');
    try {
      await adminApi('/api/admin/login', {
        method: 'POST',
        body: JSON.stringify({ password }),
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

  const logout = async () => {
    try {
      await adminApi('/api/admin/logout', { method: 'POST' });
    } catch {
      // 退出失败也清除本地登录界面，避免停留在后台。
    }
    setSession({ loading: false, configured: true, authenticated: false });
    setOverview(null);
    setQr(null);
  };

  const runAction = async (key, action) => {
    if (actionBusy) return;
    setActionBusy(key);
    setError('');
    try {
      await action();
      setRefreshKey((value) => value + 1);
    } catch (err) {
      if (err.status === 401) {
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

  const revokeAccount = (account) => {
    if (!window.confirm(`确定让账号「${account.username}」的所有会话下线？`)) return;
    runAction(`revoke-${account.id}`, () => adminApi(`/api/admin/accounts/${encodeURIComponent(account.id)}/logout`, { method: 'POST' }));
  };

  const deleteAccount = (account) => {
    if (!window.confirm(`确定删除账号「${account.username}」？观看记录和会话会一并删除，且不可恢复。`)) return;
    runAction(`delete-${account.id}`, () => adminApi(`/api/admin/accounts/${encodeURIComponent(account.id)}`, { method: 'DELETE' }));
  };

  const deleteCache = (entry) => {
    if (!window.confirm(`确定删除 ${entry.sid} / ${entry.vid} 的缓存？`)) return;
    runAction(`cache-${entry.sid}-${entry.vid}-${entry.mode}`, () => adminApi(
      `/api/admin/cache/${encodeURIComponent(entry.sid)}/${encodeURIComponent(entry.vid)}/${entry.mode}`,
      { method: 'DELETE' },
    ));
  };

  const sweepCache = () => {
    runAction('sweep', () => adminApi('/api/admin/cache/sweep', { method: 'POST' }));
  };

  const cancelJob = (job) => {
    if (!window.confirm(`确定取消 ${job.sid} / ${job.vid} 的任务？`)) return;
    runAction(`job-${job.sid}-${job.vid}-${job.mode}`, () => adminApi(
      `/api/admin/jobs/${encodeURIComponent(job.sid)}/${encodeURIComponent(job.vid)}/${job.mode}/cancel`,
      { method: 'POST' },
    ));
  };

  const startQr = async () => {
    if (qrBusy) return;
    setQrBusy(true);
    setError('');
    try {
      const data = await adminApi('/api/admin/hongguo/login/start', { method: 'POST' });
      setQr(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setQrBusy(false);
    }
  };

  const cancelQr = async () => {
    if (qr?.loginId) {
      try {
        await adminApi('/api/admin/hongguo/login/cancel', {
          method: 'POST',
          body: JSON.stringify({ loginId: qr.loginId }),
        });
      } catch {
        // 二维码可能已经失效，取消失败不影响关闭界面。
      }
    }
    setQr(null);
  };

  const logoutHongguo = () => {
    if (!window.confirm('确定退出服务器共享的红果账号？')) return;
    runAction('hongguo-logout', () => adminApi('/api/admin/hongguo/logout', { method: 'POST' }));
  };

  const toggleProgressSync = () => {
    if (!hongguo?.account?.id) return;
    runAction('hongguo-sync', () => adminApi('/api/admin/hongguo/progress/sync', {
      method: 'POST',
      body: JSON.stringify({ accountId: hongguo.account.id, enabled: !hongguo.progress?.syncId }),
    }));
  };

  const accountPages = useMemo(
    () => Math.max(1, Math.ceil((accounts.total || 0) / (accounts.pageSize || 20))),
    [accounts.total, accounts.pageSize],
  );

  if (session.loading) {
    return <div className="admin-loading">正在验证管理员身份…</div>;
  }

  if (!session.authenticated) {
    return (
      <LoginScreen
        configured={session.configured !== false}
        password={password}
        setPassword={setPassword}
        onSubmit={submitLogin}
        busy={loginBusy}
        error={loginError}
      />
    );
  }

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

        {tab === 'overview' && (
          <section className="admin-section">
            {!overview ? (
              <p className="admin-muted">正在读取服务器状态…</p>
            ) : (
              <>
                <div className="admin-stats">
                  <StatCard label="本地账号" value={overview.accounts?.total ?? 0} hint="已注册账号" />
                  <StatCard label="缓存条目" value={overview.cache?.entries ?? 0} hint={`${formatBytes(overview.cache?.bytes)} / ${formatBytes(overview.cache?.maxBytes)}`} />
                  <StatCard label="运行中任务" value={`${overview.jobs?.running ?? 0} / ${overview.jobs?.limit ?? 0}`} hint={`排队 ${overview.jobs?.queued ?? 0}`} />
                  <StatCard label="红果账号" value={overview.hongguo?.signedIn ? '已登录' : '未登录'} hint={overview.hongguo?.account?.nickname || '共享账号状态'} />
                </div>
                <div className="admin-panels">
                  <article className="admin-panel">
                    <h2>服务器</h2>
                    <dl className="admin-facts">
                      <div><dt>版本</dt><dd>{overview.server?.version || '-'}</dd></div>
                      <div><dt>运行时间</dt><dd>{formatUptime(overview.server?.uptime)}</dd></div>
                      <div><dt>监听</dt><dd>{overview.server?.host}:{overview.server?.port}</dd></div>
                      <div><dt>Node</dt><dd>{overview.server?.node || '-'}</dd></div>
                      <div><dt>内存</dt><dd>{formatBytes(overview.server?.memoryRss)}</dd></div>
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
              <button type="submit" className="admin-primary">搜索</button>
            </form>
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>账号</th>
                    <th>创建时间</th>
                    <th>最近活跃</th>
                    <th>观看记录</th>
                    <th>会话</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {accounts.accounts.map((account) => (
                    <tr key={account.id}>
                      <td>
                        <strong>{account.username}</strong>
                        <small title={account.id}>{shortId(account.id)}</small>
                      </td>
                      <td>{formatDate(account.createdAt)}</td>
                      <td>{formatDate(account.updatedAt)}</td>
                      <td>{account.historyCount}</td>
                      <td>{account.sessions}</td>
                      <td>
                        <div className="admin-actions">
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
                    <tr><td colSpan={6} className="admin-empty">没有匹配的账号</td></tr>
                  )}
                </tbody>
              </table>
            </div>
            <div className="admin-pagination">
              <button type="button" className="admin-secondary small" disabled={accountPage <= 1} onClick={() => setAccountPage((value) => Math.max(1, value - 1))}>
                上一页
              </button>
              <span>{accounts.page} / {accountPages}</span>
              <button type="button" className="admin-secondary small" disabled={accountPage >= accountPages} onClick={() => setAccountPage((value) => Math.min(accountPages, value + 1))}>
                下一页
              </button>
              <span className="admin-muted">共 {accounts.total} 个账号</span>
            </div>
          </section>
        )}

        {tab === 'cache' && (
          <section className="admin-section">
            <div className="admin-section-head">
              <p>共 {cache.total} 条，占用 {formatBytes(cache.bytes)}，上限 {formatBytes(cache.maxBytes)}。</p>
              <button type="button" className="admin-secondary small" disabled={!!actionBusy} onClick={sweepCache}>
                清理超额缓存
              </button>
            </div>
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>剧集</th>
                    <th>模式</th>
                    <th>大小</th>
                    <th>更新时间</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {cache.entries.map((entry) => (
                    <tr key={`${entry.sid}-${entry.vid}-${entry.mode}`}>
                      <td>
                        <strong>{entry.title || '未命名缓存'}</strong>
                        <small>{entry.sid} / {entry.vid}</small>
                      </td>
                      <td><span className="admin-badge">{entry.mode === 'direct' ? '直链' : '转码'}</span></td>
                      <td>{formatBytes(entry.size)}</td>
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
                    <tr><td colSpan={5} className="admin-empty">暂无缓存</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {tab === 'jobs' && (
          <section className="admin-section">
            <div className="admin-section-head">
              <p>运行中 {jobs.running} / {jobs.limit}，队列 {jobs.queued} 个任务。</p>
            </div>
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>剧集</th>
                    <th>模式</th>
                    <th>状态</th>
                    <th>进度</th>
                    <th>更新时间</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {jobs.jobs.map((job) => (
                    <tr key={`${job.sid}-${job.vid}-${job.mode}`}>
                      <td>
                        <strong>{job.sid} / {job.vid}</strong>
                        {job.error && <small>{job.error}</small>}
                      </td>
                      <td><span className="admin-badge">{job.mode === 'direct' ? '直链' : '转码'}</span></td>
                      <td>
                        <span className={`admin-status ${job.status}`}>{job.status}</span>
                        <small>{job.phase}</small>
                      </td>
                      <td>
                        <div className="admin-progress"><span style={{ width: `${Math.max(0, Math.min(100, job.progress))}%` }} /></div>
                        <small>{job.progress}%</small>
                      </td>
                      <td>{formatDate(job.updatedAt)}</td>
                      <td>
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
                      </td>
                    </tr>
                  ))}
                  {jobs.jobs.length === 0 && (
                    <tr><td colSpan={6} className="admin-empty">暂无任务</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {tab === 'hongguo' && (
          <section className="admin-section">
            <article className="admin-panel admin-hongguo-panel">
              <h2>服务器共享红果账号</h2>
              {!hongguo ? (
                <p className="admin-muted">正在读取红果账号状态…</p>
              ) : hongguo.signedIn ? (
                <>
                  <div className="admin-profile">
                    <div className="admin-avatar">{(hongguo.account?.nickname || '红').slice(0, 1)}</div>
                    <div>
                      <strong>{hongguo.account?.nickname || '红果用户'}</strong>
                      <p>{hongguo.account?.id ? `ID ${hongguo.account.id}` : '已连接红果账号'}</p>
                    </div>
                  </div>
                  <dl className="admin-facts">
                    <div><dt>进度同步</dt><dd>{hongguo.progress?.syncId ? '已开启' : '未开启'}</dd></div>
                    <div><dt>待同步</dt><dd>{hongguo.progress?.pending ?? 0}</dd></div>
                    <div><dt>最近上报</dt><dd>{hongguo.progress?.lastUpload?.title || '-'}</dd></div>
                  </dl>
                  <div className="admin-actions">
                    <button type="button" className="admin-secondary" disabled={!!actionBusy} onClick={toggleProgressSync}>
                      {hongguo.progress?.syncId ? '关闭进度同步' : '开启进度同步'}
                    </button>
                    <button type="button" className="admin-danger" disabled={!!actionBusy} onClick={logoutHongguo}>
                      退出红果账号
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <p className="admin-muted">当前未登录红果账号。扫码登录后，所有前台用户会共享该账号的公开信息和观看进度。</p>
                  {hongguo.error && <div className="admin-alert">{hongguo.error}</div>}
                  <button type="button" className="admin-primary" disabled={qrBusy || !!qr} onClick={startQr}>
                    {qrBusy ? '获取中…' : qr ? '等待扫码…' : '获取登录二维码'}
                  </button>
                  {qr?.image && (
                    <div className="admin-qr">
                      <img src={qr.image} alt="红果登录二维码" />
                      <p>请使用红果 App 扫码{qr.expiresIn ? `，约 ${qr.expiresIn} 秒内有效` : ''}。</p>
                      <button type="button" className="admin-secondary small" onClick={cancelQr}>取消扫码</button>
                    </div>
                  )}
                  <p className="admin-hint">也可以返回前台，在账号面板使用 Cookie 登录。</p>
                </>
              )}
            </article>
          </section>
        )}
      </main>
    </div>
  );
}
