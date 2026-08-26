import ipaddr from 'ipaddr.js';

export interface GitSkillSource {
  repositoryUrl: string;
  ref?: string;
  directorySegments: string[];
}

const transparentProxyFakeIpRange = ipaddr.parseCIDR('198.18.0.0/15');

export function isSafeGitResolutionAddress(address: string): boolean {
  const parsed = ipaddr.process(address);
  if (parsed.kind() === 'ipv4' && parsed.match(transparentProxyFakeIpRange)) return true;
  return parsed.range() === 'unicast';
}

function decodeSegment(segment: string, label: string): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    throw new Error(`${label}包含无效编码`);
  }
  if (!decoded || decoded === '.' || decoded === '..' || decoded.includes('/') || decoded.includes('\\') || decoded.includes('\0')) {
    throw new Error(`${label}不合法`);
  }
  return decoded;
}

export function parseGitSkillSource(url: URL, explicitRef?: string): GitSkillSource {
  if (url.hostname.toLowerCase() !== 'github.com') {
    return { repositoryUrl: url.toString(), ...(explicitRef ? { ref: explicitRef } : {}), directorySegments: [] };
  }

  const raw = url.pathname.split('/').filter(Boolean);
  if (raw[2] !== 'tree') {
    return { repositoryUrl: url.toString(), ...(explicitRef ? { ref: explicitRef } : {}), directorySegments: [] };
  }
  if (raw.length < 4) throw new Error('GitHub Skill 目录地址缺少分支名称');

  const owner = decodeSegment(raw[0]!, 'GitHub 组织名');
  const repository = decodeSegment(raw[1]!, 'GitHub 仓库名').replace(/\.git$/i, '');
  const treeRef = decodeSegment(raw[3]!, 'Git 分支');
  if (!/^[a-z0-9_.-]+$/i.test(owner) || !/^[a-z0-9_.-]+$/i.test(repository)) throw new Error('GitHub 仓库地址不合法');
  if (explicitRef && explicitRef !== treeRef) throw new Error('URL 中的分支与 ref 参数不一致');

  return {
    repositoryUrl: `${url.origin}/${owner}/${repository}.git`,
    ref: treeRef,
    directorySegments: raw.slice(4).map((segment) => decodeSegment(segment, 'Skill 目录')),
  };
}
