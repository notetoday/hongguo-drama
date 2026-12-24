import React, { useCallback, useEffect, useRef, useState } from 'react';
import './hongguo-login.css';

export function useHongguoLogin({ api, basePath = '/api/hongguo-account', onSignedIn, notify }) {
  const [loginMode, setLoginMode] = useState('qr');
  const [qr, setQr] = useState(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [cookie, setCookie] = useState('');
  const [regions, setRegions] = useState([{ code: '86', name: '中国大陆' }]);
  const [regionCode, setRegionCode] = useState('86');
  const [smsPhone, setSmsPhone] = useState('');
  const [smsCode, setSmsCode] = useState('');
  const [smsCooldown, setSmsCooldown] = useState(0);
  const [smsSending, setSmsSending] = useState(false);
  const [smsBusy, setSmsBusy] = useState(false);
  const [mfa, setMfa] = useState(null);
  const loginGenRef = useRef(0);
  const pollRef = useRef(null);
  const onSignedInRef = useRef(onSignedIn);
  const notifyRef = useRef(notify);

  useEffect(() => {
    onSignedInRef.current = onSignedIn;
    notifyRef.current = notify;
  });

  const notifyMessage = useCallback((message, type = 'info') => {
    if (message) notifyRef.current?.(message, type);
  }, []);

  const loginApi = useCallback((action, options) => api(`${basePath}/login/${action}`, options), [api, basePath]);

  const stopPoll = useCallback(() => {
    if (pollRef.current) {
      clearTimeout(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  useEffect(() => () => {
    loginGenRef.current += 1;
    stopPoll();
  }, [stopPoll]);

  const completeSignedIn = useCallback((data) => {
    loginGenRef.current += 1;
    stopPoll();
    setQr(null);
    setMfa(null);
    setSmsCode('');
    setStatus('红果账号登录成功');
    onSignedInRef.current?.(data);
    notifyMessage('红果账号登录成功', 'success');
  }, [notifyMessage, stopPoll]);

  const cancelLogin = useCallback(() => {
    const loginId = qr?.loginId;
    loginGenRef.current += 1;
    stopPoll();
    setQr(null);
    setBusy(false);
    setStatus('已取消扫码登录');
    if (loginId) {
      loginApi('cancel', { method: 'POST', body: JSON.stringify({ loginId }) }).catch(() => {});
    }
  }, [loginApi, qr, stopPoll]);

  const startLogin = useCallback(async () => {
    if (busy) return;
    const token = ++loginGenRef.current;
    setBusy(true);
    setStatus('正在获取红果登录二维码…');
    stopPoll();
    try {
      const data = await loginApi('start', { method: 'POST' });
      if (token !== loginGenRef.current) {
        if (data?.loginId) {
          loginApi('cancel', { method: 'POST', body: JSON.stringify({ loginId: data.loginId }) }).catch(() => {});
        }
        return;
      }
      setQr({ loginId: data.loginId, image: data.image, expiresIn: data.expiresIn });
      setStatus(`请用手机红果 App 扫码，并在手机上确认登录。二维码约 ${data.expiresIn} 秒有效。`);
      const loginId = data.loginId;
      const poll = async () => {
        if (token !== loginGenRef.current) return;
        try {
          const result = await loginApi('poll', { method: 'POST', body: JSON.stringify({ loginId }) });
          if (token !== loginGenRef.current) return;
          if (result.status === 'signed-in') {
            completeSignedIn(result);
            return;
          }
          if (result.status === 'expired' || result.status === 'cancelled') {
            loginGenRef.current += 1;
            setQr(null);
            setStatus(result.status === 'expired' ? '二维码已过期，请重新获取。' : '扫码已取消');
            notifyMessage(result.status === 'expired' ? '二维码已过期，请重新获取' : '已取消登录', 'error');
            return;
          }
          setStatus('等待手机确认扫码登录…');
          pollRef.current = setTimeout(poll, 2000);
        } catch (error) {
          if (token !== loginGenRef.current) return;
          loginGenRef.current += 1;
          const message = error.message || '红果登录状态查询失败';
          setQr(null);
          setStatus(message);
          notifyMessage(message, 'error');
        }
      };
      pollRef.current = setTimeout(poll, 1500);
    } catch (error) {
      if (token !== loginGenRef.current) return;
      const message = error.message || '获取红果登录二维码失败';
      setStatus(message);
      notifyMessage(message, 'error');
    } finally {
      if (token === loginGenRef.current) setBusy(false);
    }
  }, [busy, completeSignedIn, loginApi, notifyMessage, stopPoll]);

  const submitCookie = useCallback(async (event) => {
    event.preventDefault();
    if (busy) return;
    const value = cookie.trim();
    if (!value) {
      setStatus('请粘贴红果 Cookie');
      return;
    }
    const token = ++loginGenRef.current;
    stopPoll();
    setQr(null);
    setBusy(true);
    setStatus('正在验证红果 Cookie…');
    try {
      const data = await loginApi('cookie', {
        method: 'POST',
        body: JSON.stringify({ cookie: value }),
      });
      if (token !== loginGenRef.current) return;
      setCookie('');
      setBusy(false);
      completeSignedIn(data);
    } catch (error) {
      if (token !== loginGenRef.current) return;
      const message = error.message || 'Cookie 登录失败';
      setStatus(message);
      notifyMessage(message, 'error');
    } finally {
      if (token === loginGenRef.current) setBusy(false);
    }
  }, [busy, completeSignedIn, cookie, loginApi, notifyMessage, stopPoll]);

  const switchMode = useCallback((mode) => {
    if (mode === loginMode) return;
    if (qr) cancelLogin();
    if (loginMode === 'sms') {
      loginGenRef.current += 1;
      setSmsBusy(false);
      setSmsSending(false);
      setMfa(null);
      setSmsCode('');
      loginApi('sms/cancel', { method: 'POST' }).catch(() => {});
    }
    setLoginMode(mode);
    setStatus('');
    if (mode === 'sms') {
      loginApi('regions').then((data) => {
        const rows = Array.isArray(data?.regions) ? data.regions : [];
        if (!rows.length) return;
        setRegions(rows);
        setRegionCode((prev) => (rows.some((row) => row.code === prev) ? prev : rows[0].code));
      }).catch(() => {});
    }
  }, [cancelLogin, loginApi, loginMode, qr]);

  useEffect(() => {
    if (smsCooldown <= 0) return undefined;
    const timer = setTimeout(() => setSmsCooldown((value) => Math.max(0, value - 1)), 1000);
    return () => clearTimeout(timer);
  }, [smsCooldown]);

  const sendSmsCode = useCallback(async () => {
    if (busy || smsSending || smsCooldown > 0) return;
    const token = loginGenRef.current;
    const phone = smsPhone.trim();
    if (!phone) {
      setStatus('请输入手机号');
      return;
    }
    setSmsSending(true);
    setStatus('正在发送短信验证码…');
    try {
      const data = await loginApi('sms/send', {
        method: 'POST',
        body: JSON.stringify({ regionCode, phone }),
      });
      if (token !== loginGenRef.current) return;
      if (data?.success === false) {
        const message = data.error || '发送验证码失败';
        setStatus(message);
        notifyMessage(message, 'error');
        if (Number(data.retryAfter) > 0) setSmsCooldown(Number(data.retryAfter));
        return;
      }
      const retryAfter = Number(data?.retryAfter) > 0 ? Number(data.retryAfter) : 60;
      setSmsCooldown(retryAfter);
      setStatus(`验证码已发送，${retryAfter} 秒后可重新获取；也可在手机红果 App 获取验证码后填回。`);
    } catch (error) {
      if (token !== loginGenRef.current) return;
      const message = error.message || '发送验证码失败';
      setStatus(message);
      notifyMessage(message, 'error');
    } finally {
      setSmsSending(false);
    }
  }, [busy, loginApi, notifyMessage, regionCode, smsCooldown, smsPhone, smsSending]);

  const submitSms = useCallback(async (event) => {
    event.preventDefault();
    if (busy || smsBusy) return;
    const phone = smsPhone.trim();
    const code = smsCode.trim();
    if (!phone) {
      setStatus('请输入手机号');
      return;
    }
    if (!/^\d{4,8}$/.test(code)) {
      setStatus('请输入 4–8 位短信验证码');
      return;
    }
    const token = ++loginGenRef.current;
    stopPoll();
    setSmsBusy(true);
    setStatus('正在进行短信登录…');
    try {
      const data = await loginApi('sms', {
        method: 'POST',
        body: JSON.stringify({ regionCode, phone, code }),
      });
      if (token !== loginGenRef.current) return;
      if (data?.success === false) {
        const message = data.error || '短信登录失败';
        setStatus(message);
        notifyMessage(message, 'error');
        return;
      }
      if (data?.status === 'mfa_required') {
        setMfa(data.verification || null);
        setStatus('红果要求上行短信验证，请按提示发送短信后继续验证。');
        return;
      }
      if (data?.status === 'cancelled') {
        setStatus('已取消短信登录');
        return;
      }
      if (data?.status === 'signed-in' || data?.signedIn) {
        completeSignedIn(data);
        return;
      }
      setStatus('短信登录未完成，请重试');
    } catch (error) {
      if (token !== loginGenRef.current) return;
      const message = error.message || '短信登录失败';
      setStatus(message);
      notifyMessage(message, 'error');
    } finally {
      setSmsBusy(false);
    }
  }, [busy, completeSignedIn, loginApi, notifyMessage, regionCode, smsBusy, smsCode, smsPhone, stopPoll]);

  const verifySmsMfa = useCallback(async () => {
    if (busy || smsBusy) return;
    const token = loginGenRef.current;
    setSmsBusy(true);
    setStatus('正在确认上行短信验证…');
    try {
      const data = await loginApi('sms/verify', { method: 'POST' });
      if (token !== loginGenRef.current) return;
      if (data?.success === false) {
        const message = data.error || '上行短信验证失败';
        setStatus(message);
        notifyMessage(message, 'error');
        if (/没有待确认|验证会话已失效|过期/.test(message)) setMfa(null);
        return;
      }
      if (data?.status === 'signed-in' || data?.signedIn) {
        completeSignedIn(data);
        return;
      }
      if (data?.status === 'pending') {
        setStatus('尚未收到上行短信确认，请稍等片刻后重试。');
        return;
      }
      if (data?.status === 'expired') {
        setMfa(null);
        setStatus('验证已过期，请重新获取验证码并登录。');
        notifyMessage('验证已过期，请重新登录', 'error');
        return;
      }
      if (data?.status === 'cancelled') {
        setStatus('已取消短信登录');
        return;
      }
      setStatus('短信验证未完成，请重试');
    } catch (error) {
      if (token !== loginGenRef.current) return;
      const message = error.message || '上行短信验证失败';
      setStatus(message);
      notifyMessage(message, 'error');
    } finally {
      setSmsBusy(false);
    }
  }, [busy, completeSignedIn, loginApi, notifyMessage, smsBusy]);

  const reset = useCallback((nextStatus = '') => {
    loginGenRef.current += 1;
    stopPoll();
    setQr(null);
    setMfa(null);
    setSmsCode('');
    setCookie('');
    setBusy(false);
    setSmsBusy(false);
    setSmsSending(false);
    setSmsCooldown(0);
    setStatus(nextStatus);
  }, [stopPoll]);

  return {
    loginMode, qr, busy, status, cookie, setCookie, regions, regionCode, setRegionCode,
    smsPhone, setSmsPhone, smsCode, setSmsCode, smsCooldown, smsSending, smsBusy, mfa,
    startLogin, cancelLogin, submitCookie, switchMode, sendSmsCode, submitSms, verifySmsMfa, reset,
  };
}

export function HongguoLoginPanel({
  login,
  signedIn,
  loading = false,
  error = '',
  title = '红果账号',
  subtitle = '登录后可导入红果官方观看记录，并可选同步播放进度',
  className = '',
  onLogout,
  logoutBusy = false,
  children,
}) {
  const {
    loginMode, qr, busy, status, cookie, setCookie, regions, regionCode, setRegionCode,
    smsPhone, setSmsPhone, smsCode, setSmsCode, smsCooldown, smsSending, smsBusy, mfa,
    startLogin, cancelLogin, submitCookie, switchMode, sendSmsCode, submitSms, verifySmsMfa,
  } = login;
  return (
    <div className={`hongguo-panel ${className}`.trim()}>
      <div className="hongguo-hero">
        <div className="hongguo-brand-mark" aria-hidden="true">红</div>
        <div className="hongguo-hero-text">
          <div className="hongguo-title-row">
            <h4>{title}</h4>
            <span className={`hongguo-badge ${signedIn ? 'is-online' : ''}`}>
              <i aria-hidden="true" />
              {signedIn ? '已连接' : '未登录'}
            </span>
          </div>
          <p>{subtitle}</p>
        </div>
        {signedIn && onLogout && (
          <button type="button" className="hongguo-btn hongguo-btn-ghost hongguo-btn-small hongguo-logout" disabled={logoutBusy} onClick={onLogout}>
            退出
          </button>
        )}
      </div>

      {loading && <div className="hongguo-notice">正在读取红果账号状态…</div>}
      {!loading && error && !signedIn && <div className="hongguo-notice is-error">{error}</div>}
      {!signedIn && status && <div className="hongguo-notice">{status}</div>}

      {!signedIn && (
        <>
          <div className="hongguo-tabs" role="tablist" aria-label="红果登录方式">
            <button
              type="button"
              role="tab"
              aria-selected={loginMode === 'qr'}
              className={`hongguo-tab ${loginMode === 'qr' ? 'is-active' : ''}`}
              disabled={busy}
              onClick={() => switchMode('qr')}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4z" /><path d="M14 14h2.5v2.5H14zM17.5 14H20v2.5h-2.5zM14 17.5h2.5V20H14zM17.5 17.5H20V20h-2.5z" /></svg>
              <span>扫码登录</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={loginMode === 'sms'}
              className={`hongguo-tab ${loginMode === 'sms' ? 'is-active' : ''}`}
              disabled={busy}
              onClick={() => switchMode('sms')}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H9l-4 3v-3a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z" /><path d="M8 9h8M8 13h5" /></svg>
              <span>短信登录</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={loginMode === 'cookie'}
              className={`hongguo-tab ${loginMode === 'cookie' ? 'is-active' : ''}`}
              disabled={busy}
              onClick={() => switchMode('cookie')}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="8" cy="15" r="4" /><path d="m11 12 8-8m-3 3 2 2m-5 1 2 2" /></svg>
              <span>Cookie 登录</span>
            </button>
          </div>

          <div className="hongguo-login-body">
            {loginMode === 'qr' && (
              qr ? (
                <div className="hongguo-qr-card">
                  <div className="hongguo-qr-frame">
                    <img src={qr.image} alt="红果登录二维码" />
                  </div>
                  <div className="hongguo-qr-info">
                    <span className="hongguo-qr-wait"><i aria-hidden="true" />等待扫码确认</span>
                    <p>请使用红果 App 扫码登录{qr.expiresIn ? `，二维码约 ${qr.expiresIn} 秒内有效` : ''}</p>
                  </div>
                  <button type="button" className="hongguo-btn hongguo-btn-ghost hongguo-btn-small" onClick={cancelLogin}>
                    取消扫码
                  </button>
                </div>
              ) : (
                <div className="hongguo-qr-empty">
                  <div className="hongguo-qr-glyph" aria-hidden="true">
                    <svg viewBox="0 0 24 24"><path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4z" /><path d="M14 14h2.5v2.5H14zM17.5 14H20v2.5h-2.5zM14 17.5h2.5V20H14zM17.5 17.5H20V20h-2.5z" /></svg>
                  </div>
                  <div className="hongguo-qr-empty-text">
                    <strong>使用红果 App 扫码登录</strong>
                    <span>打开红果 App，扫一扫并在手机上确认登录</span>
                  </div>
                  <button
                    type="button"
                    className="hongguo-btn hongguo-btn-primary hongguo-btn-block"
                    disabled={busy || !!qr}
                    onClick={startLogin}
                  >
                    {busy ? '正在获取二维码…' : '获取登录二维码'}
                  </button>
                </div>
              )
            )}

            {loginMode === 'sms' && (
              <>
                <form className="hongguo-form" onSubmit={submitSms}>
                  <label className="hongguo-field">
                    <span>手机号</span>
                    <div className="hongguo-phone-group">
                      <select
                        value={regionCode}
                        onChange={(event) => setRegionCode(event.target.value)}
                        disabled={busy || smsBusy}
                        aria-label="国家或地区区号"
                      >
                        {regions.map((region) => (
                          <option key={region.code} value={region.code}>
                            {region.name || `+${region.code}`} (+{region.code})
                          </option>
                        ))}
                      </select>
                      <input
                        type="tel"
                        inputMode="tel"
                        value={smsPhone}
                        onChange={(event) => setSmsPhone(event.target.value)}
                        maxLength={20}
                        autoComplete="tel"
                        placeholder="请输入手机号"
                      />
                    </div>
                  </label>
                  <label className="hongguo-field">
                    <span>短信验证码</span>
                    <div className="hongguo-code-group">
                      <input
                        type="text"
                        inputMode="numeric"
                        value={smsCode}
                        onChange={(event) => setSmsCode(event.target.value)}
                        maxLength={8}
                        autoComplete="one-time-code"
                        placeholder="4–8 位验证码"
                      />
                      <button
                        type="button"
                        className="hongguo-btn hongguo-btn-ghost hongguo-btn-code"
                        disabled={busy || smsSending || smsCooldown > 0 || !smsPhone.trim()}
                        onClick={sendSmsCode}
                      >
                        {smsSending ? '发送中…' : smsCooldown > 0 ? `${smsCooldown} 秒后重试` : '获取验证码'}
                      </button>
                    </div>
                  </label>
                  <p className="hongguo-hint">验证码可用手机号接收，也可在手机红果 App 内获取后填回；短信登录会话仅保存在内存中。</p>
                  <button
                    type="submit"
                    className="hongguo-btn hongguo-btn-primary hongguo-btn-block"
                    disabled={busy || smsBusy || !smsPhone.trim() || !smsCode.trim()}
                  >
                    {smsBusy ? '正在登录…' : '登录红果账号'}
                  </button>
                </form>
                {mfa && (
                  <div className="hongguo-mfa">
                    <div className="hongguo-mfa-head">
                      <span className="hongguo-mfa-mark" aria-hidden="true">!</span>
                      <strong>需要上行短信验证</strong>
                    </div>
                    <p>
                      请用本机 <strong>{mfa.destination}</strong> 向红果发送以下内容
                      {mfa.expiresIn ? `（约 ${mfa.expiresIn} 秒内有效）` : ''}：
                    </p>
                    <p className="hongguo-mfa-code">{mfa.content}</p>
                    <button
                      type="button"
                      className="hongguo-btn hongguo-btn-primary hongguo-btn-block"
                      disabled={busy || smsBusy}
                      onClick={verifySmsMfa}
                    >
                      {smsBusy ? '正在验证…' : '已完成发送，继续验证'}
                    </button>
                  </div>
                )}
              </>
            )}

            {loginMode === 'cookie' && (
              <form className="hongguo-form" onSubmit={submitCookie}>
                <label className="hongguo-field">
                  <span>红果网页 Cookie</span>
                  <textarea
                    value={cookie}
                    onChange={(event) => setCookie(event.target.value)}
                    rows={4}
                    maxLength={32768}
                    spellCheck={false}
                    placeholder="粘贴已登录红果网页的 Cookie，需包含 sessionid"
                  />
                </label>
                <p className="hongguo-hint">仅用于向红果验证登录，并加密保存在本机。推荐在已登录红果网页的浏览器开发者工具中复制 Cookie。</p>
                <button
                  type="submit"
                  className="hongguo-btn hongguo-btn-primary hongguo-btn-block"
                  disabled={busy || !cookie.trim()}
                >
                  {busy ? '正在验证…' : '使用 Cookie 登录'}
                </button>
              </form>
            )}
          </div>
        </>
      )}

      <div className="hongguo-extra">{children}</div>
    </div>
  );
}
