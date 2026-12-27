// 在读取部署配置、写入版本号或执行构建之前调用。
export function releaseMode(argv, git) {
  const flags = argv.filter(a => a.startsWith('--'));
  if (flags.length === 1 && flags[0] === '--skip-upload') return 'local';
  if (flags.length !== 1 || flags[0] !== '--upload') {
    throw new Error('请显式选择 --skip-upload 本地打包，或在正式仓确认发布后指定 --upload');
  }
  const origin = git('remote', 'get-url', 'origin');
  if (!/^(?:https:\/\/github\.com\/|git@github\.com:)YingJun-1204\/Map(?:\.git)?$/i.test(origin)
      || git('branch', '--show-current') !== 'main') {
    throw new Error('仅允许从正式仓 YingJun-1204/Map 的 main 分支上传');
  }
  if (git('status', '--porcelain') ||
      git('rev-parse', 'HEAD') !== git('ls-remote', '--exit-code', 'origin', 'refs/heads/main').split(/\s/)[0]) {
    throw new Error('请先确认工作区干净且提交与正式仓远程 main 一致');
  }
  return 'upload';
}
