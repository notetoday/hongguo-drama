const fs = require('node:fs');
const { execFile } = require('node:child_process');

const PACKAGE_MANAGERS = [
  {
    id: 'apt-get',
    paths: ['/usr/bin/apt-get', '/bin/apt-get'],
    steps: [
      { args: ['update'], optional: true },
      { args: ['install', '-y', 'ffmpeg'] },
    ],
    env: { DEBIAN_FRONTEND: 'noninteractive' },
    manual: 'apt-get update && apt-get install -y ffmpeg',
  },
  {
    id: 'dnf',
    paths: ['/usr/bin/dnf', '/bin/dnf'],
    steps: [{ args: ['install', '-y', 'ffmpeg'] }],
    manual: 'dnf install -y ffmpeg',
  },
  {
    id: 'yum',
    paths: ['/usr/bin/yum', '/bin/yum'],
    steps: [{ args: ['install', '-y', 'ffmpeg'] }],
    manual: 'yum install -y ffmpeg',
  },
  {
    id: 'apk',
    paths: ['/sbin/apk', '/usr/sbin/apk', '/usr/bin/apk'],
    steps: [{ args: ['add', '--no-cache', 'ffmpeg'] }],
    manual: 'apk add --no-cache ffmpeg',
  },
  {
    id: 'pacman',
    paths: ['/usr/bin/pacman', '/bin/pacman'],
    steps: [{ args: ['-Sy', '--noconfirm', 'ffmpeg'] }],
    manual: 'pacman -Sy --noconfirm ffmpeg',
  },
  {
    id: 'zypper',
    paths: ['/usr/bin/zypper', '/sbin/zypper'],
    steps: [{ args: ['--non-interactive', 'install', 'ffmpeg'] }],
    manual: 'zypper --non-interactive install ffmpeg',
  },
];

function detectPackageManager({ platform = process.platform, existsSync = fs.existsSync } = {}) {
  if (platform !== 'linux') return null;
  for (const manager of PACKAGE_MANAGERS) {
    const found = manager.paths.find(candidate => existsSync(candidate));
    if (found) return { ...manager, path: found };
  }
  return null;
}

function probeBinary(binary, exec = execFile) {
  return new Promise((resolve) => {
    exec(binary, ['-version'], { timeout: 5000 }, (error) => resolve(!error));
  });
}

function runInstallCommand(command, args, { timeout = 300000, env = process.env } = {}) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout, maxBuffer: 8 * 1024 * 1024, env }, (error, stdout, stderr) => {
      if (!error) return resolve({ stdout, stderr });
      const detail = String(stderr || stdout || error.message || '')
        .trim()
        .split(/\r?\n/)
        .filter(Boolean)
        .slice(-3)
        .join(' ')
        .slice(0, 300);
      const suffix = error.code != null ? `（${error.code}）` : '';
      reject(new Error(`${command} ${args.join(' ')} 失败${suffix}${detail ? `：${detail}` : ''}`));
    });
  });
}

async function ensureMediaTools({
  ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg',
  ffprobe = process.env.FFPROBE_PATH || 'ffprobe',
  env = process.env,
  platform = process.platform,
  existsSync = fs.existsSync,
  isRoot = typeof process.getuid === 'function' && process.getuid() === 0,
  probe = probeBinary,
  run = runInstallCommand,
  logger = console,
} = {}) {
  const check = async () => {
    const [hasFfmpeg, hasFfprobe] = await Promise.all([probe(ffmpeg), probe(ffprobe)]);
    return { hasFfmpeg, hasFfprobe, ready: hasFfmpeg && hasFfprobe };
  };
  const missingLabel = (state) => {
    const missing = [];
    if (!state.hasFfmpeg) missing.push('ffmpeg');
    if (!state.hasFfprobe) missing.push('ffprobe');
    return missing.join('/');
  };
  let state = await check();
  if (state.ready) return { ready: true, installed: false };

  const missing = missingLabel(state);
  if (ffmpeg !== 'ffmpeg' || ffprobe !== 'ffprobe') {
    logger.warn?.(`[web] ${missing} 不可用；已配置自定义路径，请检查 FFMPEG_PATH / FFPROBE_PATH`);
    return { ready: false, installed: false, reason: 'custom-path' };
  }
  if (String(env.WEB_AUTO_INSTALL_FFMPEG ?? '') === '0') {
    logger.warn?.(`[web] 缺少 ${missing}，已关闭自动安装（WEB_AUTO_INSTALL_FFMPEG=0），请手动安装系统 ffmpeg`);
    return { ready: false, installed: false, reason: 'disabled' };
  }
  const manager = detectPackageManager({ platform, existsSync });
  if (!manager) {
    logger.warn?.(`[web] 缺少 ${missing}，当前系统不支持自动安装，请手动安装 ffmpeg/ffprobe 或设置 FFMPEG_PATH / FFPROBE_PATH`);
    return { ready: false, installed: false, reason: 'unsupported' };
  }
  if (!isRoot) {
    logger.warn?.(`[web] 缺少 ${missing}，自动安装需要 root 权限；请以 root 运行或手动执行：${manager.manual}`);
    return { ready: false, installed: false, reason: 'not-root' };
  }

  logger.log?.(`[web] 缺少 ${missing}，正在通过 ${manager.id} 自动安装 ffmpeg...`);
  try {
    for (const step of manager.steps) {
      try {
        await run(manager.path, step.args, { env: { ...process.env, ...env, ...(manager.env || {}) } });
      } catch (error) {
        if (step.optional) continue;
        throw error;
      }
    }
  } catch (error) {
    logger.warn?.(`[web] 自动安装 ffmpeg 失败：${error.message}`);
    return { ready: false, installed: false, reason: 'install-failed', error };
  }

  state = await check();
  if (state.ready) {
    logger.log?.('[web] ffmpeg/ffprobe 自动安装完成');
    return { ready: true, installed: true };
  }
  logger.warn?.('[web] 自动安装已执行，但仍未检测到可用的 ffmpeg/ffprobe，请手动检查安装结果');
  return { ready: false, installed: true, reason: 'verify-failed' };
}

module.exports = { detectPackageManager, probeBinary, runInstallCommand, ensureMediaTools };
