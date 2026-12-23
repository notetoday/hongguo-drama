export async function requestJson(path, options = {}, { headers = {}, allowAccepted = false } = {}) {
  const response = await fetch(path, {
    ...options,
    credentials: 'same-origin',
    headers: {
      ...headers,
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
  if (!response.ok && !(allowAccepted && response.status === 202 && data?.success)) {
    const error = new Error(data?.error || `请求失败（HTTP ${response.status}）`);
    error.status = response.status;
    error.code = data?.code || '';
    throw error;
  }
  return data;
}
