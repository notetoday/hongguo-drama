import React, { useCallback, useEffect, useRef, useState } from 'react';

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
  buttonClassName = 'account-secondary',
  login,
  signedIn,
  loading = false,
  error = '',
  title = '红果账号',
  subtitle = '登录后可导入红果官方观看记录，并可选同步播放进度',
  className = 'hongguo-section',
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
    <div className={className}>
      <div className="hongguo-head">
        <div>
          <h4>{title}</h4>
          <p>{subtitle}</p>
        </div>
        {signedIn ? (
          onLogout && (
            <button type="button" className={`hongguo-action small ${buttonClassName}`} disabled={logoutBusy} onClick={onLogout}>
              退出
            </button>
          )
        ) : (
          <div className="hongguo-actions">
            {loginMode === 'qr' ? (
              <button
                type="button"
                className={`hongguo-action small ${buttonClassName}`}
                disabled={busy || !!qr}
                onClick={startLogin}
              >
                {busy ? '处理中…' : qr ? '等待扫码' : '扫码登录'}
              </button>
            ) : (
              <button type="button" className={`hongguo-action small ${buttonClassName}`} disabled={busy} onClick={() => switchMode('qr')}>
                扫码登录
              </button>
            )}
            {loginMode !== 'sms' && (
              <button type="button" className={`hongguo-action small ${buttonClassName}`} disabled={busy} onClick={() => switchMode('sms')}>
                短信登录
              </button>
            )}
            {loginMode !== 'cookie' && (
              <button type="button" className={`hongguo-action small ${buttonClassName}`} disabled={busy} onClick={() => switchMode('cookie')}>
                Cookie 登录
              </button>
            )}
          </div>
        )}
      </div>
      {loading && <p className="hongguo-status">正在读取红果账号状态…</p>}
      {!loading && error && !signedIn && <p className="hongguo-status error">{error}</p>}
      {status && <p className="hongguo-status">{status}</p>}
      {!signedIn && loginMode === 'cookie' && (
        <form className="hongguo-cookie-form" onSubmit={submitCookie}>
          <label>
            <span>红果网页 Cookie</span>
            <textarea
              value={cookie}
              onChange={(event) => setCookie(event.target.value)}
              rows={3}
              maxLength={32768}
              spellCheck={false}
              placeholder="粘贴已登录红果网页的 Cookie，需包含 sessionid"
            />
          </label>
          <p>仅用于向红果验证登录，并加密保存在本机。</p>
          <button type="submit" className={`hongguo-action small ${buttonClassName}`} disabled={busy || !cookie.trim()}>
            {busy ? '验证中…' : '使用 Cookie 登录'}
          </button>
        </form>
      )}
      {!signedIn && loginMode === 'sms' && (
        <form className="hongguo-cookie-form hongguo-sms-form" onSubmit={submitSms}>
          <label>
            <span>手机号</span>
            <div className="hongguo-sms-phone">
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
                placeholder="输入手机号"
              />
            </div>
          </label>
          <label>
            <span>短信验证码</span>
            <div className="hongguo-sms-code">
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
                className={`hongguo-action small ${buttonClassName}`}
                disabled={busy || smsSending || smsCooldown > 0 || !smsPhone.trim()}
                onClick={sendSmsCode}
              >
                {smsSending ? '发送中…' : smsCooldown > 0 ? `${smsCooldown} 秒后重试` : '获取验证码'}
              </button>
            </div>
          </label>
          <p>验证码可用手机号接收，也可在手机红果 App 内获取后填回；短信登录会话仅保存在内存中。</p>
          <button
            type="submit"
            className={`hongguo-action small ${buttonClassName}`}
            disabled={busy || smsBusy || !smsPhone.trim() || !smsCode.trim()}
          >
            {smsBusy ? '处理中…' : '短信登录'}
          </button>
        </form>
      )}
      {!signedIn && loginMode === 'sms' && mfa && (
        <div className="hongguo-sms-mfa">
          <p>
            红果要求上行短信验证：请用本机 <strong>{mfa.destination}</strong> 向红果发送以下内容
            {mfa.expiresIn ? `（约 ${mfa.expiresIn} 秒内有效）` : ''}：
          </p>
          <p className="hongguo-sms-mfa-content">{mfa.content}</p>
          <button
            type="button"
            className={`hongguo-action small ${buttonClassName}`}
            disabled={busy || smsBusy}
            onClick={verifySmsMfa}
          >
            {smsBusy ? '验证中…' : '已完成发送，继续验证'}
          </button>
        </div>
      )}
      {!signedIn && qr && (
        <div className="hongguo-qr">
          <img src={qr.image} alt="红果登录二维码" />
          <p>请使用红果 App 扫码登录{qr.expiresIn ? `，二维码约 ${qr.expiresIn} 秒内有效` : ''}</p>
          <button type="button" className={`hongguo-action small ${buttonClassName}`} onClick={cancelLogin}>
            取消扫码
          </button>
        </div>
      )}
      {children}
    </div>
  );
}
