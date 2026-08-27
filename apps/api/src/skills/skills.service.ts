import { createHash } from 'node:crypto';
import { promises as dns } from 'node:dns';
import fs, { promises as fsPromises } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import git from 'isomorphic-git';
import http from 'isomorphic-git/http/node';
import type { InstallGitSkillInput, SkillDto } from '@uvb/contracts';
import { DomainError } from '../common/domain-error.js';
import { externalNetworkFailure } from '../common/external-request-error.js';
import { matchesAnyHostPattern } from '../common/host-pattern.js';
import type { Environment } from '../config/environment.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ServerConfigService } from '../server-config/server-config.service.js';
import { isSafeGitResolutionAddress, parseGitSkillSource } from './git-source.js';
import { parseSkillMarkdown, type ParsedSkill } from './skill-parser.js';
import { decodeSkillResource, isSkillTextResource } from './skill-resources.js';
import { readSkillPackageFromZip } from './zip-reader.js';
import { isSystemSkillId, isSystemSkillName, systemSkillDtos } from './system-skills.js';

@Injectable()
export class SkillsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Environment, true>,
    private readonly serverConfig: ServerConfigService,
  ) {}

  async installZip(userId: string, archive: Buffer) {
    if (!archive.length || archive.length > this.config.getOrThrow('SKILL_MAX_ARCHIVE_BYTES')) throw new DomainError('SKILL_ARCHIVE_TOO_LARGE', 'Skill ZIP 超过大小限制', HttpStatus.PAYLOAD_TOO_LARGE);
    try {
      const skillPackage = await readSkillPackageFromZip(
        archive,
        this.config.getOrThrow('SKILL_MAX_EXTRACTED_BYTES'),
        this.config.getOrThrow('SKILL_MAX_RESOURCE_BYTES'),
      );
      return this.persist(userId, parseSkillMarkdown(skillPackage.markdown, skillPackage.resources), 'ZIP', null, null);
    } catch (error) {
      throw new DomainError('INVALID_SKILL_ARCHIVE', error instanceof Error ? error.message : 'Skill ZIP 无效');
    }
  }

  async installGit(userId: string, input: InstallGitSkillInput) {
    const url = await this.validateGitUrl(input.url);
    const source = parseGitSkillSource(url, input.ref);
    const directory = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'uvb-skill-'));
    const resolvedTemp = path.resolve(directory);
    try {
      await git.clone({ fs, http, dir: directory, url: source.repositoryUrl, ...(source.ref ? { ref: source.ref, singleBranch: true } : {}), depth: 1, noTags: true });
      if (await this.exists(path.join(directory, '.gitmodules'))) throw new DomainError('SKILL_SUBMODULES_FORBIDDEN', 'Skill Git 仓库不允许包含子模块');
      const skillDirectory = path.resolve(directory, ...source.directorySegments);
      if (skillDirectory !== resolvedTemp && !skillDirectory.startsWith(`${resolvedTemp}${path.sep}`)) throw new DomainError('SKILL_PATH_FORBIDDEN', 'Skill 目录越过了仓库边界');
      const skillPath = path.join(skillDirectory, 'SKILL.md');
      if (!(await this.exists(skillPath))) throw new DomainError('SKILL_FILE_NOT_FOUND', '所选 Git 目录中没有 SKILL.md');
      if ((await fsPromises.lstat(skillPath)).isSymbolicLink()) throw new DomainError('SKILL_SYMLINK_FORBIDDEN', 'SKILL.md 不允许是符号链接');
      const realSkillPath = await fsPromises.realpath(skillPath);
      if (!realSkillPath.startsWith(`${resolvedTemp}${path.sep}`)) throw new DomainError('SKILL_PATH_FORBIDDEN', 'SKILL.md 越过了仓库边界');
      const markdown = await fsPromises.readFile(realSkillPath, 'utf8');
      const resources = await this.readReferenceResources(skillDirectory, resolvedTemp);
      const revision = await git.resolveRef({ fs, dir: directory, ref: 'HEAD' });
      return await this.persist(userId, parseSkillMarkdown(markdown, resources), 'GIT', url.toString(), revision);
    } catch (error) {
      if (error instanceof DomainError) throw error;
      throw new DomainError('SKILL_GIT_INSTALL_FAILED', externalNetworkFailure('Git', '克隆 Skill 仓库', error));
    } finally {
      const checked = path.resolve(directory);
      if (checked === resolvedTemp && checked.startsWith(path.resolve(os.tmpdir()) + path.sep)) await fsPromises.rm(checked, { recursive: true, force: true });
    }
  }

  async updateGit(userId: string, skillId: string) {
    if (isSystemSkillId(skillId)) throw new DomainError('SYSTEM_SKILL_READ_ONLY', '系统内置 Skill 不允许更新', HttpStatus.CONFLICT);
    const version = await this.prisma.skillVersion.findFirst({
      where: { skillId, skill: { userId }, sourceType: 'GIT' },
      orderBy: { createdAt: 'desc' },
    });
    if (!version?.sourceUri) throw new DomainError('GIT_SKILL_NOT_FOUND', '该 Skill 没有可更新的 Git 来源', HttpStatus.NOT_FOUND);
    return this.installGit(userId, { url: version.sourceUri });
  }

  async list(userId: string) {
    const installed = await this.prisma.skill.findMany({ where: { userId }, include: { versions: { orderBy: { createdAt: 'desc' } } }, orderBy: { updatedAt: 'desc' } });
    const legacySystemVersions = new Map<string, SkillDto['versions']>();
    const userSkills: SkillDto[] = [];
    for (const skill of installed) {
      const versions: SkillDto['versions'] = skill.versions.map((version) => ({
        id: version.id,
        version: version.version,
        sourceType: version.sourceType,
        createdAt: version.createdAt.toISOString(),
      }));
      if (isSystemSkillName(skill.name)) {
        legacySystemVersions.set(skill.name.toLowerCase(), versions);
        continue;
      }
      userSkills.push({ id: skill.id, name: skill.name, description: skill.description, enabled: skill.enabled, readOnly: false, versions });
    }
    return [...systemSkillDtos(legacySystemVersions), ...userSkills];
  }

  async setEnabled(userId: string, skillId: string, enabled: boolean) {
    if (isSystemSkillId(skillId)) throw new DomainError('SYSTEM_SKILL_READ_ONLY', '系统内置 Skill 始终启用', HttpStatus.CONFLICT);
    const result = await this.prisma.skill.updateMany({ where: { id: skillId, userId }, data: { enabled } });
    if (!result.count) throw new DomainError('SKILL_NOT_FOUND', 'Skill 不存在', HttpStatus.NOT_FOUND);
    return this.prisma.skill.findUniqueOrThrow({ where: { id: skillId }, include: { versions: true } });
  }

  private async persist(userId: string, parsed: ParsedSkill, sourceType: 'ZIP' | 'GIT', sourceUri: string | null, sourceRevision: string | null) {
    if (isSystemSkillName(parsed.manifest.name)) throw new DomainError('SYSTEM_SKILL_RESERVED', '该 Skill 已由系统内置维护，无需重复安装', HttpStatus.CONFLICT);
    const checksum = createHash('sha256')
      .update(JSON.stringify(parsed.manifest))
      .update('\0')
      .update(parsed.promptTemplate)
      .update('\0')
      .update(JSON.stringify(parsed.resources))
      .digest('hex');
    return this.prisma.$transaction(async (transaction) => {
      const skill = await transaction.skill.upsert({
        where: { userId_name: { userId, name: parsed.manifest.name } },
        update: { description: parsed.manifest.description },
        create: { userId, name: parsed.manifest.name, description: parsed.manifest.description },
      });
      const existing = await transaction.skillVersion.findUnique({ where: { skillId_version: { skillId: skill.id, version: parsed.manifest.version } } });
      if (existing) {
        if (existing.checksum === checksum) return transaction.skill.findUniqueOrThrow({ where: { id: skill.id }, include: { versions: true } });
        const hasResourceSnapshot = existing.resources && typeof existing.resources === 'object' && !Array.isArray(existing.resources) && Object.keys(existing.resources).length > 0;
        if (existing.promptTemplate === parsed.promptTemplate && !hasResourceSnapshot && Object.keys(parsed.resources).length > 0) {
          await transaction.skillVersion.update({
            where: { id: existing.id },
            data: { resources: parsed.resources as Prisma.InputJsonValue, checksum, sourceRevision },
          });
          return transaction.skill.findUniqueOrThrow({ where: { id: skill.id }, include: { versions: true } });
        }
        throw new DomainError('SKILL_VERSION_CONFLICT', '同一 Skill 版本已有不同内容', HttpStatus.CONFLICT);
      }
      await transaction.skillVersion.create({
        data: {
          skillId: skill.id,
          version: parsed.manifest.version,
          sourceType,
          sourceUri,
          sourceRevision,
          manifest: parsed.manifest as Prisma.InputJsonValue,
          promptTemplate: parsed.promptTemplate,
          resources: parsed.resources as Prisma.InputJsonValue,
          checksum,
        },
      });
      return transaction.skill.findUniqueOrThrow({ where: { id: skill.id }, include: { versions: true } });
    });
  }

  private async validateGitUrl(value: string): Promise<URL> {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || (url.port && url.port !== '443')) throw new DomainError('SKILL_GIT_URL_REJECTED', '只允许无凭据、无查询参数的 HTTPS Git 地址');
    const policies = await this.serverConfig.getNetworkPolicies();
    if (!matchesAnyHostPattern(host, policies.skills.gitAllowedHosts)) {
      throw new DomainError('SKILL_GIT_HOST_REJECTED', `Git 主机“${host}”不在允许列表。解决办法：由管理员在“系统设置 → 网络与安全 → Skill 来源”中添加该主机。`);
    }
    const addresses = await dns.lookup(host, { all: true });
    if (!addresses.length || addresses.some(({ address }) => !isSafeGitResolutionAddress(address))) throw new DomainError('SKILL_GIT_PRIVATE_HOST', 'Git 地址解析到了私网或保留地址');
    return url;
  }

  private async readReferenceResources(skillDirectory: string, repositoryRoot: string): Promise<Record<string, string>> {
    const resolvedSkillDirectory = await fsPromises.realpath(skillDirectory);
    if (resolvedSkillDirectory !== repositoryRoot && !resolvedSkillDirectory.startsWith(`${repositoryRoot}${path.sep}`)) throw new DomainError('SKILL_PATH_FORBIDDEN', 'Skill 目录越过了仓库边界');
    const referencesDirectory = path.join(resolvedSkillDirectory, 'references');
    if (!(await this.exists(referencesDirectory))) return {};
    if ((await fsPromises.lstat(referencesDirectory)).isSymbolicLink()) throw new DomainError('SKILL_SYMLINK_FORBIDDEN', 'Skill 引用资源不允许使用符号链接');
    const realReferencesDirectory = await fsPromises.realpath(referencesDirectory);
    if (!realReferencesDirectory.startsWith(`${resolvedSkillDirectory}${path.sep}`)) throw new DomainError('SKILL_PATH_FORBIDDEN', 'Skill 引用资源越过了 Skill 目录边界');

    const resources: Record<string, string> = {};
    let totalBytes = 0;
    const visit = async (directory: string): Promise<void> => {
      const entries = await fsPromises.readdir(directory, { withFileTypes: true });
      entries.sort((left, right) => left.name.localeCompare(right.name));
      for (const entry of entries) {
        const filePath = path.join(directory, entry.name);
        if (entry.isSymbolicLink()) throw new DomainError('SKILL_SYMLINK_FORBIDDEN', 'Skill 引用资源不允许使用符号链接');
        if (entry.isDirectory()) {
          await visit(filePath);
          continue;
        }
        if (!entry.isFile() || !isSkillTextResource(entry.name)) continue;
        const content = await fsPromises.readFile(filePath);
        totalBytes += content.length;
        if (totalBytes > this.config.getOrThrow('SKILL_MAX_RESOURCE_BYTES')) throw new DomainError('SKILL_RESOURCES_TOO_LARGE', 'Skill 引用资源超过大小限制', HttpStatus.PAYLOAD_TOO_LARGE);
        const relative = path.relative(resolvedSkillDirectory, filePath).split(path.sep).join('/');
        resources[relative] = decodeSkillResource(content, relative);
      }
    };
    await visit(realReferencesDirectory);
    return resources;
  }

  private async exists(file: string): Promise<boolean> {
    try { await fsPromises.access(file); return true; } catch { return false; }
  }
}
